/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { ApiPeer } from '../types/hydrabase'

import { mountDashboard, restoreGlobals, type TestDashboard } from './testDashboard'

const ALICE = '0xa11ce'
const BOB = '0xb0b'
const CDN_FILE = /^https:\/\/cdn\.jsdelivr\.net\/npm\/@iplookup\/country(?:@[^/]+)?\/(?<file>.+)$/u
const LIBRARY = Bun.resolveSync('@iplookup/country', import.meta.dir)

let app: TestDashboard
/** Requests that fail as they do without a connection. */
let offline: (url: string) => boolean
let requests: string[]

/** Serves the country files from the installed package, and every hostname as 8.8.8.8. */
const network = (url: string): Promise<Response> => {
  requests.push(url)
  if (offline(url)) return Promise.reject(new TypeError('Failed to fetch'))
  const file = url.match(CDN_FILE)?.groups?.['file']
  return Promise.resolve(file
    ? new Response(readFileSync(join(dirname(LIBRARY), file)), { headers: { 'x-jsd-version': '1' } })
    : Response.json({ Answer: [{ data: '8.8.8.8', type: 1 }] }))
}

const start = async () => {
  app = await mountDashboard('/', undefined, network)
  await app.open()
}
/** Delivers a message and lets the lookups it starts finish. */
const receive = async (message: unknown) => {
  await app.receive(message)
  await app.run(() => undefined)
}
const peer = (address: `0x${string}`, hostname: string): ApiPeer => ({ address, auth: { hostname: hostname as `${string}:${number}`, userAgent: 'test', username: address }, connection: undefined })
const peerCountries = () => app.props('Sidebar').peers.map(({ address, country }) => [address, country])
const dhtCountries = () => app.props('StatusBar').dhtNodes.map(({ country, host }) => [host, country])

// Another test file may have loaded the library with its country indexes; App needs a copy without them.
beforeAll(() => { Reflect.deleteProperty(require.cache, LIBRARY) })
beforeEach(() => {
  offline = () => false
  requests = []
})
afterEach(async () => { await app.unmount() })
afterAll(restoreGlobals)

describe('a country lookup that fails', () => {
  const V4 = '1.1.1.1:4545'
  const V6 = '[2001:4860:4860::8888]:4545'

  // Has to run first: the country index is requested once, when the dashboard loads.
  it('keeps every peer and DHT node when a country index cannot be downloaded, and tries again', async () => {
    offline = url => url.endsWith('/6.idx')
    await start()
    await receive({ stats_peers: [peer(ALICE, V4), peer(BOB, V6)] })
    await receive({ stats_dht_nodes: [V6, V4] })
    expect(peerCountries()).toEqual([[ALICE, 'AU'], [BOB, 'N/A']])
    expect(dhtCountries()).toEqual([[V6, 'N/A'], [V4, 'AU']])

    offline = () => false
    await receive({ stats_peers: [peer(ALICE, V4), peer(BOB, V6)] })
    await receive({ stats_dht_nodes: [V6, V4] })
    expect(peerCountries()).toEqual([[ALICE, 'AU'], [BOB, 'US']])
    expect(dhtCountries()).toEqual([[V6, 'US'], [V4, 'AU']])
  })

  it('keeps every peer and DHT node when one country file cannot be downloaded, and tries again', async () => {
    await start()
    offline = url => CDN_FILE.test(url)
    await receive({ stats_peers: [peer(ALICE, '9.9.9.9:1'), peer(BOB, V4)] })
    await receive({ stats_dht_nodes: ['9.9.9.9:1', V4] })
    expect(peerCountries()).toEqual([[ALICE, 'N/A'], [BOB, 'AU']])
    expect(dhtCountries()).toEqual([['9.9.9.9:1', 'N/A'], [V4, 'AU']])

    offline = () => false
    await receive({ stats_peers: [peer(ALICE, '9.9.9.9:1'), peer(BOB, V4)] })
    expect(peerCountries()).toEqual([[ALICE, 'US'], [BOB, 'AU']])
  })

  it('resolves a hostname again after a failure, but not after an answer', async () => {
    await start()
    const update = { stats_peers: [peer(ALICE, 'flaky.test:1'), peer(BOB, 'flaky.test:2')] }
    offline = url => url.startsWith('https://dns.google/')
    await receive(update)
    expect(peerCountries()).toEqual([[ALICE, 'N/A'], [BOB, 'N/A']])
    // One A and one AAAA request: both peers share them.
    const dnsRequests = () => requests.filter(url => url.includes('flaky.test')).length
    expect(dnsRequests()).toBe(2)

    offline = () => false
    await receive(update)
    expect(peerCountries()).toEqual([[ALICE, 'US'], [BOB, 'US']])
    await receive(update)
    expect(dnsRequests()).toBe(3)
  })
})
