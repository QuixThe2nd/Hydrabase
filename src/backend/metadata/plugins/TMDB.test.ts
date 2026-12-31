/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it, jest, setSystemTime } from 'bun:test'

import { type Answer, answerGenres, BREAKING_BAD, type FakeTMDB, FIGHT_CLUB, neverAnswer, page, startTMDB, stopTMDB } from '../../testing/fakeTMDB'
import { captureLogs, closeTestNodes } from '../../testing/peerManager'
import TMDB from './TMDB'

const V3_KEY = '0123456789abcdef0123456789abcdef'
const DAY_MS = 86_400_000

afterEach(async () => {
  jest.useRealTimers()
  setSystemTime()
  await stopTMDB()
  await closeTestNodes()
})

describe('results', () => {
  it('describe a film with everything TMDB says about it', async () => {
    startTMDB(() => Response.json(page([FIGHT_CLUB])))

    expect(await new TMDB(V3_KEY).searchMovies('fight club')).toEqual([{
      confidence: 1,
      external_urls: { tmdb: 'https://www.themoviedb.org/movie/550' },
      genres: ['Drama', 'Thriller'],
      id: '550',
      image_url: 'https://image.tmdb.org/t/p/w500/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg',
      name: 'Fight Club',
      original_language: 'en',
      original_name: 'Fight Club (original)',
      overview: 'An insomniac and a soap salesman.',
      plugin_id: 'TMDB',
      popularity: 73.433,
      release_date: '1999-10-15',
      vote_average: 8.433,
      vote_count: 26_279,
    }])
  })

  it('describe a TV show with everything TMDB says about it', async () => {
    startTMDB(() => Response.json(page([BREAKING_BAD])))

    expect(await new TMDB(V3_KEY).searchShows('breaking bad')).toEqual([{
      confidence: 1,
      external_urls: { tmdb: 'https://www.themoviedb.org/tv/1396' },
      first_air_date: '2008-01-20',
      genres: ['Drama', 'Crime'],
      id: '1396',
      image_url: 'https://image.tmdb.org/t/p/w500/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
      name: 'Breaking Bad',
      original_language: 'en',
      original_name: 'Breaking Bad (original)',
      overview: 'A chemistry teacher in New Mexico.',
      plugin_id: 'TMDB',
      popularity: 298.884,
      vote_average: 8.879,
      vote_count: 11_536,
    }])
  })

  it.each([
    { how: 'null', missing: null },
    { how: 'empty', missing: '' },
    { how: 'left out', missing: undefined },
  ])('may lack a poster, date and overview, which are $how', async ({ missing }) => {
    const gaps = { first_air_date: missing, overview: missing, poster_path: missing, release_date: missing }
    startTMDB(({ pathname }) => Response.json(page([{ ...pathname.endsWith('/movie') ? FIGHT_CLUB : BREAKING_BAD, ...gaps }])))
    const plugin = new TMDB(V3_KEY)

    expect(await plugin.searchMovies('x')).toEqual([expect.objectContaining({ image_url: '', name: 'Fight Club', overview: '', release_date: '' })])
    expect(await plugin.searchShows('x')).toEqual([expect.objectContaining({ first_air_date: '', image_url: '', name: 'Breaking Bad', overview: '' })])
  })

  it('leave out only the ones that are invalid, and say how many', async () => {
    startTMDB(() => Response.json(page([null, FIGHT_CLUB, { ...FIGHT_CLUB, id: 'text' }, { ...FIGHT_CLUB, id: 2, title: null }, { ...FIGHT_CLUB, id: 3 }])))
    const logs = captureLogs()

    const films = await new TMDB(V3_KEY).searchMovies('x')

    expect(films.map(({ id }) => id)).toEqual(['550', '3'])
    expect(logs.find(({ sink, text }) => sink === 'console' && text.includes('3 invalid'))).toBeDefined()
  })

  it('leave out genres that TMDB has no name for', async () => {
    startTMDB(() => Response.json(page([{ ...FIGHT_CLUB, genre_ids: [53, 999] }])))

    expect(await new TMDB(V3_KEY).searchMovies('x')).toEqual([expect.objectContaining({ genres: ['Thriller'] })])
  })
})

describe('pages', () => {
  const answerPages = (totalPages: number): Answer => ({ searchParams }) => {
    const number = Number(searchParams.get('page'))
    return Response.json(page([{ ...FIGHT_CLUB, id: number }, { ...FIGHT_CLUB, id: 100 + number }], number, totalPages))
  }

  it.each([
    { pages: [1], totalPages: 1 },
    { pages: [1, 2], totalPages: 2 },
    { pages: [1, 2, 3], totalPages: 3 },
    { pages: [1, 2, 3], totalPages: 500 },
  ])('are requested up to the third: $totalPages', async ({ pages, totalPages }) => {
    const { requests } = startTMDB(answerPages(totalPages))

    const films = await new TMDB(V3_KEY).searchMovies('fight & club')

    expect(films.map(({ id }) => id)).toEqual(pages.flatMap(number => [String(number), String(100 + number)]))
    expect(requests.filter(({ path }) => path === '/3/search/movie').map(({ query }) => query)).toEqual(pages.map(number => ({ page: String(number), query: 'fight & club' })))
  })

  it('may repeat a result, which is returned once', async () => {
    startTMDB(({ searchParams }) => Response.json(page([FIGHT_CLUB, { ...FIGHT_CLUB, id: Number(searchParams.get('page')) }], 1, 2)))

    expect((await new TMDB(V3_KEY).searchMovies('x')).map(({ id }) => id)).toEqual(['550', '1', '2'])
  })

  it('that arrived are kept if a later one fails', async () => {
    startTMDB(url => url.searchParams.get('page') === '2' ? new Response('down', { status: 503 }) : answerPages(3)(url))
    const logs = captureLogs()

    expect((await new TMDB(V3_KEY).searchMovies('x')).map(({ id }) => id)).toEqual(['1', '101'])
    expect(logs.find(({ sink, text }) => sink === 'console' && text.includes('503'))).toBeDefined()
  })
})

describe('genre names', () => {
  const countGenreRequests = ({ requests }: FakeTMDB) => requests.filter(({ path }) => path.startsWith('/3/genre/')).map(({ path }) => path)

  it('are requested once for films and once for TV shows', async () => {
    const tmdb = startTMDB(({ pathname }) => Response.json(page([pathname.endsWith('/movie') ? FIGHT_CLUB : BREAKING_BAD])))
    const plugin = new TMDB(V3_KEY)

    await Promise.all([plugin.searchMovies('a'), plugin.searchMovies('b')])
    await plugin.searchMovies('c')
    await plugin.searchShows('d')
    await plugin.searchShows('e')

    expect(countGenreRequests(tmdb)).toEqual(['/3/genre/movie/list', '/3/genre/tv/list'])
  })

  it('are requested again after a day, because saved results keep them for another 180 days', async () => {
    const tmdb = startTMDB(() => Response.json(page([FIGHT_CLUB])))
    const plugin = new TMDB(V3_KEY)
    const start = Date.now()

    await plugin.searchMovies('a')
    setSystemTime(start + DAY_MS - 60_000)
    await plugin.searchMovies('b')
    expect(countGenreRequests(tmdb)).toHaveLength(1)
    setSystemTime(start + DAY_MS + 60_000)
    await plugin.searchMovies('c')

    expect(countGenreRequests(tmdb)).toHaveLength(2)
  })

  it('that cannot be loaded do not fail the search, and are requested again by the next one', async () => {
    let isDown = true
    startTMDB(() => Response.json(page([FIGHT_CLUB])), url => isDown ? new Response('{', { status: 500 }) : answerGenres(url))
    const plugin = new TMDB(V3_KEY)
    const logs = captureLogs()

    expect(await plugin.searchMovies('a')).toEqual([expect.objectContaining({ genres: [], id: '550' })])
    expect(logs.find(({ sink, text }) => sink === 'console' && text.includes('genre'))).toBeDefined()
    isDown = false

    expect(await plugin.searchMovies('b')).toEqual([expect.objectContaining({ genres: ['Drama', 'Thriller'] })])
  })

  /** Searches on a fake clock. A search that lacks nothing but the genre names says that it left out an invalid film. */
  const createSearches = (tmdb: FakeTMDB) => {
    jest.useFakeTimers()
    const logs = captureLogs()
    const plugin = new TMDB(V3_KEY)
    const ended: string[] = []
    return {
      advance: async (ms: number) => {
        jest.advanceTimersByTime(ms)
        for (let i = 0; i < 100; i++) await Promise.resolve()
      },
      ended,
      search: async (query: string) => {
        const films = await plugin.searchMovies(query)
        ended.push(query)
        return films.map(({ genres, id }) => ({ genres, id }))
      },
      /** Also until TMDB has the request for the names, because one that ends before that never arrives. */
      untilWaiting: async (searches: number) => {
        const countWaiting = () => logs.filter(({ sink, text }) => sink === 'console' && text.includes('invalid')).length
        while (countWaiting() < searches || countGenreRequests(tmdb).length === 0) {
          const { promise, resolve } = Promise.withResolvers<undefined>()
          setImmediate(resolve, undefined)
          await promise
        }
      },
    }
  }

  it('do not keep a search waiting past its own time limit when a later search requested them', async () => {
    const requested = Promise.withResolvers<undefined>()
    const tmdb = startTMDB(async ({ searchParams }) => {
      if (searchParams.get('query') === 'early') await requested.promise
      return Response.json(page([FIGHT_CLUB, null]))
    }, url => {
      requested.resolve(undefined)
      return neverAnswer(url)
    })
    const { advance, ended, search, untilWaiting } = createSearches(tmdb)

    const early = search('early')
    await advance(8_000)
    const late = search('late')
    await untilWaiting(2)
    await advance(2_000)
    expect(ended).toEqual(['early'])
    await advance(8_000)

    for (const films of await Promise.all([early, late])) expect(films).toEqual([{ genres: [], id: '550' }])
    expect(countGenreRequests(tmdb)).toHaveLength(1)
  })

  it('still arrive for a waiting search after the search that requested them reached its time limit', async () => {
    const answer = Promise.withResolvers<undefined>()
    const tmdb = startTMDB(() => Response.json(page([FIGHT_CLUB, null])), async url => {
      await answer.promise
      return answerGenres(url)
    })
    const { advance, search, untilWaiting } = createSearches(tmdb)

    const early = search('early')
    await untilWaiting(1)
    await advance(5_000)
    const late = search('late')
    await untilWaiting(2)
    await advance(5_000)
    expect(await early).toEqual([{ genres: [], id: '550' }])
    answer.resolve(undefined)

    expect(await late).toEqual([{ genres: ['Drama', 'Thriller'], id: '550' }])
    expect(countGenreRequests(tmdb)).toHaveLength(1)
  })

  it('that never arrive are requested again once no search waits for them', async () => {
    let isSilent = true
    const tmdb = startTMDB(() => Response.json(page([FIGHT_CLUB, null])), url => isSilent ? neverAnswer(url) : answerGenres(url))
    const { advance, search, untilWaiting } = createSearches(tmdb)

    const first = search('first')
    await untilWaiting(1)
    await advance(10_000)
    expect(await first).toEqual([{ genres: [], id: '550' }])
    isSilent = false

    expect(await search('second')).toEqual([{ genres: ['Drama', 'Thriller'], id: '550' }])
    expect(countGenreRequests(tmdb)).toHaveLength(2)
  })

  it('that never arrive are requested again after 20 seconds, even if there was always a search waiting for them', async () => {
    let isSilent = true
    const tmdb = startTMDB(() => Response.json(page([FIGHT_CLUB, null])), url => isSilent ? neverAnswer(url) : answerGenres(url))
    const { advance, search, untilWaiting } = createSearches(tmdb)

    const searches: Promise<unknown>[] = []
    for (let started = 1; started <= 4; started++) {
      searches.push(search(`search ${started}`))
      await untilWaiting(started)
      await advance(5_000)
    }
    // The last search has 5 seconds left, so only the end of the request can end it.
    for (const films of await Promise.all(searches)) expect(films).toEqual([{ genres: [], id: '550' }])
    expect(countGenreRequests(tmdb)).toHaveLength(1)
    isSilent = false

    expect(await search('next')).toEqual([{ genres: ['Drama', 'Thriller'], id: '550' }])
    expect(countGenreRequests(tmdb)).toHaveLength(2)
  })
})
