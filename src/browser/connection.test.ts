import { afterEach, expect, it, vi } from 'bun:test'
import { getEventListeners } from 'node:events'

import type { RtcConnection } from '../backend/networking/rtc/connection'

import { settle } from '../backend/testing/settle'
import { openPageConnection } from './connection'

const CERTIFICATE = new TextEncoder().encode('certificate')
const FINGERPRINT = new Bun.CryptoHasher('sha256').update(CERTIFICATE).digest('hex').toUpperCase().match(/../gu)?.join(':') ?? ''

const STUN = { urls: 'stun:stun.test' }
const TURN = { credential: 'secret', urls: ['turn:turn.test', 'turns:turn.test?transport=tcp'], username: 'user' }
const HIDDEN = '0c1a5f4e.local 40000 typ host'
const PUBLIC = '8.8.8.8 41000 typ srflx raddr 0.0.0.0 rport 0'
const PUBLIC_IPV6 = '2600::1 42000 typ srflx raddr :: rport 0'
const RELAYED = '9.9.9.9 43000 typ relay raddr 8.8.8.8 rport 41000'

/** Only what Chromium cannot show: other browsers, and events in an unlucky order. */
class FakeConnection extends EventTarget {
  static last: FakeConnection
  readonly channel = Object.assign(new EventTarget(), { bufferedAmount: 0, close: vi.fn(), readyState: 'connecting', send: vi.fn() })
  readonly close = vi.fn()
  connectionState = 'new'
  currentRemoteDescription = { sdp: 'v=0\r\na=fingerprint:sha-256 AA:BB\r\na=mid:0\r\n' }
  iceConnectionState = 'new'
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
  /** Adds an address to the own description, and says so as browsers do. */
  find(address: string) {
    this.localDescription = { sdp: `${this.localDescription.sdp}\r\na=candidate:1 1 udp 1677729535 ${address}` }
    this.dispatchEvent(new Event('icecandidate'))
  }
  finishGathering() {
    this.iceGatheringState = 'complete'
    this.dispatchEvent(new Event('icegatheringstatechange'))
  }
}

const open = (iceServers: RTCIceServer[] = []) => {
  Object.assign(globalThis, { RTCPeerConnection: FakeConnection })
  const connection = openPageConnection(iceServers)
  const events: unknown[] = []
  connection.onOpen(fingerprint => events.push(['open', fingerprint]))
  connection.onMessage(message => events.push(['message', message]))
  connection.onClose(() => events.push(['close']))
  return { connection, events, pc: FakeConnection.last }
}

interface Gathering {
  /** Lets time pass, and returns the description, or nothing as long as the wait goes on. */
  after: (ms: number) => Promise<string>
  connection: RtcConnection
  /** Counts timers that were started and not cleared. `vi.getTimerCount` also counts timers that do not belong to the page. */
  countTimers: () => number
  pc: FakeConnection
}

/** Stops the clock and begins to describe the page. `prepare` runs before that. */
const gather = async (iceServers: readonly RTCIceServer[], prepare?: (page: Pick<Gathering, 'connection' | 'pc'>) => void): Promise<Gathering> => {
  vi.useFakeTimers()
  const started = vi.spyOn(globalThis, 'setTimeout')
  const cleared = vi.spyOn(globalThis, 'clearTimeout')
  const { connection, pc } = open([...iceServers])
  prepare?.({ connection, pc })
  let description = ''
  connection.describe().then(sdp => { description = sdp }, () => undefined)
  await settle()
  const after = async (ms: number) => {
    vi.advanceTimersByTime(ms)
    await settle()
    return description
  }
  const countTimers = () => {
    const over = new Set<unknown>(cleared.mock.calls.map(([timer]) => timer))
    return started.mock.results.filter(({ value }) => !over.has(value)).length
  }
  return { after, connection, countTimers, pc }
}

afterEach(() => {
  vi.restoreAllMocks()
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

it('gives others a moment to follow once it has a public address', async () => {
  const { after, pc } = await gather([STUN])
  pc.find(HIDDEN)
  expect(await after(1_000)).toBe('')
  pc.find(PUBLIC)
  expect(await after(100)).toBe('')
  pc.find(PUBLIC_IPV6)
  expect(await after(49)).toBe('')
  const description = await after(1)
  expect(description).toContain(PUBLIC)
  expect(description).toContain(PUBLIC_IPV6)
})

it('does not settle for an address that it never shares, such as one for IPv6', async () => {
  const { after, pc } = await gather([STUN])
  pc.find(PUBLIC_IPV6)
  expect(await after(1_000)).toBe('')
  pc.find(PUBLIC)
  expect(await after(149)).toBe('')
  expect(await after(1)).toContain(PUBLIC)
})

it('counts the addresses that it found before it began to wait', async () => {
  const { after } = await gather([STUN], ({ pc }) => { pc.find(PUBLIC) })
  expect(await after(149)).toBe('')
  expect(await after(1)).toContain(PUBLIC)
})

it.each<{ found: string[]; iceServers: RTCIceServer[]; last: string }>([
  { found: [PUBLIC], iceServers: [STUN, TURN], last: RELAYED },
  { found: [RELAYED], iceServers: [STUN, TURN], last: PUBLIC },
  { found: [PUBLIC], iceServers: [{ ...TURN, urls: 'TURN:turn.test' }], last: RELAYED },
  { found: [], iceServers: [TURN], last: RELAYED },
  { found: [PUBLIC], iceServers: [{ ...TURN, urls: [STUN.urls, ...TURN.urls] }], last: RELAYED },
])('waits for an address of each kind that its servers give out: $iceServers', async ({ found, iceServers, last }) => {
  const { after, pc } = await gather(iceServers)
  for (const address of found) pc.find(address)
  expect(await after(2_000)).toBe('')
  pc.find(last)
  expect(await after(149)).toBe('')
  const description = await after(1)
  for (const address of [...found, last]) expect(description).toContain(address)
})

it.each([
  { found: HIDDEN, iceServers: [], missing: 'any server' },
  { found: PUBLIC.replace('srflx', 'host'), iceServers: [], missing: 'any server, on a device without a router' },
  { found: HIDDEN, iceServers: [STUN], missing: 'an answer of STUN' },
  { found: PUBLIC, iceServers: [STUN, TURN], missing: 'an answer of TURN' },
])('describes what it has after 4 seconds without $missing', async ({ found, iceServers }) => {
  const { after, pc } = await gather(iceServers)
  pc.find(found)
  expect(await after(3_999)).toBe('')
  expect(await after(1)).toContain(found)
})

it('waits no longer than 4 seconds, even if its public address has only just come', async () => {
  const { after, pc } = await gather([STUN])
  await after(3_950)
  pc.find(PUBLIC)
  expect(await after(49)).toBe('')
  expect(await after(1)).toContain(PUBLIC)
})

it.each([{ iceServers: [] }, { iceServers: [STUN] }, { iceServers: [STUN, TURN] }])('stops waiting at once when the browser has found all there is: $iceServers', async ({ iceServers }) => {
  const { after, pc } = await gather(iceServers)
  pc.find(PUBLIC)
  expect(await after(0)).toBe('')
  pc.finishGathering()
  expect(await after(0)).toContain(PUBLIC)
})

it.each([
  { end: ({ pc }: Gathering) => { pc.finishGathering() }, reason: 'all addresses are known' },
  { end: () => { vi.advanceTimersByTime(50) }, reason: 'enough addresses are known' },
  { end: ({ connection }: Gathering) => { connection.close() }, reason: 'the connection is closed' },
])('leaves nothing running once $reason', async ({ end }) => {
  const page = await gather([STUN])
  const { after, countTimers, pc } = page
  const countListeners = () => ['icecandidate', 'icegatheringstatechange'].map(type => getEventListeners(pc, type).length)
  pc.find(PUBLIC)
  expect(await after(100)).toBe('')
  expect(countTimers()).toBeGreaterThan(0)
  expect(countListeners()).not.toEqual([0, 0])
  end(page)
  expect(await after(0)).toContain(PUBLIC)
  expect(countTimers()).toBe(0)
  expect(countListeners()).toEqual([0, 0])
})

it('starts nothing anymore once 4 seconds have passed', async () => {
  const { after, countTimers, pc } = await gather([STUN])
  expect(await after(4_000)).toBe('own description')
  pc.find(PUBLIC)
  expect(countTimers()).toBe(0)
})

it('does not begin to wait if it was closed before', async () => {
  const { after, countTimers } = await gather([STUN], ({ connection, pc }) => {
    pc.setLocalDescription.mockImplementation(() => {
      connection.close()
      return Promise.resolve()
    })
  })
  expect(await after(0)).toBe('own description')
  expect(countTimers()).toBe(0)
})

it('tells that there is a route before the channel opens, whichever state the browser shows for it', () => {
  for (const state of ['connected', 'completed']) {
    const { connection, pc } = open()
    const onRoute = vi.fn()
    connection.onRoute(onRoute)
    pc.iceConnectionState = 'checking'
    pc.dispatchEvent(new Event('iceconnectionstatechange'))
    expect(onRoute).not.toHaveBeenCalled()
    pc.iceConnectionState = state
    pc.dispatchEvent(new Event('iceconnectionstatechange'))
    expect(onRoute).toHaveBeenCalled()
  }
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
