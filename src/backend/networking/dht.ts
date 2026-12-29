import DHT, { type DHTNode } from 'bittorrent-dht'
import { SHA1 } from 'bun'
import krpc from 'k-rpc'
import krpcSocket from 'k-rpc-socket'
import net from 'net'

import type { Config } from '../../types/hydrabase'
import type { DhtNodeRepository } from '../db/repositories/DhtNodeRepository'
import type { Peer } from '../Peer'
import type PeerManager from '../PeerManager'

import { debug, error, logContext, warn } from '../../utils/log'
import { Trace } from '../../utils/trace'
import { authenticatedPeers } from './authenticatedPeers'

// While the routing table is smaller than this, keep re-seeding bootstrap nodes and
// re-running an iterative lookup so a cold start actually traverses the DHT instead of
// giving up after a single shallow bootstrap lookup.
const COLD_BOOTSTRAP_INTERVAL_MS = 10_000
const HEALTHY_NODE_COUNT = 20
// Persist the routing table once it is at least this large (and still growing).
const MIN_CACHE_PERSIST_NODES = 8
// First wait before searching again while no peer is connected; doubles after every search
// up to the normal reannounce interval. A lookup takes seconds and peers come online at any
// time, so 30s finds them quickly while costing only five searches in the first 15 minutes.
const PEERLESS_SEARCH_INTERVAL_MS = 30_000
// One search reports the same address many times, and dead addresses linger in the DHT, so
// leave an address alone for longer than one full connection attempt (authentication plus both
// transports, about 50s) before dialling it again.
const PEER_REDIAL_DELAY_MS = 60_000
// Addresses dialled within that delay; further ones wait for a later search. Bounds both memory
// and the dial rate if the room is flooded with fake addresses.
const MAX_RECENT_DIALS = 512

export class DHT_Node {
  public readonly resolved = {
    cacheLoaded: false,
    connected: false,
    ready: false,
  }
  get nodes() {
    return this.dht.toJSON().nodes
  }
  private cacheSize = 0
  private coldBootstrapTimer: ReturnType<typeof setInterval> | undefined
  private readonly dht: DHT
  private lastSearchAt: number | undefined
  private readonly nodeHandlers: (() => void)[] = []
  private readonly recentDials = new Map<`${string}:${number}`, number>() // hostname → dialled at, oldest first
  private searchTimer: NodeJS.Timeout | undefined
  private readonly startupTrace = Trace.start('[DHT] Startup')
  private whenReady: Promise<undefined> | undefined
  constructor (private readonly peers: PeerManager, private readonly config: Config['dht'], private readonly node: Config['node'], private readonly dhtNodeRepo: DhtNodeRepository) {
    const bootstrap = config.bootstrapNodes.split(',')
    // timeout belongs to the k-rpc-socket (k-rpc ignores it); raise per-query timeout to
    // 5s so slow-but-live routers are not dropped, and widen fan-out for faster traversal.
    const socket = krpc({ backgroundConcurrency: 16, concurrency: 32, id: Buffer.from(DHT_Node.getNodeId(node), 'hex'), krpcSocket: krpcSocket({ timeout: 5_000 }), nodes: bootstrap })
    this.dht = new DHT({ bootstrap, host: net.isIP(node.hostname) ? node.hostname : node.ip, krpc: socket, nodeId: DHT_Node.getNodeId(node) })
    // Explicitly bind the DHT socket on a free ephemeral port (NOT node.port — the UTP
    // transport owns that). Binding fires the 'listening' event that starts bittorrent-dht's
    // internal bucket-refresh / re-bootstrap-when-isolated maintenance loop; without it that
    // loop never runs and the routing table stalls at a single node.
    this.dht.listen()
    bootstrap.forEach(entry => {
      const [host, port] = entry.split(':') as [string, `${number}`]
      this.dht.addNode({ host, port: Number(port) })
    })
    this.loadCache()
    this.registerHandlers()
    this.startColdBootstrap()
  }
  static readonly getNodeId = (node: Config['node']) => SHA1.hash(`${node.hostname}:${node.port}`, 'hex')
  static readonly getRoomId = (roomSeed: string) => Bun.SHA1.hash(roomSeed + String(Math.round(Date.now()/1000/60/60)), 'hex')
  public readonly add = (node: DHTNode) => this.dht.addNode(node)
  public readonly isReady = () => (this.whenReady ??= new Promise<undefined>(res => {
    const id = setInterval(() => {
      if (!this.config.requireReady) this.resolved.ready = true
      if (this.countResolved().notResolved === 0) {
        clearInterval(id)
        this.search()
        this.startupTrace.success()
        res(undefined)
      }
    }, 1_000)
  }))
  public onNode(handler: () => void): void {
    this.nodeHandlers.push(handler)
  }
  private readonly announce = () => {
    const room = DHT_Node.getRoomId(this.config.roomSeed)
    this.dht.announce(room, this.node.port, err => { if (err) warn('WARN:', `An error occurred during announce - ${err.message} ${this.nodes.length}`) })
    this.dht.lookup(room, err => { if (err) error('ERROR:', `An error occurred during lookup ${err.message}`) })
  }
  private readonly countResolved = () => {
    const resolved = Object.values(this.resolved).filter(resolved => resolved).length
    const notResolved = Object.values(this.resolved).filter(resolved => !resolved).length
    return { notResolved, resolved }
  }
  // The result of add() is ignored: false can also mean "already connected". ownsConnection()
  // covers live connections, and any other address may be dialled again after the delay.
  private readonly dial = (peer: { host: string; port: number }, source: string) => {
    const address = `${peer.host}:${peer.port}` as const
    const hostname = authenticatedPeers.get(address)?.hostname ?? address
    const own = [`${this.node.hostname}:${this.node.port}`, `${this.node.ip}:${this.node.port}`]
    if (own.includes(address) || own.includes(hostname) || this.peers.ownsConnection(hostname)) return
    const now = performance.now()
    for (const [dialled, dialledAt] of this.recentDials) {
      if (now - dialledAt < PEER_REDIAL_DELAY_MS) break
      this.recentDials.delete(dialled)
    }
    if (this.recentDials.has(hostname) || this.recentDials.size >= MAX_RECENT_DIALS) return
    this.recentDials.set(hostname, now)
    const trace = Trace.start(`[DHT] ${source} ${hostname}`)
    this.peers.add(hostname, trace).catch((err: unknown) => trace.fail(err instanceof Error ? err.message : String(err)))
  }
  private readonly loadCache = () => {
    const peers = this.dhtNodeRepo.getAll()
    for (const peer of peers) this.add(peer)
    this.cacheSize = peers.length // seed so we only re-persist once the live table grows past the cache
    this.resolved.cacheLoaded = true
    const {notResolved,resolved} = this.countResolved()
    this.startupTrace.step(`${resolved}/${resolved+notResolved} Loaded cached nodes`)
  }
  private readonly registerHandlers = () => {
    this.peers.onPeerConnected(() => this.scheduleSearch())
    this.peers.onPeerDisconnected(peer => { if (peer.address !== '0x0') this.scheduleSearch(0, peer) })
    this.dht.on('error', (err: unknown) => logContext('DHT', () => error('ERROR:', 'An error occurred', { err })))
    this.dht.on('ready', () => logContext('DHT', () => {
      this.resolved.ready = true
      const {notResolved,resolved} = this.countResolved()
      this.startupTrace.step(`${resolved}/${resolved+notResolved} Ready with ${this.nodes.length} node${this.nodes.length === 1 ? '' : 's'}`)
    }))
    let lastNodes = 0
    this.dht.on('node', () => logContext('DHT', () => {
      const nodes = this.nodes.length
      if (nodes > 1 && !this.resolved.connected) {
        this.resolved.connected = true
        const {notResolved,resolved} = this.countResolved()
        this.startupTrace.step(`${resolved}/${resolved+notResolved} Connected to ${nodes} nodes`)
      }
      if (nodes % 25 === 0 && nodes !== lastNodes) {
        debug(`Connected to ${nodes} nodes`)
        lastNodes = nodes
      }
      // Persist a warm routing table whenever it reaches a new high (and is usably large),
      // so restarts are not perpetually cold. The old `nodes > 50` gate never fired because
      // the table never grew that large, leaving the cache permanently empty.
      if (nodes > this.cacheSize && nodes >= MIN_CACHE_PERSIST_NODES) {
        this.cacheSize = nodes
        this.dhtNodeRepo.replaceAll(this.nodes)
      }
      this.nodeHandlers.forEach(handler => handler())
    }))
    this.dht.on('peer', (peer: { host: string; port: number }) => logContext('DHT', () => this.dial(peer, 'Discovered peer')))
    this.dht.on('announce', (peer: { host: string; port: number }, _infoHash: Buffer) => logContext('DHT', () => {
      if (_infoHash.toString('hex') === DHT_Node.getRoomId(this.config.roomSeed)) this.dial(peer, 'Received announce from')
    }))
  }
  // Arms the single search timer, counting from the last search so that repeated calls can
  // neither stack timers nor keep postponing the next search. PeerManager reports a lost peer
  // before forgetting it, hence `leaving`.
  // Uses the monotonic clock: a system clock set back would postpone the search by that much.
  private readonly scheduleSearch = (attempt = 0, leaving?: Peer) => {
    if (this.lastSearchAt === undefined) return // isReady() runs the first search
    clearTimeout(this.searchTimer)
    const { reannounce } = this.config
    const hasPeers = this.peers.connectedPeers.some(peer => peer !== leaving)
    const interval = hasPeers ? reannounce : Math.min(PEERLESS_SEARCH_INTERVAL_MS * 2 ** attempt, reannounce)
    this.searchTimer = setTimeout(() => this.search(hasPeers ? 0 : attempt + 1), Math.max(0, this.lastSearchAt + interval - performance.now()))
  }
  private readonly search = (attempt = 0) => {
    this.lastSearchAt = performance.now()
    this.scheduleSearch(attempt)
    this.announce()
  }
  // Aggressively traverse the DHT while the routing table is small. bittorrent-dht otherwise
  // performs a single shallow bootstrap lookup and stops, which strands the table at 1-2 nodes
  // on networks where several public routers are slow or dead. Re-seeding the bootstrap nodes
  // and repeatedly looking up our own id forces continued iteration until the table is healthy.
  private readonly startColdBootstrap = () => {
    const ownId = Buffer.from(DHT_Node.getNodeId(this.node), 'hex')
    const tick = () => {
      if (this.nodes.length >= HEALTHY_NODE_COUNT) {
        if (this.coldBootstrapTimer) clearInterval(this.coldBootstrapTimer)
        this.coldBootstrapTimer = undefined
        return
      }
      for (const entry of this.config.bootstrapNodes.split(',')) {
        const [host, port] = entry.split(':') as [string, `${number}`]
        this.dht.addNode({ host, port: Number(port) })
      }
      this.dht.lookup(ownId, () => undefined)
    }
    this.coldBootstrapTimer = setInterval(tick, COLD_BOOTSTRAP_INTERVAL_MS)
    tick()
  }
}
