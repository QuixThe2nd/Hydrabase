import { afterEach, expect, it, vi } from 'bun:test'

import type { RtcSocket } from './RtcSocket'

import { Account, generatePrivateKey } from '../../crypto/Account'
import { createFakeRtc } from '../../testing/fakeRtc'
import { closeTestNodes, createTestNode } from '../../testing/peerManager'
import { remote, type SignallingPeer, wire } from '../../testing/rtcPeers'
import { settle, until } from '../../testing/settle'
import { Negotiation, type RtcPeer } from './Negotiation'
import { handshake, type Signal } from './signals'

type Address = Account['address']

const addressOf = (peer: SignallingPeer) => peer.socket.identity.address as Address
const join = (room: string) => wire({ kind: 'join', room })
const introducedTo = ({ signals }: SignallingPeer) => signals.flatMap(signal => signal.kind === 'available' ? [signal.address] : [])

const createBroker = async (names: string[]) => {
  const node = createTestNode({ rtc: { broker: true } })
  const members = names.map(name => remote(name, 'client'))
  for (const member of members) await node.connect(member)
  return { members, node }
}

afterEach(async () => {
  vi.useRealTimers()
  await closeTestNodes()
})

it('introduces everybody in a room to each other and nobody to another room', async () => {
  const { members: [a, b, c, other, silent] } = await createBroker(['Alice', 'Bob', 'Carol', 'Other', 'Silent'])
  if (!a || !b || !c || !other || !silent) throw new Error('Missing member')
  for (const member of [a, b, c]) member.sendText(join('films'))
  other.sendText(join('books'))
  expect(a.signals).toEqual([{ kind: 'joined', room: 'films' }, { address: addressOf(b), kind: 'available' }, { address: addressOf(c), kind: 'available' }])
  expect(introducedTo(b)).toEqual([addressOf(a), addressOf(c)])
  expect(introducedTo(c).sort()).toEqual([addressOf(a), addressOf(b)].sort())
  expect(other.signals).toEqual([{ kind: 'joined', room: 'books' }])
  expect(silent.signals).toEqual([])
})

it('forwards negotiation only between members that it has introduced', async () => {
  const { members: [a, b, other], node } = await createBroker(['Alice', 'Bob', 'Other'])
  if (!a || !b || !other) throw new Error('Missing member')
  const ice = (from: SignallingPeer, to: SignallingPeer): Signal => ({ body: 'A'.repeat(100), broker: node.address, from: addressOf(from), id: crypto.randomUUID(), kind: 'ice', to: addressOf(to) })
  a.sendText(wire(ice(a, b)))
  a.sendText(join('films'))
  b.sendText(join('films'))
  other.sendText(join('books'))
  const before = { b: b.signals.slice(), other: other.signals.slice() }
  a.sendText(wire(ice(a, other)))
  other.sendText(wire(ice(other, b)))
  other.sendText(wire(ice(a, b)))
  expect(other.signals).toEqual(before.other)
  expect(b.signals).toEqual(before.b)
  const valid = ice(a, b)
  a.sendText(wire(valid))
  expect(b.signals).toEqual([...before.b, valid])
})

it('tells a member about few others, however many there are, and finds a new one when one leaves', async () => {
  const { members } = await createBroker(Array.from({ length: 30 }, (_, index) => `Member${index}`))
  for (const member of members) member.sendText(join('films'))
  for (const member of members) {
    const known = introducedTo(member)
    expect(new Set(known).size).toBe(known.length)
    expect(known.length).toBeGreaterThanOrEqual(4)
    expect(known.length).toBeLessThanOrEqual(8)
  }
  const last = members.at(-1)
  if (!last) throw new Error('Missing member')
  const lost = members.find(member => addressOf(member) === introducedTo(last)[0])
  if (!lost) throw new Error('Missing neighbour')
  lost.socket.close()
  expect(last.signals.filter(({ kind }) => kind === 'left')).toEqual([{ address: addressOf(lost), kind: 'left' }])
  expect(introducedTo(last)).toHaveLength(5)
  expect(introducedTo(last).slice(1)).not.toContain(addressOf(lost))
})

it('stays in the first room, and ignores invalid rooms and answers that only a broker gives', async () => {
  const { members: [a, b] } = await createBroker(['Alice', 'Bob'])
  if (!a || !b) throw new Error('Missing member')
  a.sendText(join('films'))
  for (const room of ['', 'x'.repeat(65), 'line\nbreak', 'films']) b.sendText(join(room))
  a.sendText(join('books'))
  for (const signal of [{ kind: 'joined', room: 'films' }, { kind: 'full', room: 'films' }, { address: addressOf(b), kind: 'left' }, { address: addressOf(b), kind: 'available' }] as const) a.sendText(wire(signal))
  expect(b.signals).toEqual([{ kind: 'joined', room: 'films' }, { address: addressOf(a), kind: 'available' }])
  expect(a.signals).toEqual([{ kind: 'joined', room: 'films' }, { address: addressOf(b), kind: 'available' }])
})

it('refuses the 257th member of a room', () => {
  const profile = { plugins: [], userAgent: 'Hydrabase/test', username: 'Broker' }
  const account = new Account(generatePrivateKey())
  const peers = new Map<Address, RtcPeer>()
  const broker = new Negotiation(account, { ...profile, address: account.address }, { broker: true }, peers, () => Promise.reject(new Error('Not an endpoint')), () => undefined)
  const answers = Array.from({ length: 257 }, (_, index) => {
    const address = `0x${index.toString(16).padStart(40, '0')}` as const
    const signals: Signal[] = []
    const peer: RtcPeer = { address, socket: { close: () => undefined, rtcRole: 'client', send: text => { signals.push(JSON.parse(text.slice(5))) } } }
    peers.set(address, peer)
    broker.receive(peer, join('films'))
    return signals[0]
  })
  expect(answers.slice(0, 256).every(answer => answer?.kind === 'joined')).toBe(true)
  expect(answers[256]).toEqual({ kind: 'full', room: 'films' })
})

it('does not answer a room request unless it is a broker, and keeps rooms apart from explicit peers', async () => {
  const plain = createTestNode()
  const visitor = remote('Visitor', 'client')
  await plain.connect(visitor)
  visitor.sendText(join('films'))
  expect(visitor.signals).toEqual([])

  const { members: [a, b, explicit] } = await createBroker(['Alice', 'Bob', 'Explicit'])
  if (!a || !b || !explicit) throw new Error('Missing member')
  explicit.sendText(wire({ kind: 'watch', peers: [addressOf(a)] }))
  a.sendText(join('films'))
  b.sendText(join('films'))
  expect(explicit.signals).toEqual([])
  expect(introducedTo(a)).toEqual([addressOf(b)])
})

/** A broker and the pages that are connected to it, with the real handshake between them. */
const createNetwork = ({ knowsRooms = true } = {}) => {
  const rtc = createFakeRtc()
  const account = new Account(generatePrivateKey())
  const clients = new Map<Address, RtcPeer>()
  const profile = (address: Address) => ({ address, plugins: [], userAgent: 'Hydrabase/test', username: 'Visitor' })
  const broker = new Negotiation(account, profile(account.address), { broker: knowsRooms }, clients, rtc.open, () => undefined)

  const createPage = (room: string) => {
    const own = new Account(generatePrivateKey())
    const peers = new Map<Address, RtcPeer>()
    const direct = new Map<Address, RtcSocket>()
    const problems: string[] = []
    const negotiation: Negotiation = new Negotiation(own, profile(own.address), { room: { name: room, onProblem: problem => { problems.push(problem) } } }, peers, rtc.open, socket => {
      const peer = { address: socket.identity.address as Address, socket }
      peers.set(peer.address, peer)
      direct.set(peer.address, socket)
      socket.onClose(() => {
        peers.delete(peer.address)
        direct.delete(peer.address)
        negotiation.disconnected(peer)
      })
    })
    const sendToBroker = (text: string) => {
      const client = clients.get(own.address)
      if (client) broker.receive(client, text)
    }
    const brokerPeer: RtcPeer = { address: account.address, socket: { close: () => undefined, rtcRole: 'broker', send: sendToBroker } }
    const client: RtcPeer = { address: own.address, socket: { close: () => undefined, rtcRole: 'client', send: text => { negotiation.receive(brokerPeer, text) } } }
    const enter = () => {
      peers.set(account.address, brokerPeer)
      clients.set(own.address, client)
      negotiation.connected(brokerPeer)
    }
    const leaveBroker = () => {
      clients.delete(own.address)
      peers.delete(account.address)
      broker.disconnected(client)
      negotiation.disconnected(brokerPeer)
    }
    return { account: own, brokerPeer, direct, enter, leaveBroker, negotiation, problems }
  }
  return { account, createPage, rtc }
}

it('connects the pages of a room directly, and keeps them connected without the broker', async () => {
  const { createPage } = createNetwork()
  const [a, b, c, other] = [createPage('films'), createPage('films'), createPage('films'), createPage('books')]
  for (const page of [a, b, c, other]) page.enter()
  await until(() => [a, b, c].every(({ direct }) => direct.size === 2))
  expect([...a.direct.keys()].sort()).toEqual([b.account.address, c.account.address].sort())
  expect([...b.direct.keys()].sort()).toEqual([a.account.address, c.account.address].sort())
  expect(other.direct.size).toBe(0)
  for (const page of [a, b, c]) page.leaveBroker()
  await settle()
  expect(a.direct.size).toBe(2)
  const received: string[] = []
  b.direct.get(a.account.address)?.onMessage(text => { received.push(text) })
  a.direct.get(b.account.address)?.send('hello')
  await until(() => received.length > 0)
  expect(received).toEqual(['hello'])
  expect([a, b, c, other].flatMap(({ problems }) => problems)).toEqual([])
})

it('reports a broker that does not know rooms once, and one whose room is full', () => {
  vi.useFakeTimers()
  const { createPage } = createNetwork({ knowsRooms: false })
  const page = createPage('films')
  page.enter()
  vi.advanceTimersByTime(4_000)
  expect(page.problems).toEqual([])
  vi.advanceTimersByTime(60_000)
  expect(page.problems).toEqual(['unsupported'])
  page.negotiation.receive(page.brokerPeer, wire({ kind: 'full', room: 'films' }))
  expect(page.problems).toEqual(['unsupported', 'full'])
})

it('ignores strangers that the broker did not introduce', async () => {
  const { account, createPage } = createNetwork()
  const page = createPage('films')
  page.enter()
  const stranger = new Account(generatePrivateKey())
  const { hello } = await handshake(stranger, { broker: account.address, from: stranger.address, id: crypto.randomUUID(), to: page.account.address })
  page.negotiation.receive(page.brokerPeer, wire(hello))
  expect(page.negotiation.pendingCount).toBe(0)
  page.negotiation.receive(page.brokerPeer, wire({ address: stranger.address, kind: 'available' }))
  page.negotiation.receive(page.brokerPeer, wire({ address: stranger.address, kind: 'left' }))
  page.negotiation.receive(page.brokerPeer, wire({ ...hello }))
  await settle()
  expect(page.negotiation.pendingCount).toBe(0)
})

it('never opens more than 8 connections, whatever the broker says', async () => {
  const { createPage } = createNetwork()
  const pages = Array.from({ length: 14 }, () => createPage('films'))
  const [first, ...others] = pages.sort((a, b) => a.account.address < b.account.address ? -1 : 1)
  if (!first) throw new Error('Missing page')
  for (const page of pages) page.enter()
  for (const { account } of others) first.negotiation.receive(first.brokerPeer, wire({ address: account.address, kind: 'available' }))
  expect(first.negotiation.pendingCount).toBeLessThanOrEqual(8)
  await until(() => first.direct.size > 0)
  await settle()
  expect(first.direct.size + first.negotiation.pendingCount).toBeLessThanOrEqual(8)
})

it('tries an unreachable page three times and then reports it', async () => {
  vi.useFakeTimers()
  const { createPage, rtc } = createNetwork()
  rtc.isBlocked = true
  const [a, b] = [createPage('films'), createPage('films')]
  for (const page of [a, b]) page.enter()
  for (const openedCount of [2, 4, 6]) {
    await until(() => rtc.openedCount === openedCount)
    expect([...a.problems, ...b.problems]).toEqual([])
    vi.advanceTimersByTime(20_000)
    vi.advanceTimersByTime(3_000)
  }
  vi.advanceTimersByTime(60_000)
  await settle()
  expect(rtc.openedCount).toBe(6)
  expect([a.problems, b.problems]).toEqual([['unreachable'], ['unreachable']])
  expect([a, b].map(({ negotiation }) => negotiation.pendingCount)).toEqual([0, 0])
})

it('connects again when a connection drops while both pages are still in the room', async () => {
  vi.useFakeTimers()
  const { createPage } = createNetwork()
  const [a, b] = [createPage('films'), createPage('films')]
  for (const page of [a, b]) page.enter()
  await until(() => a.direct.size + b.direct.size === 2)
  const first = a.direct.get(b.account.address)
  expect(first).toBeDefined()
  first?.close()
  expect(a.direct.size + b.direct.size).toBe(0)
  vi.advanceTimersByTime(10_000)
  await until(() => a.direct.size + b.direct.size === 2)
  expect(a.direct.get(b.account.address)).toBeDefined()
  expect(a.direct.get(b.account.address)).not.toBe(first)
  expect([...a.problems, ...b.problems]).toEqual([])
})

it('does not dial a page that has left, and refuses one whose certificate was swapped', async () => {
  vi.useFakeTimers()
  const { createPage, rtc } = createNetwork()
  const [a, b] = [createPage('films'), createPage('films')]
  for (const page of [a, b]) page.enter()
  await until(() => a.direct.size + b.direct.size === 2)
  b.leaveBroker()
  b.negotiation.shutdown()
  vi.advanceTimersByTime(60_000)
  await settle()
  expect(a.direct.size).toBe(0)
  expect(rtc.openedCount).toBe(2)
  expect(a.problems).toEqual([])

  rtc.describeCertificate = () => 'AA'
  const c = createPage('films')
  c.enter()
  await until(() => rtc.openedCount === 4)
  await settle()
  expect(c.direct.size + a.direct.size).toBe(0)
})
