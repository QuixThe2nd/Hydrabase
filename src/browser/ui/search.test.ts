import { afterAll, afterEach, describe, expect, it } from 'bun:test'

import type { Movie } from '../../types/hydrabase-schemas'

import { movie } from '../../backend/testing/films'
import { restoreGlobals } from '../../frontend/testDashboard'
import { closeUI, createDb, type Db, openUI, type OpenUI, PEER } from './testUI'

const FILM: Movie = { ...movie('550'), address: PEER.address, name: 'Fight Club', soul_id: 'soul_550' }

const openSearch = async (source: Db) => {
  const app = await openUI(source)
  await app.click('Search')
  return app
}

afterEach(closeUI)
afterAll(restoreGlobals)

describe('searching in a web page', () => {
  it('offers only the types that the plugins of the page answer', async () => {
    const source = createDb({ searchTypes: ['shows', 'artists'] })
    const { click, props, search, text } = await openSearch(source)
    expect(text()).toContain('Type:ArtistsShows')
    expect(props('SearchTab').searchType).toBe('artists')
    await click('Shows')
    await search('dune')
    expect(source.searches).toMatchObject([{ query: 'dune', type: 'shows' }])
  })

  it('loads, then shows what the page finds', async () => {
    const source = createDb()
    const { props, run, search, text } = await openSearch(source)
    await search(' fight ')
    expect(source.searches).toMatchObject([{ query: 'fight', type: 'movies' }])
    expect(props('SearchTab')).toMatchObject({ searchError: null, searchLoading: true })
    await run(() => source.last().resolve([FILM]))
    expect(props('SearchTab').searchLoading).toBe(false)
    expect(text()).toContain('Fight Club')
  })

  it('says so if there is nothing to find', async () => {
    const source = createDb()
    const { run, search, text } = await openSearch(source)
    await search('fight')
    await run(() => source.last().resolve([]))
    expect(text()).toContain('0 movies found')
  })

  it('keeps the results while another screen is open', async () => {
    const source = createDb()
    const { click, run, search, text } = await openSearch(source)
    await search('fight')
    await click('Overview')
    await run(() => source.last().resolve([FILM]))
    await click('Search')
    expect(text()).toContain('Fight Club')
  })
})

it.each([
  ['https://www.themoviedb.org/movie/550', true],
  [['javascript', ':alert(1)'].join(''), false],
  ['/restart', false],
])('the link and the picture of a film may lead to %s: %p', async (address, isAllowed) => {
  const source = createDb()
  const { click, element, run, search } = await openSearch(source)
  await search('fight')
  await run(() => source.last().resolve([{ ...FILM, external_urls: { tmdb: address }, image_url: address }]))
  await click('Fight Club')
  expect(element('dl')).toBeDefined()
  expect(element('img', ({ src }) => src === address) !== undefined).toBe(isAllowed)
  expect(element('a', ({ href }) => href === address) !== undefined).toBe(isAllowed)
})

describe('a search in a web page that goes wrong', () => {
  it('shows why, and can be repeated', async () => {
    const source = createDb()
    const { run, search, text } = await openSearch(source)
    await search('fight')
    await run(() => source.last().reject(new Error('This Hydrabase is closed')))
    expect(text()).toContain('This Hydrabase is closed')
    await search('fight')
    expect(text()).not.toContain('This Hydrabase is closed')
    await run(() => source.last().resolve([FILM]))
    expect(text()).toContain('Fight Club')
  })

  it('ends after 30 seconds, and ignores an answer that comes later', async () => {
    const source = createDb()
    const { advance, props, run, search, text } = await openSearch(source)
    await search('fight')
    await advance(30_000)
    expect(text()).toContain('Search timed out after 30s')
    await run(() => source.last().resolve([FILM]))
    expect(props('SearchTab').searchResults).toBeNull()
  })

  it.each(['resolve', 'reject'] as const)('does not disturb a newer one if it ends late with %s', async (end) => {
    const source = createDb()
    const { props, run, search, text } = await openSearch(source)
    await search('fight')
    const [first] = source.searches
    await run(() => props('SearchTab').setSearchQuery('dune'))
    await run(() => props('SearchTab').onSearch())
    await run(() => first?.[end]([{ ...FILM, name: 'Too late' }]))
    expect(props('SearchTab')).toMatchObject({ searchError: null, searchLoading: true, searchResults: null })
    await run(() => source.last().resolve([FILM]))
    expect(text()).toContain('Fight Club')
    expect(text()).not.toContain('Too late')
  })
})

describe('showing another Hydrabase object', () => {
  it('asks it for a search that is still running, and ignores the old one', async () => {
    const source = createDb()
    const { props, run, search, text, ui } = await openSearch(source)
    await search('fight')
    const next = createDb()
    await run(() => ui.show(next.db))
    expect(next.searches).toMatchObject([{ query: 'fight', type: 'movies' }])
    await run(() => source.last().reject(new Error('This Hydrabase is closed')))
    expect(props('SearchTab')).toMatchObject({ searchError: null, searchLoading: true })
    await run(() => next.last().resolve([FILM]))
    expect(props('SearchTab').searchResults).toHaveLength(1)
    expect(text()).not.toContain('This Hydrabase is closed')
  })

  it.each([
    ['has its answer', async ({ run }: OpenUI, source: Db) => { await run(() => source.last().resolve([])) }],
    ['failed', async ({ run }: OpenUI, source: Db) => { await run(() => source.last().reject(new Error('No'))) }],
    ['timed out', async ({ advance }: OpenUI) => { await advance(30_000) }],
  ])('does not repeat a search that %s', async (_name, end) => {
    const source = createDb()
    const app = await openSearch(source)
    await app.search('fight')
    await end(app, source)
    const next = createDb()
    await app.run(() => app.ui.show(next.db))
    expect(next.searches).toEqual([])
  })

  it('drops a search of a type that it does not offer', async () => {
    const { advance, props, run, search, ui } = await openSearch(createDb())
    await search('fight')
    const next = createDb({ searchTypes: ['artists'] })
    await run(() => ui.show(next.db))
    expect(props('SearchTab')).toMatchObject({ searchError: null, searchLoading: false, searchResults: null, searchType: 'artists' })
    await advance(30_000)
    expect(props('SearchTab').searchError).toBeNull()
    expect(next.searches).toEqual([])
  })
})
