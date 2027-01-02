import { afterEach, beforeEach, expect, it, vi } from 'bun:test'

import { Account, generatePrivateKey } from '../../crypto/Account'
import { wire } from '../../testing/rtcPeers'
import { createRoomNetwork } from '../../testing/rtcRoom'
import { settle, until } from '../../testing/settle'
import { describeIce } from './ice'
import { handshake, sealIce } from './signals'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** The first one is the one that offers. */
const createAccounts = () => [new Account(generatePrivateKey()), new Account(generatePrivateKey())].sort((a, b) => a.address < b.address ? -1 : 1) as [Account, Account]

/** Two pages that have just been introduced. */
const introduce = ({ isBlocked = false, signalMs = 0 } = {}) => {
  const { createPage, rtc, signals } = createRoomNetwork()
  rtc.isBlocked = isBlocked
  signals.delayMs = signalMs
  const [offering, answering] = createAccounts()
  const a = createPage('films', offering)
  const b = createPage('films', answering)
  for (const page of [a, b]) page.enter()
  let arrived = 0
  const hasNext = () => signals.sent.length > arrived
  /** Lets so many signals arrive, each as soon as it is sent and its time has passed. */
  const pass = async (count: number) => {
    for (let i = 0; i < count; i++) {
      await until(hasNext)
      arrived++
      if (signals.delayMs > 0) vi.advanceTimersByTime(signals.delayMs) // Even 0 would move the clock by 1
    }
    await settle()
  }
  const countPending = () => [a, b].map(({ negotiation }) => negotiation.pendingCount)
  const countDirect = () => [a, b].map(({ direct }) => direct.size)
  return { a, b, countDirect, countPending, pass, rtc, signals }
}

/** An offer, its answer and a hello from each side. */
const SIGNALS = 4

it('connects pages for which every step takes long, in one attempt', async () => {
  const { a, b, countDirect, pass, rtc } = introduce({ signalMs: 6_000 })
  Object.assign(rtc.delays, { channel: 12_000, message: 12_000, route: 12_000 })
  await pass(SIGNALS)
  for (let step = 0; step < 3; step++) {
    expect(countDirect()).toEqual([0, 0])
    vi.advanceTimersByTime(12_000)
  }
  expect(countDirect()).toEqual([1, 1])
  expect(rtc.openedCount).toBe(2)
  expect([...a.problems, ...b.problems]).toEqual([])
})

it.each([
  { delays: { route: Infinity }, missing: 'a route', progressMs: 0 },
  { delays: { channel: Infinity, route: 15_000 }, missing: 'a channel', progressMs: 15_000 },
  { delays: { channel: 15_000, message: Infinity, route: 15_000 }, missing: 'a proof of the account', progressMs: 30_000 },
])('gives up on both sides 20 seconds after the last progress if $missing never comes', async ({ delays, progressMs }) => {
  const { countDirect, countPending, pass, rtc } = introduce()
  Object.assign(rtc.delays, delays)
  await pass(SIGNALS)
  vi.advanceTimersByTime(progressMs + 19_999)
  expect(countPending()).toEqual([1, 1])
  vi.advanceTimersByTime(1)
  expect(countPending()).toEqual([0, 0])
  expect(countDirect()).toEqual([0, 0])
})

it.each([
  { giving: 0, side: 'offers' },
  { giving: 1, side: 'answers' },
])('tries again soon after the page that $side gave up, although the other one could not notice that by itself', async ({ giving }) => {
  const { a, b, countDirect, countPending, pass, rtc, signals } = introduce({ isBlocked: true, signalMs: 1_000 })
  await pass(SIGNALS)
  expect(countPending()).toEqual([1, 1])
  const [page, other] = giving === 0 ? [a, b] : [b, a]
  page.connections[0]?.close()
  await pass(1)
  expect(countPending()).toEqual([0, 0])

  rtc.isBlocked = false
  const goodbye = signals.sent.at(-1)
  vi.advanceTimersByTime(3_000)
  await until(() => signals.sent.length === SIGNALS + 2)
  // A server can bring up again what it passed on for the attempt before
  if (goodbye) other.negotiation.receive(other.brokerPeer, wire(goodbye))
  await pass(SIGNALS)
  expect(countDirect()).toEqual([1, 1])
  expect(rtc.openedCount).toBe(4)
  expect([...a.problems, ...b.problems]).toEqual([])
})

it('gives a stranger no more time for anything but the next step, and no more than three attempts', async () => {
  const { account, createPage, createStranger, rtc } = createRoomNetwork()
  const [offering, answering] = createAccounts()
  const page = createPage('films', answering)
  page.enter()
  const { received, send } = createStranger('films', offering)
  const describe = async () => describeIce(await rtc.open().describe(), false)
  const begin = async () => {
    const route = { broker: account.address, from: offering.address, id: crypto.randomUUID(), to: answering.address }
    const exchange = await handshake(offering, route)
    send(exchange.hello)
    return { exchange, route }
  }

  const { exchange, route } = await begin()
  await until(() => received.at(-1)?.kind === 'hello')
  const reply = received.at(-1)
  if (reply?.kind !== 'hello') throw new Error('Missing reply')
  const key = await exchange.finish(reply)
  const offer = async () => { send({ ...route, body: await sealIce(key, route, await describe()), kind: 'ice' }) }
  const trickle = async (seconds: number, signal: () => Promise<void> | void) => {
    for (let second = 0; second < seconds; second++) {
      await signal()
      await settle()
      vi.advanceTimersByTime(1_000)
    }
  }
  await trickle(15, () => send({ ...route, body: 'A'.repeat(56), kind: 'ice' }))
  await offer()
  await until(() => received.at(-1)?.kind === 'ice')
  await trickle(19, offer)
  expect(page.negotiation.pendingCount).toBe(1)
  await trickle(1, () => send(exchange.hello))
  expect(page.negotiation.pendingCount).toBe(0)

  for (const isAllowed of [true, true, false]) {
    await begin()
    await settle()
    expect(page.negotiation.pendingCount).toBe(isAllowed ? 1 : 0)
    vi.advanceTimersByTime(20_000)
    expect(page.negotiation.pendingCount).toBe(0)
  }
  expect(page.direct.size).toBe(0)
})
