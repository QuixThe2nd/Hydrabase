import { afterEach, expect, it } from 'bun:test'

import type { Signal } from './signals'

import { Account, generatePrivateKey } from '../../crypto/Account'
import { closeTestNodes, createTestNode } from '../../testing/peerManager'
import { remote, type SignallingPeer, wire } from '../../testing/rtcPeers'
import { Negotiation, type RtcPeer } from './Negotiation'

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

afterEach(closeTestNodes)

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
