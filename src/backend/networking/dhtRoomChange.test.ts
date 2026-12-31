import type DHT from 'bittorrent-dht'

import { afterEach, expect, it, mock, setSystemTime } from 'bun:test'
import { once } from 'node:events'

import type { Config } from '../../types/hydrabase'
import type { Trace } from '../../utils/trace'
import type { DhtNodeRepository } from '../db/repositories/DhtNodeRepository'
import type PeerManager from '../PeerManager'

// Other test files replace the package, and that can last. The query gets this file its own copy of the real one.
// @ts-expect-error Only the package name has types.
import Client from '../../../node_modules/bittorrent-dht/client.js?real'
import { DHT_Node } from './dht'

const MINUTE = 60_000
const ROOM_CHANGE = Date.UTC(2026, 0, 1, 12, 30)
const ROOM_SEED = 'room-change-test'
const PEER_PORT = 4_601
const NEWCOMER_PORT = 4_602

const dhts: DHT[] = []
const nodes: DHT_Node[] = []

/** The real DHT client. Remembers what was started, so that it can be stopped. */
class RunningDHT extends (Client as typeof DHT) {
  constructor(options: ConstructorParameters<typeof DHT>[0]) {
    super(options)
    dhts.push(this)
  }
}
await mock.module('bittorrent-dht', () => ({ default: RunningDHT }))

afterEach(async () => {
  setSystemTime()
  for (const node of nodes.splice(0)) {
    clearInterval(node['coldBootstrapTimer'])
    clearTimeout(node['searchTimer'])
  }
  for (const dht of dhts.splice(0)) {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    dht.destroy(() => { resolve(undefined) })
    await promise
  }
})

/** Starts a DHT of a few nodes on loopback and returns them. */
const startDht = async (): Promise<[DHT, ...DHT[]]> => {
  const first = new RunningDHT({ bootstrap: false })
  first.listen(0, '127.0.0.1')
  await once(first, 'listening')
  const others = Array.from({ length: 4 }, () => new RunningDHT({ bootstrap: [`127.0.0.1:${first.address().port}`] }))
  await Promise.all(others.map(dht => once(dht, 'ready')))
  return [first, ...others]
}

/** Starts a Hydrabase node that uses this DHT. Resolves `firstDial` with the first address that it dials. */
const startNode = (dht: DHT, port: number, connectedPeers: object[] = []) => {
  const { promise: firstDial, resolve } = Promise.withResolvers<string>()
  const peers = {
    add: (hostname: string, trace: Trace) => {
      trace.silentFail('stub')
      resolve(hostname)
      return Promise.resolve(false)
    },
    connectedPeers,
    onPeerConnected: () => undefined,
    onPeerDisconnected: () => undefined,
    ownsConnection: () => false,
  } as unknown as PeerManager
  const dhtConfig: Config['dht'] = { bootstrapNodes: `127.0.0.1:${dht.address().port}`, reannounce: 15 * MINUTE, requireReady: true, roomSeed: ROOM_SEED }
  const nodeConfig: Config['node'] = { connectMessage: '', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port, preferTransport: 'TCP', username: 'RoomChangeTest' }
  const node = new DHT_Node(peers, dhtConfig, nodeConfig, { getAll: () => [], replaceAll: () => undefined } as unknown as DhtNodeRepository)
  nodes.push(node)
  node.isReady()
  return { firstDial }
}

it('finds a peer that has not announced itself since the room changed', async () => {
  const [dht] = await startDht()

  setSystemTime(ROOM_CHANGE - MINUTE)
  const announced = once(dht, 'announce') as Promise<[unknown]>
  // Has a peer already, so it announces itself again only after 15 minutes.
  startNode(dht, PEER_PORT, [{}])
  expect((await announced)[0]).toEqual({ host: '127.0.0.1', port: PEER_PORT })

  setSystemTime(ROOM_CHANGE + 2 * MINUTE)
  const newcomer = startNode(dht, NEWCOMER_PORT)
  expect(await newcomer.firstDial).toBe(`127.0.0.1:${PEER_PORT}`)
}, 30_000)
