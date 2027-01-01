// Linux only, and only in a network of its own: unshare -rn bun scripts/check-browser.ts [path of Chromium]
// Proves the built library in real browsers. Each is behind a router of its own, as visitors are, and browsers hide their
// local addresses, so pages can only connect with the help of STUN. The public-shaped addresses never leave this unrouted network.
import assert from 'node:assert/strict'
import { join } from 'node:path'

import type { HydrabaseOptions } from '../src/browser/page'

import { getConnections } from '../src/backend/testing/dashboardApi'
import { startRelay, startTracker } from '../src/backend/testing/publicServers'
import { runNode, stopAll } from '../src/backend/testing/runNode'
import { buildBrowserLibrary } from '../src/browser/build'
import { type Browser, getVersion, startBrowser } from './checkBrowser/chromium'
import { cleanUp } from './checkBrowser/cleanUp'
import { createHome, PUBLIC_IP, startInternet, startStun, STUN } from './checkBrowser/network'
import { openPage as openWebsite } from './checkBrowser/page'

const BROKER_PORT = 4545
const BROKER = `ws://${PUBLIC_IP}:${BROKER_PORT}`
const LIBRARY = join(import.meta.dir, '../dist/browser')
const TIMEOUT_MS = 200_000

const report = (text: string) => process.stdout.write(`${text}\n`)

const until = async (what: string, isDone: () => Promise<boolean>) => {
  const deadline = Date.now() + 45_000
  while (!await isDone()) {
    assert(Date.now() < deadline, `Gave up waiting until ${what}`)
    await Bun.sleep(100)
  }
}

const openPage = async (browser: Browser, id: number) => {
  const { join, queries, search, ...page } = await openWebsite(browser, { films: [{ id }], library: LIBRARY, servers: [`ws://${PUBLIC_IP}:*`] })
  return {
    ...page,
    countSearches: () => queries.length,
    join: (room: string, options: Omit<HydrabaseOptions, 'onWarning' | 'plugins' | 'room'> = { brokers: [BROKER] }) => join(room, { iceServers: [{ urls: STUN }], ...options }),
    /** The TMDB IDs of what it finds, each with whether another page sent it. */
    search: async (query: string) => (await search(query)).map(({ id, isReceived }) => `${id} ${isReceived ? 'received' : 'own'}`).sort(),
  }
}
type Page = Awaited<ReturnType<typeof openPage>>

const countPeers = (pages: Page[]) => Promise.all(pages.map(({ peerCount }) => peerCount()))
const haveAll = async (pages: Page[], count: number) => (await countPeers(pages)).every(peers => peers === count)

const checkWithoutKey = async (browser: Browser) => {
  const { join, keys, leave, request, search, warnings } = await openWebsite(browser, { films: [{ id: 1 }], library: LIBRARY, refusedKeys: 2, servers: [] })
  await join('films', {})
  assert.deepEqual((await search('fight club')).map(({ id }) => id), ['1'])
  assert.match(JSON.stringify(await request('search/multi', { query: 'fight club' })), /"title":"Fight Club"/u)
  const [, , accepted] = keys
  assert.equal(new Set(keys.slice(0, 3)).size, 3)
  assert(keys.length > 3 && keys.slice(2).every(key => key === accepted), 'It did not stay with the key that works')
  assert.match((await warnings()).join('\n'), /^TMDB has no key of this website[^\n]*$/u)
  await leave()
  report('A page without a TMDB key moves past two that TMDB refuses, stays with the third, and recommends a key of its own')
}

const checkWithoutStun = async (alice: Page, bob: Page) => {
  await Promise.all([alice, bob].map(page => page.join('no-stun', { brokers: [BROKER], iceServers: [] })))
  await until('both say that they cannot connect', async () => (await alice.warnings()).length > 0 && (await bob.warnings()).length > 0)
  for (const { warnings } of [alice, bob]) assert.match((await warnings()).join('\n'), /^No direct connection [^\n]*iceServers[^\n]*$/u)
  assert.deepEqual(await countPeers([alice, bob]), [0, 0])
  report('Control: without STUN they cannot meet, and both pages say so')
  await Promise.all([alice.leave(), bob.leave()])
}

const PRIVATE = /room-of|hydrabase|candidate|fingerprint|fight|11\.0\.0\.|192\.168\.|0x[0-9a-f]{40}/iu

/** Runs while there is no Hydrabase node at all. */
const checkPublicServer = async (option: 'relays' | 'trackers', [alice, bob, other]: readonly [Page, Page, Page]) => {
  const { received, stop, url } = (option === 'relays' ? startRelay : startTracker)({ hostname: PUBLIC_IP })
  const servers = { [option]: [url] }
  await Promise.all([alice.join('room-of-films', servers), bob.join('room-of-films', servers), other.join('room-of-books', servers)])
  await until(`Alice and Bob meet through ${option}`, () => haveAll([alice, bob], 1))
  assert.deepEqual(await alice.search('fight club'), ['1 own', '2 received'])
  assert.deepEqual(await other.search('fight club'), ['3 own'])
  assert.deepEqual(await countPeers([alice, bob, other]), [1, 1, 0])
  report(`No Hydrabase node runs. With nothing but ${option}, Alice gets film 2, which only the TMDB of Bob returned, and the page in another room meets nobody`)

  assert(received.length > 0)
  for (const message of received) assert.doesNotMatch(message, PRIVATE)
  report(`The server got ${received.length} messages of up to ${Math.max(...received.map(({ length }) => length))} characters, without any room, address, connection detail or search`)

  for (const { logs, warnings } of [alice, bob, other]) assert.deepEqual({ logs, warnings: await warnings() }, { logs: [], warnings: [] })
  await stop()
  await until('all pages say that the server is gone', async () => (await Promise.all([alice, bob, other].map(({ warnings }) => warnings()))).every(({ length }) => length === 1))
  assert.match((await alice.warnings()).join('\n'), /^Cannot find other pages through the [^\n]*$/u)
  const searches = bob.countSearches()
  assert.deepEqual(await alice.search('the first rule'), ['1 own', '2 received'])
  assert.equal(bob.countSearches(), searches + 1)
  assert.deepEqual(await bob.search('the second rule'), ['1 received', '2 own'])
  report('That server is gone: Alice and Bob still search each other')

  for (const { leave, logs } of [alice, bob, other]) {
    await leave()
    logs.length = 0 // Browsers log every connection that fails
  }
}

const checkRooms = async (alice: Page, bob: Page, other: Page) => {
  await Promise.all([alice.join('films'), bob.join('films'), other.join('books')])
  await until('the broker knows three pages', async () => (await getConnections(BROKER_PORT)).length === 3)
  await until('Alice and Bob are connected', () => haveAll([alice, bob], 1))
  const before = [alice, bob, other].map(({ countSearches }) => countSearches())
  assert.deepEqual(await alice.search('fight club'), ['1 own', '2 received'])
  assert.deepEqual([alice, bob, other].map(({ countSearches }, index) => countSearches() - (before[index] ?? 0)), [1, 1, 0])
  report('Alice and Bob are in one room: Alice gets film 2, which only the TMDB of Bob returned')

  assert.deepEqual(await other.search('fight club'), ['3 own'])
  assert.deepEqual(await countPeers([alice, bob, other]), [1, 1, 0])
  report('The page in another room is connected to the same broker, but to no page, and gets no film of theirs')

  await other.leave()
  await other.join('films')
  await until('all three are connected', () => haveAll([alice, bob, other], 2))
  assert.deepEqual(await alice.search('fight'), ['1 own', '2 received', '3 received'])
  report('Control: nothing but the name of the room kept it apart. In the room of the others it connects to both')
  await other.leave()
  await until('the others notice that it left', () => haveAll([alice, bob], 1))
}

const checkWithoutBroker = async (alice: Page, bob: Page, other: Page) => {
  const searches = bob.countSearches()
  assert.deepEqual(await alice.search('the first rule'), ['1 own', '2 received'])
  assert.equal(bob.countSearches(), searches + 1)
  assert.deepEqual(await bob.search('the second rule'), ['1 received', '2 own'])
  report('The broker is gone: Alice and Bob still search each other')

  await other.join('films')
  assert.deepEqual(await other.search('fight club'), ['3 own'])
  await until('the page without a broker says so', async () => (await other.warnings()).length > 0)
  assert.match((await other.warnings()).join('\n'), /^Cannot log in to the broker [^\n]*$/u)
  report('A page that opens now finds its own films, and says that it cannot log in')

  await alice.leave()
  await until('Bob notices that Alice left', () => haveAll([bob], 0))
  report('Alice leaves, and Bob notices')
}

const startBroker = async () => {
  const broker = await runNode({
    env: { HYDRABASE_NODE_LISTENADDRESS: '0.0.0.0', HYDRABASE_RTC_BROKER: 'true' }, externalIp: PUBLIC_IP, hostname: PUBLIC_IP, ip: PUBLIC_IP, port: BROKER_PORT, router: 'refuse:0',
  })
  await broker.finishesStartup()
  return broker
}

const check = async () => {
  await startInternet()
  await startStun()
  await buildBrowserLibrary(LIBRARY)
  const open = async (id: number) => {
    const browser = await startBrowser(process.argv[2], await createHome(id))
    if (id === 1) {
      report(await getVersion(browser))
      await checkWithoutKey(browser)
    }
    return openPage(browser, id)
  }
  const [alice, bob, other] = await Promise.all([open(1), open(2), open(3)])
  const pages = [alice, bob, other] as const
  try {
    await checkPublicServer('trackers', pages)
    await checkPublicServer('relays', pages)
    const broker = await startBroker()
    await checkWithoutStun(alice, bob)
    await checkRooms(alice, bob, other)
    for (const { logs, warnings } of pages) assert.deepEqual({ logs, warnings: await warnings() }, { logs: [], warnings: [] })
    assert.equal(await broker.terminate(), 0)
    await checkWithoutBroker(alice, bob, other)
  } catch (e) {
    for (const [index, { logs, warnings }] of pages.entries()) report(`Page ${index + 1}: ${JSON.stringify({ logs, warnings: await warnings() })}`)
    throw e
  }
}

const timeout = setTimeout(() => {
  report('Timed out')
  process.exit(1)
}, TIMEOUT_MS)
try {
  await check()
  report('Passed')
} finally {
  await cleanUp()
  await stopAll()
  clearTimeout(timeout)
}
