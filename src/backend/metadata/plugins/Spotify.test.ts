/* eslint-disable max-lines, max-lines-per-function */

import { afterEach, describe, expect, it, mock, setSystemTime } from 'bun:test'

import Spotify from './Spotify'

const TOKEN_URL = 'https://accounts.spotify.com/api/token'
const KEYS = { clientId: 'client-id', clientSecret: 'client-secret' }

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
  setSystemTime()
})

const token = (accessToken: string) => ({ access_token: accessToken, expires_in: 3600, token_type: 'Bearer' })

/** Answers token requests from `tokens` in order, failing on any beyond those listed, and every other request with `body`. */
const stubFetch = (body: unknown, tokens: unknown[] = [token('token-1')]) => {
  const pendingTokens = [...tokens]
  const fetchMock = mock<(url: string, init?: RequestInit) => Promise<Response>>(url => {
    if (url !== TOKEN_URL) return Promise.resolve(Response.json(body))
    if (!pendingTokens.length) return Promise.reject(new Error('Unexpected token request'))
    return Promise.resolve(Response.json(pendingTokens.shift()))
  })
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const page = (...items: object[]) => ({ items, total: items.length })
const EMPTY_BODY = { albums: page(), artists: page(), tracks: page() }

const METHODS = ['albumTracks', 'artistAlbums', 'artistTracks', 'searchAlbums', 'searchArtists', 'searchTracks'] as const
const TRACK_METHODS = ['albumTracks', 'artistTracks', 'searchTracks'] as const
const ALBUM_METHODS = ['artistAlbums', 'searchAlbums'] as const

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

const RESPONSES = {
  albumTracks: { key: 'tracks', result: minimalTrack },
  artistAlbums: { key: 'albums', result: minimalAlbum },
  artistTracks: { key: 'tracks', result: minimalTrack },
  searchAlbums: { key: 'albums', result: minimalAlbum },
  searchArtists: { key: 'artists', result: minimalArtist },
  searchTracks: { key: 'tracks', result: minimalTrack },
}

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
    albumTracks: 'https://api.spotify.com/v1/albums/abc123/tracks?limit=50&market=US',
    artistAlbums: 'https://api.spotify.com/v1/artists/abc123/albums?limit=50&market=US',
    artistTracks: 'https://api.spotify.com/v1/artists/abc123/tracks?limit=50&market=US',
    searchAlbums: 'https://api.spotify.com/v1/search?limit=50&market=US&q=AC%2FDC++%26+Bj%C3%B6rk&type=album',
    searchArtists: 'https://api.spotify.com/v1/search?limit=50&market=US&q=AC%2FDC++%26+Bj%C3%B6rk&type=artist',
    searchTracks: 'https://api.spotify.com/v1/search?limit=50&market=US&q=AC%2FDC++%26+Bj%C3%B6rk&type=track',
  }

  for (const method of METHODS) {
    const query = method.startsWith('search') ? 'AC/DC  & Björk' : 'abc123'

    it(`${method} authenticates, then sends the default market and limit with the bearer token`, async () => {
      const fetchMock = stubFetch(EMPTY_BODY)

      expect(await new Spotify(KEYS)[method](query)).toStrictEqual([])
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[0]?.[0]).toBe(TOKEN_URL)
      expect(fetchMock.mock.calls[1]).toStrictEqual([EXPECTED_URLS[method], { headers: { Authorization: 'Bearer token-1' } }])
    })

    it(`${method} sends the configured market and limit`, async () => {
      const fetchMock = stubFetch(EMPTY_BODY)

      await new Spotify(KEYS, 'GB', 20)[method](query)
      expect(fetchMock.mock.calls[1]?.[0]).toBe(EXPECTED_URLS[method].replace('limit=50', 'limit=20').replace('market=US', 'market=GB'))
    })
  }
})

describe('Spotify track results', () => {
  for (const method of TRACK_METHODS) {
    it(`${method} maps complete and minimal tracks`, async () => {
      stubFetch({ tracks: page(fullTrack, minimalTrack, { ...minimalTrack, preview_url: null }) })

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
})

describe('Spotify album results', () => {
  for (const method of ALBUM_METHODS) {
    it(`${method} maps complete and minimal albums, keeping Spotify's own album_type`, async () => {
      stubFetch({ albums: page(fullAlbum, minimalAlbum) })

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
    const fetchMock = stubFetch(EMPTY_BODY)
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
  for (const method of METHODS) {
    const { key, result } = RESPONSES[method]

    it(`${method} reports an invalid response with the validation details`, async () => {
      stubFetch({ error: { message: 'Not found', status: 404 } })

      await expect(new Spotify(KEYS)[method]('query')).rejects.toHaveProperty('message', `Invalid Spotify API response: [
  {
    "expected": "object",
    "code": "invalid_type",
    "path": [
      "${key}"
    ],
    "message": "Invalid input: expected object, received undefined"
  }
]`)
    })

    it(`${method} rejects the whole response when a result field or the total is missing`, async () => {
      for (const field of Object.keys(result)) {
        stubFetch({ [key]: page(result, { ...result, [field]: undefined }) })

        await expect(new Spotify(KEYS)[method]('query')).rejects.toThrow(new RegExp(`^Invalid Spotify API response: [^]*"items",\\s+1,\\s+"${field}"`, 'u'))
      }

      stubFetch({ [key]: { items: [result] } })
      await expect(new Spotify(KEYS)[method]('query')).rejects.toThrow(new RegExp(`^Invalid Spotify API response: [^]*"${key}",\\s+"total"`, 'u'))
    })

    it(`${method} propagates network failures unchanged`, async () => {
      const failure = new Error('network unreachable')
      globalThis.fetch = mock(() => Promise.reject(failure)) as unknown as typeof fetch

      await expect(new Spotify(KEYS)[method]('query')).rejects.toBe(failure)
    })
  }
})
