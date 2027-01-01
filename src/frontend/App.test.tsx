/// <reference types="bun" />
/* eslint-disable max-lines, max-lines-per-function */
import { afterAll, afterEach, beforeEach, describe, expect, it, jest, type Mock, spyOn } from 'bun:test'

import type { ApiPeer, Connection, NodeStats, RuntimeConfigSnapshot, StatsPulsePayload } from '../types/hydrabase'
import type { MessageEnvelope, SearchHistoryEntry } from '../types/hydrabase-schemas'
import type { Tab } from './components/Sidebar'
import type { SearchType } from './types'

import { Trace } from '../utils/trace'
import { type Json, mountDashboard, restoreGlobals, type TestDashboard } from './testDashboard'

const OWN = '0xaa'
const ALICE = '0xa11ce'
const BOB = '0xb0b'
const GLOBAL = '0x0'

let app: TestDashboard
let consoleError: Mock<typeof console.error>

const mount = async (path?: string, stored?: Record<string, string>) => { app = await mountDashboard(path, stored) }
/** Mounts the dashboard with its socket open and the on-connect requests already consumed. */
const start = async (path?: string) => {
  await mount(path)
  await app.open()
}

beforeEach(() => { consoleError = spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(async () => {
  await app.unmount()
  consoleError.mockRestore()
})
afterAll(restoreGlobals)

const envelope = (sig: string, overrides: Partial<MessageEnvelope> = {}): MessageEnvelope => ({ from: ALICE, payload: `payload ${sig}`, sig, timestamp: 100, to: OWN, ttl: 60, ...overrides })
const connection = (overrides: Partial<Connection> = {}): Connection => ({
  address: ALICE, announcedHostnames: [], confidence: 0, connectionCount: 0, connections: [], hostname: '1.1.1.1:4545', latency: 0, lifetimeDL: 0, lifetimeUL: 0,
  lookupTime: 0, plugins: [], totalDL: 0, totalUL: 0, type: 'CLIENT', uptime: 0, userAgent: 'test', username: 'alice', votes: { albums: 0, artists: 0, tracks: 0 }, ...overrides,
})
const peer = (address: `0x${string}`, link?: Connection): ApiPeer => ({ address, connection: link })
const nodeStats = (overrides: Partial<NodeStats> = {}): NodeStats => ({
  dhtNodes: [],
  peers: { known: [], plugins: [], pluginVotes: {}, votes: { albums: 0, artists: 0, tracks: 0 } },
  self: { address: OWN, hostname: 'own.test:4545', nodeStartTime: Date.now() - 90_000, plugins: [], pluginVotes: {}, votes: { albums: 0, artists: 0, tracks: 0 } },
  ...overrides,
})
const pulse = (timestamp: number, totalDL: number, totalUL: number, intervalMs = 30_000): StatsPulsePayload => ({ intervalMs, timestamp: new Date(timestamp).toISOString(), totalDL, totalUL })
const runtimeConfig = (username: string): RuntimeConfigSnapshot => {
  const config: RuntimeConfigSnapshot['active'] = {
    apiKey: 'secret',
    bootstrapPeers: '',
    dht: { bootstrapNodes: '', reannounce: 1, requireReady: false, roomSeed: '' },
    formulas: { finalConfidence: 'x', pluginConfidence: 'x' },
    node: { connectMessage: '', hostname: 'own.test', ip: '1.1.1.1', listenAddress: '0.0.0.0', port: 4545, preferTransport: 'TCP', username },
    rpc: { prefix: '' },
    soulIdCutoff: 1,
    telemetry: false,
    upnp: { reannounce: 1, ttl: 1 },
  }
  return { active: config, configurableEnvVars: [], desired: config, envLockedPaths: [], liveUpdatePaths: [], pendingRestartPaths: [] }
}

const logs = () => app.props('ActivityFeed').eventLog.map(({ lv, m }) => `${lv} ${m}`)
const sent = () => app.socket().sent
const lastNonce = () => sent().at(-1)?.['nonce'] as number
const withoutNonce = ({ nonce, ...message }: Json) => {
  expect(nonce).toBeInteger()
  return message
}
const setTab = (tab: Tab) => app.run(() => app.props('Sidebar').setTab(tab))
/** Starts an async callback and reports how it settled, without leaving a rejection unhandled. */
const track = async (start: () => Promise<unknown>) => {
  const call: { outcome: string } = { outcome: 'pending' }
  await app.run(() => { start().then(() => { call.outcome = 'resolved' }, (error: Error) => { call.outcome = `rejected: ${error.message}` }) })
  return call
}

it('labels direct RTC peers and counts them separately from broker sockets', async () => {
  await start()
  const direct = connection({ hostname: `${ALICE}:0`, type: 'RTC' })
  const known = [peer(ALICE, direct), peer(BOB, connection({ address: BOB }))]
  await app.receive({ stats: nodeStats({ peers: { ...nodeStats().peers, known } }) })
  expect(app.text()).toContain('RTC')
  await setTab('peers')
  expect(app.text()).toContain('RTC1')
  expect(app.text()).toContain(`rtc://${ALICE}:0`)
})

describe('opening a URL', () => {
  interface Opened { searchType?: SearchType; selected?: string; tab: Tab; url: string }

  const cases: [path: string, expected: Opened][] = [
    ['/', { tab: 'overview', url: '/' }],
    ['/overview', { tab: 'overview', url: '/' }],
    ['/dht', { tab: 'dht', url: '/dht' }],
    ['/messages', { tab: 'messages', url: '/messages' }],
    ['/next-steps', { tab: 'next-steps', url: '/next-steps' }],
    ['/peers', { tab: 'peers', url: '/peers' }],
    ['/settings', { tab: 'settings', url: '/settings' }],
    ['/votes', { tab: 'votes', url: '/votes' }],
    ['/votes/', { tab: 'votes', url: '/votes' }],
    ['/votes///', { tab: 'votes', url: '/votes' }],

    ['/message/0xA11ce', { selected: '0xA11ce', tab: 'messages', url: '/message/0xA11ce' }],
    ['/messages/0xA11ce', { selected: '0xA11ce', tab: 'messages', url: '/message/0xA11ce' }],
    ['/messages/0xA11ce/', { selected: '0xA11ce', tab: 'messages', url: '/message/0xA11ce' }],
    ['/message/0x0', { selected: '0x0', tab: 'messages', url: '/message/0x0' }],
    ['/message/0xA11ce/', { selected: '0xA11ce', tab: 'messages', url: '/message/0xA11ce/' }],
    ['/message/alice', { tab: 'overview', url: '/message/alice' }],
    ['/message', { tab: 'overview', url: '/message' }],

    ['/peers/0xA11ce', { tab: 'peers', url: '/peers/0xA11ce' }],
    ['/peers/0xA11ce?tab=peers', { tab: 'peers', url: '/peers/0xA11ce?tab=peers' }],
    ['/peers/0xA11ce?searchType=albums#dht', { tab: 'peers', url: '/peers/0xA11ce?searchType=albums#dht' }],

    ['/search', { searchType: 'artists', tab: 'search', url: '/search/artists' }],
    ['/search/', { searchType: 'artists', tab: 'search', url: '/search/artists' }],
    ['/search/album-tracks', { searchType: 'album.tracks', tab: 'search', url: '/search/album-tracks' }],
    ['/search/albums', { searchType: 'albums', tab: 'search', url: '/search/albums' }],
    ['/search/artist-albums', { searchType: 'artist.albums', tab: 'search', url: '/search/artist-albums' }],
    ['/search/artist-tracks', { searchType: 'artist.tracks', tab: 'search', url: '/search/artist-tracks' }],
    ['/search/artists', { searchType: 'artists', tab: 'search', url: '/search/artists' }],
    ['/search/tracks', { searchType: 'tracks', tab: 'search', url: '/search/tracks' }],
    ['/search/tracks/', { searchType: 'tracks', tab: 'search', url: '/search/tracks' }],
    ['/search/album.tracks', { tab: 'overview', url: '/search/album.tracks' }],
    ['/search/podcasts', { tab: 'overview', url: '/search/podcasts' }],
    ['/search/constructor', { tab: 'overview', url: '/search/constructor' }],

    ['/?searchType=album.tracks', { searchType: 'album.tracks', tab: 'search', url: '/search/album-tracks?searchType=album.tracks' }],
    ['/votes?searchType=albums&tab=dht', { searchType: 'albums', tab: 'search', url: '/search/albums?searchType=albums&tab=search' }],
    ['/search/albums?searchType=tracks', { searchType: 'albums', tab: 'search', url: '/search/albums?searchType=tracks' }],
    ['/votes?searchType=podcasts', { tab: 'votes', url: '/votes?searchType=podcasts' }],

    ['/?tab=dht', { tab: 'dht', url: '/dht?tab=dht' }],
    ['/votes?tab=settings', { tab: 'settings', url: '/settings?tab=settings' }],
    ['/unknown?tab=dht', { tab: 'dht', url: '/dht?tab=dht' }],
    ['/votes?tab=bogus', { tab: 'votes', url: '/votes?tab=votes' }],
    ['/unknown?tab=bogus', { tab: 'overview', url: '/unknown?tab=bogus' }],

    ['/#dht', { tab: 'dht', url: '/dht#dht' }],
    ['/#/settings', { tab: 'settings', url: '/settings#/settings' }],
    ['/votes?tab=dht#settings', { tab: 'dht', url: '/dht?tab=dht#settings' }],
    ['/votes#bogus', { tab: 'votes', url: '/votes#bogus' }],

    ['/unknown', { tab: 'overview', url: '/unknown' }],
    ['/dht/extra', { tab: 'overview', url: '/dht/extra' }],

    // Names every object inherits must not count as tabs or search types.
    ['/votes#toString', { tab: 'votes', url: '/votes#toString' }],
    ['/unknown?tab=constructor', { tab: 'overview', url: '/unknown?tab=constructor' }],
    ['/votes?searchType=constructor', { tab: 'votes', url: '/votes?searchType=constructor' }],
  ]

  it.each(cases)('%s', async (path, expected) => {
    await mount(path)

    const { tab } = app.props('Sidebar')
    expect({
      ...(app.isShown('SearchTab') ? { searchType: app.props('SearchTab').searchType } : {}),
      ...(app.isShown('MessagesTab') && app.props('MessagesTab').selectedAddress ? { selected: app.props('MessagesTab').selectedAddress } : {}),
      tab,
      url: app.url(),
    }).toEqual(expected as never)
    // Tidying the URL must never add a Back entry, and must leave a URL that is already right alone.
    expect(app.browser.history).toEqual(expected.url === path ? [] : [['replace', expected.url]])
  })

  it('/peers/<address> opens the peer once it is known, and only once', async () => {
    await start(`/peers/${BOB}`)
    expect(app.isShown('PeersTab')).toBe(true)

    await app.receive({ stats_peers: [peer(ALICE)] })
    expect(app.isShown('PeerDetail')).toBe(false)

    await app.receive({ stats_peers: [peer(ALICE), peer(BOB)] })
    expect(app.props('PeerDetail').peer.address).toBe(BOB)
    expect(app.browser.history).toEqual([])

    await app.run(() => app.props('PeerDetail').onClose())
    await app.receive({ stats_peers: [peer(BOB)] })
    expect(app.isShown('PeerDetail')).toBe(false)
  })
})

describe('navigating', () => {
  it('pushes one history entry per tab change and none for the current tab', async () => {
    await mount()
    for (const tab of ['dht', 'dht', 'search', 'settings', 'overview'] as const) await setTab(tab)
    expect(app.browser.history).toEqual([['push', '/dht'], ['push', '/search/artists'], ['push', '/settings'], ['push', '/']])
    expect(app.isShown('OverviewTab')).toBe(true)
  })

  it('keeps a ?tab parameter in step with the tab', async () => {
    await mount('/dht?tab=dht')
    await setTab('votes')
    expect(app.browser.history).toEqual([['push', '/votes?tab=votes']])
  })

  it('pushes a history entry when the search type changes and remembers it across tabs', async () => {
    await mount('/search/artists')
    await app.run(() => app.props('SearchTab').setSearchType('album.tracks'))
    await app.run(() => app.props('SearchTab').setSearchType('album.tracks'))
    await setTab('dht')
    await setTab('search')
    expect(app.browser.history).toEqual([['push', '/search/album-tracks'], ['push', '/dht'], ['push', '/search/album-tracks']])
  })

  it('pushes a history entry per conversation and returns to the open one', async () => {
    await mount('/messages')
    await app.run(() => app.props('MessagesTab').onSelectAddress(ALICE))
    await setTab('dht')
    await setTab('messages')
    expect(app.props('MessagesTab').selectedAddress).toBe(ALICE)
    await app.run(() => app.props('MessagesTab').onSelectAddress(null))
    expect(app.browser.history).toEqual([['push', `/message/${ALICE}`], ['push', '/dht'], ['push', `/message/${ALICE}`], ['push', '/messages']])
  })

  it('opens a peer from any tab, and the Peers tab closes it again', async () => {
    await start()
    await app.receive({ stats_peers: [peer(ALICE, connection())] })

    await app.run(() => app.props('OverviewTab').setSel(app.props('OverviewTab').peers[0] ?? null))
    expect(app.props('PeerDetail').peer.address).toBe(ALICE)
    expect(app.props('Sidebar')).toMatchObject({ selectedPeerAddress: ALICE, tab: null })

    await setTab('peers')
    expect(app.isShown('PeersTab')).toBe(true)
    expect(app.props('Sidebar')).toMatchObject({ selectedPeerAddress: null, tab: 'peers' })
    expect(app.browser.history).toEqual([['push', `/peers/${ALICE}`], ['push', '/peers']])
  })

  it('closes the open peer from its own page and when leaving for another tab', async () => {
    await start('/peers')
    await app.receive({ stats_peers: [peer(ALICE)] })
    const open = () => app.run(() => app.props('Sidebar').onSelectPeer({ ...peer(ALICE), activity: [], country: 'N/A' }))

    await open()
    await app.run(() => app.props('PeerDetail').onClose())
    expect(app.isShown('PeersTab')).toBe(true)
    await open()
    await setTab('dht')
    await setTab('peers')
    expect(app.isShown('PeersTab')).toBe(true)
    expect(app.browser.history.map(([, url]) => url)).toEqual([`/peers/${ALICE}`, '/peers', `/peers/${ALICE}`, '/dht', '/peers'])
  })

  it.each(['popstate', 'hashchange'] as const)('follows the URL on %s without adding history', async (event) => {
    await start('/dht')
    await app.receive({ stats_peers: [peer(ALICE)] })

    await app.goTo('/search/tracks', event)
    expect(app.props('SearchTab').searchType).toBe('tracks')
    await app.goTo(`/message/${ALICE}`, event)
    expect(app.props('MessagesTab').selectedAddress).toBe(ALICE)
    await app.goTo('/messages', event)
    expect(app.props('MessagesTab').selectedAddress).toBeNull()
    await app.run(() => app.props('Sidebar').onSelectPeer({ ...peer(ALICE), activity: [], country: 'N/A' }))
    await app.goTo('/peers', event)
    expect(app.isShown('PeersTab')).toBe(true)

    expect(app.browser.history).toEqual([['push', `/peers/${ALICE}`]])
  })

  it.each(['/?searchType=albums', '/#dht', '/#/dht', '/?tab=peers', '/?searchType=albums&tab=peers#dht'])('opens the page last navigated to when reloaded after starting from %s', async (path) => {
    await mount(path)
    for (const tab of ['settings', 'votes', 'peers', 'messages', 'dht', 'overview'] as const) {
      await setTab(tab)
      const url = app.url()
      await app.unmount()
      await mount(url)
      expect(app.props('Sidebar').tab).toBe(tab)
    }
  })

  const openPeer = () => app.isShown('PeerDetail') ? app.props('PeerDetail').peer.address : null
  const select = (address: `0x${string}`) => app.run(() => app.props('Sidebar').onSelectPeer({ ...peer(address), activity: [], country: 'N/A' }))

  describe('leaving the page of a peer that is not known yet', () => {
    const ways: [name: string, leave: () => Promise<void>, url: string, open: `0x${string}` | null][] = [
      ['for another tab and then Peers', async () => { await setTab('dht'); await setTab('peers') }, '/peers', null],
      ['with Back', () => app.goTo('/peers'), '/peers', null],
      ['with Back to another tab, then Peers', async () => { await app.goTo('/dht'); await setTab('peers') }, '/peers', null],
      ['for the page of another peer', () => select(ALICE), `/peers/${ALICE}`, ALICE],
    ]

    it.each(ways)('%s, does not open it when it connects later', async (_name, leave, url, open) => {
      await start(`/peers/${BOB}`)
      await app.receive({ stats_peers: [peer(ALICE)] })
      await leave()
      await app.receive({ stats_peers: [peer(ALICE), peer(BOB)] })
      expect({ open: openPeer(), url: app.url() }).toEqual({ open, url })
    })

    it('does not open it on Peers when it connects while another tab is open', async () => {
      await start(`/peers/${BOB}`)
      await setTab('dht')
      await app.receive({ stats_peers: [peer(BOB)] })
      expect(app.isShown('DhtTab')).toBe(true)
      await setTab('peers')
      expect({ open: openPeer(), url: app.url() }).toEqual({ open: null, url: '/peers' })
    })
  })

  describe('going Back to a peer page', () => {
    it('opens a known peer at once', async () => {
      await start('/peers')
      await app.receive({ stats_peers: [peer(ALICE), peer(BOB)] })
      await select(ALICE)
      await setTab('dht')
      await app.goTo(`/peers/${ALICE}`)
      expect(openPeer()).toBe(ALICE)

      await select(BOB)
      await app.goTo(`/peers/${ALICE}`)
      expect(openPeer()).toBe(ALICE)
    })

    it('opens an unknown peer once it is known, and no other peer until then', async () => {
      await start('/peers')
      await app.receive({ stats_peers: [peer(ALICE)] })
      await select(ALICE)
      await app.goTo(`/peers/${BOB}`)
      expect(openPeer()).toBeNull()
      await app.receive({ stats_peers: [peer(ALICE), peer(BOB)] })
      expect(openPeer()).toBe(BOB)
    })
  })
})

describe('socket', () => {
  it('asks for credentials first, then connects with them', async () => {
    await mount('/', {})
    expect(app.browser.sockets).toHaveLength(0)
    await app.run(() => app.props('ApiKeyGate').onSubmit('wss://node.test', 'secret'))
    expect(app.browser.sockets.map(({ protocols, url }) => ({ protocols, url }))).toEqual([{ protocols: ['x-api-key-secret'], url: 'wss://node.test' }])
    expect(app.props('StatusBar').wsState).toBe('connecting')
  })

  it('requests history on open with consecutive nonces', async () => {
    await mount('/settings')
    const requests = await app.open()
    expect(requests.map(withoutNonce)).toEqual([{ search_history: 'get' }, { message_history: 'get' }, { message_read_state: 'get' }])
    const first = requests[0]?.['nonce'] as number
    expect(requests.map(({ nonce }) => nonce)).toEqual([first, first + 1, first + 2])
    expect(app.props('StatusBar').wsState).toBe('open')
    expect(app.props('SettingsTab')).toMatchObject({ error: null, isLoading: true })
    expect(logs()).toEqual(['INFO Connecting to wss://node.test…', 'INFO WebSocket connected'])
  })

  it('reconnects 5s after a close', async () => {
    await start()
    await app.run(() => app.socket().onerror?.())
    expect(app.props('StatusBar').wsState).toBe('error')
    await app.close(1006)
    expect(app.props('StatusBar').wsState).toBe('closed')
    await app.advance(4999)
    expect(app.browser.sockets).toHaveLength(1)
    await app.advance(1)
    expect(app.browser.sockets).toHaveLength(2)
    await app.open()
    expect(app.props('StatusBar').wsState).toBe('open')
    expect(logs().slice(2)).toEqual([
      'ERROR WebSocket error',
      'WARN WebSocket closed (1006). Reconnecting in 5s…',
      'INFO Connecting to wss://node.test…',
      'INFO WebSocket connected',
    ])
  })

  it('keeps one connection while the rest of the dashboard changes', async () => {
    await start()
    await app.receive({ stats: nodeStats({ dhtNodes: ['1.1.1.1:1'], peers: { ...nodeStats().peers, known: [peer(ALICE, connection())] } }) })
    await app.receive({ message: { envelope: envelope('1') } })
    await app.receive({ runtime_config: runtimeConfig('me') })
    await setTab('peers')
    await app.run(() => app.props('PeersTab').onRequestConnect?.('1.1.1.1:1'))
    await app.receive({ connection_error: { hostname: '1.1.1.1:1', message: 'x', stack: '', status: 500 } })
    await setTab('search')
    await app.run(() => app.props('SearchTab').setSearchQuery('x'))
    await app.advance(60_000)
    expect(app.browser.sockets).toHaveLength(1)
    expect(app.socket().readyState).toBe(1)
  })

  it('stops everything on unmount', async () => {
    await start()
    const socket = app.socket()
    await app.unmount()
    expect(socket.readyState).toBe(3)
    expect(app.browser.listeners.size).toBe(0)
    await app.close()
    await app.advance(60_000)
    expect(app.browser.sockets).toHaveLength(1)
  })

  it('closes a socket that opens after unmount without using it', async () => {
    await mount()
    const socket = app.socket()
    await app.unmount()
    expect(await app.open()).toEqual([])
    expect(socket.readyState).toBe(3)
  })
})

describe('incoming messages', () => {
  it('answers a ping with its own nonce', async () => {
    await start()
    await app.receive({ nonce: 7, ping: { peers: [], time: 1 } })
    expect(sent()).toEqual([{ nonce: 7, pong: { time: Date.now() } }])
    expect(logs()).toHaveLength(2)
  })

  it('reloads the page on refresh_ui', async () => {
    await start()
    await app.receive({ nonce: 1, refresh_ui: 'peer_connected' })
    expect(app.browser.reloads).toBe(1)
    expect(logs().at(-1)).toBe('INFO Received refresh_ui from backend. Reloading UI...')
  })

  it('logs events, keeping stacks and the newest 200 entries', async () => {
    await start()
    await app.receive({ log_event: { lv: 'WARN', m: 'careful', stack: 'at x' } })
    expect(app.props('ActivityFeed').eventLog.at(-1)).toEqual({ lv: 'WARN', m: 'careful', stack: 'at x', t: '03:04:05' })
    for (let index = 0; index < 205; index += 1) await app.receive({ log_event: { lv: 'INFO', m: `event ${index}` } })
    expect(app.props('ActivityFeed').eventLog).toHaveLength(200)
    expect(app.props('ActivityFeed').eventLog.at(-1)).toEqual({ lv: 'INFO', m: 'event 204', t: '03:04:05' })
  })

  it('logs the start of anything it does not recognise', async () => {
    await start()
    const unknown = JSON.stringify({ unknown: 'x'.repeat(100) })
    await app.receive(unknown)
    await app.receive({ nonce: 99, response: [] })
    await app.receive({ ping: { time: 1 } })
    expect(logs().slice(2)).toEqual([`DEBUG WS msg: ${unknown.slice(0, 80)}`, 'DEBUG WS msg: {"nonce":99,"response":[]}', 'DEBUG WS msg: {"ping":{"time":1}}'])
  })

  it('survives messages it cannot parse or apply', async () => {
    await start()
    const broken = `{${'x'.repeat(100)}`
    await app.receive(broken)
    await app.receive('null')
    await app.receive({ log_event: { lv: 'INFO', m: 'still here' } })
    expect(logs().slice(2)).toEqual([`WARN Unparseable message: ${broken.slice(0, 60)}`, 'WARN Unparseable message: null', 'INFO still here'])
    expect(consoleError).toHaveBeenCalledTimes(2)
  })

  it.each<[name: string, message: Json, expected: string]>([
    ['runtime_config before log_event', { log_event: { lv: 'INFO', m: 'logged' }, runtime_config: runtimeConfig('me') }, 'INFO WebSocket connected'],
    ['ping before log_event', { log_event: { lv: 'INFO', m: 'logged' }, nonce: 1, ping: {} }, 'INFO WebSocket connected'],
    ['search_history before log_event', { log_event: { lv: 'INFO', m: 'logged' }, search_history: [] }, 'INFO WebSocket connected'],
    ['refresh_ui before connection_error', { connection_error: { hostname: 'h:1', message: 'm', stack: '', status: 1 }, refresh_ui: 'x' }, 'INFO Received refresh_ui from backend. Reloading UI...'],
    ['connection_error before config_error', { config_error: 'bad', connection_error: { hostname: 'h:1', message: 'm', stack: '', status: 1 } }, 'ERROR Connection error for h:1: m'],
    ['log_event before config_error', { config_error: 'bad', log_event: { lv: 'INFO', m: 'logged' } }, 'INFO logged'],
    ['config_error before peer_stats', { config_error: 'bad', peer_stats: { address: ALICE } }, 'ERROR Config update failed: bad'],
  ])('handles one kind per message: %s', async (_name, message, expected) => {
    await start()
    await app.receive(message)
    expect(logs().at(-1)).toBe(expected)
  })

  it('accepts peer_stats before any peer page was opened', async () => {
    await start()
    const consoleWarn = spyOn(console, 'warn').mockImplementation(() => undefined)
    await app.receive({ nonce: 1, peer_stats: { address: ALICE } })
    expect(consoleWarn).toHaveBeenCalledTimes(1)
    consoleWarn.mockRestore()
    expect(logs()).toHaveLength(2)
  })

  it('hands peer_stats to the open peer page', async () => {
    await start('/peers')
    await app.receive({ stats_peers: [peer(ALICE, connection())] })
    await app.run(() => app.props('Sidebar').onSelectPeer({ ...peer(ALICE, connection()), activity: [], country: 'N/A' }))
    expect(sent().map(withoutNonce)).toEqual([{ peer_stats: { address: ALICE } }])
    await app.receive({ nonce: lastNonce(), peer_stats: { address: ALICE, peerPlugins: ['PluginOfAlice'], sharedPlugins: [], totalMatches: 3, totalMismatches: 1, votes: { albums: 0, artists: 0, tracks: 0 } } })
    expect(app.text()).toContain('PluginOfAlice')
    expect(logs()).toHaveLength(2)
  })
})

describe('messages', () => {
  const messages = () => app.props('MessagesTab').messages.map(({ sig }) => sig)
  const unread = () => app.props('Sidebar').unreadMessages

  it('merges history and live messages in time order without duplicates', async () => {
    await start('/messages')
    await app.receive({ stats: nodeStats() })
    await app.receive({ message_history: [envelope('3', { timestamp: 300 }), envelope('1', { timestamp: 100 })] })
    await app.receive({ message: { envelope: envelope('2', { timestamp: 200 }), hops: 0 } })
    await app.receive({ message: { envelope: envelope('3', { timestamp: 300 }), hops: 1 } })
    await app.receive({ message_history: [envelope('1'), envelope('4', { timestamp: 50 })] })
    expect(messages()).toEqual(['4', '1', '2', '3'])
  })

  it('merges messages that arrive before React renders', async () => {
    await start('/messages')
    await app.run(() => {
      for (const sig of ['1', '2', '3']) app.socket().onmessage?.({ data: JSON.stringify({ message: { envelope: envelope(sig, { to: GLOBAL }) } }) })
    })
    expect(messages()).toEqual(['1', '2', '3'])
  })

  it('accepts live messages for the global chat and this node only', async () => {
    await start('/messages')
    await app.receive({ stats: nodeStats() })
    await app.receive({ message: { envelope: envelope('global', { to: GLOBAL }) } })
    await app.receive({ message: { envelope: envelope('mine') } })
    await app.receive({ message: { envelope: envelope('other', { to: BOB }) } })
    await app.receive({ message: { hops: 0 } })
    expect(messages()).toEqual(['global', 'mine'])
    expect(logs()).toHaveLength(2)
  })

  it('holds direct messages until this node knows its own address', async () => {
    await start('/messages')
    await app.receive({ message: { envelope: envelope('mine') } })
    await app.receive({ message: { envelope: envelope('other', { to: BOB }) } })
    expect(messages()).toEqual([])
    await app.receive({ stats_self: nodeStats().self })
    expect(messages()).toEqual(['mine'])
  })

  it('counts unread messages from others, by conversation', async () => {
    await start()
    await app.receive({ message_history: [
      envelope('a1', { timestamp: 100 }),
      envelope('a2', { timestamp: 200 }),
      envelope('b1', { from: BOB, timestamp: 100 }),
      envelope('g1', { from: BOB, timestamp: 100, to: GLOBAL }),
      envelope('own', { from: OWN, timestamp: 300, to: ALICE }),
    ] })
    expect(unread()).toBe(0)
    await app.receive({ stats: nodeStats() })
    expect(unread()).toBe(4)

    await app.receive({ message_read_state: { [ALICE]: 100 } })
    expect(unread()).toBe(3)
    // An older or missing timestamp from the node must not make read messages unread again.
    await app.receive({ message_read_state: { [ALICE]: 50, [GLOBAL]: 100 } })
    expect(unread()).toBe(2)
  })

  it('marks a conversation read once when it is opened', async () => {
    await start('/messages')
    await app.receive({ stats: nodeStats() })
    await app.receive({ message_history: [envelope('1', { timestamp: 100 }), envelope('2', { timestamp: 200 })] })
    await app.run(() => app.props('MessagesTab').onSelectAddress(ALICE))
    expect(unread()).toBe(0)
    expect(sent().map(withoutNonce)).toEqual([{ mark_message_read: { conversation: ALICE, timestamp: 200 } }])

    await app.run(() => { for (const timestamp of [0, -1, Number.NaN]) app.props('MessagesTab').onMarkRead(ALICE, timestamp) })
    expect(sent()).toHaveLength(1)
  })

  it('sends a message', async () => {
    await start('/messages')
    await app.run(() => app.props('MessagesTab').sendMessage(ALICE, 'hello'))
    expect(sent().map(withoutNonce)).toEqual([{ send_message: { payload: 'hello', to: ALICE } }])
  })

  it('shows a sent direct message once, as soon as the node echoes it, and not as unread', async () => {
    await start('/messages')
    await app.receive({ stats: nodeStats() })
    await app.run(() => app.props('MessagesTab').sendMessage(ALICE, 'hello'))
    const echo = envelope('sent', { from: OWN, payload: 'hello', to: ALICE })
    await app.receive({ message: { envelope: echo, hops: 0 }, nonce: 9 })
    expect(messages()).toEqual(['sent'])
    expect(unread()).toBe(0)

    // The same message again: relayed back by a peer, then in the history after a reconnect.
    await app.receive({ message: { envelope: echo, hops: 2 }, nonce: 10 })
    await app.receive({ message_history: [echo] })
    expect(messages()).toEqual(['sent'])
    expect(unread()).toBe(0)
  })

  it('holds the echo of a sent message until this node knows its own address', async () => {
    await start('/messages')
    await app.receive({ message: { envelope: envelope('sent', { from: OWN, timestamp: 200, to: ALICE }), hops: 0 } })
    await app.receive({ message: { envelope: envelope('received', { timestamp: 100 }), hops: 0 } })
    await app.receive({ message: { envelope: envelope('other', { to: BOB }), hops: 1 } })
    expect(messages()).toEqual([])
    await app.receive({ stats_self: nodeStats().self })
    expect(messages()).toEqual(['received', 'sent'])
    expect(unread()).toBe(1)
  })

  it.each([
    ['stats_dht_nodes', ['1.1.1.1:1']],
    ['stats_peer_connected', peer(BOB)],
    ['stats_peers', [peer(BOB)]],
  ])('keeps direct messages when %s arrives before this node\'s own address', async (kind, payload) => {
    await start('/messages')
    await app.receive({ message: { envelope: envelope('before', { timestamp: 100 }) } })
    await app.receive({ [kind]: payload })
    await app.receive({ message: { envelope: envelope('after', { timestamp: 200 }) } })
    await app.receive({ message: { envelope: envelope('other', { to: BOB }) } })
    expect(messages()).toEqual([])
    await app.receive({ stats_self: nodeStats().self })
    expect(messages()).toEqual(['before', 'after'])
    expect(unread()).toBe(2)
  })

  it('does not count own messages as unread before this node knows its own address', async () => {
    await start('/messages')
    await app.receive({ stats_dht_nodes: ['1.1.1.1:1'] })
    await app.receive({ message_history: [envelope('own', { from: OWN, to: ALICE })] })
    expect(unread()).toBe(0)
    await app.receive({ stats_self: nodeStats().self })
    expect(unread()).toBe(0)
  })
})

describe('node stats', () => {
  const known = () => app.props('OverviewTab').peers.map(({ address }) => address)

  it('shows confidences as percentages, like those of search results', async () => {
    await start()
    expect(app.text()).toContain('Avg ConfidenceN/A')
    await app.receive({ stats: nodeStats({ peers: { ...nodeStats().peers, known: [peer(ALICE, connection({ confidence: 1 })), peer(BOB, connection({ address: BOB, confidence: 0.52 }))] } }) })
    // The average, then the peer list.
    expect(app.text()).toContain('Avg Confidence76.0%')
    expect(app.text().match(/\d+\.\d%/gu)).toEqual(['76.0%', '100.0%', '52.0%'])
  })

  it('applies full stats', async () => {
    await start()
    await app.receive({ stats: nodeStats({ dhtNodes: ['1.1.1.1:1', '2.2.2.2:2'], peers: { ...nodeStats().peers, known: [peer(ALICE, connection()), peer(BOB)] } }) })
    expect(app.props('OverviewTab').peers).toEqual([{ ...peer(ALICE, connection()), activity: [], country: 'N/A' }, { activity: [], address: BOB, country: 'N/A' }] as never)
    expect(app.props('StatusBar').dhtNodes).toEqual([{ country: 'N/A', host: '1.1.1.1:1' }, { country: 'N/A', host: '2.2.2.2:2' }])
    expect(app.props('Sidebar').stats?.self.address).toBe(OWN)
    await setTab('dht')
    expect(app.props('DhtTab').dhtNodeCounts).toEqual([2])
  })

  it('merges partial stats into what it already has', async () => {
    await start()
    await app.receive({ stats: nodeStats({ dhtNodes: ['1.1.1.1:1'], peers: { ...nodeStats().peers, known: [peer(ALICE)] } }) })
    await app.receive({ stats_votes: { peers: { plugins: ['P'], pluginVotes: {}, votes: { albums: 1, artists: 2, tracks: 3 } }, self: { pluginVotes: {}, votes: { albums: 4, artists: 5, tracks: 6 } } } })
    await app.receive({ stats_self: { ...nodeStats().self, hostname: 'new.test:1' } })
    await app.receive({ stats_peers: [peer(BOB)] })
    await app.receive({ stats_dht_nodes: ['2.2.2.2:2', '3.3.3.3:3'] })
    expect(app.props('OverviewTab').stats).toMatchObject({
      dhtNodes: ['2.2.2.2:2', '3.3.3.3:3'],
      peers: { known: [{ address: BOB }], plugins: ['P'], votes: { albums: 1, artists: 2, tracks: 3 } },
      self: { address: OWN, hostname: 'new.test:1' },
    })
    expect(known()).toEqual([BOB])
    await setTab('dht')
    // One sample per message that carries DHT nodes, not one per message.
    expect(app.props('DhtTab').dhtNodeCounts).toEqual([1, 2])
  })

  it('puts a newly connected peer first and replaces its old entry', async () => {
    await start()
    await app.receive({ stats_peers: [peer(ALICE), peer(BOB)] })
    await app.receive({ stats_peer_connected: peer(BOB, connection({ address: BOB, username: 'bob' })) })
    expect(known()).toEqual([BOB, ALICE])
    expect(app.props('OverviewTab').peers[0]?.connection?.username).toBe('bob')
    await app.receive({ stats_peer_connected: { ...peer(ALICE, connection()), auth: { hostname: '1.1.1.1:1', userAgent: 'x', username: 'alice (verified)' } } })
    await app.receive({ stats_peer_connected: peer('0xc') })
    expect(logs().slice(2)).toEqual(['INFO Peer connected: bob', 'INFO Peer connected: alice (verified)', 'INFO Peer connected: 0xc'])
  })

  it('adds a connected DHT node once', async () => {
    await start('/dht')
    await app.receive({ stats_dht_node_connected: '1.1.1.1:1' })
    await app.receive({ stats_dht_node_connected: '2.2.2.2:2' })
    await app.receive({ stats_dht_node_connected: '1.1.1.1:1' })
    expect(app.props('DhtTab').dhtNodes.map(({ host }) => host)).toEqual(['1.1.1.1:1', '2.2.2.2:2'])
    expect(app.props('DhtTab').dhtNodeCounts).toEqual([1, 2])
    expect(logs().slice(2)).toEqual(['INFO DHT node connected: 1.1.1.1:1', 'INFO DHT node connected: 2.2.2.2:2', 'INFO DHT node connected: 1.1.1.1:1'])
  })

  it('keeps as many DHT node counts as the chart has labels', async () => {
    await start('/dht')
    const labels = app.props('DhtTab').tLabels.length
    const hosts = Array.from({ length: labels + 2 }, (_, index) => `1.1.1.1:${index + 1}`)
    for (const host of hosts) await app.receive({ stats_dht_node_connected: host })
    expect(app.props('DhtTab').dhtNodeCounts).toEqual(Array.from({ length: labels }, (_, index) => index + 3))
    expect(app.props('DhtTab').dhtNodes).toHaveLength(hosts.length)
  })

  it.each(['stats', 'stats_self'] as const)('counts uptime every second from %s', async (kind) => {
    await start()
    await app.advance(1000)
    expect(app.props('StatusBar').uptime).toBe(0)
    await app.receive({ [kind]: kind === 'stats' ? nodeStats() : nodeStats().self })
    await app.advance(1000)
    expect(app.props('StatusBar').uptime).toBe(91)
    await app.advance(5000)
    expect(app.props('StatusBar').uptime).toBe(96)
  })

  it('filters peers and lists the most informative ones first', async () => {
    await start('/peers')
    const alice = peer(ALICE, connection({ latency: 5 }))
    const bob: ApiPeer = { ...peer(BOB), auth: { hostname: '2.2.2.2:2', userAgent: 'x', username: 'bob' } }
    await app.receive({ stats_peers: [peer('0x1'), peer('0x2', connection()), bob, alice] })
    const sorted = () => app.props('PeersTab').sorted.map(({ address }) => address)
    expect(sorted()).toEqual([ALICE, BOB, '0x2', '0x1'])
    await app.run(() => app.props('PeersTab').setFilter('connected'))
    expect(sorted()).toEqual([ALICE, '0x2'])
    await app.run(() => app.props('PeersTab').setFilter('disconnected'))
    expect(sorted()).toEqual([BOB, '0x1'])
    expect(app.props('PeersTab').peers).toHaveLength(4)
  })
})

describe('network pulse', () => {
  const T0 = Date.UTC(2026, 0, 2)
  const points = () => app.props('OverviewTab').bwHistory

  it('turns running totals into per-sample transfer', async () => {
    await start()
    await app.receive({ stats_pulse: { history: [pulse(T0, 100, 10), pulse(T0 + 30_000, 150, 30)], latest: pulse(T0 + 60_000, 175, 30) } })
    expect(points()).toEqual([{ dl: 0, t: T0, ul: 0 }, { dl: 50, t: T0 + 30_000, ul: 20 }, { dl: 25, t: T0 + 60_000, ul: 0 }])
  })

  it('appends a lone latest sample and replaces everything when history arrives', async () => {
    await start()
    await app.receive({ stats_pulse: { latest: pulse(T0, 100, 100) } })
    await app.receive({ stats_pulse: { history: [], latest: pulse(T0 + 1000, 130, 101) } })
    expect(points()).toEqual([{ dl: 0, t: T0, ul: 0 }, { dl: 30, t: T0 + 1000, ul: 1 }])
    await app.receive({ stats_pulse: { history: [pulse(T0 + 5000, 500, 500)] } })
    expect(points()).toEqual([{ dl: 0, t: T0 + 5000, ul: 0 }])
    await app.receive({ stats_pulse: { latest: pulse(T0 + 6000, 507, 501) } })
    expect(points().at(-1)).toEqual({ dl: 7, t: T0 + 6000, ul: 1 })
  })

  it('never shows negative transfer after the totals reset', async () => {
    await start()
    await app.receive({ stats_pulse: { history: [pulse(T0, 100, 100), pulse(T0 + 1000, 5, 5)], latest: pulse(T0 + 2000, 1, 9) } })
    expect(points().slice(1)).toEqual([{ dl: 0, t: T0 + 1000, ul: 0 }, { dl: 0, t: T0 + 2000, ul: 4 }])
  })

  it('uses the current time for a sample without a valid timestamp', async () => {
    await start()
    await app.receive({ stats_pulse: { history: [{ ...pulse(T0, 1, 1), timestamp: 'bad' }], latest: { ...pulse(T0, 2, 2), timestamp: '' } } })
    expect(points().map(({ t }) => t)).toEqual([Date.now(), Date.now()])
  })

  it('drops samples older than six hours', async () => {
    await start()
    const hour = 3_600_000
    await app.receive({ stats_pulse: { history: [pulse(T0, 1, 1), pulse(T0 + hour, 2, 2), pulse(T0 + (6 * hour), 3, 3)] } })
    expect(points()).toHaveLength(3)
    await app.receive({ stats_pulse: { latest: pulse(T0 + (7 * hour), 4, 4) } })
    expect(points().map(({ t }) => t)).toEqual([T0 + hour, T0 + (6 * hour), T0 + (7 * hour)])
  })
})

describe('settings', () => {
  const settings = () => app.props('SettingsTab')
  const startSettings = async () => {
    await start('/settings')
    await app.receive({ runtime_config: runtimeConfig('before') })
  }
  const requests = [
    ['save', () => settings().onSave({ config: { telemetry: true } }), { update_config: { config: { telemetry: true } } }, 'Settings request timed out'],
    ['purge', () => settings().onPurgePeerCache(), { purge_peer_cache: true }, 'Peer cache purge timed out'],
  ] as const

  it('shows the config the node sends', async () => {
    await start('/settings')
    expect(settings()).toMatchObject({ config: null, isLoading: true })
    await app.receive({ nonce: 1, runtime_config: runtimeConfig('me') })
    expect(settings()).toMatchObject({ config: { desired: { node: { username: 'me' } } }, error: null, isLoading: false })
  })

  it('loads again after a reconnect, keeping the config it had', async () => {
    await startSettings()
    await app.close()
    await app.advance(5000)
    expect(settings().isLoading).toBe(false)
    await app.open()
    expect(settings()).toMatchObject({ config: { desired: { node: { username: 'before' } } }, isLoading: true })
  })

  it('refreshes on request', async () => {
    await startSettings()
    await app.run(() => settings().onRefresh())
    expect(sent().map(withoutNonce)).toEqual([{ get_config: true }])
    expect(settings().isLoading).toBe(true)
    await app.receive({ nonce: lastNonce(), runtime_config: runtimeConfig('after') })
    expect(settings()).toMatchObject({ config: { desired: { node: { username: 'after' } } }, isLoading: false })
  })

  it('saves and shows the config the node answers with', async () => {
    await startSettings()
    const save = await track(requests[0][1])
    expect(sent().map(withoutNonce)).toEqual([requests[0][2]])
    await app.receive({ nonce: lastNonce(), runtime_config_updated: runtimeConfig('after') })
    expect(save.outcome).toBe('resolved')
    expect(settings().config?.desired.node.username).toBe('after')
    await app.advance(10_000)
    expect(logs()).toHaveLength(2)
  })

  it('purges the peer cache', async () => {
    await startSettings()
    const purge = await track(requests[1][1])
    expect(sent().map(withoutNonce)).toEqual([requests[1][2]])
    await app.receive({ nonce: lastNonce(), peer_cache_purged: true })
    expect(purge.outcome).toBe('resolved')
    expect(logs()).toHaveLength(2)
  })

  it.each(requests)('%s: a config_error with its nonce rejects it and is not logged', async (_name, request) => {
    await startSettings()
    const call = await track(request)
    await app.receive({ config_error: 'not allowed', nonce: lastNonce() })
    expect(call.outcome).toBe('rejected: not allowed')
    expect(settings().config?.desired.node.username).toBe('before')
    expect(logs()).toHaveLength(2)
  })

  it.each(requests)('%s: a config_error for something else is logged and leaves it pending', async (_name, request) => {
    await startSettings()
    const call = await track(request)
    await app.receive({ config_error: 'other', nonce: lastNonce() + 1 })
    await app.receive({ config_error: 'no nonce' })
    expect(call.outcome).toBe('pending')
    expect(logs().slice(2)).toEqual(['ERROR Config update failed: other', 'ERROR Config update failed: no nonce'])
  })

  it.each(requests)('%s: gives up after 10s and ignores a late answer', async (_name, request, _message, timeout) => {
    await startSettings()
    const call = await track(request)
    await app.advance(9999)
    expect(call.outcome).toBe('pending')
    await app.advance(1)
    expect(call.outcome).toBe(`rejected: ${timeout}`)
    await app.receive({ config_error: 'late', nonce: lastNonce() })
    expect(logs().at(-1)).toBe('ERROR Config update failed: late')
  })

  it('does not take the other request\'s answer for its own', async () => {
    await startSettings()
    const save = await track(requests[0][1])
    const saveNonce = lastNonce()
    const purge = await track(requests[1][1])
    await app.receive({ nonce: saveNonce, peer_cache_purged: true })
    await app.receive({ nonce: lastNonce(), runtime_config_updated: runtimeConfig('wrong') })
    expect([save.outcome, purge.outcome]).toEqual(['pending', 'pending'])
    await app.receive({ config_error: 'save failed', nonce: saveNonce })
    expect([save.outcome, purge.outcome]).toEqual(['rejected: save failed', 'pending'])
  })

  it.each([[requests[0], 'rejected: Missing settings payload'], [requests[1], 'resolved']] as const)('treats an empty config_error as an answer without a payload', async ([, request], expected) => {
    await startSettings()
    const call = await track(request)
    await app.receive({ config_error: '', nonce: lastNonce() })
    expect(call.outcome).toBe(expected)
  })

  it('shows a restart until the connection has dropped and come back', async () => {
    await startSettings()
    await app.run(() => settings().onRestart())
    expect(sent().map(withoutNonce)).toEqual([{ restart: true }])
    await app.advance(1)
    expect(settings().isRestarting).toBe(true)
    await app.close()
    await app.advance(5000)
    expect(settings().isRestarting).toBe(true)
    await app.open()
    await app.advance(0)
    expect(settings().isRestarting).toBe(false)
  })
})

describe('search', () => {
  const search = () => app.props('SearchTab')
  const query = async (text: string) => {
    await app.run(() => search().setSearchQuery(text))
    await app.run(() => search().onSearch())
  }

  const artist = { confidence: 1, external_urls: {}, followers: 1, genres: ['house'], id: 'a1', image_url: 'a.png', name: 'Daft Punk', plugin_id: 'P', popularity: 1, soul_id: 's1' }

  it('sends the trimmed query, shows the results and refreshes the history', async () => {
    await start('/search/tracks')
    await query('  daft punk ')
    expect(sent().map(withoutNonce)).toEqual([{ request: { query: 'daft punk', type: 'tracks' } }])
    expect(search()).toMatchObject({ searchError: null, searchLoading: true, searchResults: null })

    await app.receive({ nonce: lastNonce() + 1, response: ['someone else'] })
    expect(search().searchLoading).toBe(true)
    await app.receive({ nonce: lastNonce(), response: [] })
    expect(search()).toMatchObject({ searchError: null, searchLoading: false, searchResults: [] })
    expect(search().searchElapsed).toBeGreaterThanOrEqual(0)
    expect(sent().slice(1).map(withoutNonce)).toEqual([{ search_history: 'get' }])
    await app.advance(30_000)
    expect(search().searchError).toBeNull()
  })

  it('ignores a blank query', async () => {
    await start('/search')
    await query('   ')
    expect(sent()).toEqual([])
    expect(search().searchLoading).toBe(false)
  })

  it('gives up after 30s and ignores a late answer', async () => {
    await start('/search')
    await query('slow')
    await app.advance(29_999)
    expect(search().searchLoading).toBe(true)
    await app.advance(1)
    expect(search()).toMatchObject({ searchError: 'Search timed out after 30s', searchLoading: false })
    await app.receive({ nonce: lastNonce(), response: [] })
    expect(search().searchResults).toBeNull()
  })

  it('cancels the pending search timeout on unmount', async () => {
    await start('/search')
    const timers = spyOn(globalThis, 'setTimeout')
    const cleared = spyOn(globalThis, 'clearTimeout')
    try {
      await query('slow')
      expect(search().searchLoading).toBe(true)
      const index = timers.mock.calls.findIndex(([, delay]) => delay === 30_000)
      expect(index).toBeGreaterThanOrEqual(0)
      const timer = timers.mock.results[index]?.value
      await app.unmount()
      expect(cleared).toHaveBeenCalledWith(timer)
    } finally {
      timers.mockRestore()
      cleared.mockRestore()
    }
  })

  it('edits the search history through the node', async () => {
    await start('/search')
    const entry: SearchHistoryEntry = { id: 4, query: 'q', resultCount: 1, timestamp: 1, type: 'albums' }
    await app.receive({ search_history: [entry] })
    expect(search().searchHistory).toEqual([entry])

    let stopped = 0
    await app.run(() => search().setShowHistory(true))
    await app.run(() => search().onRemoveHistory(entry, { stopPropagation: () => { stopped += 1 } } as React.MouseEvent))
    expect(search().showHistory).toBe(true)
    await app.run(() => search().onClearHistory())
    expect(search().showHistory).toBe(false)
    expect(stopped).toBe(1)
    expect(sent().map(withoutNonce)).toEqual([{ search_history: { remove: 4 } }, { search_history: 'clear' }])
  })

  it('fills in the search from a history entry', async () => {
    await start('/search')
    await app.run(() => search().setShowHistory(true))
    await app.run(() => search().onHistorySelect({ id: 4, query: 'daft', resultCount: 1, timestamp: 1, type: 'albums' }))
    expect(search()).toMatchObject({ searchQuery: 'daft', searchType: 'albums', showHistory: false })
    expect(app.url()).toBe('/search/albums')
  })

  describe('picking a search from the history', () => {
    const PICKED: SearchHistoryEntry = { id: 4, query: 'discovery', resultCount: 1, timestamp: 1, type: 'albums' }
    const pick = async () => {
      await app.run(() => search().onHistorySelect(PICKED))
      await app.advance(0)
    }
    const requested = () => sent().map(withoutNonce).filter(message => 'request' in message)

    it.each(['', 'previous'])('searches for it once, with its type, when the query was "%s"', async (previous) => {
      await start('/search/artists')
      await app.run(() => search().setSearchQuery(previous))
      await pick()
      expect(requested()).toEqual([{ request: { query: 'discovery', type: 'albums' } }])
      expect(search()).toMatchObject({ searchLoading: true, searchQuery: 'discovery', searchType: 'albums' })
      await app.receive({ nonce: lastNonce(), response: [] })
      expect(search()).toMatchObject({ searchLoading: false, searchResults: [] })
    })

    it('ignores the answer and the timeout of the search it replaces', async () => {
      await start('/search/artists')
      await query('slow')
      const replaced = lastNonce()
      await app.advance(20_000)
      await pick()
      const picked = lastNonce()
      await app.receive({ nonce: replaced, response: [artist] })
      expect(search()).toMatchObject({ searchLoading: true, searchResults: null })
      await app.advance(10_000)
      expect(search()).toMatchObject({ searchError: null, searchLoading: true })
      await app.receive({ nonce: picked, response: [] })
      expect(search()).toMatchObject({ searchLoading: false, searchResults: [] })
    })

    it('closes the details of a result of the previous search', async () => {
      await start('/search/artists')
      await query('daft punk')
      await app.receive({ nonce: lastNonce(), response: [artist] })
      await app.receive({ search_history: [PICKED] })
      await app.click('Daft Punk')
      expect(app.text()).toContain('✕ Close')
      await app.run(() => search().setShowHistory(true))
      await app.click('discovery')
      await app.receive({ nonce: lastNonce(), response: [] })
      expect(app.text()).toContain('No results found')
      expect(app.text()).not.toContain('✕ Close')
    })

    it('shows an error instead of the previous results while the socket is closed', async () => {
      await start('/search/artists')
      await query('daft punk')
      await app.receive({ nonce: lastNonce(), response: [artist] })
      await app.close()
      await pick()
      expect(search()).toMatchObject({ searchError: 'WebSocket not connected', searchLoading: false, searchResults: null, searchType: 'albums' })
    })
  })

  describe('changing the type', () => {
    const IDLE = { searchElapsed: null, searchError: null, searchLoading: false, searchResults: null }
    /** What the page says about a search, whichever search that is. */
    const reported = () => ['Daft Punk', 'No results found', 'timed out'].filter(text => app.text().includes(text))
    const startSearch = async (path: string) => {
      await start(path)
      await query('daft')
      return lastNonce()
    }
    const changes: [clicks: string[], type: SearchType][] = [
      [['Tracks'], 'tracks'],
      [['Albums', 'Tracks', 'Artist.albums'], 'artist.albums'],
      [['Tracks', 'Albums', 'Artists'], 'artists'],
    ]

    describe.each(changes)('to %j while a search is running', (clicks, type) => {
      const abandon = async () => {
        const nonce = await startSearch('/search/artists')
        for (const label of clicks) await app.click(label)
        return nonce
      }

      it.each([['results', [artist]], ['empty answer', []]])('ignores its late %s', async (_name, response) => {
        const nonce = await abandon()
        const requests = sent().length
        await app.receive({ nonce, response })
        expect(search()).toMatchObject({ ...IDLE, searchType: type })
        expect(reported()).toEqual([])
        expect(sent()).toHaveLength(requests)
      })

      it('ignores the timeout', async () => {
        await abandon()
        await app.advance(30_000)
        expect(search()).toMatchObject(IDLE)
        expect(reported()).toEqual([])
      })

      it('can search again at once, undisturbed by the abandoned search', async () => {
        const abandoned = await abandon()
        expect(search()).toMatchObject({ ...IDLE, searchType: type })
        await app.advance(20_000)
        await app.click('SEARCH →')
        const nonce = lastNonce()
        expect(sent().at(-1)).toEqual({ nonce, request: { query: 'daft', type } })
        await app.receive({ nonce: abandoned, response: [artist] })
        await app.advance(10_000)
        expect(search()).toMatchObject({ ...IDLE, searchLoading: true })
        await app.receive({ nonce, response: [] })
        expect(search()).toMatchObject({ searchError: null, searchLoading: false, searchResults: [] })
      })
    })

    it('with Back does not show the results, or the details of one, as the other type', async () => {
      const nonce = await startSearch('/search/artists')
      await app.receive({ nonce, response: [artist] })
      await app.click('Daft Punk')
      expect(app.text()).toContain('✕ Close')
      await app.goTo('/search/tracks')
      expect(search()).toMatchObject({ ...IDLE, searchType: 'tracks' })
      expect(reported()).toEqual([])
    })

    const finishes: [name: string, finish: (nonce: number) => Promise<void>][] = [
      ['answer', (nonce) => app.receive({ nonce, response: [artist] })],
      ['timeout', () => app.advance(30_000)],
    ]
    it.each(finishes)('with Back while a search is running does not display its late %s under the other type', async (_name, finish) => {
      const nonce = await startSearch('/search/artists')
      await app.goTo('/search/albums')
      await finish(nonce)
      expect(search()).toMatchObject({ ...IDLE, searchType: 'albums' })
      expect(reported()).toEqual([])
    })

    it.each([
      ['reply before returning', true, (nonce: number) => app.receive({ nonce, response: [artist] })],
      ['empty reply after returning', false, (nonce: number) => app.receive({ nonce, response: [] })],
      ['timeout before returning', true, () => app.advance(30_000)],
      ['timeout after returning', false, () => app.advance(30_000)],
    ] as const)('with Back then Forward leaves the abandoned search idle (%s)', async (_name, finishFirst, finish) => {
      const nonce = await startSearch('/search/artists')
      const requests = sent().length
      await app.goTo('/search/albums')
      if (finishFirst) await finish(nonce)
      await app.goTo('/search/artists')
      // Capture the state before delivering an answer that reaches the original page.
      const onReturn = search()
      if (!finishFirst) await finish(nonce)
      expect(onReturn).toMatchObject({ ...IDLE, searchType: 'artists' })
      expect(search()).toMatchObject(IDLE)
      expect(reported()).toEqual([])
      expect(sent()).toHaveLength(requests)
    })

    it('shows completed results again when history returns to their type', async () => {
      const nonce = await startSearch('/search/artists')
      await app.receive({ nonce, response: [artist] })
      await app.goTo('/search/albums')
      expect(reported()).toEqual([])
      await app.goTo('/search/artists')
      expect(search()).toMatchObject({ searchLoading: false, searchResults: [artist] })
      expect(reported()).toEqual(['Daft Punk'])
    })

    it('with Back does not show the results as the other type when the next search cannot be sent', async () => {
      const nonce = await startSearch('/search/artists')
      await app.receive({ nonce, response: [artist] })
      await app.goTo('/search/albums')
      await app.close()
      await app.click('SEARCH →')
      expect(search()).toMatchObject({ ...IDLE, searchError: 'WebSocket not connected' })
      expect(reported()).toEqual([])
    })

    it('to that of a history entry abandons the running search even if the new one cannot be sent', async () => {
      await startSearch('/search/artists')
      await app.close()
      await app.run(() => search().onHistorySelect({ id: 4, query: 'discovery', resultCount: 1, timestamp: 1, type: 'albums' }))
      const failed = { ...IDLE, searchError: 'WebSocket not connected', searchType: 'albums' }
      expect(search()).toMatchObject(failed)
      await app.advance(30_000)
      expect(search()).toMatchObject(failed)
    })
  })

  it('plays one preview at a time', async () => {
    await start('/search')
    const { audio } = app.browser
    await app.run(() => search().onTogglePlay('a', 'a.mp3'))
    await app.run(() => search().onTogglePlay('b', 'b.mp3'))
    expect(audio.map(({ playing, url }) => ({ playing, url }))).toEqual([{ playing: false, url: 'a.mp3' }, { playing: true, url: 'b.mp3' }])
    expect(search().playingId).toBe('b')
    await app.run(() => search().onTogglePlay('b', 'b.mp3'))
    expect(audio[1]?.playing).toBe(false)
    expect(search().playingId).toBeNull()
    await app.run(() => search().onTogglePlay('c', 'c.mp3'))
    await app.run(() => audio[2]?.onended?.())
    expect(search().playingId).toBeNull()
  })
})

describe('connecting to a peer', () => {
  const HOST = '9.9.9.9:4545'
  const attempts = () => app.props('PeersTab').connectionAttempts
  const connect = async (hostname: `${string}:${number}` = HOST) => {
    await app.run(() => app.props('PeersTab').onRequestConnect?.(hostname))
    return lastNonce()
  }
  const failure = { hostname: HOST, message: 'refused', stack: 'at backend', status: 500 } as const

  it('sends the request and lists the attempt as pending', async () => {
    await start('/peers')
    const nonce = await connect()
    expect(sent()).toEqual([{ connect_peer: { hostname: HOST }, nonce }])
    expect(attempts()).toEqual([{ hostname: HOST, nonce, startedAt: Date.now(), state: 'pending' }])
    expect(logs().at(-1)).toBe(`INFO Requesting connection to ${HOST}...`)
  })

  it.each([['number', (nonce: number) => nonce], ['numeric string', String]] as const)('fails the attempt whose nonce matches (%s)', async (_name, toNonce) => {
    await start('/peers')
    const first = await connect()
    const second = await connect()
    await app.receive({ connection_error: failure, nonce: toNonce(first) })
    expect(attempts()).toMatchObject([{ nonce: second, state: 'pending' }, { error: failure, nonce: first, state: 'failed', timedOut: false }])
    expect(app.props('ActivityFeed').eventLog.at(-1)).toMatchObject({ lv: 'ERROR', m: `Connection error for ${HOST}: refused`, stack: 'at backend' })
    await app.advance(30_000)
    expect(attempts()[1]).toMatchObject({ error: failure, timedOut: false })
    expect(logs().filter(line => line.startsWith('ERROR Connection timeout'))).toHaveLength(1)
  })

  it.each([['no nonce', {}], ['an unknown nonce', { nonce: 1 }], ['a non-numeric nonce', { nonce: 'x' }]])('falls back to the newest pending attempt for the host with %s', async (_name, extra) => {
    await start('/peers')
    const oldest = await connect()
    const newest = await connect()
    const other = await connect('8.8.8.8:1')
    await app.receive({ connection_error: { ...failure, status: 408 }, ...extra })
    expect(attempts()).toMatchObject([{ nonce: other, state: 'pending' }, { nonce: newest, state: 'failed', timedOut: true }, { nonce: oldest, state: 'pending' }])
    await app.receive({ connection_error: { ...failure, hostname: '7.7.7.7:1', stack: '' } })
    expect(attempts().filter(({ state }) => state === 'failed')).toHaveLength(1)
    expect(app.props('ActivityFeed').eventLog.at(-1)).toEqual({ lv: 'ERROR', m: 'Connection error for 7.7.7.7:1: refused', t: '03:04:05' })
  })

  it('times out after 30s', async () => {
    await start('/peers')
    await connect()
    await app.advance(29_999)
    expect(attempts()[0]?.state).toBe('pending')
    await app.advance(1)
    expect(attempts()[0]).toMatchObject({ error: { hostname: HOST, message: 'Connection attempt timed out after 30s', stack: '', status: 408 }, state: 'failed', timedOut: true })
    expect(logs().at(-1)).toBe(`ERROR Connection timeout for ${HOST}`)
  })

  it('fails the attempt when sending throws', async () => {
    await start('/peers')
    app.socket().sendError = new Error('boom')
    await app.run(() => app.props('PeersTab').onRequestConnect?.(HOST))
    // The attempt is not in React state yet when send() throws, so only the log records the failure right away.
    expect(logs().slice(-2)).toEqual([`INFO Requesting connection to ${HOST}...`, `ERROR Failed to send connect request for ${HOST}`])
  })

  it('keeps the newest 20 attempts', async () => {
    await start('/peers')
    const nonces: number[] = []
    for (let index = 0; index < 22; index += 1) nonces.unshift(await connect())
    expect(attempts().map(({ nonce }) => nonce)).toEqual(nonces.slice(0, 20))
  })

  it('cancels pending timeouts on unmount', async () => {
    await start('/peers')
    await connect()
    expect(app.pendingTimers()).toBeGreaterThan(0)
    await app.unmount()
    expect(app.pendingTimers()).toBe(0)
  })

  it.each([
    { description: 'as it goes off', startMore: () => { Trace.start('stray', true, true) } },
    { description: 'as the test advances the clock', startMore: () => { setTimeout(() => Trace.start('stray', true, true), 1_000) } },
  ])('counts no timer that one left behind by another test file starts $description', async ({ startMore }) => {
    const { promise: wentOff, resolve } = Promise.withResolvers<undefined>()
    // Has to be a real timer: those still go off after the page's fake clock has started, which drops any fake ones.
    jest.useRealTimers()
    setTimeout(() => { startMore(); resolve(undefined) }, 50)
    await start('/peers')
    await connect()
    await wentOff
    await app.advance(1_000)
    expect(app.pendingTimers()).toBeGreaterThan(0)
    await app.unmount()
    expect(app.pendingTimers()).toBe(0)
  })
})

describe('while the socket is closed', () => {
  const startClosed = async (path: string) => {
    await start(path)
    await app.receive({ runtime_config: runtimeConfig('before') })
    await app.receive({ stats: nodeStats() })
    await app.receive({ message_history: [envelope('1')] })
    await app.close()
  }

  const silent: [name: string, path: string, action: () => unknown][] = [
    ['sending a message', '/messages', () => app.props('MessagesTab').sendMessage(ALICE, 'hello')],
    ['clearing the search history', '/search', () => app.props('SearchTab').onClearHistory()],
    ['removing a history entry', '/search', () => app.props('SearchTab').onRemoveHistory({ id: 1, query: 'q', resultCount: 0, timestamp: 1, type: 'albums' }, { stopPropagation: () => undefined } as React.MouseEvent)],
    ['restarting', '/settings', () => app.props('SettingsTab').onRestart()],
    ['marking a conversation read', '/messages', () => app.props('MessagesTab').onMarkRead(ALICE, 100)],
  ]

  it.each(silent)('%s sends nothing and reports nothing', async (_name, path, action) => {
    await startClosed(path)
    const before = logs()
    await app.run(action)
    expect(sent()).toEqual([])
    expect(logs()).toEqual(before)
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('still hides the search history, keeps read state and does not show a restart', async () => {
    await startClosed('/search')
    await app.run(() => app.props('SearchTab').setShowHistory(true))
    await app.run(() => app.props('SearchTab').onClearHistory())
    expect(app.props('SearchTab').showHistory).toBe(false)
    await setTab('settings')
    await app.run(() => app.props('SettingsTab').onRestart())
    expect(app.props('SettingsTab').isRestarting).toBe(false)
    expect(app.props('Sidebar').unreadMessages).toBe(1)
    await setTab('messages')
    await app.run(() => app.props('MessagesTab').onMarkRead(ALICE, 100))
    expect(app.props('Sidebar').unreadMessages).toBe(0)
  })

  it('search shows an error', async () => {
    await startClosed('/search')
    await app.run(() => app.props('SearchTab').setSearchQuery('q'))
    await app.run(() => app.props('SearchTab').onSearch())
    expect(app.props('SearchTab')).toMatchObject({ searchError: 'WebSocket not connected', searchLoading: false })
  })

  it('refreshing settings shows an error', async () => {
    await startClosed('/settings')
    await app.run(() => app.props('SettingsTab').onRefresh())
    expect(app.props('SettingsTab')).toMatchObject({ error: 'WebSocket not connected', isLoading: false })
  })

  it.each([['saving settings', () => app.props('SettingsTab').onSave({ config: {} })], ['purging the peer cache', () => app.props('SettingsTab').onPurgePeerCache()]] as const)('%s rejects', async (_name, request) => {
    await startClosed('/settings')
    expect((await track(request)).outcome).toBe('rejected: WebSocket not connected')
  })

  it('connecting to a peer logs to the console and records no attempt', async () => {
    await startClosed('/peers')
    await app.run(() => app.props('PeersTab').onRequestConnect?.('9.9.9.9:1'))
    expect(app.props('PeersTab').connectionAttempts).toEqual([])
    expect(consoleError).toHaveBeenCalledTimes(1)
  })

  it('uses up no nonce', async () => {
    await start('/messages')
    await app.run(() => app.props('MessagesTab').sendMessage(ALICE, 'one'))
    const before = lastNonce()
    app.socket().readyState = 2
    await app.run(() => app.props('MessagesTab').sendMessage(ALICE, 'lost'))
    app.socket().readyState = 1
    await app.run(() => app.props('MessagesTab').sendMessage(ALICE, 'two'))
    expect(sent()).toHaveLength(2)
    expect(lastNonce()).toBe(before + 1)
  })
})
