/* eslint-disable max-lines, max-lines-per-function */

import { afterEach, beforeEach, describe, expect, it, jest, mock } from 'bun:test'
import { EventEmitter } from 'events'

import type { Config } from '../../types/hydrabase'
import type { Trace } from '../../utils/trace'
import type { DhtNodeRepository } from '../db/repositories/DhtNodeRepository'
import type PeerManager from '../PeerManager'

import { DHT_Node } from './dht'

type Hostname = `${string}:${number}`
interface StubPeer { address: `0x${string}`; hostname: Hostname }

const SECOND = 1_000
const MINUTE = 60 * SECOND
const REANNOUNCE = 15 * MINUTE

const DEAD: Hostname = '203.0.113.10:4545'
const PEER_A: StubPeer = { address: '0xa', hostname: '203.0.113.20:4545' }
const PEER_B: StubPeer = { address: '0xb', hostname: '203.0.113.21:4545' }
const API: StubPeer = { address: '0x0', hostname: 'API:0' }

const nodeConfig: Config['node'] = {
  connectMessage: 'Hello!',
  hostname: 'self.example',
  ip: '203.0.113.1',
  listenAddress: '127.0.0.1',
  port: 4600,
  preferTransport: 'TCP',
  username: 'DhtTest',
}
const dhtConfig: Config['dht'] = { bootstrapNodes: '127.0.0.1:1', reannounce: REANNOUNCE, requireReady: true, roomSeed: 'dht-test' }

const toPeer = (hostname: Hostname) => ({ host: hostname.split(':')[0] as string, port: Number(hostname.split(':')[1]) })

/** Stands in for bittorrent-dht: opens no socket, and reports each found address several times per lookup, as real DHT nodes do. */
class StubDHT extends EventEmitter {
  static current: StubDHT
  readonly addNode = mock()
  readonly announce = mock()
  found: Hostname[] = []
  readonly listen = mock()
  readonly otherRoomSearches: { at: number; room: string }[] = []
  readonly searches: number[] = []
  readonly toJSON = mock(() => ({ nodes: Array.from({ length: 20 }, (_, i) => ({ host: '127.0.0.1', port: i + 1 })), values: {} }))
  constructor() {
    super()
    StubDHT.current = this
  }
  // DHT_Node also looks up its own id, as a Buffer, to fill the routing table; only the room is a hex string.
  lookup(target: Buffer | string) {
    if (typeof target !== 'string') return
    if (target !== DHT_Node.getRoomId(dhtConfig.roomSeed)) {
      this.otherRoomSearches.push({ at: Date.now(), room: target })
      return
    }
    this.searches.push(Date.now())
    for (let reply = 0; reply < 3; reply++) this.found.forEach(hostname => this.emit('peer', toPeer(hostname), Buffer.from(target, 'hex')))
  }
}
await mock.module('bittorrent-dht', () => ({ default: StubDHT }))

/** The parts of PeerManager that DHT_Node uses. Like the real one, it reports a lost peer before forgetting it. */
const createPeers = () => {
  const connected = new Map<string, StubPeer>()
  const connecting = new Set<Hostname>()
  const connectHandlers: ((peer: StubPeer) => void)[] = []
  const disconnectHandlers: ((peer: StubPeer) => void)[] = []
  const peers = {
    add: async (hostname: Hostname, trace: Trace) => {
      peers.dials.push({ at: Date.now(), hostname })
      connecting.add(hostname)
      try {
        const success = await peers.dial()
        trace.silentFail('stub')
        return success
      } finally {
        connecting.delete(hostname)
      }
    },
    connect: (peer: StubPeer) => {
      connected.set(peer.address, peer)
      if (peer.address !== '0x0') connectHandlers.forEach(handler => handler(peer))
    },
    get connectedPeers() { return [...connected.values()].filter(peer => peer.address !== '0x0') },
    dial: () => Promise.resolve(false),
    dials: [] as { at: number; hostname: Hostname }[],
    disconnect: (peer: StubPeer) => {
      disconnectHandlers.forEach(handler => handler(peer))
      connected.delete(peer.address)
    },
    onPeerConnected: (handler: (peer: StubPeer) => void) => { connectHandlers.push(handler) },
    onPeerDisconnected: (handler: (peer: StubPeer) => void) => { disconnectHandlers.push(handler) },
    ownsConnection: (hostname: Hostname) => connecting.has(hostname) || peers.connectedPeers.some(peer => peer.hostname === hostname),
  }
  return peers
}

/** Advances the fake clock in steps, letting promise callbacks run in between. */
const advance = async (ms: number) => {
  for (let elapsed = 0; elapsed < ms; elapsed += SECOND) {
    jest.advanceTimersByTime(SECOND)
    for (let i = 0; i < 5; i++) await Promise.resolve()
  }
}

const createNode = (found: Hostname[] = []) => {
  const peers = createPeers()
  const repo = { getAll: () => [], replaceAll: () => undefined } as unknown as DhtNodeRepository
  const node = new DHT_Node(peers as unknown as PeerManager, dhtConfig, nodeConfig, repo)
  const dht = StubDHT.current
  dht.found = found
  dht.emit('ready')
  dht.emit('node')
  return { dht, node, peers }
}

/** Creates a node and runs it up to and including its first search, which reports `found`. */
const startNode = async (found: Hostname[] = []) => {
  const started = createNode(found)
  started.node.isReady()
  await advance(SECOND)
  expect(started.dht.searches).toHaveLength(1)
  return started
}

const gaps = (times: number[]) => times.slice(1).map((time, i) => time - (times[i] as number))

beforeEach(() => { jest.useFakeTimers() })
afterEach(() => {
  jest.clearAllTimers()
  jest.useRealTimers()
})

describe('DHT peer search', () => {
  it('searches again soon while it has no peers, backing off to the reannounce interval', async () => {
    const { dht } = await startNode()
    await advance(90 * MINUTE)

    const waits = gaps(dht.searches)
    expect(waits[0]).toBeLessThanOrEqual(MINUTE)
    waits.slice(1).forEach((wait, i) => expect(wait).toBeGreaterThanOrEqual(waits[i] as number))
    expect(waits.at(-1)).toBe(REANNOUNCE)
  })

  it('does not count the local API connection as a peer', async () => {
    const { dht, peers } = await startNode()
    peers.connect(API)
    await advance(5 * MINUTE)
    const waits = gaps(dht.searches)
    expect(waits.length).toBeGreaterThan(1)

    // The API client leaving must not restart the backoff either.
    peers.disconnect(API)
    await advance(20 * MINUTE)
    expect(gaps(dht.searches)[waits.length]).toBeGreaterThan(waits.at(-1) as number)
  })

  it('returns to the reannounce interval as soon as a peer connects', async () => {
    const { dht, peers } = await startNode()
    await advance(2 * MINUTE)
    const before = dht.searches.length
    expect(before).toBeGreaterThan(1)

    peers.connect(PEER_A)
    await advance(REANNOUNCE * 2)
    expect(gaps(dht.searches).slice(before - 1)).toEqual([REANNOUNCE, REANNOUNCE])
  })

  it('resumes the fast search only once the last peer is lost', async () => {
    const { dht, peers } = await startNode()
    peers.connect(PEER_A)
    peers.connect(PEER_B)
    await advance(5 * MINUTE)
    peers.disconnect(PEER_A)
    await advance(5 * MINUTE)
    expect(dht.searches).toHaveLength(1)

    const lostAt = Date.now()
    peers.disconnect(PEER_B)
    await advance(5 * MINUTE)
    const resumed = dht.searches.slice(1)
    expect(resumed.length).toBeGreaterThan(1)
    expect((resumed[0] as number) - lostAt).toBeLessThanOrEqual(MINUTE)
  })

  it('runs one search schedule however often it is started or a peer flaps', async () => {
    const single = await startNode()
    await advance(REANNOUNCE)
    const expected = gaps(single.dht.searches)
    jest.clearAllTimers()

    const { dht, node, peers } = createNode()
    let ready = 0
    const start = () => { node.isReady().then(() => { ready++ }) }
    start()
    start()
    await advance(2 * SECOND)
    start()
    await advance(REANNOUNCE)
    expect(ready).toBe(3)
    expect(gaps(dht.searches)).toEqual(expected)

    const timers = jest.getTimerCount()
    const before = dht.searches.length
    for (let i = 0; i < 60; i++) {
      peers.connect(PEER_A)
      peers.disconnect(PEER_A)
      await advance(SECOND)
    }
    expect(jest.getTimerCount()).toBe(timers)
    expect(dht.searches.length - before).toBeGreaterThan(0)
    expect(dht.searches.length - before).toBeLessThanOrEqual(3)
  })

  it('leaves the first search to isReady() when a peer connects and drops before that', async () => {
    const { dht, peers } = createNode()
    peers.connect(PEER_A)
    peers.disconnect(PEER_A)
    await advance(MINUTE)
    expect(dht.searches).toHaveLength(0)
  })

  it('resumes the fast search after the system clock was set back', async () => {
    const { dht, peers } = await startNode()
    peers.connect(PEER_A)
    jest.setSystemTime(Date.now() - 60 * MINUTE)
    peers.disconnect(PEER_A)
    await advance(MINUTE)
    expect(dht.searches.length).toBeGreaterThan(1)
  })
})

describe('DHT peer search after the room changed', () => {
  const ROOM_CHANGE = Date.UTC(2026, 0, 1, 12, 30)
  const getRoomAt = (time: number) => {
    jest.setSystemTime(time)
    return DHT_Node.getRoomId(dhtConfig.roomSeed)
  }

  it('includes the previous room until all peers had time to move, without announcing there', async () => {
    const previousRoom = getRoomAt(ROOM_CHANGE - 1)
    const room = getRoomAt(ROOM_CHANGE)
    expect(room).not.toBe(previousRoom)
    const { dht } = await startNode()
    await advance(59 * MINUTE)

    const early = dht.searches.filter(at => at <= ROOM_CHANGE + REANNOUNCE)
    expect(early.length).toBeGreaterThan(1)
    expect(dht.otherRoomSearches.slice(0, early.length)).toEqual(early.map(at => ({ at, room: previousRoom })))
    // Never more than one extra lookup per search, and none for the rest of the hour.
    expect(dht.searches).toEqual(expect.arrayContaining(dht.otherRoomSearches.map(({ at }) => at)))
    expect(dht.otherRoomSearches.length).toBeLessThan(dht.searches.length)
    expect(dht.otherRoomSearches.every(({ at }) => at < ROOM_CHANGE + 2 * REANNOUNCE)).toBe(true)
    expect(new Set(dht.announce.mock.calls.map(([announcedRoom]) => announcedRoom))).toEqual(new Set([room]))
  })

  it('leaves the previous room alone while a peer is connected', async () => {
    jest.setSystemTime(ROOM_CHANGE)
    const { dht, node, peers } = createNode()
    peers.connect(PEER_A)
    node.isReady()
    await advance(59 * MINUTE)
    expect(dht.searches.length).toBeGreaterThan(1)
    expect(dht.otherRoomSearches).toHaveLength(0)
  })
})

describe('DHT peer dialling', () => {
  const getRoom = () => Buffer.from(DHT_Node.getRoomId(dhtConfig.roomSeed), 'hex')

  it('dials an address once when a lookup and an announce both report it', async () => {
    const { dht, peers } = await startNode([DEAD])
    dht.emit('announce', toPeer(DEAD), getRoom())
    expect(peers.dials.map(({ hostname }) => hostname)).toEqual([DEAD])
  })

  it('dials peers that announce themselves in its room, and only those', async () => {
    const { dht, peers } = await startNode()
    dht.emit('announce', toPeer(PEER_A.hostname), Buffer.alloc(20))
    dht.emit('announce', toPeer(PEER_B.hostname), getRoom())
    expect(peers.dials.map(({ hostname }) => hostname)).toEqual([PEER_B.hostname])
  })

  it('never dials its own address', async () => {
    const own: Hostname[] = [`${nodeConfig.hostname}:${nodeConfig.port}`, `${nodeConfig.ip}:${nodeConfig.port}`]
    const { dht, peers } = await startNode(own)
    own.forEach(hostname => dht.emit('announce', toPeer(hostname), getRoom()))
    await advance(REANNOUNCE)
    expect(peers.dials).toHaveLength(0)
  })

  it('connects to an address that failed at first and works later', async () => {
    const { peers } = await startNode([PEER_A.hostname])
    expect(peers.dials).toHaveLength(1)
    expect(peers.connectedPeers).toHaveLength(0)

    peers.dial = () => {
      peers.connect(PEER_A)
      return Promise.resolve(true)
    }
    await advance(5 * MINUTE)
    expect(peers.connectedPeers).toEqual([PEER_A])

    // Later searches keep reporting it, but a connected peer is never dialled again.
    const { length } = peers.dials
    await advance(REANNOUNCE * 3)
    expect(peers.dials).toHaveLength(length)
  })

  it('retries a dead address without hammering it', async () => {
    const { dht, peers } = await startNode([DEAD])
    for (let second = 0; second < 5 * 60; second++) {
      dht.emit('announce', toPeer(DEAD), getRoom())
      await advance(SECOND)
    }
    const waits = gaps(peers.dials.map(({ at }) => at))
    expect(waits.length).toBeGreaterThan(0)
    waits.forEach(wait => expect(wait).toBeGreaterThanOrEqual(30 * SECOND))
  })

  it('does not dial an address again while the first attempt is still running', async () => {
    const { node, peers } = createNode([DEAD])
    const { promise, resolve } = Promise.withResolvers<boolean>()
    peers.dial = () => promise
    node.isReady()
    await advance(10 * MINUTE)
    expect(peers.dials).toHaveLength(1)

    resolve(false)
    await advance(REANNOUNCE)
    expect(peers.dials.length).toBeGreaterThan(1)
  })

  it('survives add() rejecting and tries the address again', async () => {
    const { node, peers } = createNode([DEAD])
    peers.dial = () => Promise.reject(new Error('database is locked'))
    node.isReady()
    await advance(5 * MINUTE)
    expect(peers.dials.length).toBeGreaterThan(1)
  })

  it('bounds what it dials and remembers when flooded with addresses, then recovers', async () => {
    const { dht, node, peers } = await startNode()
    const flood = (subnet: number) => {
      for (let i = 0; i < 1_000; i++) dht.emit('peer', { host: `198.18.${subnet}.${i % 250}`, port: 4_000 + i }, getRoom())
    }
    const countRemembered = () => Object.values(node).reduce<number>((total, field) => total + (field instanceof Map || field instanceof Set ? field.size : 0), 0)
    flood(1)
    const dialled = peers.dials.length
    const remembered = countRemembered()
    flood(2)
    flood(1)
    expect(peers.dials).toHaveLength(dialled)
    expect(countRemembered()).toBe(remembered)

    await advance(5 * MINUTE)
    dht.emit('announce', toPeer(PEER_A.hostname), getRoom())
    expect(peers.dials.at(-1)?.hostname).toBe(PEER_A.hostname)
    expect(countRemembered()).toBeLessThan(remembered)
  })
})
