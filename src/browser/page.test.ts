import { afterEach, expect, it, spyOn } from 'bun:test'

import type { MetadataPlugin } from '../types/hydrabase-schemas'
import type { Hydrabase, HydrabaseOptions } from './page'

import { startServer } from '../backend/networking/http'
import { createFakeRtc } from '../backend/testing/fakeRtc'
import { createFilmPlugin, movie, MUSIC_PLUGIN } from '../backend/testing/films'
import { closeTestNodes, createTestNode } from '../backend/testing/peerManager'
import { startRelay, startTracker } from '../backend/testing/publicServers'
import { wyhash } from '../utils/hash64'
import { createPage } from './page'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  await closeTestNodes()
})

/** Polls, because real sockets connect these pages to the broker and fake timers cannot drive those. */
const until = async (isDone: () => boolean, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (!isDone()) {
    if (Date.now() > deadline) throw new Error('The expected state never came about')
    await Bun.sleep(5)
  }
}

/** A real node with a real WebSocket server. */
const startBroker = ({ isBroker = true, port = 0 } = {}) => {
  const { account, node, peerManager } = createTestNode({ plugins: [MUSIC_PLUGIN], rtc: { broker: isBroker } })
  const server = startServer(account, peerManager, { ...peerManager.nodeConfig, port }, '')
  const stop = () => server.stop(true)
  cleanups.push(stop)
  return { node, peerManager, port: Number(server.port), stop, url: `ws://127.0.0.1:${server.port}` }
}

const open = (options: Partial<HydrabaseOptions> = {}, rtc = createFakeRtc()) => {
  const warnings: string[] = []
  const page = createPage({ onWarning: message => warnings.push(message), plugins: [], ...options }, () => rtc.open())
  cleanups.push(() => page.close())
  return { page, warnings }
}

const ids = async (page: Hydrabase, query = 'fight') => (await page.search('movies', query)).map(({ id }) => id).sort()

it('pages in one room search each other, also once the broker is gone, and never a page in another room', async () => {
  const broker = startBroker()
  const rtc = createFakeRtc()
  const join = (room: string, found: string[]) => open({ brokers: [broker.url], plugins: [createFilmPlugin(found).plugin], room }, rtc)
  const a = join('films', ['1', '2'])
  const b = join('films', ['2', '3'])
  const other = join('books', ['4'])
  await until(() => a.page.peerCount === 1 && b.page.peerCount === 1 && broker.peerManager.connectedPeers.length === 3)

  const check = async () => {
    const films = await a.page.search('movies', 'fight')
    expect(films.map(({ address, id, soul_id }) => ({ id, isOwn: address === '0x0', soul_id })).sort((x, y) => x.id.localeCompare(y.id))).toEqual([
      { id: '1', isOwn: true, soul_id: `soul_${wyhash('TMDB:movies:1')}` },
      { id: '2', isOwn: true, soul_id: `soul_${wyhash('TMDB:movies:2')}` },
      { id: '3', isOwn: false, soul_id: `soul_${wyhash('TMDB:movies:3')}` },
    ])
    expect(await ids(b.page)).toEqual(['1', '2', '3'])
    expect(await ids(other.page)).toEqual(['4'])
  }
  await check()
  await broker.stop()
  await until(() => broker.peerManager.connectedPeers.length === 0)
  await check()
  expect([a.page.peerCount, b.page.peerCount, other.page.peerCount]).toEqual([1, 1, 0])
  expect(rtc.openedCount - 3).toBe(2) // Each page tries WebRTC once at the start
  expect([a.warnings, b.warnings]).toEqual([[], []])
})

it('asks nobody but the directly connected pages, so the broker neither learns about a search nor answers one', async () => {
  const broker = startBroker()
  const rtc = createFakeRtc()
  const a = open({ brokers: [broker.url], room: 'music' }, rtc)
  await until(() => broker.peerManager.connectedPeers.length === 1)
  expect(await broker.node.search('artists', 'artist')).toHaveLength(1)
  expect(await a.page.search('artists', 'artist')).toEqual([])

  const b = open({ brokers: [broker.url], plugins: [MUSIC_PLUGIN], room: 'music' }, rtc)
  await until(() => a.page.peerCount === 1 && b.page.peerCount === 1)
  expect(await a.page.search('artists', 'artist')).toEqual([expect.objectContaining({ name: 'Artist', plugin_id: 'music' })])
})

it('finds a page again through a broker that was restarted with another account', async () => {
  const first = startBroker()
  const rtc = createFakeRtc()
  const a = open({ brokers: [first.url], plugins: [createFilmPlugin(['1']).plugin], room: 'films' }, rtc)
  await until(() => first.peerManager.connectedPeers.length === 1)
  await first.stop()
  const second = startBroker({ port: first.port })
  const b = open({ brokers: [second.url], plugins: [createFilmPlugin(['2']).plugin], room: 'films' }, rtc)
  await until(() => a.page.peerCount === 1 && b.page.peerCount === 1, 20_000)
  expect(await ids(a.page)).toEqual(['1', '2'])
}, 30_000)

it('returns its own results when no broker can be reached, and says so once', async () => {
  const broker = startBroker()
  await broker.stop()
  const { page, warnings } = open({ brokers: [broker.url], plugins: [createFilmPlugin(['1']).plugin], room: 'films' })
  expect(await ids(page)).toEqual(['1'])
  await until(() => warnings.length > 0)
  expect(warnings).toEqual([`Cannot log in to the broker ${broker.url}. Results come from this page and the pages it is connected to. It keeps trying.`])
})

it('says why it cannot connect to other pages, and still returns its own results', async () => {
  const broker = startBroker()
  const options: HydrabaseOptions = { brokers: [broker.url], plugins: [createFilmPlugin(['1']).plugin], room: 'films' }

  const warnings: string[] = []
  const withoutRtc = createPage({ ...options, onWarning: message => warnings.push(message) }, () => { throw new ReferenceError('RTCPeerConnection is not defined') })
  cleanups.push(() => withoutRtc.close())
  expect(await ids(withoutRtc)).toEqual(['1'])
  expect(warnings).toEqual(['This page cannot connect to others: RTCPeerConnection is not defined'])

  const { crypto } = globalThis
  cleanups.push(() => { Object.defineProperty(globalThis, 'crypto', { configurable: true, value: crypto, writable: true }) })
  // What a browser leaves on a page that came over plain HTTP
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: { getRandomValues: crypto.getRandomValues.bind(crypto) }, writable: true })
  const insecure = open(options)
  expect(await ids(insecure.page)).toEqual(['1'])
  expect(insecure.warnings).toEqual(['This page cannot connect to others: Browsers only allow that over HTTPS and on localhost'])
  expect(broker.peerManager.connectedPeers).toEqual([])
})

it('says when the broker has no rooms', async () => {
  const noBroker = startBroker({ isBroker: false })
  const { page, warnings } = open({ brokers: [noBroker.url], plugins: [createFilmPlugin(['1']).plugin], room: 'films' })
  await until(() => warnings.length > 0)
  expect(warnings).toEqual([expect.stringContaining('Cannot log in to the broker')])
  expect(await ids(page)).toEqual(['1'])
})

it('says when no direct connection comes about, which usually takes other ICE servers', async () => {
  const broker = startBroker()
  const rtc = createFakeRtc()
  rtc.describeCertificate = () => 'somebody else'
  const a = open({ brokers: [broker.url], plugins: [createFilmPlugin(['1']).plugin], room: 'films' }, rtc)
  const b = open({ brokers: [broker.url], plugins: [createFilmPlugin(['2']).plugin], room: 'films' }, rtc)
  await until(() => a.warnings.length + b.warnings.length > 0, 20_000)
  expect([...a.warnings, ...b.warnings][0]).toContain('iceServers')
  expect(await ids(a.page)).toEqual(['1'])
  expect([a.page.peerCount, b.page.peerCount]).toEqual([0, 0])
}, 30_000)

it('leaves everybody when it is closed, and can be closed twice', async () => {
  const broker = startBroker()
  const rtc = createFakeRtc()
  const join = (id: string) => open({ brokers: [broker.url], plugins: [createFilmPlugin([id]).plugin], room: 'films' }, rtc).page
  const a = join('1')
  const b = join('2')
  await until(() => a.peerCount === 1 && b.peerCount === 1)
  await Promise.all([a.close(), a.close()])
  await until(() => b.peerCount === 0 && broker.peerManager.connectedPeers.length === 1)
  expect(a.peerCount).toBe(0)
  await expect(a.search('movies', 'fight')).rejects.toThrow('closed')
  expect(await ids(b)).toEqual(['2'])
})

it('uses the plugin of a website, and passes on why it fails', async () => {
  const plugin: MetadataPlugin = { id: 'site', searchMovies: query => query === 'broken' ? Promise.reject(new Error('Out of order')) : Promise.resolve([{ ...movie('9'), plugin_id: 'site' }]) }
  const { page, warnings } = open({ plugins: [plugin, createFilmPlugin(['1']).plugin] })
  expect(await ids(page)).toEqual(['1', '9'])
  expect(warnings).toEqual([])
  expect(await ids(page, 'broken')).toEqual(['1'])
  await until(() => warnings.length > 0)
  expect(warnings).toEqual(['Plugin site: searchMovies() failed: Out of order'])
})

it('a warning handler that throws breaks no search', async () => {
  // The runner would take the error itself for a failure of this test
  const later: (() => void)[] = []
  const queue = spyOn(globalThis, 'queueMicrotask').mockImplementation(task => { later.push(task) })
  cleanups.push(() => queue.mockRestore())
  const { page } = open({
    onWarning: message => { throw new Error(`Handler of the website: ${message}`) },
    plugins: [{ id: 'site', searchMovies: () => Promise.reject(new Error('Out of order')) }, createFilmPlugin(['1']).plugin],
  })
  expect(await ids(page)).toEqual(['1'])
  expect(later).toHaveLength(1)
  expect(later[0]).toThrow('Handler of the website: Plugin site: searchMovies() failed: Out of order')
})

for (const [option, start] of [['relays', startRelay], ['trackers', startTracker]] as const) {
  it(`pages in one room find each other with nothing but ${option}, which learn nothing about them`, async () => {
    const server = start()
    cleanups.push(server.stop)
    const rtc = createFakeRtc()
    const join = (room: string, found: string[]) => open({ [option]: [server.url], plugins: [createFilmPlugin(found).plugin], room }, rtc)
    const pages = [join('room-of-films', ['1']), join('room-of-films', ['2']), join('room-of-films', ['3'])]
    const other = join('room-of-books', ['4'])
    await until(() => pages.every(({ page }) => page.peerCount === 2))
    for (const { page } of pages) expect(await ids(page)).toEqual(['1', '2', '3'])
    expect(await ids(other.page)).toEqual(['4'])

    const seen = server.received.join('\n')
    expect(seen).not.toMatch(/room-of|hydrabase|candidate|"hello"|0x[0-9a-f]{40}/iu)
    expect(pages.flatMap(({ warnings }) => warnings)).toEqual([])

    await server.stop()
    await until(() => pages.every(({ warnings }) => warnings.length === 1))
    expect(pages[0]?.warnings[0]).toStartWith(`Cannot find other pages through the ${option.slice(0, -1)} ${server.url}. `)
    for (const { page } of pages) expect(await ids(page)).toEqual(['1', '2', '3'])
  })
}

it('pages find each other through any server that they share, and hear which ones are of no use', async () => {
  const [gone, refusing, relay, tracker] = [startTracker(), startRelay({ refusal: 'blocked: Members only' }), startRelay(), startTracker()]
  for (const { stop } of [refusing, relay, tracker]) cleanups.push(stop)
  await gone.stop()
  const rtc = createFakeRtc()
  const a = open({ relays: [refusing.url, relay.url], room: 'films', trackers: [gone.url] }, rtc)
  const b = open({ relays: [`${relay.url.replace('ws:', 'WS:')}/`], room: 'films', trackers: [tracker.url] }, rtc)
  const c = open({ room: 'films', trackers: [tracker.url] }, rtc)
  await until(() => a.page.peerCount === 1 && b.page.peerCount === 2 && c.page.peerCount === 1 && a.warnings.length === 2)
  expect(a.warnings.sort().map(warning => [gone.url, refusing.url].filter(url => warning.includes(url)))).toEqual([[refusing.url], [gone.url]])
  expect([...b.warnings, ...c.warnings]).toEqual([])
})

it.each([true, false])('two pages connect once, although several servers introduce them, and stay connected without any (with a broker: %s)', async hasBroker => {
  const [relay, tracker] = [startRelay(), startTracker()]
  const brokers = hasBroker ? [startBroker()] : []
  cleanups.push(relay.stop, tracker.stop)
  const rtc = createFakeRtc()
  const join = (id: string) => open({ brokers: brokers.map(({ url }) => url), plugins: [createFilmPlugin([id]).plugin], relays: [relay.url], room: 'films', trackers: [tracker.url] }, rtc)
  const pages = [join('1'), join('2')]
  const count = (messages: string[], sign: string) => messages.filter(message => message.includes(sign)).length
  const haveSearched = () => count(relay.received, '["EVENT"') >= 2 && count(tracker.received, '"offers"') >= 2
  await until(() => pages.every(({ page }) => page.peerCount === 1) && haveSearched())
  expect(pages.flatMap(({ warnings }) => warnings)).toEqual([])

  const servers = [relay, tracker, ...brokers]
  for (const { stop } of servers) await stop()
  await until(() => pages.every(({ warnings }) => warnings.length === servers.length))
  for (const { page } of pages) expect(await ids(page)).toEqual(['1', '2'])
  expect(pages.map(({ page }) => page.peerCount)).toEqual([1, 1])
  expect(rtc.openedCount - 2).toBe(2) // Each page tries WebRTC once at the start
})

it('contacts nobody if it is closed right away', async () => {
  const tracker = startTracker()
  cleanups.push(tracker.stop)
  const rtc = createFakeRtc()
  const join = () => open({ room: 'films', trackers: [tracker.url] }, rtc).page
  await join().close()
  const first = join()
  await until(() => tracker.received.length > 0)
  join()
  await until(() => first.peerCount === 1) // By then the closed page would have spoken up as well
  expect(new Set(tracker.received.map(message => (JSON.parse(message) as { peer_id: string }).peer_id)).size).toBe(2)
})

it('refuses options and searches that cannot work, and says what is wrong', async () => {
  const { plugin } = createFilmPlugin([])
  const mistakes: [Record<string, unknown>, RegExp][] = [
    [{}, /plugins/u],
    [{ plugins: [{}] }, /A plugin needs an id/u],
    [{ plugins: [plugin, plugin] }, /Two plugins have the same id/u],
    [{ brokers: ['https://broker.test'], plugins: [], room: 'films' }, /ws:\/\/ or wss:\/\//u],
    [{ brokers: ['wss://broker.test/?token=1'], plugins: [], room: 'films' }, /ws:\/\/ or wss:\/\//u],
    [{ plugins: [], room: 'films', trackers: ['udp://tracker.test:80'] }, /A tracker needs a ws:\/\/ or wss:\/\//u],
    [{ plugins: [], relays: ['wss://relay.test/?token=1'], room: 'films' }, /A relay needs a ws:\/\/ or wss:\/\//u],
    [{ brokers: ['wss://broker.test'], plugins: [] }, /room/u],
    [{ plugins: [], trackers: ['wss://tracker.test'] }, /room/u],
    [{ plugins: [], relays: ['wss://relay.test'] }, /room/u],
    [{ brokers: ['wss://broker.test'], plugins: [], room: 'two words' }, /room name/u],
  ]
  for (const [options, message] of mistakes) expect(() => createPage(options as unknown as HydrabaseOptions, () => { throw new Error('Opened') })).toThrow(message)

  const { page } = open({ plugins: [plugin] })
  await expect(page.search('films' as never, 'dune')).rejects.toThrow(/type/u)
  await expect(page.search('movies', undefined as never)).rejects.toThrow(/query/u)
})

it('shows no private key when a website prints it', () => {
  const { page } = open()
  expect(Object.keys(page).sort()).toEqual(['close', 'peerCount', 'search'])
  expect(Bun.inspect(page, { depth: 10 })).not.toMatch(/privKey|Uint8Array|account/u)
})
