export type Answer = (url: URL) => Promise<Response> | Response

export interface FakeTMDB {
  countSearches: () => number
  /** Where it listens, for a node that runs in a process of its own. */
  origin: string
  requests: { authorization: null | string; key: null | string; path: string; query: Record<string, string> }[]
}

export const FIGHT_CLUB = {
  adult: false,
  backdrop_path: '/hZkgoQYus5vegHoetLkCJzb17zJ.jpg',
  genre_ids: [18, 53],
  id: 550,
  original_language: 'en',
  original_title: 'Fight Club (original)',
  overview: 'An insomniac and a soap salesman.',
  popularity: 73.433,
  poster_path: '/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg',
  release_date: '1999-10-15',
  title: 'Fight Club',
  video: false,
  vote_average: 8.433,
  vote_count: 26_279,
}
export const BREAKING_BAD = {
  adult: false,
  backdrop_path: '/bsNm9z2TJfe0WO3RedPGWQ8mG1X.jpg',
  first_air_date: '2008-01-20',
  genre_ids: [18, 80],
  id: 1396,
  name: 'Breaking Bad',
  origin_country: ['US'],
  original_language: 'en',
  original_name: 'Breaking Bad (original)',
  overview: 'A chemistry teacher in New Mexico.',
  popularity: 298.884,
  poster_path: '/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
  vote_average: 8.879,
  vote_count: 11_536,
}
const GENRES = {
  movie: [{ id: 18, name: 'Drama' }, { id: 53, name: 'Thriller' }],
  tv: [{ id: 18, name: 'Drama' }, { id: 80, name: 'Crime' }],
}

const originalFetch = globalThis.fetch
const servers: Bun.Server<undefined>[] = []

export const page = (results: unknown[], number = 1, totalPages = 1) => ({ page: number, results, total_pages: totalPages, total_results: results.length })

export const answerGenres: Answer = ({ pathname }) => Response.json({ genres: pathname.includes('/movie/') ? GENRES.movie : GENRES.tv })

export const neverAnswer: Answer = () => Promise.withResolvers<Response>().promise

/** Sends requests for TMDB to `origin`, and refuses every other host. */
export const redirectTMDB = (origin: string) => {
  globalThis.fetch = ((input: string, init?: RequestInit) => {
    const url = new URL(input)
    if (url.origin !== 'https://api.themoviedb.org') return Promise.reject(new Error(`Unexpected request to ${url.origin}`))
    return originalFetch(`${origin}${url.pathname}${url.search}`, init)
  }) as typeof fetch
}

/** A TMDB on this machine, reached by real requests, so that failures are the ones a real connection gives. */
export const startTMDB = (search: Answer, genres: Answer = answerGenres): FakeTMDB => {
  const requests: FakeTMDB['requests'] = []
  const server = Bun.serve({
    fetch: request => {
      const url = new URL(request.url)
      const { api_key: key = null, ...query } = Object.fromEntries(url.searchParams)
      requests.push({ authorization: request.headers.get('authorization'), key, path: url.pathname, query })
      return url.pathname.startsWith('/3/genre/') ? genres(url) : search(url)
    },
    hostname: '127.0.0.1',
    port: 0,
  })
  servers.push(server)
  const origin = `http://127.0.0.1:${server.port}`
  redirectTMDB(origin)
  return { countSearches: () => requests.filter(({ path }) => path.startsWith('/3/search/')).length, origin, requests }
}

/** Call this after each test that starts or redirects TMDB. */
export const stopTMDB = async () => {
  globalThis.fetch = originalFetch
  for (const server of servers.splice(0)) await server.stop(true)
}
