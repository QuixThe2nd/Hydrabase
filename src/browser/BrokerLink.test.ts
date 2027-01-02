import { afterEach, beforeEach, expect, it, spyOn, vi } from 'bun:test'

import type { RtcPeer } from '../backend/networking/rtc/Negotiation'

import { Account, generatePrivateKey } from '../backend/crypto/Account'
import { BrokerLogin, READY } from '../backend/networking/rtc/login'
import { BrokerLink } from './BrokerLink'

const URL = 'wss://broker.test/path'
const broker = new Account(generatePrivateKey())
const user = new Account(generatePrivateKey())
const profile = { address: user.address, plugins: [], userAgent: 'Hydrabase/test', username: 'User' }

class FakeSocket extends EventTarget {
  static readonly OPEN = 1
  static opened: FakeSocket[] = []
  readonly close = vi.fn()
  readyState = 1
  readonly sent: string[] = []
  constructor(readonly url: string) {
    super()
    FakeSocket.opened.push(this)
  }
  drop() { this.dispatchEvent(new Event('close')) }
  receive(data: unknown) { this.dispatchEvent(new MessageEvent('message', { data })) }
  send(text: string) { this.sent.push(text) }
}

const originalWebSocket = globalThis.WebSocket
const links: BrokerLink[] = []
const latest = () => {
  const socket = FakeSocket.opened.at(-1)
  if (!socket) throw new Error('Nothing was opened')
  return socket
}

const startLogin = (socket: FakeSocket) => {
  const [address, nonce] = socket.url.split('/').slice(-2)
  return new BrokerLogin(broker, address as Account['address'], nonce ?? '')
}
/** Does what a broker does, up to where it lets the page in. */
const challenge = (socket: FakeSocket) => {
  const login = startLogin(socket)
  socket.receive(login.request())
  socket.receive(login.respond(socket.sent.shift() ?? ''))
  return login.respond(socket.sent.shift() ?? '')
}
const letIn = (socket = latest()) => {
  const identity = challenge(socket)
  socket.receive(READY)
  return identity
}

const open = (isWanted = true) => {
  const events: unknown[][] = []
  const peers: RtcPeer[] = []
  const link = new BrokerLink(URL, user, profile, {
    onLogin: peer => {
      events.push(['login', peer.address])
      peers.push(peer)
      return isWanted
    },
    onLogout: peer => events.push(['logout', peer === peers.at(-1)]),
    onOutage: () => events.push(['outage']),
    onSignal: (peer, text) => events.push(['signal', peer === peers.at(-1), text]),
  })
  links.push(link)
  return { events, link, peers }
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') })
  spyOn(Math, 'random').mockReturnValue(1)
  FakeSocket.opened = []
  Object.assign(globalThis, { WebSocket: FakeSocket })
})
afterEach(() => {
  for (const link of links.splice(0)) link.close()
  globalThis.WebSocket = originalWebSocket
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('logs in with a URL and messages only, and passes signals on both ways', () => {
  const { events, peers } = open()
  expect(latest().url).toMatch(new RegExp(`^${URL}/rtc/1/${user.address}/[0-9a-f-]{36}$`, 'u'))
  expect(letIn()).toEqual(expect.objectContaining(profile))
  expect(events).toEqual([['login', broker.address]])
  latest().receive('RTC1 {"kind":"joined"}')
  expect(events.slice(1)).toEqual([['signal', true, 'RTC1 {"kind":"joined"}']])

  peers[0]?.socket.send('RTC1 own signal')
  expect(latest().sent).toEqual(['RTC1 own signal'])
  latest().readyState = 2
  peers[0]?.socket.send('too late')
  expect(latest().sent).toHaveLength(1)
  peers[0]?.socket.close()
  expect(latest().close).toHaveBeenCalled()
})

it('answers what the broker asks a peer, without telling it anything', () => {
  const { events } = open()
  letIn()
  latest().receive(JSON.stringify({ nonce: 3, ping: { peers: ['other.test:4545'], time: 1 } }))
  latest().receive(JSON.stringify({ nonce: 4, request: { query: 'dune', type: 'tracks' } }))
  expect(latest().sent.map(text => JSON.parse(text) as unknown)).toEqual([{ nonce: 3, pong: { peers: [], time: Date.now() } }, { nonce: 4, response: [] }])
  for (const message of ['{', 'null', '{}', '{"nonce":5}', '{"nonce":"6","ping":{}}', '{"nonce":7,"message":{}}', new ArrayBuffer(4)]) latest().receive(message)
  expect(latest().sent).toHaveLength(2)
  expect(events).toHaveLength(1)
})

it('leaves a broker that does not log it in properly or in time', () => {
  const failures: ((socket: FakeSocket) => void)[] = [
    socket => socket.receive('{'),
    socket => socket.receive(new ArrayBuffer(4)),
    socket => socket.receive(READY),
    socket => {
      challenge(socket)
      socket.receive('{"ready":false}')
    },
    () => vi.advanceTimersByTime(10_000),
    socket => socket.drop(),
  ]
  for (const fail of failures) {
    const { events } = open()
    const socket = latest()
    fail(socket)
    expect(events).toEqual([['outage']])
    expect(socket.close).toHaveBeenCalledTimes(1)
  }
})

it('waits 10 seconds for each answer of a broker, so that it does not confirm a login just to leave', () => {
  const { events } = open()
  const socket = latest()
  const login = startLogin(socket)
  vi.advanceTimersByTime(9_000)
  socket.receive(login.request())
  vi.advanceTimersByTime(9_000)
  socket.receive(login.respond(socket.sent.shift() ?? ''))
  expect(login.respond(socket.sent.shift() ?? '')).toEqual(expect.objectContaining(profile))
  vi.advanceTimersByTime(9_000)
  socket.receive(READY)
  expect(events).toEqual([['login', broker.address]])
})

it('leaves a broker that falls silent during the login, and confirms nothing after that', () => {
  const unconfirmed = open()
  const socket = latest()
  const login = startLogin(socket)
  socket.receive(login.request())
  const accepted = login.respond(socket.sent.shift() ?? '')
  const confirmed = open()
  const other = latest()
  challenge(other)
  vi.advanceTimersByTime(10_000)
  for (const { events } of [unconfirmed, confirmed]) expect(events).toEqual([['outage']])
  for (const { close } of [socket, other]) expect(close).toHaveBeenCalledTimes(1)
  socket.receive(accepted)
  other.receive(READY)
  expect([socket.sent, other.sent]).toEqual([[], []])
  expect(confirmed.events).toEqual([['outage']])
})

it('tries again more and more slowly, and tells about an outage once', () => {
  const { events } = open()
  const delays: number[] = []
  for (let i = 0; i < 9; i++) {
    latest().drop()
    const [count, before] = [FakeSocket.opened.length, Date.now()]
    while (FakeSocket.opened.length === count) vi.advanceTimersByTime(1_000)
    delays.push((Date.now() - before) / 1_000)
  }
  expect(delays).toEqual([2, 4, 8, 16, 32, 60, 60, 60, 60])
  expect(events).toEqual([['outage']])

  // A broker that lets the page in and drops it again is no better
  letIn()
  latest().drop()
  expect(events.slice(1)).toEqual([['login', broker.address], ['logout', true]])
  vi.advanceTimersByTime(59_000)
  expect(FakeSocket.opened).toHaveLength(10)
  vi.advanceTimersByTime(1_000)
  expect(FakeSocket.opened).toHaveLength(11)
})

it('comes back at once after a connection that worked, and only then tells about another outage', () => {
  const { events } = open()
  latest().drop()
  vi.advanceTimersByTime(2_000)
  letIn()
  vi.advanceTimersByTime(30_000)
  latest().drop()
  vi.advanceTimersByTime(1_000)
  expect(FakeSocket.opened).toHaveLength(3)
  expect(events).toEqual([['outage'], ['login', broker.address], ['logout', true]])
  latest().drop()
  expect(events.slice(3)).toEqual([['outage']])
})

it('gives up on a connection that has gone silent, and ignores whatever still comes from it', () => {
  const { events } = open()
  letIn()
  const socket = latest()
  for (let i = 0; i < 3; i++) {
    vi.advanceTimersByTime(149_000)
    socket.receive('{"nonce":1,"ping":{}}')
  }
  expect(events).toHaveLength(1)
  vi.advanceTimersByTime(150_000)
  expect(events.slice(1)).toEqual([['logout', true]])
  expect(socket.close).toHaveBeenCalled()
  socket.receive('RTC1 late')
  socket.drop()
  expect(events).toHaveLength(2)
  vi.advanceTimersByTime(1_000)
  expect(FakeSocket.opened).toHaveLength(2)
})

it('does not stay with a broker that the page does not want', () => {
  const { events } = open(false)
  letIn()
  expect(latest().close).toHaveBeenCalled()
  latest().receive('RTC1 signal')
  expect(events).toEqual([['login', broker.address], ['outage']])
})

it('treats a URL that the browser refuses to open as an outage', () => {
  Object.assign(globalThis, { WebSocket: () => { throw new DOMException('An insecure WebSocket connection may not be initiated', 'SecurityError') } })
  const { events } = open()
  vi.advanceTimersByTime(10_000)
  expect(events).toEqual([['outage']])
})

it('stays closed once it is closed', () => {
  const connected = open()
  letIn()
  connected.link.close()
  connected.link.close()
  expect(latest().close).toHaveBeenCalledTimes(1)
  latest().drop()
  const waiting = open()
  latest().drop()
  waiting.link.close()
  const count = FakeSocket.opened.length
  vi.advanceTimersByTime(600_000)
  expect(FakeSocket.opened).toHaveLength(count)
  expect([connected.events, waiting.events]).toEqual([[['login', broker.address], ['logout', true]], [['outage']]])
})
