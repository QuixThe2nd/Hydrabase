import { afterEach, expect, it, vi } from 'bun:test'

import { Account, generatePrivateKey } from '../../crypto/Account'
import { wire } from '../../testing/rtcPeers'
import { createRoomNetwork as createNetwork } from '../../testing/rtcRoom'
import { settle, until } from '../../testing/settle'
import { handshake } from './signals'

afterEach(() => { vi.useRealTimers() })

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

it('tries again with a page that still waits for the attempt that failed here', async () => {
  vi.useFakeTimers()
  const { createPage, rtc } = createNetwork()
  rtc.isHidden = true
  const [a, b] = [createPage('films'), createPage('films')]
  for (const page of [a, b]) page.enter()
  await until(() => rtc.openedCount === 1)
  await settle()
  rtc.isHidden = false
  vi.advanceTimersByTime(3_000)
  await until(() => a.direct.size + b.direct.size === 2)
  vi.advanceTimersByTime(60_000)
  await settle()
  expect([a.direct.size, b.direct.size]).toEqual([1, 1])
  expect([...a.problems, ...b.problems]).toEqual([])
})

it('reports on both sides that pages which know no address of their own are unreachable', async () => {
  vi.useFakeTimers()
  const { createPage, rtc } = createNetwork()
  rtc.isHidden = true
  const [a, b] = [createPage('films'), createPage('films')]
  for (const page of [a, b]) page.enter()
  for (const openedCount of [1, 2, 3]) {
    await until(() => rtc.openedCount === openedCount)
    await settle()
    vi.advanceTimersByTime(3_000)
  }
  vi.advanceTimersByTime(60_000)
  await settle()
  expect(rtc.openedCount).toBe(3)
  expect([a.problems, b.problems]).toEqual([['unreachable'], ['unreachable']])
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
