import { afterEach, expect, it, vi } from 'bun:test'

import { Account, generatePrivateKey } from '../../crypto/Account'
import { closeTestNodes, createApiClient, createRemotePeer, createTestNode } from '../../testing/peerManager'
import { handshake, type Signal } from './signals'

const wire = (signal: Signal) => `RTC1 ${JSON.stringify(signal)}`
const remote = (name: string, role: 'broker' | 'client') => {
  const peer = createRemotePeer(name)
  const signals: Signal[] = []
  const { send } = peer.socket
  Object.assign(peer.socket, { rtcRole: role, send(text: string) {
    if (text.startsWith('RTC1 ')) signals.push(JSON.parse(text.slice(5)))
    else send(text)
  } })
  return { ...peer, signals }
}

afterEach(async () => {
  vi.useRealTimers()
  await closeTestNodes()
})

it.each(['client', 'broker', 'direct'] as const)('never dials hostnames from an RTC %s via legacy discovery', async role => {
  const node = createTestNode()
  const peer = createRemotePeer('Alice')
  Object.assign(peer.socket, { accountOnly: role !== 'broker', rtcRole: role })
  await node.connect(peer)
  const dial = vi.spyOn(node.peerManager, 'add').mockResolvedValue(false)
  peer.send({ announce: { hostname: '127.0.0.1:4111' } })
  peer.send({ ping: { peers: ['127.0.0.1:4222'], time: Date.now() } })
  expect(peer.take().some(frame => frame.pong)).toBe(true)
  expect(dial).not.toHaveBeenCalled()
  expect(node.peerManager.getAnnouncedHostnames(peer.socket.identity.address)).toEqual([])
})

it('only introduces mutually interested authenticated connections and refuses forged routes and oversized frames', async () => {
  const c = createTestNode({ rtc: { broker: true } })
  const a = remote('Alice', 'client')
  const b = remote('Bob', 'client')
  const legacy = createRemotePeer('Old')
  const api = createApiClient()
  for (const peer of [a, b, legacy, api]) await c.connect(peer)
  const watch = wire({ kind: 'watch', peers: [b.socket.identity.address] })
  for (const peer of [a, legacy, api]) peer.sendText(watch)
  expect(a.signals).toEqual([])
  b.sendText(wire({ kind: 'watch', peers: [a.socket.identity.address, legacy.socket.identity.address] }))
  expect(a.signals).toEqual([{ address: b.socket.identity.address, kind: 'available' }])
  const route = { broker: c.address, from: a.socket.identity.address, id: crypto.randomUUID(), to: b.socket.identity.address }
  const ice = { ...route, body: 'A'.repeat(100), kind: 'ice' as const }
  const before = b.signals.slice()
  legacy.sendText(wire(ice))
  api.sendText(wire(ice))
  a.sendText(wire({ ...ice, from: legacy.socket.identity.address }))
  a.sendText(wire({ ...ice, body: 'A'.repeat(10000) }))
  a.sendText(wire({ ...ice, broker: a.socket.identity.address }))
  expect(b.signals).toEqual(before)
})

it('drops stale and replayed sessions, releases silent attempts and cancels pending work on disconnect and shutdown', async () => {
  vi.useFakeTimers()
  const author = new Account(generatePrivateKey())
  const b = createTestNode({ rtc: { peers: [author.address] } })
  const broker = remote('Broker', 'broker')
  await b.connect(broker)
  const start = async () => {
    const route = { broker: broker.socket.identity.address, from: author.address, id: crypto.randomUUID(), to: b.address }
    return wire((await handshake(author, route)).hello)
  }
  const stale = await start()
  vi.advanceTimersByTime(31000)
  broker.sendText(stale)
  expect(b.peerManager.rtc.pendingCount).toBe(0)
  const fresh = await start()
  broker.sendText(fresh)
  expect(b.peerManager.rtc.pendingCount).toBe(1)
  vi.advanceTimersByTime(20001)
  expect(b.peerManager.rtc.pendingCount).toBe(0)
  broker.sendText(fresh)
  expect(b.peerManager.rtc.pendingCount).toBe(0)
  broker.sendText(await start())
  expect(b.peerManager.rtc.pendingCount).toBe(1)
  broker.socket.close()
  expect(b.peerManager.rtc.pendingCount).toBe(0)
  const replacement = remote('Broker', 'broker')
  await b.connect(replacement)
  broker.sendText(await start())
  expect(b.peerManager.rtc.pendingCount).toBe(0)
  replacement.sendText(await start())
  expect(b.peerManager.rtc.pendingCount).toBe(1)
  b.peerManager.rtc.shutdown()
  expect(b.peerManager.rtc.pendingCount).toBe(0)
})
