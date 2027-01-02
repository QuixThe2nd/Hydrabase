import utp from 'utp-socket'

import type { Config } from '../types/hydrabase'
import type { Request, Response, SearchResult } from '../types/hydrabase-schemas'
import type { Peer } from './Peer'

import { error, type HydrabaseGlobal } from '../utils/log'
import { Trace } from '../utils/trace'
import { Account, getPrivateKey } from './crypto/Account'
import { startDatabase } from './db'
import { startDevWatchers } from './devWatch'
import { startFilmExpiry } from './filmExpiry'
import { joinNetwork } from './joinNetwork'
import MetadataManager from './metadata'
import ITunes from './metadata/plugins/iTunes'
import Spotify from './metadata/plugins/Spotify'
import { createTMDB } from './metadata/plugins/TMDB'
import { authenticatedPeers } from './networking/authenticatedPeers'
import { DHT_Node } from './networking/dht'
import { startServer } from './networking/http'
import { rtcOptions } from './networking/rtc/options'
import { requestPort } from './networking/upnp'
import { UTPClient } from './networking/utp/client'
import PeerManager from './PeerManager'
import { getResultKey } from './resultKey'
import { RuntimeSettingsManager } from './RuntimeSettingsManager'
import { StatsReporter } from './StatsReporter'
import { initTelemetry } from './telemetry'
import { buildWebUI } from './webui'

const {SPOTIFY_CLIENT_ID,SPOTIFY_CLIENT_SECRET,TMDB_API_KEY} = process.env

const runPeerWarmupSearches = async (peer: Peer): Promise<void> => {
  const warmupTrace = Trace.start(`[WARMUP] Running peer warmup searches for ${peer.username} ${peer.address} ${peer.hostname}`)
  try {
    const artists = await peer.search('artists', 'jay z', warmupTrace)
    const albums = await peer.search('albums', 'made in england', warmupTrace)
    await peer.search('tracks', 'dont stop me now', warmupTrace)
    if (artists[0]) {
      await peer.search('artist.tracks', artists[0].soul_id, warmupTrace)
      await peer.search('artist.albums', artists[0].soul_id, warmupTrace)
    }
    if (albums[0]) await peer.search('album.tracks', albums[0].soul_id, warmupTrace)
    warmupTrace.success()
  } catch (error) {
    warmupTrace.caughtError(String(error))
    warmupTrace.softFail('Warmup searches failed')
  }
}

/** Adds what the node found itself or saved from peers, without replacing a freshly scored answer by an older cached copy of it. */
const addKnownResults = <T extends SearchResult[Request['type']]>(results: Map<bigint, T>, known: (readonly [bigint, T])[]) => {
  for (const [hash, result] of known) {
    if (result.address === '0x0' || !results.has(hash)) results.set(hash, result)
  }
  return results
}

export class Node {
  private peers?: PeerManager
  constructor(
    private readonly metadataManager: MetadataManager,

    private readonly formulas: Config['formulas']
  ) {}

  public readonly search = async <T extends Request['type']>(type: T, query: string, searchPeers = true): Promise<Response<T>> => {
    // Reads the saved results before any peer is asked
    const ownLookup = this.metadataManager.handleRequest({ query, type }, this.getPeerConfidence)
    if (!searchPeers || !this.peers) return ownLookup
    const ownAnswers = ownLookup.then(results => {
      const keyedResults = results.map(result => [getResultKey(result), result] as const)
      // Cached peer answers are included in results, but only first-hand ones may confirm what a peer says
      const firstHandResults = keyedResults.filter(([, { address }]) => address === '0x0')
      return {
        confirmedHashes: new Set(firstHandResults.map(([hash]) => hash)),
        installedPlugins: new Set(firstHandResults.map(([, { plugin_id }]) => plugin_id)),
        keyedResults,
      }
    })

    if (!this.peers.canAsk(type)) return [...addKnownResults(new Map(), (await ownAnswers).keyedResults).values()] as Response<T>

    const trace = Trace.start(`Searching for ${type}`)
    // Fails as soon as the own lookup does, without waiting for the peers
    const [{ keyedResults }, peerResults] = await Promise.all([ownAnswers, this.peers.requestAll(this.formulas, { query, type }, ownAnswers, trace)]).catch((err: unknown) => {
      trace.softFail('Own lookup failed')
      throw err
    })
    const noPeerResults = peerResults.size === 0

    addKnownResults(peerResults, keyedResults)

    if (noPeerResults) trace.fail('No peer results')
    else if (peerResults.size === 0) trace.fail('No results')
    else trace.success()

    return [...peerResults.values()] as Response<T>
  }
  public readonly setPeerContext = (peers: PeerManager, getPeerConfidence: (address: `0x${string}`) => number) => {
    this.peers = peers
    this.getPeerConfidence = getPeerConfidence
  }

  // eslint-disable-next-line class-methods-use-this
  private getPeerConfidence: (address: `0x${string}`) => number = () => 0
}

// eslint-disable-next-line max-lines-per-function
export const startNode = async (CONFIG: Config, envLockedPaths: string[] = []): Promise<Node> => {
  const trace = Trace.start('STARTUP')
  trace.step('1/14 Using UPnP in background')
  const portRequest = requestPort(CONFIG.node).catch((err: unknown) => error('ERROR:', '[UPnP] Port request failed', { err }))
  trace.step('2/14 Fetching private key')
  const key = await getPrivateKey()
  trace.step('3/14 Initialising account')
  const account = new Account(key)
  trace.step('4/14 Starting database')
  const repos = await startDatabase(CONFIG.formulas.pluginConfidence)
  const runtimeSettings = new RuntimeSettingsManager(CONFIG, repos, formula => repos.peer.setPluginConfidenceFormula(formula), envLockedPaths)
  runtimeSettings.loadFromStorage()
  if (!envLockedPaths.includes('telemetry')) initTelemetry(CONFIG.telemetry)
  startFilmExpiry(repos)
  authenticatedPeers.init(repos.authenticatedPeer)
  // Read before any peer can connect: each new connection changes the stored list.
  const cachedPeers = repos.wsServer.getAll()
  trace.step('5/14 Starting metadata manager')
  const metadataManager = new MetadataManager([new ITunes(), ... SPOTIFY_CLIENT_ID && SPOTIFY_CLIENT_SECRET ? [new Spotify({ clientId: SPOTIFY_CLIENT_ID, clientSecret: SPOTIFY_CLIENT_SECRET })] : [], ...createTMDB(TMDB_API_KEY)], repos, CONFIG.soulIdCutoff)
  trace.step('6/14 Preparing node')
  trace.step('7/14 Starting node')
  const node = new Node(metadataManager, CONFIG.formulas)
  trace.step('8/14 Starting peer manager')
  const utpSocket = utp()
  if (!utpSocket && CONFIG.node.preferTransport === 'UTP') {
    Trace.start('[UTP] Native UTP unavailable, falling back to TCP transport').softFail('UTP disabled for this runtime')
    CONFIG.node.preferTransport = 'TCP'
  }
  const peerManager = new PeerManager(account, metadataManager, repos, runtimeSettings, (type, query, searchPeers) => node.search(type, query, searchPeers), CONFIG.node, utpSocket, rtcOptions(process.env))
  for (const event of ['SIGINT', 'SIGTERM', 'exit'] as const) process.once(event, () => peerManager.rtc.shutdown())
  peerManager.onApiConnected(() => {
    const {apiPeer} = peerManager
    if (!apiPeer) return
    const apiConfigTrace = Trace.start('[PEERS] Sending runtime config to API peer')
    apiPeer.send({ nonce: apiPeer.nonce++, runtime_config: peerManager.getRuntimeConfig() }, apiConfigTrace)
    apiConfigTrace.success()
  })
  if (utpSocket) {
    // Register the inbound connection handler before listen() so no connections are missed.
    // peerManager is fully initialised at this point and safe to reference in the handler.
    utpSocket.on('connection', async conn => {
      let inboundTrace: null | Trace = null
      try {
        const client = await UTPClient.authenticateConnectedPeer(conn, utpSocket, account.address, hostname => peerManager.connectBack(hostname, conn.remoteAddress), peerManager.askFor(conn.remoteAddress))
        if (!client) return
        inboundTrace = Trace.start(`[UTP] Accepted inbound connection from ${client.identity.username} (${client.identity.address})`)
        inboundTrace.step('[UTP] Registering inbound peer')
        const added = await peerManager.add(client, inboundTrace)
        if (!added) {
          // PeerManager has reported why.
          conn.destroy()
          return
        }
        inboundTrace.success()
      } catch (err) {
        const trace = inboundTrace ?? Trace.start(`[UTP] Inbound connection error from ${conn.remoteAddress}`)
        trace.fail(err instanceof Error ? err.message : String(err))
        conn.destroy()
      }
    })
  }
  if (utpSocket) {
    let utpSocketClosed = false
    const closeUTPSocket = () => {
      if (utpSocketClosed) return
      utpSocketClosed = true
      utpSocket.close()
    }
    utpSocket.on('error', (error: NodeJS.ErrnoException) => {
      Trace.start(`[UTP] Socket error on port ${CONFIG.node.port}`).softFail(error.message)
      closeUTPSocket()
      if (error.code === 'EADDRINUSE' && CONFIG.node.preferTransport === 'UTP') CONFIG.node.preferTransport = 'TCP'
    })
    const hasInboundUTPHandler = utpSocket.listenerCount('connection') > 0
    if (hasInboundUTPHandler) {
      utpSocket.listen(CONFIG.node.port)
      process.once('SIGINT', closeUTPSocket)
      process.once('SIGTERM', closeUTPSocket)
      process.once('exit', closeUTPSocket)
    } else {
      Trace.start('[UTP] No inbound UTP connection handler registered, disabling UTP listener').softFail('UTP inbound disabled for this runtime')
      closeUTPSocket()
      if (CONFIG.node.preferTransport === 'UTP') CONFIG.node.preferTransport = 'TCP'
    }
  }
  node.setPeerContext(peerManager, address => peerManager.getConfidence(address))
  peerManager.onPeerConnected(runPeerWarmupSearches)
  ;(globalThis as HydrabaseGlobal).__hydrabaseBroadcastLog__ = ({ lv, m, stack }) => {
    const {apiPeer} = peerManager
    if (!apiPeer) return
    const broadcastTrace = Trace.start('[LOG] Broadcasting log event to API peer', true, true)
    const event = stack === undefined ? { lv, m } : { lv, m, stack }
    apiPeer.sendLogEvent(event, broadcastTrace)
    broadcastTrace.success()
  }
  trace.step('9/14 Building Web UI')
  await buildWebUI()
  trace.step('10/14 Starting HTTP server')
  startServer(account, peerManager, CONFIG.node, CONFIG.apiKey ?? '', { address: account.address, bio: CONFIG.node.bio?.slice(0, 140), hostname: `${CONFIG.node.hostname}:${CONFIG.node.port}`, plugins: metadataManager.installedPlugins.map(plugin => plugin.id), userAgent: 'Hydrabase', username: CONFIG.node.username })
  startDevWatchers(peerManager)
  trace.step('11/14 Starting DHT node')
  const dhtNode = new DHT_Node(peerManager, CONFIG.dht, CONFIG.node, repos.dhtNode)
  trace.step('12/14 Starting stats reporter')
  new StatsReporter(CONFIG.node, account, metadataManager.installedPlugins, peerManager, dhtNode, repos)
  trace.step('13/14 Loading cached peers in background')
  trace.step('14/14 Waiting for DHT in background')
  joinNetwork({
    announce: dhtNode.isReady,
    connectToPeers: () => peerManager.loadCache(CONFIG.bootstrapPeers.split(',').map(hostname => hostname.trim()), cachedPeers),
    portRequest,
  })
  trace.success()
  return node
}
