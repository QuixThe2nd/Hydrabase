/// <reference types="bun" />
import { afterAll, afterEach, expect, it, spyOn } from 'bun:test'

import type { Movie, Show } from '../types/hydrabase-schemas'

import { mountDashboard, restoreGlobals, type TestDashboard } from './testDashboard'

const notice = 'This product uses the TMDB API but is not endorsed or certified by TMDB.'
const common = {
  address: '0x1' as const, confidence: 0.95, genres: ['Drama', 'Mystery'], id: '123', image_url: 'https://image.tmdb.org/t/p/w500/test.jpg',
  original_language: 'fr', plugin_id: 'TMDB', popularity: 42, soul_id: 'film-soul', vote_average: 8.34, vote_count: 126,
}
const movie: Movie = {
  ...common, external_urls: { tmdb: 'https://www.themoviedb.org/movie/123' }, name: 'The Sea', original_name: 'La mer',
  overview: 'A story about a lighthouse.', release_date: '1997-01-25',
}
const show: Show = {
  ...common, external_urls: { tmdb: 'https://www.themoviedb.org/tv/123' }, first_air_date: '2022-03-10',
  name: 'The Lake', original_name: 'Le lac', overview: 'A summer in the Alps.',
}
let app: TestDashboard
const start = async (path: string) => {
  app = await mountDashboard(path)
  await app.open()
}
const search = async (query: string, results: unknown[]) => {
  await app.run(() => app.props('SearchTab').setSearchQuery(query))
  await app.click('SEARCH →')
  const sent = app.socket().sent.at(-1)
  expect(sent?.['request']).toEqual({ query, type: app.props('SearchTab').searchType })
  await app.receive({ nonce: sent?.['nonce'], response: results })
}
afterEach(async () => { await app.unmount() })
afterAll(restoreGlobals)

it.each([
  ['Movies', 'movies', movie, movie.release_date, 'Movie ID'],
  ['Shows', 'shows', show, show.first_air_date, 'Show ID'],
] as const)('searches for %s and opens the details and a safe TMDB link', async (label, type, film, date, idLabel) => {
  await start('/search')
  expect(app.text()).not.toContain(notice)
  await app.click(label)
  expect(app.url()).toBe(`/search/${type}`)
  expect(app.element('button', props => props['children'] === label)?.['aria-pressed']).toBe(true)
  expect(app.text()).toContain(notice)
  await search(film.name, [film])
  for (const text of [film.name, film.original_name, date, 'Drama, Mystery', '8.3/10', '126 votes', idLabel, 'Soul ID', 'Confidence', 'Plugin ID', 'Popularity', film.soul_id, notice]) {
    expect(app.text()).toContain(text)
  }
  expect(app.element('img', props => props['src'] === film.image_url)).toBeDefined()
  expect(app.text()).not.toContain(film.overview)
  await app.click(film.name)
  expect(app.text()).toContain(film.overview)
  expect(app.element('button', props => props['aria-expanded'] === true)).toBeDefined()
  expect(app.element('a', props => props['href'] === film.external_urls.tmdb)).toMatchObject({ rel: 'noopener noreferrer', target: '_blank' })
  await app.click(film.name)
  expect(app.text()).not.toContain(film.overview)
})

it('handles missing metadata without an empty image or a zero rating', async () => {
  await start('/search/shows')
  await search(show.name, [{ ...show, external_urls: {}, first_air_date: '', genres: [], image_url: '', original_name: show.name, overview: '', vote_count: 0 }])
  expect(app.text().split(show.name)).toHaveLength(2)
  expect(app.text()).toContain('Date unknown')
  expect(app.text()).toContain('No genres')
  expect(app.text()).toContain('Not rated')
  await app.click(show.name)
  expect(app.text()).toContain('No overview available')
  expect(app.element('img', props => !props['src'])).toBeUndefined()
  expect(app.text()).not.toContain('Invalid Date')
  expect(app.text()).not.toContain('/10')
  expect(app.text()).not.toContain('View on TMDB')
})

it.each([['movies', movie], ['shows', show]] as const)('shows the confidence of %s like the average above them', async (type, film) => {
  await start(`/search/${type}`)
  await search(film.name, [{ ...film, confidence: 0.90999999 }])
  await app.click(film.name)
  expect(app.text()).not.toContain('0.90999999')
  // The average, the table and the details.
  expect(app.text().match(/91\.0%/gu)).toHaveLength(3)
})

it.each([
  ['javascript', 'alert(1)'],
  ['http', '//www.themoviedb.org/movie/123'],
  ['https', '//'],
])('omits unsafe or malformed TMDB link %s:%s', async (scheme, rest) => {
  const tmdb = `${scheme}:${rest}`
  await start('/search/movies')
  await search(movie.name, [{ ...movie, external_urls: { tmdb } }])
  await app.click(movie.name)
  expect(app.text()).toContain(movie.overview)
  expect(app.element('a', props => props['href'] === tmdb)).toBeUndefined()
  expect(app.text()).not.toContain('Open ↗')
  expect(app.text()).not.toContain('View on TMDB')
})

it('lists two copies of one film that nodes fetched at different times', async () => {
  const consoleError = spyOn(console, 'error').mockImplementation(() => undefined)
  try {
    await start('/search/movies')
    await search(movie.name, [movie, { ...movie, overview: 'An older text.' }])
    expect(app.text().split(movie.original_name)).toHaveLength(3)
    expect(consoleError).not.toHaveBeenCalled()
  } finally {
    consoleError.mockRestore()
  }
})

it.each(['movies', 'shows'])('explains an empty %s search without diagnosing the node', async type => {
  await start(`/search/${type}`)
  expect(app.text()).not.toContain('TMDB_API_KEY')
  await search('unknown', [])
  expect(app.text()).toContain(`No ${type} found`)
  expect(app.text()).toContain('The node needs TMDB_API_KEY to search for movies and shows.')
  expect(app.text()).toContain(notice)
  await app.click('Tracks')
  await search('unknown', [])
  expect(app.text()).toContain('No results found')
  expect(app.text()).not.toContain('TMDB_API_KEY')
  expect(app.text()).not.toContain(notice)
})

it('keeps music and film results, details and attribution separate on type changes, Back and Forward', async () => {
  await start('/search/artists')
  await search('daft', [{ ...common, external_urls: {}, followers: 10, name: 'Daft Punk' }])
  await app.click('Daft Punk')
  expect(app.text()).toContain('✕ Close')
  await app.click('Movies')
  expect(app.text()).not.toContain('Daft Punk')
  expect(app.text()).not.toContain('✕ Close')
  await search(movie.name, [movie])
  await app.click(movie.name)
  expect(app.text()).toContain(movie.overview)
  await app.goTo('/search/artists')
  expect(app.text()).not.toContain(movie.name)
  expect(app.text()).not.toContain(movie.overview)
  expect(app.text()).not.toContain(notice)
  await app.goTo('/search/movies')
  expect(app.text()).toContain(movie.name)
  expect(app.text()).toContain(notice)
  await app.click('Artists')
  expect(app.text()).not.toContain(movie.name)
  expect(app.text()).not.toContain(notice)
})

it('shows the TMDB logo with the notice in every state of a film search, and never for music', async () => {
  const attribution = () => {
    const logo = app.element('img', props => props['alt'] === 'TMDB')
    return { logo: logo && new URL(String(logo['src']), app.browser.location).pathname, notice: app.text().includes(notice) }
  }
  const shown = { logo: '/tmdb-logo.svg', notice: true }
  const hidden = { logo: undefined, notice: false }
  await start('/search')
  await app.run(() => app.props('SearchTab').setSearchQuery('slow'))
  for (const [label, expected] of [
    ['Tracks', hidden], ['Movies', shown], ['Albums', hidden], ['Shows', shown], ['Artists', hidden],
    ['Artist.tracks', hidden], ['Artist.albums', hidden], ['Album.tracks', hidden],
  ] as const) {
    await app.click(label)
    expect(attribution()).toEqual(expected)
    await app.click('SEARCH →')
    expect(app.props('SearchTab').searchLoading).toBe(true)
    expect(attribution()).toEqual(expected)
    await app.advance(30_000)
    expect(app.text()).toContain('timed out')
    expect(attribution()).toEqual(expected)
    await search('unknown', [])
    expect(attribution()).toEqual(expected)
  }
  await app.goTo('/search/movies')
  expect(attribution()).toEqual(shown)
  await app.goTo('/')
  expect(attribution()).toEqual(hidden)
})

it('replaces a poster that cannot be loaded, and tries that of the next search again', async () => {
  const poster = () => app.element('img', props => props['src'] === movie.image_url)
  await start('/search/movies')
  await search(movie.name, [movie])
  await app.run(() => (poster()?.['onError'] as () => void)())
  expect(poster()).toBeUndefined()
  expect(app.text()).toContain(movie.name)
  await search(movie.name, [movie])
  expect(poster()).toBeDefined()
})
