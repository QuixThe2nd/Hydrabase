/// <reference types="bun" />
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test'

import type { Album, Artist, Track } from '../types/hydrabase-schemas'

import { mountDashboard, restoreGlobals, type TestDashboard } from './testDashboard'

const common = { address: '0x1' as const, confidence: 0.95, external_urls: {}, id: 'id-1', image_url: 'https://image.test/a.png', plugin_id: 'P', soul_id: 'soul-1' }
const track: Track = { ...common, album: 'Discovery', artists: ['Daft Punk'], duration_ms: 1_000, name: 'Voyager', popularity: 1, preview_url: '' }
const album: Album = { ...common, album_type: 'album', artists: ['Daft Punk'], name: 'Discovery', release_date: '2001-03-12', total_tracks: 14 }
const artist: Artist = { ...common, followers: 10, genres: ['house'], name: 'Daft Punk', popularity: 1 }

let app: TestDashboard
/** Searches with `result` as the first answer and opens its details. */
const openDetails = async (path: string, result: Album | Artist | Track, ...others: Track[]) => {
  app = await mountDashboard(path)
  await app.open()
  await app.run(() => app.props('SearchTab').setSearchQuery('daft'))
  await app.click('SEARCH →')
  await app.receive({ nonce: app.socket().sent.at(-1)?.['nonce'], response: [result, ...others] })
  await app.click(result.name)
  expect(app.text()).toContain('✕ Close')
}
afterEach(async () => { await app.unmount() })
afterAll(restoreGlobals)

describe('the link of a music result', () => {
  /** Clicks "Open" and returns what the browser was asked to open. */
  const clickOpen = async () => {
    const opened: unknown[][] = []
    Object.assign(window, { open: (url: string, ...args: unknown[]) => { opened.push([new URL(url).href, ...args]) } })
    await app.click('Open ↗')
    return opened
  }

  it.each([
    ['javascript', 'alert(1)'],
    ['JaVaScRiPt', '//example.test/%0Aalert(1)'],
    ['data', 'text/html,<script>alert(1)</script>'],
    ['file', '///etc/hostname'],
    ['https', '//'],
  ])('is not offered if it is unsafe or malformed, such as %s:%s', async (scheme, rest) => {
    await openDetails('/search/tracks', { ...track, external_urls: { spotify: `${scheme}:${rest}` } })
    expect(app.text()).not.toContain('Open ↗')
  })

  it.each([
    ['http', 'http://music.test/track/1'],
    ['https', 'https://music.test/track/1?a=b#c'],
    ['https in upper case', 'HTTPS://music.test/track/1'],
  ])('opens in a new tab without access to this page if it is %s', async (_name, spotify) => {
    await openDetails('/search/tracks', { ...track, external_urls: { spotify } })
    expect(await clickOpen()).toEqual([[new URL(spotify).href, '_blank', 'noopener,noreferrer']])
  })

  it.each(['javascript', 'data', 'file'])('is the first safe one of several after one with %s:', async (scheme) => {
    const external_urls = { a: `${scheme}:a`, b: 'http://music.test/b', c: 'https://music.test/c' }
    await openDetails('/search/tracks', { ...track, external_urls })
    expect(await clickOpen()).toEqual([['http://music.test/b', '_blank', 'noopener,noreferrer']])
  })
})

const audio = (index: number) => {
  const created = app.browser.audio[index]
  if (!created) throw new Error(`Preview ${index} was not started`)
  return created
}

describe('the preview of a track', () => {
  const first = { ...track, preview_url: 'https://music.test/first.mp3' }
  const second = { ...track, id: 'id-2', name: 'Aerodynamic', preview_url: 'https://music.test/second.mp3', soul_id: 'soul-2' }
  /** What the button in the details says, then those of the two results. */
  const buttons = (): null | string[] => app.text().match(/⏸ Pause|▶ Preview|⏸|▶/gu)
  const STOPPED = ['▶ Preview', '▶', '▶']

  beforeEach(async () => {
    await openDetails('/search/tracks', first, second)
    expect(buttons()).toEqual(STOPPED)
    await app.click('Preview')
    expect(buttons()).toEqual(['⏸ Pause', '⏸', '▶'])
  })

  it.each<[string, () => void]>([
    ['cannot be loaded', () => { audio(0).reject('NotSupportedError'); audio(0).onerror?.() }],
    ['is not allowed to play', () => { audio(0).reject('NotAllowedError') }],
    ['breaks off while it plays', () => { audio(0).load(); audio(0).onerror?.() }],
  ])('can be started again after it %s', async (_name, fail) => {
    await app.run(fail)
    expect(buttons()).toEqual(STOPPED)
    await app.click('Preview')
    expect(buttons()).toEqual(['⏸ Pause', '⏸', '▶'])
    expect(audio(1).playing).toBe(true)
  })

  it('can be stopped while it is loading', async () => {
    await app.click('Pause')
    expect(audio(0).playing).toBe(false)
    expect(buttons()).toEqual(STOPPED)
  })

  it.each([['another one', second.name, ['⏸ Pause', '▶', '⏸']], ['the same one', first.name, ['⏸ Pause', '⏸', '▶']]])('keeps playing %s when an earlier one fails late', async (_name, next, playing) => {
    if (next === first.name) await app.click('Pause')
    else await app.click(next)
    await app.click('Preview')
    expect(audio(0).playing).toBe(false)
    expect(buttons()).toEqual(playing)
    await app.run(() => audio(0).onerror?.())
    expect(buttons()).toEqual(playing)
    expect(audio(1).playing).toBe(true)
  })

  it('stops when the dashboard is closed', async () => {
    await app.unmount()
    expect(audio(0).playing).toBe(false)
  })
})

describe('the picture and preview of a music result', () => {
  const shown = () => ({
    pictures: [30, 72].map(size => app.element('img', props => props['width'] === size)?.['src']),
    previews: app.text().match(/▶ Preview|▶/gu)?.length ?? 0,
  })

  it.each([['javascript', ':alert(1)'], ['data', ':image/svg+xml,<svg/>'], ['file', ':///etc/hostname'], ['https', '://'], ['', '/restart']])('are not loaded from %s%s', async (scheme, rest) => {
    const address = `${scheme}${rest}`
    await openDetails('/search/tracks', { ...track, image_url: address, preview_url: address })
    expect(shown()).toEqual({ pictures: [undefined, undefined], previews: 0 })
  })

  it.each(['http://music.test/a', 'https://music.test/a'])('are loaded from %s', async (address) => {
    await openDetails('/search/tracks', { ...track, image_url: address, preview_url: address })
    expect(shown()).toEqual({ pictures: [address, address], previews: 2 })
  })
})

it.each([
  ['tracks', track],
  ['albums', album],
  ['artists', artist],
])('shows the confidence of %s as a percentage, like that of films', async (type, result) => {
  await openDetails(`/search/${type}`, { ...result, confidence: 0.90999999 })
  expect(app.text()).not.toContain('0.90999999')
  // The average, the table and the details.
  expect(app.text().match(/91\.0%/gu)).toHaveLength(3)
})

it.each([
  ['0 tracks', 'albums', { ...album, total_tracks: 0 }],
  ['1 track', 'albums', { ...album, total_tracks: 1 }],
  ['2 tracks', 'albums', { ...album, total_tracks: 2 }],
  ['0 followers', 'artists', { ...artist, followers: 0 }],
  ['1 follower', 'artists', { ...artist, followers: 1 }],
  ['2 followers', 'artists', { ...artist, followers: 2 }],
])('says "%s" in the details of %s', async (count, type, result) => {
  await openDetails(`/search/${type}`, result)
  expect(app.text().match(/\d+ (?:follower|track)s?/gu)).toEqual([count])
})

it('counts no, one and several results in the search history', async () => {
  app = await mountDashboard('/search/tracks')
  await app.open()
  await app.receive({ search_history: [0, 1, 2].map(resultCount => ({ id: resultCount, query: 'daft', resultCount, timestamp: 1, type: 'tracks' })) })
  await app.run(() => app.props('SearchTab').setShowHistory(true))
  expect(app.text().match(/\d+ results?/gu)).toEqual(['0 results', '1 result', '2 results'])
})
