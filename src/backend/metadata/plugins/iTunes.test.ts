/* eslint-disable max-lines */

import { afterEach, describe, expect, it, mock } from 'bun:test'

import ITunes from './iTunes'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

const stubFetch = (respond: () => Promise<Response>) => {
  const fetchMock = mock<(...args: unknown[]) => Promise<Response>>(respond)
  globalThis.fetch = fetchMock as unknown as typeof fetch
  return fetchMock
}

const stubResults = (...results: object[]) => stubFetch(() => Promise.resolve(Response.json({ resultCount: results.length, results })))

const LOOKUPS = ['albumTracks', 'artistAlbums', 'artistTracks'] as const
const SEARCHES = ['searchAlbums', 'searchArtists', 'searchTracks'] as const
const METHODS = [...LOOKUPS, ...SEARCHES]
const TRACK_METHODS = ['albumTracks', 'artistTracks', 'searchTracks'] as const
const ALBUM_METHODS = ['artistAlbums', 'searchAlbums'] as const

const minimalTrack = {
  artistName: 'Justice',
  artworkUrl100: 'https://example.com/track/cover.jpg',
  trackId: 2,
  trackName: 'Genesis',
  trackViewUrl: 'https://music.apple.com/us/song/2',
  wrapperType: 'track',
}

const fullTrack = {
  artistName: 'Daft Punk',
  artworkUrl100: 'https://example.com/track/100x100bb.jpg',
  collectionName: 'Discovery',
  previewUrl: 'https://example.com/preview.m4a',
  trackId: 1,
  trackName: 'One More Time',
  trackTimeMillis: 320357,
  trackViewUrl: 'https://music.apple.com/us/song/1',
  wrapperType: 'track',
}

const minimalAlbum = {
  artistName: 'Justice',
  collectionId: 20,
  collectionName: 'Cross',
  wrapperType: 'collection',
}

const fullAlbum = {
  artistName: 'Daft Punk',
  artworkUrl100: 'https://example.com/album/100x100bb.jpg',
  collectionId: 10,
  collectionName: 'Discovery',
  collectionType: 'Album',
  collectionViewUrl: 'https://music.apple.com/us/album/10',
  releaseDate: '2001-03-12T08:00:00Z',
  trackCount: 14,
  wrapperType: 'collection',
}

const minimalArtist = { artistId: 200, artistName: 'Justice' }

const fullArtist = {
  artistId: 100,
  artistName: 'Daft Punk',
  artistViewUrl: 'https://music.apple.com/us/artist/100',
  artworkUrl100: 'https://example.com/artist/100x100bb.jpg',
  primaryGenreName: 'Electronic',
}

const invalidTypeMessage = (field: string, expected: string) => `Invalid iTunes API response: [
  {
    "expected": "${expected}",
    "code": "invalid_type",
    "path": [
      "${field}"
    ],
    "message": "Invalid input: expected ${expected}, received undefined"
  }
]`

describe('iTunes constructor', () => {
  it('rejects a limit above 200', () => {
    expect(() => new ITunes('US', 201)).toThrow(new Error('Maximum limit is 200'))
  })

  it('accepts a limit of exactly 200 and identifies itself as iTunes', () => {
    expect(new ITunes('US', 200).id).toBe('iTunes')
  })
})

describe('iTunes requests', () => {
  const ID_QUERY = '697194953 &x'
  const TERM_QUERY = 'AC/DC  &\tBjörk'
  const EXPECTED_URLS = {
    albumTracks: 'https://itunes.apple.com/lookup?country=US&entity=song&id=697194953+%26x&limit=200&media=music',
    artistAlbums: 'https://itunes.apple.com/lookup?country=US&entity=album&id=697194953+%26x&limit=200&media=music',
    artistTracks: 'https://itunes.apple.com/lookup?country=US&entity=song&id=697194953+%26x&limit=200&media=music',
    searchAlbums: 'https://itunes.apple.com/search?country=US&entity=album&limit=200&media=music&term=AC%2FDC++%26%09Bj%C3%B6rk',
    searchArtists: 'https://itunes.apple.com/search?country=US&entity=musicArtist&limit=200&media=music&term=AC%2FDC++%26%09Bj%C3%B6rk',
    searchTracks: 'https://itunes.apple.com/search?country=US&entity=musicTrack&limit=200&media=music&term=AC%2FDC++%26%09Bj%C3%B6rk',
  }

  for (const method of METHODS) {
    const query = method.startsWith('search') ? TERM_QUERY : ID_QUERY

    it(`${method} sends one plain GET with the default country and limit`, async () => {
      const fetchMock = stubResults()

      expect(await new ITunes()[method](query)).toStrictEqual([])
      expect(fetchMock.mock.calls).toStrictEqual([[EXPECTED_URLS[method]]])
    })

    it(`${method} sends the configured country and limit`, async () => {
      const fetchMock = stubResults()

      await new ITunes('GB', 25)[method](query)
      expect(fetchMock.mock.calls).toStrictEqual([[
        EXPECTED_URLS[method].replace('country=US', 'country=GB').replace('limit=200', 'limit=25'),
      ]])
    })
  }

  for (const method of SEARCHES) {
    it.each(['daft punk', 'simon & garfunkel', '+44', 'C++', '100%', '宇多田ヒカル', 'Björk'])(`${method} sends the term %p unchanged`, async term => {
      const fetchMock = stubResults()

      await new ITunes()[method](term)
      expect(new URL(String(fetchMock.mock.calls[0]?.[0])).searchParams.get('term')).toBe(term)
    })
  }
})

describe('iTunes track results', () => {
  for (const method of TRACK_METHODS) {
    it(`${method} maps complete and minimal tracks`, async () => {
      stubResults(fullTrack, minimalTrack)

      expect(await new ITunes()[method]('query')).toStrictEqual([
        {
          album: 'Discovery',
          artists: ['Daft Punk'],
          confidence: 1,
          duration_ms: 320357,
          external_urls: { itunes: 'https://music.apple.com/us/song/1' },
          id: '1',
          image_url: 'https://example.com/track/600x600bb.jpg',
          name: 'One More Time',
          plugin_id: 'iTunes',
          popularity: 0,
          preview_url: 'https://example.com/preview.m4a',
        },
        {
          album: '',
          artists: ['Justice'],
          confidence: 1,
          duration_ms: 0,
          external_urls: { itunes: 'https://music.apple.com/us/song/2' },
          id: '2',
          image_url: 'https://example.com/track/cover.jpg',
          name: 'Genesis',
          plugin_id: 'iTunes',
          popularity: 0,
          preview_url: '',
        },
      ])
    })
  }
})

describe('iTunes album results', () => {
  for (const method of ALBUM_METHODS) {
    it(`${method} maps complete and minimal albums`, async () => {
      stubResults(fullAlbum, minimalAlbum)

      expect(await new ITunes()[method]('query') as object[]).toStrictEqual([
        {
          address: '0x0',
          album_type: 'album',
          artists: ['Daft Punk'],
          confidence: 1,
          external_urls: { itunes: 'https://music.apple.com/us/album/10' },
          id: '10',
          image_url: 'https://example.com/album/600x600bb.jpg',
          name: 'Discovery',
          plugin_id: 'iTunes',
          release_date: '2001-03-12T08:00:00Z',
          total_tracks: 14,
        },
        {
          address: '0x0',
          album_type: 'single',
          artists: ['Justice'],
          confidence: 1,
          external_urls: {},
          id: '20',
          image_url: '',
          name: 'Cross',
          plugin_id: 'iTunes',
          release_date: '',
          total_tracks: 0,
        },
      ])
    })

    it(`${method} derives album_type from the track count`, async () => {
      stubResults(...[1, 3, 4, 6, 7].map(trackCount => ({ ...minimalAlbum, trackCount })))

      const albums = await new ITunes()[method]('query')
      expect(albums.map(album => [album.total_tracks, album.album_type])).toStrictEqual([
        [1, 'single'],
        [3, 'single'],
        [4, 'ep'],
        [6, 'ep'],
        [7, 'album'],
      ])
    })
  }
})

describe('iTunes artist results', () => {
  it('searchArtists maps complete and minimal artists', async () => {
    stubResults(fullArtist, minimalArtist)

    expect(await new ITunes().searchArtists('query')).toStrictEqual([
      {
        confidence: 1,
        external_urls: { itunes: 'https://music.apple.com/us/artist/100' },
        followers: 0,
        genres: ['Electronic'],
        id: '100',
        image_url: 'https://example.com/artist/600x600bb.jpg',
        name: 'Daft Punk',
        plugin_id: 'iTunes',
        popularity: 0,
      },
      {
        confidence: 1,
        external_urls: {},
        followers: 0,
        genres: [],
        id: '200',
        image_url: '',
        name: 'Justice',
        plugin_id: 'iTunes',
        popularity: 0,
      },
    ])
  })
})

describe('iTunes wrapperType filter', () => {
  // The dropped entries would fail validation, so these also prove filtering runs before parsing.
  for (const method of ['albumTracks', 'artistTracks'] as const) {
    it(`${method} keeps only track entries`, async () => {
      stubResults({ wrapperType: 'artist' }, fullTrack, { wrapperType: 'collection' }, {}, minimalTrack)

      const tracks = await new ITunes()[method]('query')
      expect(tracks.map(track => track.id)).toStrictEqual(['1', '2'])
    })
  }

  it('artistAlbums keeps only collection entries', async () => {
    stubResults({ wrapperType: 'artist' }, fullAlbum, { wrapperType: 'track' }, {}, minimalAlbum)

    const albums = await new ITunes().artistAlbums('query')
    expect(albums.map(album => album.id)).toStrictEqual(['10', '20'])
  })

  it('artistAlbums returns nothing for an artist without albums', async () => {
    stubResults({ ...fullArtist, wrapperType: 'artist' })

    expect(await new ITunes().artistAlbums('query')).toStrictEqual([])
  })

  const SEARCH_RESULTS = { searchAlbums: fullAlbum, searchArtists: fullArtist, searchTracks: fullTrack }
  for (const method of SEARCHES) {
    it(`${method} does not filter by wrapperType`, async () => {
      stubResults({ ...SEARCH_RESULTS[method], wrapperType: 'other' })

      expect(await new ITunes()[method]('query')).toHaveLength(1)
    })
  }
})

describe('iTunes failures', () => {
  const REQUIRED_FIELDS = {
    albumTracks: { fields: ['artistName', 'artworkUrl100', 'trackId', 'trackName', 'trackViewUrl'], result: minimalTrack },
    artistAlbums: { fields: ['artistName', 'collectionId', 'collectionName'], result: minimalAlbum },
    artistTracks: { fields: ['artistName', 'artworkUrl100', 'trackId', 'trackName', 'trackViewUrl'], result: minimalTrack },
    searchAlbums: { fields: ['artistName', 'collectionId', 'collectionName'], result: minimalAlbum },
    searchArtists: { fields: ['artistId', 'artistName'], result: minimalArtist },
    searchTracks: { fields: ['artistName', 'artworkUrl100', 'trackId', 'trackName', 'trackViewUrl'], result: minimalTrack },
  }

  for (const method of METHODS) {
    it(`${method} reports an invalid response with the validation details`, async () => {
      stubFetch(() => Promise.resolve(Response.json({ results: [] })))

      await expect(new ITunes()[method]('query')).rejects.toHaveProperty('message', invalidTypeMessage('resultCount', 'number'))
    })

    it(`${method} rejects the whole response when a result lacks a required field`, async () => {
      const { fields, result } = REQUIRED_FIELDS[method]
      for (const field of fields) {
        stubResults(result, { ...result, [field]: undefined })

        await expect(new ITunes()[method]('query')).rejects.toThrow(new RegExp(`^Invalid iTunes API response: [^]*"results",\\s+1,\\s+"${field}"`, 'u'))
      }
    })

    it(`${method} propagates network failures unchanged`, async () => {
      const failure = new Error('network unreachable')
      stubFetch(() => Promise.reject(failure))

      await expect(new ITunes()[method]('query')).rejects.toBe(failure)
    })
  }

  for (const method of LOOKUPS) {
    it(`${method} rejects with a TypeError when results is missing`, async () => {
      stubFetch(() => Promise.resolve(Response.json({ resultCount: 0 })))

      await expect(new ITunes()[method]('query')).rejects.toBeInstanceOf(TypeError)
    })
  }

  for (const method of SEARCHES) {
    it(`${method} reports an invalid response when results is missing`, async () => {
      stubFetch(() => Promise.resolve(Response.json({ resultCount: 0 })))

      await expect(new ITunes()[method]('query')).rejects.toHaveProperty('message', invalidTypeMessage('results', 'array'))
    })
  }
})
