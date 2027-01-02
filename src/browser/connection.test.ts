import { afterEach, expect, it, vi } from 'bun:test'

import { settle } from '../backend/testing/settle'
import { openPageConnection } from './connection'

const CERTIFICATE = new TextEncoder().encode('certificate')
const FINGERPRINT = new Bun.CryptoHasher('sha256').update(CERTIFICATE).digest('hex').toUpperCase().match(/../gu)?.join(':') ?? ''

/** Only what Chromium cannot show: other browsers, and events in an unlucky order. */
class FakeConnection extends EventTarget {
  static last: FakeConnection
  readonly channel = Object.assign(new EventTarget(), { bufferedAmount: 0, close: vi.fn(), readyState: 'connecting', send: vi.fn() })
  readonly close = vi.fn()
  connectionState = 'new'
  currentRemoteDescription = { sdp: 'v=0\r\na=fingerprint:sha-256 AA:BB\r\na=mid:0\r\n' }
  iceGatheringState = 'gathering'
  localDescription = { sdp: 'own description' }
  sctp: unknown = { transport: { getRemoteCertificates: () => [CERTIFICATE.buffer] } }
  readonly setLocalDescription = vi.fn(() => Promise.resolve())
  readonly setRemoteDescription = vi.fn(() => Promise.resolve())
  constructor(readonly config: unknown) {
    super()
    FakeConnection.last = this
  }
  createDataChannel() { return this.channel }
}

const open = () => {
  Object.assign(globalThis, { RTCPeerConnection: FakeConnection })
  const connection = openPageConnection([])
  const events: unknown[] = []
  connection.onOpen(fingerprint => events.push(['open', fingerprint]))
  connection.onMessage(message => events.push(['message', message]))
  connection.onClose(() => events.push(['close']))
  return { connection, events, pc: FakeConnection.last }
}

afterEach(() => {
  vi.useRealTimers()
  Reflect.deleteProperty(globalThis, 'RTCPeerConnection')
})

it('tells which certificate the other side proved, before anything that it sent', async () => {
  const { events, pc } = open()
  pc.channel.dispatchEvent(new Event('open'))
  pc.channel.dispatchEvent(new MessageEvent('message', { data: 'first' }))
  pc.channel.dispatchEvent(new MessageEvent('message', { data: 'second' }))
  expect(events).toEqual([])
  await settle()
  pc.channel.dispatchEvent(new MessageEvent('message', { data: 'third' }))
  expect(events).toEqual([['open', FINGERPRINT], ['message', 'first'], ['message', 'second'], ['message', 'third']])
})

it('uses the fingerprint that the browser has enforced, where it does not show the certificate', async () => {
  for (const sctp of [null, { transport: {} }, { transport: { getRemoteCertificates: () => [] } }]) {
    const { events, pc } = open()
    pc.sctp = sctp
    pc.channel.dispatchEvent(new Event('open'))
    await settle()
    expect(events).toEqual([['open', 'AA:BB']])
  }
})

it('waits for its own addresses, but no longer than 4 seconds', async () => {
  vi.useFakeTimers()
  const { connection, pc } = open()
  let description = ''
  const waiting = connection.describe('their offer').then(sdp => { description = sdp })
  await settle()
  expect(pc.setRemoteDescription.mock.calls).toEqual([[{ sdp: 'their offer', type: 'offer' }]] as never)
  vi.advanceTimersByTime(3_999)
  await settle()
  expect(description).toBe('')
  vi.advanceTimersByTime(1)
  await waiting
  expect(description).toBe('own description')

  const other = open()
  const described = other.connection.describe()
  await settle()
  other.pc.iceGatheringState = 'complete'
  other.pc.dispatchEvent(new Event('icegatheringstatechange'))
  expect(await described).toBe('own description')
  expect(other.pc.setRemoteDescription).not.toHaveBeenCalled()
})

it('ends when the connection breaks, and when the other side opens a channel of its own', () => {
  for (const end of [
    (pc: FakeConnection) => pc.channel.dispatchEvent(new Event('close')),
    (pc: FakeConnection) => pc.dispatchEvent(new Event('datachannel')),
    (pc: FakeConnection) => {
      pc.connectionState = 'disconnected'
      pc.dispatchEvent(new Event('connectionstatechange'))
    },
  ]) {
    const { events, pc } = open()
    pc.connectionState = 'connected'
    pc.dispatchEvent(new Event('connectionstatechange'))
    expect(events).toEqual([])
    end(pc)
    expect(events).toEqual([['close']])
  }
})
