/* eslint-disable max-lines, max-lines-per-function */

import { afterEach, describe, expect, it, mock, type Mock, setSystemTime } from 'bun:test'

import Spotify from './Spotify'

const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const KEYS = { clientId: 'client-id', clientSecret: 'client-secret' }

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  setSystemTime()
})

const token = (accessToken: string) => ({ access_token: accessToken, expires_in: 3600, token_type: 'Bearer' })

type FetchStub = (url: string, init?: RequestInit) => Promise<Response>

/** Answers token requests from `tokens` in order, failing on any beyond those listed, and every other request with `body`, or its result for that URL. */
const stubFetch = (body: unknown, tokens: unknown[] = [token('token-1')]) => {
  const pendingTokens = [...tokens]
  const fetchMock = mock<FetchStub>(url => {
    if (url !== TOKEN_URL) return Promise.resolve(Response.json(typeof body === 'function' ? body(url) : body))
    if (!pendingTokens.length) return Promise.reject(new Error('Unexpected token request'))
    return Promise.resolve(Response.json(pendingTokens.shift()))
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const page = (...items: object[]) => ({ items, next: null as null | string, total: items.length })
const EMPTY_BODY = { albums: page(), artists: page(), tracks: page() }
const ERROR_BODY = { error: { message: 'Invalid limit', status: 400 } }

/** Serves the part of `items` that `url` asks for, refusing a limit above `maxLimit` as Spotify does. */
const servePage = (items: object[], url: string, maxLimit = 10) => {
  const { searchParams } = new URL(url)
  const limit = Number(searchParams.get('limit') ?? 20)
  const offset = Number(searchParams.get('offset') ?? 0)
  if (limit > maxLimit) return undefined
  const next = offset + limit < items.length ? 'https://example.com/next-page' : null
  return { items: items.slice(offset, offset + limit), next, total: items.length }
}

/** The path, limit and offset of every API request, leaving out token requests. */
const pageRequests = (fetchMock: Mock<FetchStub>) => fetchMock.mock.calls.map(([url]) => url).filter(url => url !== TOKEN_URL).map(url => {
  const { origin, pathname, searchParams } = new URL(url)
  return [origin + pathname, searchParams.get('limit'), searchParams.get('offset')]
})

const METHODS = ['albumTracks', 'artistAlbums', 'artistTracks', 'searchAlbums', 'searchArtists', 'searchTracks'] as const
const TOP_LEVEL_TRACK_METHODS = ['artistTracks', 'searchTracks'] as const
const ALBUM_METHODS = ['artistAlbums', 'searchAlbums'] as const
const PAGED_METHODS = ['artistAlbums', 'searchAlbums', 'searchArtists', 'searchTracks'] as const

const minimalTrack = {
  album: { images: [], name: 'Cross' },
  artists: [{ name: 'Justice' }],
  duration_ms: 234000,
  external_urls: { spotify: 'https://open.spotify.com/track/t2' },
  id: 't2',
  name: 'Genesis',
  popularity: 0,
}

const fullTrack = {
  album: {
    images: [
      { height: 640, url: 'https://example.com/track/large.jpg', width: 640 },
      { height: 64, url: 'https://example.com/track/small.jpg', width: 64 },
    ],
    name: 'Discovery',
  },
  artists: [{ name: 'Daft Punk' }, { name: 'Romanthony' }],
  duration_ms: 320357,
  external_urls: { other: 'dropped', spotify: 'https://open.spotify.com/track/t1' },
  id: 't1',
  name: 'One More Time',
  popularity: 79,
  preview_url: 'https://example.com/preview.mp3',
}

// Tracks inside an album response carry no album or popularity
const minimalAlbumTrack = {
  artists: [{ name: 'Justice' }],
  duration_ms: 234000,
  external_urls: { spotify: 'https://open.spotify.com/track/t2' },
  id: 't2',
  name: 'Genesis',
}

const fullAlbumTrack = {
  artists: [{ name: 'Daft Punk' }, { name: 'Romanthony' }],
  duration_ms: 320357,
  external_urls: { other: 'dropped', spotify: 'https://open.spotify.com/track/t1' },
  id: 't1',
  name: 'One More Time',
  preview_url: 'https://example.com/preview.mp3',
}

const minimalAlbum = {
  album_type: 'single',
  artists: [{ name: 'Justice' }],
  external_urls: { spotify: 'https://open.spotify.com/album/a2' },
  id: 'a2',
  images: [],
  name: 'Cross',
  release_date: '2007',
  total_tracks: 12,
}

const fullAlbum = {
  album_type: 'compilation',
  artists: [{ name: 'Daft Punk' }, { name: 'Romanthony' }],
  external_urls: { other: 'dropped', spotify: 'https://open.spotify.com/album/a1' },
  id: 'a1',
  images: [
    { height: 640, url: 'https://example.com/album/large.jpg', width: 640 },
    { height: 64, url: 'https://example.com/album/small.jpg', width: 64 },
  ],
  name: 'Discovery',
  release_date: '2001-03-12',
  release_date_precision: 'day',
  total_tracks: 2,
}

const minimalArtist = {
  external_urls: { spotify: 'https://open.spotify.com/artist/r2' },
  followers: { total: 0 },
  genres: [],
  id: 'r2',
  images: [],
  name: 'Justice',
  popularity: 0,
}

const fullArtist = {
  external_urls: { other: 'dropped', spotify: 'https://open.spotify.com/artist/r1' },
  followers: { total: 9500000 },
  genres: ['electro', 'filter house'],
  id: 'r1',
  images: [{ url: 'https://example.com/artist/large.jpg' }, { url: 'https://example.com/artist/small.jpg' }],
  name: 'Daft Punk',
  popularity: 83,
}

/** Each endpoint's documented response around `results`. */
const BODIES = {
  albumTracks: (...tracks: object[]) => ({ ...fullAlbum, tracks: page(...tracks) }),
  artistAlbums: page,
  artistTracks: (...tracks: object[]) => ({ tracks }),
  searchAlbums: (...albums: object[]) => ({ albums: page(...albums) }),
  searchArtists: (...artists: object[]) => ({ artists: page(...artists) }),
  searchTracks: (...tracks: object[]) => ({ tracks: page(...tracks) }),
}

const RESULTS = {
  albumTracks: minimalAlbumTrack,
  artistAlbums: minimalAlbum,
  artistTracks: minimalTrack,
  searchAlbums: minimalAlbum,
  searchArtists: minimalArtist,
  searchTracks: minimalTrack,
}

/** The key each response keeps its page under, or null where the response is the page. */
const PAGE_KEYS = { albumTracks: 'tracks', artistAlbums: null, searchAlbums: 'albums', searchArtists: 'artists', searchTracks: 'tracks' }

const OMITTED_ON_PERSONAL_TIER = ['followers', 'genres', 'popularity']

/** `count` results for `method`, with the IDs '0', '1', '2'... */
const numbered = (method: typeof METHODS[number], count: number) => Array.from({ length: count }, (_, index) => ({ ...RESULTS[method], id: String(index) }))
const ids = (count: number) => Array.from({ length: count }, (_, index) => String(index))

describe('Spotify constructor', () => {
  it('rejects a limit above 50', () => {
    expect(() => new Spotify(KEYS, 'US', 51)).toThrow(new Error('Maximum limit is 50'))
  })

  it('accepts a limit of exactly 50 and identifies itself as Spotify', () => {
    expect(new Spotify(KEYS, 'US', 50).id).toBe('Spotify')
  })
})

describe('Spotify requests', () => {
  const EXPECTED_URLS = {
    albumTracks: 'https://api.spotify.com/v1/albums/abc123?market=US',
    artistAlbums: 'https://api.spotify.com/v1/artists/abc123/albums?market=US&limit=10&offset=0',
    artistTracks: 'https://api.spotify.com/v1/artists/abc123/top-tracks?market=US',
    searchAlbums: 'https://api.spotify.com/v1/search?market=US&q=AC%2FDC++%26+Bj%C3%B6rk&type=album&limit=10&offset=0',
    searchArtists: 'https://api.spotify.com/v1/search?market=US&q=AC%2FDC++%26+Bj%C3%B6rk&type=artist&limit=10&offset=0',
    searchTracks: 'https://api.spotify.com/v1/search?market=US&q=AC%2FDC++%26+Bj%C3%B6rk&type=track&limit=10&offset=0',
  }

  for (const method of METHODS) {
    const query = method.startsWith('search') ? 'AC/DC  & Björk' : 'abc123'

    it(`${method} authenticates, then sends one request with the default market and the bearer token`, async () => {
      const fetchMock = stubFetch(BODIES[method]())

      expect(await new Spotify(KEYS)[method](query)).toStrictEqual([])
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[0]?.[0]).toBe(TOKEN_URL)
      expect(fetchMock.mock.calls[1]).toStrictEqual([EXPECTED_URLS[method], { headers: { Authorization: 'Bearer token-1' } }])
    })

    it(`${method} sends the configured market and a limit below one page`, async () => {
      const fetchMock = stubFetch(BODIES[method]())

      await new Spotify(KEYS, 'GB', 5)[method](query)
      expect(fetchMock.mock.calls[1]?.[0]).toBe(EXPECTED_URLS[method].replace('limit=10', 'limit=5').replace('market=US', 'market=GB'))
    })
  }

  it('artistTracks returns no more top tracks than the configured limit', async () => {
    stubFetch(BODIES.artistTracks(...numbered('artistTracks', 10)))

    const tracks = await new Spotify(KEYS, 'US', 3).artistTracks('abc123')
    expect(tracks.map(({ id }) => id)).toStrictEqual(ids(3))
  })
})

describe('Spotify paging', () => {
  for (const method of PAGED_METHODS) {
    const key = PAGE_KEYS[method]
    const url = `https://api.spotify.com/v1/${key ? 'search' : 'artists/abc123/albums'}`
    const serve = (items: object[]) => (requestUrl: string) => {
      const body = servePage(items, requestUrl)
      return body ? key ? { [key]: body } : body : ERROR_BODY
    }

    it.each([
      { available: 60, limit: 50, requests: [['10', '0'], ['10', '10'], ['10', '20'], ['10', '30'], ['10', '40']], returned: 50 },
      { available: 60, limit: 25, requests: [['10', '0'], ['10', '10'], ['5', '20']], returned: 25 },
      { available: 13, limit: 50, requests: [['10', '0'], ['10', '10']], returned: 13 },
      { available: 10, limit: 50, requests: [['10', '0']], returned: 10 },
      { available: 0, limit: 50, requests: [['10', '0']], returned: 0 },
    ])(`${method} returns $returned of $available results for a limit of $limit`, async ({ available, limit, requests, returned }) => {
      const fetchMock = stubFetch(serve(numbered(method, available)))

      const results = await new Spotify(KEYS, 'US', limit)[method]('abc123')
      expect(results.map(({ id }) => id)).toStrictEqual(ids(returned))
      expect(pageRequests(fetchMock)).toStrictEqual(requests.map(request => [url, ...request]))
    })

    it(`${method} stops at an empty page even if it names a next one`, async () => {
      const bodies = [numbered(method, 10), []].map(items => ({ ...page(...items), next: 'https://example.com/next-page' }))
      const fetchMock = stubFetch(() => {
        const body = bodies.shift()
        return key ? { [key]: body } : body
      })

      expect(await new Spotify(KEYS)[method]('abc123')).toHaveLength(10)
      expect(pageRequests(fetchMock)).toStrictEqual([[url, '10', '0'], [url, '10', '10']])
    })

    it(`${method} rejects when a later page fails`, async () => {
      const servePages = serve(numbered(method, 30))
      stubFetch((requestUrl: string) => requestUrl.includes('offset=10') ? ERROR_BODY : servePages(requestUrl))

      await expect(new Spotify(KEYS)[method]('abc123')).rejects.toThrow(/^Invalid Spotify API response: /u)
    })
  }

  const ALBUM_URL = 'https://api.spotify.com/v1/albums/abc123'
  const serveAlbum = (embedded: number, available: number) => {
    const tracks = numbered('albumTracks', available)
    return (url: string) => url.includes('/tracks')
      ? servePage(tracks, url, 50)
      : { ...fullAlbum, tracks: { ...page(...tracks.slice(0, embedded)), next: embedded < available ? 'https://example.com/next-page' : null, total: available } }
  }

  it.each([
    { available: 60, embedded: 50, limit: 50, returned: 50, trackRequests: [] },
    { available: 60, embedded: 20, limit: 50, returned: 50, trackRequests: [['30', '20']] },
    { available: 24, embedded: 20, limit: 50, returned: 24, trackRequests: [['30', '20']] },
    { available: 60, embedded: 20, limit: 5, returned: 5, trackRequests: [] },
    { available: 60, embedded: 0, limit: 50, returned: 0, trackRequests: [] },
  ])('albumTracks returns $returned of $available tracks for a limit of $limit when the album embeds $embedded', async ({ available, embedded, limit, returned, trackRequests }) => {
    const fetchMock = stubFetch(serveAlbum(embedded, available))

    const tracks = await new Spotify(KEYS, 'US', limit).albumTracks('abc123')
    expect(tracks.map(({ id }) => id)).toStrictEqual(ids(returned))
    expect(new Set(tracks.map(({ album }) => album))).toStrictEqual(new Set(returned ? ['Discovery'] : []))
    expect(pageRequests(fetchMock)).toStrictEqual([[ALBUM_URL, null, null], ...trackRequests.map(request => [`${ALBUM_URL}/tracks`, ...request])])
  })
})

describe('Spotify IDs in paths', () => {
  const PATHS = { albumTracks: ['albums', ''], artistAlbums: ['artists', '/albums'], artistTracks: ['artists', '/top-tracks'] } as const

  for (const method of ['albumTracks', 'artistAlbums', 'artistTracks'] as const) {
    it.each([
      ['a/b', 'a%2Fb'],
      ['../me', '..%2Fme'],
      ['..\\me', '..%5Cme'],
      ['a?b#c', 'a%3Fb%23c'],
      ['%2e%2e', '%252e%252e'],
      ['ü x', '%C3%BC%20x'],
    ])(`${method} keeps the ID %p inside its path segment`, async (id, escaped) => {
      const fetchMock = stubFetch(BODIES[method]())

      await new Spotify(KEYS)[method](id)
      const { pathname, search } = new URL(fetchMock.mock.calls[1]?.[0] ?? '')
      expect(pathname).toBe(`/v1/${PATHS[method][0]}/${escaped}${PATHS[method][1]}`)
      expect(search).toStartWith('?market=US')
    })

    it.each(['', '.', '..'])(`${method} rejects the ID %p without sending a request`, async id => {
      const fetchMock = stubFetch(BODIES[method]())

      await expect(new Spotify(KEYS)[method](id)).rejects.toThrow(new Error(`Invalid Spotify ID: "${id}"`))
      expect(fetchMock).not.toHaveBeenCalled()
    })
  }
})

describe('Spotify images', () => {
  const images = [
    { height: null, url: 'https://example.com/widest.jpg', width: null },
    { height: 300, url: 'https://example.com/medium.jpg', width: 300 },
  ]

  for (const method of METHODS) {
    it(`${method} accepts images of unknown size and uses the first, which Spotify documents as the widest`, async () => {
      stubFetch(method === 'albumTracks'
        ? { ...BODIES.albumTracks(minimalAlbumTrack), images }
        : BODIES[method]({ ...RESULTS[method], album: { images, name: 'Cross' }, images }))

      const results = await new Spotify(KEYS)[method]('query')
      expect(results.map(({ image_url }) => image_url)).toStrictEqual(['https://example.com/widest.jpg'])
    })
  }
})

describe('Spotify track results', () => {
  for (const method of TOP_LEVEL_TRACK_METHODS) {
    it(`${method} maps complete and minimal tracks`, async () => {
      stubFetch(BODIES[method](fullTrack, minimalTrack, { ...minimalTrack, preview_url: null }))

      const minimalResult = {
        album: 'Cross',
        artists: ['Justice'],
        confidence: 1,
        duration_ms: 234000,
        external_urls: { spotify: 'https://open.spotify.com/track/t2' },
        id: 't2',
        image_url: '',
        name: 'Genesis',
        plugin_id: 'Spotify',
        popularity: 0,
        preview_url: '',
      }
      expect(await new Spotify(KEYS)[method]('query')).toStrictEqual([
        {
          album: 'Discovery',
          artists: ['Daft Punk', 'Romanthony'],
          confidence: 1,
          duration_ms: 320357,
          external_urls: { spotify: 'https://open.spotify.com/track/t1' },
          id: 't1',
          image_url: 'https://example.com/track/large.jpg',
          name: 'One More Time',
          plugin_id: 'Spotify',
          popularity: 79,
          preview_url: 'https://example.com/preview.mp3',
        },
        minimalResult,
        minimalResult,
      ])
    })
  }

  it('albumTracks takes the album name and image from the album and reports no popularity', async () => {
    stubFetch(BODIES.albumTracks(fullAlbumTrack, minimalAlbumTrack, { ...minimalAlbumTrack, preview_url: null }))

    const minimalResult = {
      album: 'Discovery',
      artists: ['Justice'],
      confidence: 1,
      duration_ms: 234000,
      external_urls: { spotify: 'https://open.spotify.com/track/t2' },
      id: 't2',
      image_url: 'https://example.com/album/large.jpg',
      name: 'Genesis',
      plugin_id: 'Spotify',
      popularity: 0,
      preview_url: '',
    }
    expect(await new Spotify(KEYS).albumTracks('query')).toStrictEqual([
      {
        album: 'Discovery',
        artists: ['Daft Punk', 'Romanthony'],
        confidence: 1,
        duration_ms: 320357,
        external_urls: { spotify: 'https://open.spotify.com/track/t1' },
        id: 't1',
        image_url: 'https://example.com/album/large.jpg',
        name: 'One More Time',
        plugin_id: 'Spotify',
        popularity: 0,
        preview_url: 'https://example.com/preview.mp3',
      },
      minimalResult,
      minimalResult,
    ])
  })
})

describe('Spotify album results', () => {
  for (const method of ALBUM_METHODS) {
    it(`${method} maps complete and minimal albums, keeping Spotify's own album_type`, async () => {
      stubFetch(BODIES[method](fullAlbum, minimalAlbum))

      expect(await new Spotify(KEYS)[method]('query')).toStrictEqual([
        {
          album_type: 'compilation',
          artists: ['Daft Punk', 'Romanthony'],
          confidence: 1,
          external_urls: { spotify: 'https://open.spotify.com/album/a1' },
          id: 'a1',
          image_url: 'https://example.com/album/large.jpg',
          name: 'Discovery',
          plugin_id: 'Spotify',
          release_date: '2001-03-12',
          total_tracks: 2,
        },
        {
          album_type: 'single',
          artists: ['Justice'],
          confidence: 1,
          external_urls: { spotify: 'https://open.spotify.com/album/a2' },
          id: 'a2',
          image_url: '',
          name: 'Cross',
          plugin_id: 'Spotify',
          release_date: '2007',
          total_tracks: 12,
        },
      ])
    })
  }
})

describe('Spotify artist results', () => {
  it('searchArtists maps complete and minimal artists', async () => {
    stubFetch({ artists: page(fullArtist, minimalArtist) })

    expect(await new Spotify(KEYS).searchArtists('query')).toStrictEqual([
      {
        confidence: 1,
        external_urls: { spotify: 'https://open.spotify.com/artist/r1' },
        followers: 9500000,
        genres: ['electro', 'filter house'],
        id: 'r1',
        image_url: 'https://example.com/artist/large.jpg',
        name: 'Daft Punk',
        plugin_id: 'Spotify',
        popularity: 83,
      },
      {
        confidence: 1,
        external_urls: { spotify: 'https://open.spotify.com/artist/r2' },
        followers: 0,
        genres: [],
        id: 'r2',
        image_url: '',
        name: 'Justice',
        plugin_id: 'Spotify',
        popularity: 0,
      },
    ])
  })
})

describe('Spotify Personal tier', () => {
  it('searchArtists accepts artists without followers, genres or popularity', async () => {
    stubFetch(BODIES.searchArtists({ ...fullArtist, followers: undefined, genres: undefined, popularity: undefined }))

    const artists = await new Spotify(KEYS).searchArtists('query')
    expect(artists.map(({ followers, genres, id, popularity }) => ({ followers, genres, id, popularity }))).toStrictEqual([{ followers: 0, genres: [], id: 'r1', popularity: 0 }])
  })

  it('searchTracks accepts tracks without popularity', async () => {
    stubFetch(BODIES.searchTracks({ ...fullTrack, popularity: undefined }))

    const tracks = await new Spotify(KEYS).searchTracks('query')
    expect(tracks.map(({ id, popularity }) => ({ id, popularity }))).toStrictEqual([{ id: 't1', popularity: 0 }])
  })
})

describe('Spotify authentication', () => {
  it('requests a client-credentials token with the configured keys', async () => {
    const fetchMock = stubFetch(EMPTY_BODY)

    await new Spotify(KEYS).searchTracks('query')
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe(TOKEN_URL)
    expect(init?.body).toBeInstanceOf(URLSearchParams)
    expect({ ...init, body: String(init?.body) }).toStrictEqual({
      body: 'grant_type=client_credentials',
      headers: {
        Authorization: 'Basic Y2xpZW50LWlkOmNsaWVudC1zZWNyZXQ=',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      method: 'POST',
    })
  })

  it('reuses one token across every method', async () => {
    const bodies = METHODS.map(method => BODIES[method]())
    const fetchMock = stubFetch(() => bodies.shift())
    const spotify = new Spotify(KEYS)

    for (const method of METHODS) await spotify[method]('query')
    const [tokenCall, ...apiCalls] = fetchMock.mock.calls
    expect(tokenCall?.[0]).toBe(TOKEN_URL)
    expect(apiCalls.map(([, init]) => init)).toStrictEqual(METHODS.map(() => ({ headers: { Authorization: 'Bearer token-1' } })))
  })

  it('refreshes the token one minute before it expires', async () => {
    const start = Date.UTC(2026, 0, 1)
    const fetchMock = stubFetch(EMPTY_BODY, [token('token-1'), token('token-2')])
    const spotify = new Spotify(KEYS)
    const authorizationAt = async (elapsedMs: number) => {
      setSystemTime(start + elapsedMs)
      await spotify.searchTracks('query')
      return fetchMock.mock.lastCall?.[1]?.headers
    }

    expect(await authorizationAt(0)).toStrictEqual({ Authorization: 'Bearer token-1' })
    expect(await authorizationAt(3_539_999)).toStrictEqual({ Authorization: 'Bearer token-1' })
    expect(await authorizationAt(3_540_000)).toStrictEqual({ Authorization: 'Bearer token-2' })
    expect(await authorizationAt(3_540_001)).toStrictEqual({ Authorization: 'Bearer token-2' })
    expect(fetchMock.mock.calls.filter(([url]) => url === TOKEN_URL)).toHaveLength(2)
  })

  it('reports an invalid token response, skips the API request, and authenticates again next time', async () => {
    const fetchMock = stubFetch(EMPTY_BODY, [{ ...token('token-1'), token_type: 'Basic' }, token('token-2')])
    const spotify = new Spotify(KEYS)

    await expect(spotify.searchTracks('query')).rejects.toHaveProperty('message', `Invalid Spotify token response: [
  {
    "code": "invalid_value",
    "values": [
      "Bearer"
    ],
    "path": [
      "token_type"
    ],
    "message": "Invalid input: expected \\"Bearer\\""
  }
]`)
    expect(fetchMock.mock.calls.map(([url]) => url)).toStrictEqual([TOKEN_URL])

    await spotify.searchTracks('query')
    expect(fetchMock.mock.lastCall?.[1]).toStrictEqual({ headers: { Authorization: 'Bearer token-2' } })
  })
})

describe('Spotify failures', () => {
  const MISSING_FIELDS: Record<typeof METHODS[number], Record<string, string>> = {
    albumTracks: { images: 'array', name: 'string', tracks: 'object' },
    artistAlbums: { items: 'array', next: 'string', total: 'number' },
    artistTracks: { tracks: 'array' },
    searchAlbums: { albums: 'object' },
    searchArtists: { artists: 'object' },
    searchTracks: { tracks: 'object' },
  }

  for (const method of METHODS) {
    it(`${method} reports an invalid response with the validation details`, async () => {
      stubFetch({ error: { message: 'Not found', status: 404 } })

      const issues = Object.entries(MISSING_FIELDS[method]).map(([field, expected]) => `  {
    "expected": "${expected}",
    "code": "invalid_type",
    "path": [
      "${field}"
    ],
    "message": "Invalid input: expected ${expected}, received undefined"
  }`)
      await expect(new Spotify(KEYS)[method]('query')).rejects.toHaveProperty('message', `Invalid Spotify API response: [\n${issues.join(',\n')}\n]`)
    })

    it(`${method} rejects the whole response when a result field is missing`, async () => {
      const result = RESULTS[method]
      for (const field of Object.keys(result).filter(field => !OMITTED_ON_PERSONAL_TIER.includes(field))) {
        stubFetch(BODIES[method](result, { ...result, [field]: undefined }))

        await expect(new Spotify(KEYS)[method]('query')).rejects.toThrow(new RegExp(`^Invalid Spotify API response: [^]*"${method === 'artistTracks' ? 'tracks' : 'items'}",\\s+1,\\s+"${field}"`, 'u'))
      }
    })

    it(`${method} propagates network failures unchanged`, async () => {
      const failure = new Error('network unreachable')
      globalThis.fetch = mock(() => Promise.reject(failure)) as unknown as typeof fetch

      await expect(new Spotify(KEYS)[method]('query')).rejects.toBe(failure)
    })
  }

  for (const method of ['albumTracks', ...PAGED_METHODS] as const) {
    it(`${method} rejects the whole response when the total is missing`, async () => {
      const key = PAGE_KEYS[method]
      const incomplete = { ...page(RESULTS[method]), total: undefined }
      stubFetch(key ? { ...fullAlbum, [key]: incomplete } : incomplete)

      await expect(new Spotify(KEYS)[method]('query')).rejects.toThrow(/^Invalid Spotify API response: [^]*"total"\s+\]/u)
    })
  }
})
