/// <reference types="bun" />
import { afterAll, afterEach, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { mountDashboard, restoreGlobals, type TestDashboard } from './testDashboard'

const PUBLIC = join(import.meta.dir, '../../public')
let app: TestDashboard
const start = async (path: string) => {
  app = await mountDashboard(path)
  await app.open()
}
afterEach(async () => { await app.unmount() })
afterAll(restoreGlobals)

it.each(['/', '/search/tracks', '/search/movies', '/message/0xa11ce', '/peers/0xa11ce'])('finds its own images from %s', async (path) => {
  await start(path)
  const images: string[] = []
  // Matches nothing, so that it sees every image.
  app.element('img', ({ src }) => {
    images.push(new URL(String(src), app.browser.location).pathname)
    return false
  })
  expect(images).toContain('/logo-white.svg')
  expect(images.filter(image => !existsSync(join(PUBLIC, image)))).toEqual([])
})

/** Has the fields of every type of result. */
const result = (_: unknown, index: number) => ({
  address: '0x1', album: 'Discovery', artists: ['Daft Punk'], confidence: 1, duration_ms: 1_000, external_urls: {}, first_air_date: '2001-03-12', followers: 1, genres: ['house'],
  id: `id-${index}`, image_url: 'https://image.test/a.png', name: 'Voyager', original_language: 'en', original_name: 'Voyager', overview: '', plugin_id: 'P', popularity: 1, preview_url: '',
  release_date: '2001-03-12', soul_id: `soul-${index}`, total_tracks: 14, vote_average: 8, vote_count: 1,
})

/** Searches, and returns the different counts on the page. Films also have theirs in a status line for screen readers. */
const countsFor = async (results: number) => {
  await app.run(() => app.props('SearchTab').setSearchQuery('voyager'))
  await app.click('SEARCH →')
  await app.receive({ nonce: app.socket().sent.at(-1)?.['nonce'], response: Array.from({ length: results }, result) })
  return [...new Set(app.text().match(/\d+ [a-z.]+ found/gu))]
}

it.each([
  ['tracks', 'track'],
  ['albums', 'album'],
  ['artists', 'artist'],
  ['artist-tracks', 'track'],
  ['artist-albums', 'album'],
  ['album-tracks', 'track'],
  ['movies', 'movie'],
  ['shows', 'show'],
])('counts one and several results of /search/%s', async (path, one) => {
  await start(`/search/${path}`)
  expect(await countsFor(1)).toEqual([`1 ${one} found`])
  expect(await countsFor(3)).toEqual([`3 ${one}s found`])
})
