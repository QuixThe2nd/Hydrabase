import { afterEach, beforeAll, beforeEach, expect, it, spyOn, vi } from 'bun:test'

import type { History, PublicContext, PublicMethod } from './Meeting'

import { type RtcPeer, STEP_TIMEOUT_MS } from '../backend/networking/rtc/Negotiation'
import { settle, until } from '../backend/testing/settle'
import { Meeting } from './Meeting'
import { type SealedRoom, sealRoom } from './sealedRoom'

type Address = RtcPeer['address']
const address = (id: number): Address => `0x${id.toString(16).padStart(40, '0')}`
const SERVER = 'wss://server.test/'
const MAX_LINKS = 8

let room: SealedRoom
beforeAll(async () => { room = await sealRoom('films') })
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-01-01T00:00:00Z') })
  spyOn(Math, 'random').mockReturnValue(0.5)
})
const meetings: Meeting[] = []
afterEach(() => {
  for (const meeting of meetings.splice(0)) meeting.end()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Notes what it is told to do. */
const createMethod = () => {
  const calls: unknown[][] = []
  const contexts: PublicContext[] = []
  const sent: { text: string | undefined; to?: Address }[] = []
  const method: PublicMethod = {
    name: 'test',
    open: context => {
      contexts.push(context)
      return {
        announce: text => { sent.push({ text }) },
        intervalMs: 60_000,
        meet: to => { calls.push(['meet', to]) },
        open: () => { calls.push(['open']) },
        part: to => { calls.push(['part', to]) },
        receive: message => { calls.push(['receive', message]) },
        send: (to, text) => { sent.push({ text, to }) },
      }
    },
  }
  return { calls, contexts, method, sent }
}

/** A page at a server that is not there. The tests decide what arrives. */
const open = (own = address(1), history: History = new Map()) => {
  const { calls, contexts, method, sent } = createMethod()
  const signals: Record<string, unknown>[] = []
  const pages = new Set<Address>()
  const peers: RtcPeer[] = []
  const fail = vi.fn()
  const meeting = new Meeting({ fail, ready: () => { calls.push(['ready']) }, send: () => undefined }, {
    events: {
      onLogin: peer => {
        peers.push(peer)
        return true
      },
      onLogout: () => { calls.push(['logout']) },
      onOutage: () => undefined,
      onSignal: (_, text) => { signals.push(JSON.parse(text.replace('RTC1 ', '')) as Record<string, unknown>) },
    },
    history, method, own, pages, room, url: SERVER,
  })
  meetings.push(meeting)
  const [context] = contexts
  if (!context) throw new Error('The server was not opened')
  context.line.ready()
  const [broker] = peers
  if (!broker) throw new Error('Nobody introduced the server')

  return {
    broker, calls, fail,
    /** Lets a message of another page in this room arrive. */
    hear: async (message: Record<string, unknown>, reply?: (text: string) => void) => context.receive(await room.seal(broker.address, { at: Date.now(), ...message }), reply),
    meeting, pages,
    read: (index: number) => room.open(broker.address, sent[index]?.text ?? ''),
    receive: context.receive, sent, signals,
    toOthers: () => sent.filter(({ to }) => to !== undefined),
  }
}
const kinds = (signals: Record<string, unknown>[]) => signals.map(({ kind }) => kind)

it('introduces a page that looks for others once that one listens, and passes its signals on both ways', async () => {
  const { broker, calls, hear, read, sent, signals } = open()
  await until(() => sent.length === 1)
  expect(await read(0)).toEqual({ at: Date.now(), from: address(1) })

  const replies: string[] = []
  await hear({ from: address(2) }, text => replies.push(text))
  await until(() => replies.length === 1)
  expect(calls).toContainEqual(['meet', address(2)])
  expect(await room.open(broker.address, replies[0] ?? '')).toEqual({ at: Date.now(), from: address(1), to: address(2) })
  expect(signals).toEqual([])

  await hear({ from: address(2), to: address(1) })
  await until(() => signals.length === 1)
  expect(signals).toEqual([{ address: address(2), kind: 'available' }])
  const hello = { from: address(2), key: 'x', kind: 'hello', to: address(1) }
  await hear({ from: address(2), signal: hello, to: address(1) })
  await until(() => signals.length === 2)
  expect(signals[1]).toEqual(hello)
})

it('answers a page that answers, so that both know that the other one listens', async () => {
  const { hear, read, sent, signals } = open()
  await until(() => sent.length === 1)
  await hear({ from: address(2), to: address(1) })
  await until(() => sent.length === 2)
  expect(signals).toEqual([{ address: address(2), kind: 'available' }])
  expect(sent[1]?.to).toBe(address(2))
  expect(await read(1)).toEqual({ at: Date.now(), from: address(1), to: address(2) })
})

it('behaves like a broker towards the negotiation, but never passes on who is in which room', async () => {
  const { broker, hear, read, sent, signals } = open()
  broker.socket.send('RTC1 {"kind":"join","room":"films"}')
  expect(signals).toEqual([{ kind: 'joined', room: 'films' }])
  const ice = { body: 'A'.repeat(40), broker: broker.address, from: address(1), id: crypto.randomUUID(), kind: 'ice', to: address(2) }
  broker.socket.send(`RTC1 ${JSON.stringify(ice)}`)
  await settle()
  expect(sent).toHaveLength(1) // Nobody has met page 2

  await hear({ from: address(2), to: address(1) })
  await until(() => sent.length === 2)
  broker.socket.send(`RTC1 ${JSON.stringify(ice)}`)
  await until(() => sent.length === 3)
  expect(await read(2)).toEqual({ at: Date.now(), from: address(1), signal: ice, to: address(2) })
})

it('takes nothing from a page in the room but its own hello and ice', async () => {
  const { hear, signals } = open()
  await hear({ from: address(2), to: address(1) })
  await until(() => signals.length === 1)
  const forged = [
    { kind: 'available' }, { address: address(3), from: address(2), kind: 'left', to: address(1) }, { from: address(2), kind: 'full', room: 'films', to: address(1) },
    { from: address(3), kind: 'hello', to: address(1) }, { from: address(2), kind: 'hello', to: address(3) },
  ]
  for (const signal of forged) await hear({ from: address(2), signal, to: address(1) })
  await hear({ from: address(2), to: address(3) })
  await hear({ from: address(1), to: address(1) })
  await hear({ from: 'nobody', to: address(1) })
  await settle()
  expect(signals).toHaveLength(1)
})

it('ignores what is old, or was sealed for another server or in another room', async () => {
  const { broker, hear, receive, sent } = open()
  await until(() => sent.length === 1)
  const other = await sealRoom('books')
  const message = { at: Date.now(), from: address(2) }
  receive(await room.seal(address(9), message))
  receive(await other.seal(broker.address, message))
  receive('junk')
  await hear({ at: Date.now() - 31_000, from: address(2) })
  await hear({ at: Date.now() + 31_000, from: address(2) })
  await settle()
  expect(sent).toHaveLength(1)
  await hear({ from: address(2) })
  await until(() => sent.length === 2)
})

it('meets few pages at a time, however many a stranger makes up', async () => {
  const { calls, hear, toOthers } = open()
  for (let id = 2; id < 50; id++) await hear({ from: address(id) })
  await settle()
  expect(toOthers()).toHaveLength(MAX_LINKS)

  // Those that say nothing more make room for others
  vi.advanceTimersByTime(15_000)
  expect(calls.filter(([name]) => name === 'part')).toHaveLength(MAX_LINKS)
  await hear({ from: address(50) })
  await until(() => toOthers().length === MAX_LINKS + 1)
})

it('takes up with half as many of the pages that answer, so that others find some that are free', async () => {
  const { hear, signals } = open()
  for (let id = 2; id < 20; id++) await hear({ from: address(id), to: address(1) })
  await settle()
  expect(kinds(signals)).toEqual(['available', 'available', 'available', 'available'])
})

it('leaves connected pages alone, and answers only some of the others once it knows enough', async () => {
  const { hear, pages, toOthers } = open()
  pages.add(address(2))
  await hear({ from: address(2) })
  await hear({ from: address(2), to: address(1) })
  await settle()
  expect(toOthers()).toHaveLength(0)

  for (const id of [3, 4, 5]) pages.add(address(id))
  await hear({ from: address(6) })
  await settle()
  expect(toOthers()).toHaveLength(0)
  spyOn(Math, 'random').mockReturnValue(0.1)
  await hear({ from: address(6) })
  await until(() => toOthers().length === 1)
})

it('looks for others less and less often, and only for as long as it needs some', async () => {
  const start = Date.now()
  const { meeting, pages, read, sent } = open()
  vi.advanceTimersByTime(170_000)
  await until(() => sent.length === 6)
  const messages = await Promise.all(sent.map((_, index) => read(index))) as { at: number }[]
  expect(messages.map(({ at }) => (at - start) / 1_000).sort((a, b) => a - b)).toEqual([0, 5, 20, 50, 110, 170])
  for (const id of [2, 3, 4, 5]) pages.add(address(id))
  vi.advanceTimersByTime(60_000)
  expect(sent.slice(6)).toEqual([{ text: undefined }]) // Only shows the server that it is still there

  meeting.end()
  const count = sent.length
  vi.advanceTimersByTime(600_000)
  await settle()
  expect(sent).toHaveLength(count)
})

it('forgets a page that has been silent for longer than a negotiation can be, and waits longer each time before it meets that one again', async () => {
  const history: History = new Map()
  const { calls, hear, signals } = open(address(1), history)
  const waits: number[] = []
  for (let i = 0; i < 4; i++) {
    const before = Date.now()
    const count = signals.length
    while (signals.length === count) {
      await hear({ from: address(2), to: address(1) })
      await settle()
      if (signals.length === count) vi.advanceTimersByTime(60_000)
    }
    waits.push((Date.now() - before) / 60_000)
    vi.advanceTimersByTime(4 * STEP_TIMEOUT_MS) // Describing itself, a route, a channel and a proof can each take so long without a signal
    expect(signals.at(-1)).toEqual({ address: address(2), kind: 'available' })
    vi.advanceTimersByTime(10_000)
    expect(signals.at(-1)).toEqual({ address: address(2), kind: 'left' })
    expect(calls.at(-1)).toEqual(['part', address(2)])
  }
  expect(waits).toEqual([0, 0, 1, 3])
})

it('meets a page again at once if it was connected to that one', async () => {
  const { hear, pages, signals } = open()
  const listen = async (expected: string) => {
    await hear({ from: address(2), to: address(1) })
    await until(() => kinds(signals).join() === expected)
  }
  await listen('available')
  vi.advanceTimersByTime(90_000)
  await listen('available,left,available')
  pages.add(address(2))
  vi.advanceTimersByTime(90_000)
  pages.clear()
  await listen('available,left,available,left,available')
})

it('remembers only so many pages', async () => {
  const history = new Map(Array.from({ length: 256 }, (_, id) => [address(1_000 + id), { count: 1, until: 0 }] as const))
  const { hear, signals } = open(address(1), history)
  await hear({ from: address(2), to: address(1) })
  await until(() => signals.length === 1)
  expect([history.size, history.has(address(1_000)), history.has(address(2))]).toEqual([256, false, true])
})

it('reads only so much from a server, and leaves one that floods it', () => {
  const { calls, fail, meeting } = open()
  const received = () => calls.filter(([name]) => name === 'receive').length
  meeting.receive('{')
  meeting.receive(JSON.stringify('x'.repeat(20_000)))
  expect(received()).toBe(0)
  for (let i = 0; i < 1_000; i++) meeting.receive('{}')
  expect(received()).toBeLessThanOrEqual(600)
  vi.advanceTimersByTime(60_000)
  meeting.receive('{}')
  expect(received()).toBeLessThanOrEqual(601)
  expect(fail).not.toHaveBeenCalled()
  for (let i = 0; i < 5; i++) meeting.receive('x'.repeat(1024 * 1024))
  expect(fail).toHaveBeenCalled()

  const other = open()
  other.meeting.receive(new ArrayBuffer(4))
  expect(other.fail).toHaveBeenCalled()
})

it('logs out of the negotiation at the end, and then says and hears nothing more', async () => {
  const { broker, calls, hear, meeting, sent, signals } = open()
  await hear({ from: address(2), to: address(1) })
  await until(() => sent.length === 2)
  meeting.end()
  expect(calls.at(-1)).toEqual(['logout'])
  const [sentBefore, heardBefore] = [sent.length, signals.length]
  await hear({ from: address(3), to: address(1) })
  broker.socket.send(`RTC1 ${JSON.stringify({ body: 'A'.repeat(40), broker: broker.address, from: address(1), id: crypto.randomUUID(), kind: 'ice', to: address(2) })}`)
  vi.advanceTimersByTime(120_000)
  await settle()
  expect([sent.length, signals.length]).toEqual([sentBefore, heardBefore])
})
