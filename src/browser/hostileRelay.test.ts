import { afterEach, expect, it } from 'bun:test'
import * as z from 'zod'

import { Account, generatePrivateKey } from '../backend/crypto/Account'
import { type Exchange, handshake, type Hello, openIce, reverse, sealIce, Signal } from '../backend/networking/rtc/signals'
import { createFakeRtc } from '../backend/testing/fakeRtc'
import { startRelay } from '../backend/testing/publicServers'
import { createPage } from './page'
import { sealRoom } from './sealedRoom'

const Envelope = z.looseObject({ signal: Signal.optional() })
type Tamper = (signal: Signal) => Promise<Signal>

const cleanups: (() => unknown)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

/** Polls, because real sockets connect these pages to the relay and fake timers cannot drive those. */
const until = async (isDone: () => boolean) => {
  const deadline = Date.now() + 4_000
  while (!isDone()) {
    if (Date.now() > deadline) throw new Error('The expected state never came about')
    await Bun.sleep(5)
  }
}

/**
 * The owner of the relay knows the name of the room, and so can read and replace what two pages say to each other there.
 * Once it has passed on something of the `last` kind, a third page comes, which it leaves alone. When that one is connected
 * to both, they have had the time to connect to each other as well. Returns how many others each page is connected to.
 */
const meetThrough = async (tamper: Tamper, last: Signal['kind']) => {
  const room = await sealRoom('films')
  const passedOn = new Set<Signal['kind']>()
  let victims: string | undefined
  const replace = async (url: string, text: string) => {
    const context = `0x${room.hash('server', 'relay', url).slice(0, 40)}`
    const { signal, ...rest } = Envelope.parse(await room.open(context, text))
    if (signal?.kind !== 'hello' && signal?.kind !== 'ice') return text
    const pair = [signal.from, signal.to].sort().join()
    victims ??= pair
    if (pair !== victims) return text
    const replaced = await tamper(signal)
    passedOn.add(signal.kind)
    return room.seal(context, { ...rest, signal: replaced })
  }
  const relay = startRelay({ tamper: replace })
  cleanups.push(relay.stop)
  const rtc = createFakeRtc()
  const open = () => {
    const page = createPage({ onWarning: () => undefined, plugins: [], relays: [relay.url], room: 'films' }, () => rtc.open())
    cleanups.push(page.close)
    return page
  }
  const pages = [open(), open()]
  await until(() => passedOn.has(last))
  const third = open()
  await until(() => third.peerCount === 2)
  return [...pages, third].map(({ peerCount }) => peerCount)
}

/** Agrees on a key with each page in the name of the other one, and signs with an account of its own, as it lacks theirs. */
const createImpostor = () => {
  const account = new Account(generatePrivateKey())
  const details: unknown[] = []
  const keys = new Map<string, CryptoKey>()
  let first: undefined | { exchange: Exchange; hello: Hello }
  const tamper: Tamper = async signal => {
    if (signal.kind === 'hello' && !signal.reply) {
      const { broker, from, id, to } = signal
      first = { exchange: await handshake(account, { broker, from, id, to }), hello: signal }
      return first.exchange.hello
    }
    if (signal.kind === 'hello' && first) {
      const { exchange, hello } = first
      const toFirst = await handshake(account, reverse(hello), hello.key)
      keys.set(signal.from, await exchange.finish(signal)).set(hello.from, await toFirst.finish(hello))
      return toFirst.hello
    }
    if (signal.kind !== 'ice') return signal
    const [own, others] = [keys.get(signal.from), keys.get(signal.to)]
    const ice = own && await openIce(own, signal, signal.body)
    if (!ice || !others) return signal
    details.push(ice)
    return { ...signal, body: await sealIce(others, signal, ice) }
  }
  return { details, tamper }
}

it('pages connect through a relay whose owner reads along', async () => {
  expect(await meetThrough(signal => Promise.resolve(signal), 'ice')).toEqual([2, 2, 2])
})

it('pages take no keys from a relay that speaks in the name of other pages, so it never sees how to connect to them', async () => {
  const { details, tamper } = createImpostor()
  expect(await meetThrough(tamper, 'hello')).toEqual([1, 1, 2])
  expect(details).toEqual([])
})

it('pages do not connect with connection details that a relay has changed', async () => {
  const change = (signal: Signal) => signal.kind === 'ice' ? { ...signal, body: `${signal.body.startsWith('A') ? 'B' : 'A'}${signal.body.slice(1)}` } : signal
  expect(await meetThrough(signal => Promise.resolve(change(signal)), 'ice')).toEqual([1, 1, 2])
})
