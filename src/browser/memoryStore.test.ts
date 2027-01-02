import { afterEach, describe, expect, it, setSystemTime } from 'bun:test'

import type { SearchStore } from '../backend/SearchStore'
import type { Album, Artist, Movie, Track } from '../types/hydrabase-schemas'

import { DEFAULT_FORMULAS } from '../backend/scoring'
import { movie } from '../backend/testing/films'
import { closeTestNodes, createTestNode } from '../backend/testing/peerManager'
import { createMemoryStore } from './memoryStore'

const PEER = `0x${'1'.repeat(40)}` as const
const START = Date.parse('2026-01-01T00:00:00Z')
const MAX_AGE_MS = 180 * 86_400_000

const common = { address: '0x0' as const, confidence: 0.5, external_urls: {}, id: '1', image_url: 'https://image.test/1', plugin_id: 'music', soul_id: 'soul_1' }
const ALBUM: Album = { ...common, album_type: 'album', artists: ['Simon, Garfunkel'], name: 'Bookends', release_date: '1968-04-03', total_tracks: 12 }
const ARTIST: Artist = { ...common, followers: 1, genres: ['Folk, Rock'], name: 'Simon, Garfunkel', popularity: 2 }
const TRACK: Track = { ...common, album: 'Bookends', artists: ['Simon, Garfunkel'], duration_ms: 1000, name: 'America', popularity: 3, preview_url: '' }
const MOVIE: Movie = { ...movie('550'), address: '0x0', soul_id: 'soul_550' }

const installed = (...ids: string[]) => ids.map(id => ({ id }))
const own = <T extends object>(row: T) => ({ ...row, address: '0x0', confidence: 1 })

afterEach(async () => {
  setSystemTime()
  await closeTestNodes()
})

const stores: Record<string, () => SearchStore> = {
  'a node': () => createTestNode({ formulas: DEFAULT_FORMULAS }).repos,
  'a page': () => createMemoryStore(DEFAULT_FORMULAS.pluginConfidence),
}

describe.each(Object.entries(stores))('what %s saves', (_name, createStore) => {
  it('is found by a part of its name in any case, as the plugin gave it', () => {
    const store = createStore()
    store.album.upsertAllFromPlugin([ALBUM])
    store.artist.upsertAllFromPlugin([ARTIST])
    store.track.upsertAllFromPlugin([TRACK])
    store.movie.upsertAllFromPlugin([MOVIE])

    expect(store.album.searchByName('BOOK')).toMatchObject([own(ALBUM)])
    expect(store.artist.searchByName('garf')).toMatchObject([own(ARTIST)])
    expect(store.track.searchByName('meric')).toMatchObject([own(TRACK)])
    expect(store.movie.searchByName('FIGHT')).toEqual([MOVIE])
    expect(store.movie.searchByName('kampf')).toEqual([MOVIE])
    expect([...store.album.searchByName('other'), ...store.movie.searchByName('other')]).toEqual([])
  })

  it('is replaced when the same source gives it again, and keeps its artist', () => {
    const store = createStore()
    const artist = new Map([['music', 'artist-1']])
    store.album.upsertAllFromPlugin([ALBUM], artist)
    store.track.upsertAllFromPlugin([TRACK], artist)
    store.album.upsertAllFromPlugin([{ ...ALBUM, total_tracks: 13 }])
    store.track.upsertAllFromPlugin([{ ...TRACK, popularity: 4 }])

    expect(store.album.lookupByArtistIds(artist)).toMatchObject([{ id: '1', total_tracks: 13 }])
    expect(store.track.lookupByArtistIds(artist)).toMatchObject([{ id: '1', popularity: 4 }])
    for (const other of [new Map(), new Map([['music', 'artist-2']]), new Map([['other', 'artist-1']])]) {
      expect([...store.album.lookupByArtistIds(other), ...store.track.lookupByArtistIds(other)]).toEqual([])
    }
  })
})

describe.each(Object.entries(stores))('what %s makes of it', (_name, createStore) => {
  it('is kept apart from what peers say about the same thing, for follow-up searches', () => {
    const store = createStore()
    store.album.upsertAllFromPlugin([ALBUM])
    store.album.upsertAllFromPeer([{ ...ALBUM, address: '0x0', name: 'Fake' }], PEER)
    store.artist.upsertAllFromPeer([ARTIST], PEER)

    expect(store.album.lookupBySoulId('soul_1')).toMatchObject([{ address: '0x0', name: 'Bookends' }, { address: PEER, confidence: 0.5, name: 'Fake' }])
    expect(store.artist.lookupBySoulId('soul_1')).toMatchObject([{ address: PEER, confidence: 0.5 }])
    expect(store.artist.lookupBySoulId('soul_2')).toEqual([])
  })

  it('links tracks to an album by its name, its plugin and an artist', () => {
    const store = createStore()
    store.track.upsertAllFromPlugin([TRACK, { ...TRACK, artists: ['Paul Simon'], id: '2' }, { ...TRACK, album: 'Other', id: '3' }, { ...TRACK, id: '4', plugin_id: 'other' }])
    store.track.upsertAllFromPeer([{ ...TRACK, id: '5' }], PEER)

    expect(store.track.lookupByAlbum(ALBUM).map(({ id }) => id).sort()).toEqual(['1', '5'])
    expect(store.track.lookupByAlbum({ ...ALBUM, artists: [''] })).toEqual([])
  })

  it('decides how far a peer was right, over the installed plugins that know the same items', () => {
    const store = createStore()
    expect(store.peer.getHistoricConfidence(PEER, installed('music'))).toBe(0)
    store.album.upsertAllFromPeer([ALBUM], PEER)
    expect(store.peer.getHistoricConfidence(PEER, installed('music'))).toBe(0)

    store.album.upsertAllFromPlugin([ALBUM])
    store.artist.upsertAllFromPlugin([ARTIST])
    store.track.upsertAllFromPlugin([TRACK, { ...TRACK, id: '2' }])
    expect(store.peer.getHistoricConfidence(PEER, installed('music'))).toBe(1)
    expect(store.peer.getHistoricConfidence(PEER, installed('other'))).toBe(0)

    store.artist.upsertAllFromPeer([{ ...ARTIST, followers: 9, popularity: 9 }], PEER) // These differ between honest peers
    store.track.upsertAllFromPeer([{ ...TRACK, artists: ['Nobody'] }, { ...TRACK, duration_ms: 1, id: '2' }], PEER)
    expect(store.peer.getHistoricConfidence(PEER, installed('music', 'other'))).toBe(0.5)
  })
})

describe.each(Object.entries(stores))('the films that %s saves', (_name, createStore) => {
  it('come back with the time of the fetch, until they are 180 days old', () => {
    const store = createStore()
    setSystemTime(START)
    store.movie.upsertAllFromPlugin([MOVIE])
    store.show.upsertAllFromPlugin([{ ...MOVIE, first_air_date: '' }])

    setSystemTime(START + MAX_AGE_MS)
    store.movie.deleteExpired()
    expect(store.movie.lookupOwn('TMDB', ['550', '551'])).toEqual([{ ...MOVIE, fetched_at: START }])
    expect(store.movie.lookupOwn('other', ['550'])).toEqual([])
    expect(store.show.lookupOwn('TMDB', ['550'])).toMatchObject([{ fetched_at: START }])

    setSystemTime(START + MAX_AGE_MS + 1)
    expect([...store.movie.lookupOwn('TMDB', ['550']), ...store.movie.searchByName('fight')]).toEqual([])
    store.movie.deleteExpired()
    setSystemTime(START)
    expect(store.movie.lookupOwn('TMDB', ['550'])).toEqual([])
  })
})

describe('the memory of a page', () => {
  const createStore = () => createMemoryStore(DEFAULT_FORMULAS.pluginConfidence)
  const address = (index: number) => `0x${String(index).padStart(40, '0')}` as const

  it('never offers what a stranger said as a saved result', () => {
    const store = createStore()
    store.album.upsertAllFromPeer([ALBUM], PEER)
    store.artist.upsertAllFromPeer([ARTIST], PEER)
    store.track.upsertAllFromPeer([TRACK], PEER)
    store.movie.upsertAllFromPeer([{ ...MOVIE, fetched_at: Date.now() }], PEER)

    expect([...store.album.searchByName(''), ...store.artist.searchByName(''), ...store.track.searchByName(''), ...store.movie.searchByName('')]).toEqual([])
  })

  it('takes wildcards as text', () => {
    const store = createStore()
    store.track.upsertAllFromPlugin([TRACK, { ...TRACK, id: '2', name: '100%' }])
    expect(store.track.searchByName('%').map(({ id }) => id)).toEqual(['2'])
  })

  it('does not change with the results that a website gets or gave', () => {
    const store = createStore()
    const given = structuredClone(TRACK)
    store.track.upsertAllFromPlugin([given])
    given.artists.push('Changed')
    store.track.searchByName('america')[0]?.artists.push('Changed')
    expect(store.track.searchByName('america')[0]?.artists).toEqual(TRACK.artists)
  })

  it('forgets the oldest rows of a source once it has too many', () => {
    const store = createStore()
    store.track.upsertAllFromPlugin(Array.from({ length: 501 }, (_, index) => ({ ...TRACK, id: String(index) })))
    const ids = store.track.searchByName('').map(({ id }) => id)
    expect([ids.length, ids[0], ids.at(-1)]).toEqual([500, '1', '500'])
  })

  it('forgets the peers that answered longest ago, but never what the page found itself', () => {
    const store = createStore()
    store.artist.upsertAllFromPlugin([ARTIST])
    for (let index = 1; index <= 19; index++) store.artist.upsertAllFromPeer([ARTIST], address(index))
    store.artist.upsertAllFromPeer([ARTIST], address(1))
    store.artist.upsertAllFromPeer([ARTIST], address(20))

    const sources = store.artist.lookupBySoulId('soul_1').map(row => row.address)
    expect(sources).toHaveLength(20)
    expect(sources).toContainValues(['0x0', address(1), address(20)])
    expect(sources).not.toContain(address(2))
  })
})
