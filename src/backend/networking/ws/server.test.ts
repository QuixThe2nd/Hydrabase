import { afterEach, describe, expect, it, spyOn } from 'bun:test'

import type PeerManager from '../../PeerManager'

import { Trace } from '../../../utils/trace'
import { breakSaving, captureLogs, closeTestNodes, createTestNode } from '../../testing/peerManager'
import { type WebSocketData, websocketHandlers } from './server'

const HOSTNAME = 'remote.test:1'
/** A connection that stays open fails its test after this long. */
const TIMEOUT_MS = 5_000
const servers: Bun.Server<WebSocketData>[] = []

/** The node's real WebSocket handlers on a free port. The handshake is left out: every client is taken for the same peer. */
const serve = (peerManager: PeerManager) => {
  const server = Bun.serve<WebSocketData>({
    fetch: (req, self) => {
      const trace = Trace.start('Test connection')
      const isUpgraded = self.upgrade(req, { data: { address: `0x${'a'.repeat(40)}`, hostname: HOSTNAME, isOpened: false, plugins: [], trace, userAgent: 'Hydrabase/test', username: 'Remote' } })
      return isUpgraded ? undefined : new Response(null, { status: 400 })
    },
    hostname: '127.0.0.1',
    port: 0,
    websocket: websocketHandlers(peerManager),
  })
  servers.push(server)
  return `ws://127.0.0.1:${server.port}`
}

const waitFor = async (url: string, event: 'close' | 'message') => {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  new WebSocket(url).addEventListener(event, () => resolve(undefined))
  await promise
}

afterEach(async () => {
  await closeTestNodes()
  for (const server of servers.splice(0)) await server.stop(true)
})

describe('a peer that connects but cannot be added', () => {
  it('is logged once, disconnected and not listed, and can connect once the fault is gone', async () => {
    const testNode = createTestNode()
    const { peerManager } = testNode
    const url = serve(peerManager)
    const repair = breakSaving(testNode)
    const logs = captureLogs()

    await waitFor(url, 'close')

    for (const sink of ['broadcast', 'exception']) expect(logs.filter(log => log.sink === sink && log.text.includes('disk is full'))).toHaveLength(1)
    expect(peerManager.connectedPeers).toHaveLength(0)
    expect(peerManager.ownsConnection(HOSTNAME)).toBe(false)
    repair()
    await waitFor(url, 'message')
    expect(peerManager.connectedPeers.map(({ hostname }) => hostname)).toEqual([HOSTNAME])
  }, TIMEOUT_MS)

  it('is disconnected even if the error comes before the peer manager looks at its connection', async () => {
    const { peerManager } = createTestNode()
    const url = serve(peerManager)
    spyOn(peerManager, 'add').mockRejectedValueOnce(new Error('disk is full'))
    const logs = captureLogs()

    await waitFor(url, 'close')

    expect(logs.filter(({ sink, text }) => sink === 'exception' && text.includes('disk is full'))).toHaveLength(1)
  }, TIMEOUT_MS)
})
