/* eslint-disable max-lines-per-function */

import { Database } from 'bun:sqlite'
import { beforeEach, describe, expect, it } from 'bun:test'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import path from 'path'

import type { Album, Artist, MetadataPlugin, Track } from '../types/hydrabase-schemas'

import { AlbumRepository } from './db/repositories/AlbumRepository'
import { ArtistRepository } from './db/repositories/ArtistRepository'
import { PeerRepository } from './db/repositories/PeerRepository'
import { TrackRepository } from './db/repositories/TrackRepository'
import { schema } from './db/schema'

type Changes = Partial<Album & Artist & Track>
type SavedIds = Partial<Record<Table, string[]>>
type Table = 'albums' | 'artists' | 'tracks'

const TABLES: Table[] = ['tracks', 'artists', 'albums']
const PEER_ADDRESS = `0x${'1'.repeat(40)}` as const
const OTHER_ADDRESS = `0x${'2'.repeat(40)}` as const
const INSTALLED = 'iTunes'
const NOT_INSTALLED = 'Spotify'

const installedPlugins: MetadataPlugin[] = [{
  albumTracks: () => Promise.resolve([]),
  artistAlbums: () => Promise.resolve([]),
  artistTracks: () => Promise.resolve([]),
  id: INSTALLED,
  searchAlbums: () => Promise.resolve([]),
  searchArtists: () => Promise.resolve([]),
  searchTracks: () => Promise.resolve([]),
}]

let repos: { album: AlbumRepository; artist: ArtistRepository; peer: PeerRepository; track: TrackRepository }
let sqlite: Database

const makeResults = (plugin_id: string, { albums = [], artists = [], tracks = [] }: SavedIds, changes: Changes) => {
  const common = (id: string) => ({ address: OTHER_ADDRESS, confidence: 1, external_urls: {}, id, image_url: 'https://image.test/1', name: `Result ${id}`, plugin_id, soul_id: `soul_${id}` })
  return {
    albums: albums.map(id => ({ ...common(id), album_type: 'album', artists: ['Artist'], release_date: '2020-01-01', total_tracks: 9, ...changes })),
    artists: artists.map(id => ({ ...common(id), followers: 3, genres: ['Pop'], popularity: 5, ...changes })),
    tracks: tracks.map(id => ({ ...common(id), album: 'Album', artists: ['Artist'], duration_ms: 1000, popularity: 5, preview_url: '', ...changes })),
  }
}
const saveFromPlugin = (plugin_id: string, ids: SavedIds, changes: Changes = {}) => {
  const { albums, artists, tracks } = makeResults(plugin_id, ids, changes)
  repos.album.upsertAllFromPlugin(albums)
  repos.artist.upsertAllFromPlugin(artists)
  repos.track.upsertAllFromPlugin(tracks)
}
const saveFromPeer = (address: `0x${string}`, plugin_id: string, ids: SavedIds, changes: Changes = {}) => {
  const { albums, artists, tracks } = makeResults(plugin_id, ids, changes)
  repos.album.upsertAllFromPeer(albums, address)
  repos.artist.upsertAllFromPeer(artists, address)
  repos.track.upsertAllFromPeer(tracks, address)
}

beforeEach(() => {
  sqlite = new Database(':memory:')
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../drizzle') })
  repos = { album: new AlbumRepository(db), artist: new ArtistRepository(db), peer: new PeerRepository(db, 'x / (x + y)'), track: new TrackRepository(db) }
})

describe('match and mismatch totals of a peer', () => {
  it.each(TABLES)('counts %s from an installed plugin', table => {
    saveFromPlugin(INSTALLED, { [table]: ['1', '2'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { [table]: ['1', '2', '3'] })

    expect(repos.peer.collectPeerStats(PEER_ADDRESS, installedPlugins)).toMatchObject({ totalMatches: 2, totalMismatches: 0 })
  })

  // A plugin that was removed leaves its own rows behind, so one of these IDs would still match.
  it.each(TABLES)('ignores %s from a plugin that is not installed', table => {
    saveFromPlugin(NOT_INSTALLED, { [table]: ['1'] })
    saveFromPeer(PEER_ADDRESS, NOT_INSTALLED, { [table]: ['1', '2', '3'] })

    expect(repos.peer.collectPeerStats(PEER_ADDRESS, installedPlugins)).toMatchObject({ totalMatches: 0, totalMismatches: 0 })
  })

  it('adds up tracks, artists and albums from installed plugins only, while votes cover every plugin', () => {
    saveFromPlugin(INSTALLED, { albums: ['1'], artists: ['1', '2'], tracks: ['1', '2', '3'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { albums: ['1', '4'], artists: ['1', '2', '4'], tracks: ['1', '2', '3', '4'] })
    saveFromPeer(PEER_ADDRESS, NOT_INSTALLED, { albums: ['1'], artists: ['1', '2'], tracks: ['1', '2', '3', '4', '5'] })

    expect(repos.peer.collectPeerStats(PEER_ADDRESS, installedPlugins)).toMatchObject({
      totalMatches: 6,
      totalMismatches: 0,
      votes: { albums: 3, artists: 5, tracks: 9 },
    })
  })

  it('is zero for a peer with no rows, whatever other peers answered', () => {
    saveFromPlugin(INSTALLED, { albums: ['1'], artists: ['1'], tracks: ['1'] })
    saveFromPeer(OTHER_ADDRESS, INSTALLED, { albums: ['1', '2'], artists: ['1', '2'], tracks: ['1', '2'] })

    expect(repos.peer.collectPeerStats(PEER_ADDRESS, installedPlugins)).toMatchObject({
      totalMatches: 0,
      totalMismatches: 0,
      votes: { albums: 0, artists: 0, tracks: 0 },
    })
  })
})

/** The totals and the long-term score of the peer, which must always agree. */
const checkPeer = (plugins = installedPlugins) => {
  const { totalMatches, totalMismatches } = repos.peer.collectPeerStats(PEER_ADDRESS, plugins)
  return { matches: totalMatches, mismatches: totalMismatches, score: repos.peer.getHistoricConfidence(PEER_ADDRESS, plugins) }
}

describe('checking what a peer answered against what this node saved itself', () => {
  const forgeries: { changes: Changes; field: string; table: Table }[] = [
    { changes: { name: 'Forged' }, field: 'name', table: 'tracks' },
    { changes: { artists: ['Forged'] }, field: 'artists', table: 'tracks' },
    { changes: { album: 'Forged' }, field: 'album', table: 'tracks' },
    { changes: { duration_ms: 1001 }, field: 'duration_ms', table: 'tracks' },
    { changes: { name: 'Forged' }, field: 'name', table: 'artists' },
    { changes: { name: 'Forged' }, field: 'name', table: 'albums' },
    { changes: { artists: ['Forged'] }, field: 'artists', table: 'albums' },
    { changes: { album_type: 'single' }, field: 'album_type', table: 'albums' },
    { changes: { release_date: '2020-01-02' }, field: 'release_date', table: 'albums' },
    { changes: { total_tracks: 10 }, field: 'total_tracks', table: 'albums' },
  ]

  it.each(forgeries)('counts a forged $field under a correct ID as a mismatch for $table', ({ changes, table }) => {
    saveFromPlugin(INSTALLED, { [table]: ['1'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { [table]: ['1'] }, changes)

    expect(checkPeer()).toEqual({ matches: 0, mismatches: 1, score: 0 })
  })

  it.each(TABLES)('still counts %s as a match when popularity, followers, genres and links differ', table => {
    saveFromPlugin(INSTALLED, { [table]: ['1'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { [table]: ['1'] }, { external_urls: { itunes: 'https://itunes.test/2' }, followers: 99, genres: ['Rock'], image_url: 'https://image.test/2', popularity: 99, preview_url: 'https://preview.test/2' })

    expect(checkPeer()).toEqual({ matches: 1, mismatches: 0, score: 1 })
  })

  it.each(TABLES)('does not count %s that only peers or another plugin returned', table => {
    saveFromPlugin(NOT_INSTALLED, { [table]: ['1'] })
    saveFromPeer(OTHER_ADDRESS, INSTALLED, { [table]: ['1'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { [table]: ['1'] })

    expect(checkPeer()).toEqual({ matches: 0, mismatches: 0, score: 0 })
  })

  it('scores a mix by the share of matches among the rows that can be checked', () => {
    const checkable: SavedIds = { albums: ['1', '2', 'forged'], artists: ['1', '2', 'forged'], tracks: ['1', '2', 'forged'] }
    saveFromPlugin(INSTALLED, checkable)
    saveFromPeer(PEER_ADDRESS, INSTALLED, { albums: ['1', '2', 'unknown'], artists: ['1', '2', 'unknown'], tracks: ['1', '2', 'unknown'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { albums: ['forged'], artists: ['forged'], tracks: ['forged'] }, { name: 'Forged' })

    expect(checkPeer()).toEqual({ matches: 6, mismatches: 3, score: 6 / 9 })
  })

  it('ignores forged rows of a plugin that is not installed', () => {
    saveFromPlugin(INSTALLED, { tracks: ['1'] })
    saveFromPlugin(NOT_INSTALLED, { tracks: ['1'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { tracks: ['1'] })
    saveFromPeer(PEER_ADDRESS, NOT_INSTALLED, { tracks: ['1'] }, { name: 'Forged' })

    expect(checkPeer()).toEqual({ matches: 1, mismatches: 0, score: 1 })
  })

  it('does not lower the score for an installed plugin without rows that can be checked', () => {
    const bothInstalled = [INSTALLED, NOT_INSTALLED].flatMap(id => installedPlugins.map(plugin => ({ ...plugin, id })))
    saveFromPlugin(INSTALLED, { tracks: ['1'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { tracks: ['1'] })
    saveFromPeer(PEER_ADDRESS, NOT_INSTALLED, { tracks: ['1'] })

    expect(checkPeer(bothInstalled)).toEqual({ matches: 1, mismatches: 0, score: 1 })
  })
})

const LIST_TABLES: Table[] = ['tracks', 'albums']

describe('checking artist lists that an old version split at commas', () => {
  const whole = ['Tyler, The Creator']
  const split = ['Tyler', ' The Creator']
  // A name with a comma is stored as JSON and a split one as plain text. A second name with a comma forces JSON for both.
  const copies = [
    { own: whole, peer: split, title: 'this node has the whole name and the peer the split one' },
    { own: split, peer: whole, title: 'this node has the split name and the peer the whole one' },
    { own: ['Earth, Wind & Fire', ...whole], peer: ['Earth, Wind & Fire', ...split], title: 'both copies are stored as JSON and the peer has the split name' },
    { own: ['Earth, Wind & Fire', ...split], peer: ['Earth, Wind & Fire', ...whole], title: 'both copies are stored as JSON and this node has the split name' },
  ].flatMap(copy => LIST_TABLES.map(table => ({ ...copy, table })))

  it.each(copies)('counts a match for $table when $title', ({ own, peer, table }) => {
    saveFromPlugin(INSTALLED, { [table]: ['1'] }, { artists: own })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { [table]: ['1'] }, { artists: peer })

    expect(checkPeer()).toEqual({ matches: 1, mismatches: 0, score: 1 })
  })

  it.each(LIST_TABLES)('counts a mismatch for %s when the names differ in both storage formats', table => {
    saveFromPlugin(INSTALLED, { [table]: ['1', '2'] }, { artists: whole })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { [table]: ['1'] }, { artists: ['Tyler, The Destroyer'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { [table]: ['2'] }, { artists: ['Tyler', ' The Destroyer'] })

    expect(checkPeer()).toEqual({ matches: 0, mismatches: 2, score: 0 })
  })
})

describe('checking albums from an old version with missing details', () => {
  const columns = ['album_type', 'artists', 'name', 'release_date', 'total_tracks']

  it.each(columns)('counts a match when both copies have no %s', column => {
    saveFromPlugin(INSTALLED, { albums: ['1'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { albums: ['1'] })
    sqlite.run(`UPDATE albums SET ${column} = NULL`)

    expect(checkPeer()).toEqual({ matches: 1, mismatches: 0, score: 1 })
  })

  it.each(columns)('counts a mismatch when only one copy has no %s', column => {
    saveFromPlugin(INSTALLED, { albums: ['missing here', 'missing at the peer'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { albums: ['missing here', 'missing at the peer'] })
    sqlite.run(`UPDATE albums SET ${column} = NULL WHERE (id = 'missing here') = (address = '0x0')`)

    expect(checkPeer()).toEqual({ matches: 0, mismatches: 2, score: 0 })
  })

  it('counts a match when a missing detail was sent as the empty value it is loaded as', () => {
    saveFromPlugin(INSTALLED, { albums: ['1'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { albums: ['1'] }, { album_type: '', artists: [], name: '', release_date: '', total_tracks: 0 })
    sqlite.run("UPDATE albums SET album_type = NULL, artists = NULL, name = NULL, release_date = NULL, total_tracks = NULL WHERE address = '0x0'")

    expect(checkPeer()).toEqual({ matches: 1, mismatches: 0, score: 1 })
  })
})

describe('peer address in a stats request', () => {
  // The request accepts any text starting with 0x, so the address is not safe to paste into a query.
  it('is treated as an unknown peer when it contains SQL', () => {
    saveFromPlugin(INSTALLED, { tracks: ['1'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { tracks: ['1', '2'] })

    expect(repos.peer.collectPeerStats("0x' OR '1'='1", installedPlugins)).toMatchObject({
      totalMatches: 0,
      totalMismatches: 0,
      votes: { albums: 0, artists: 0, tracks: 0 },
    })
  })
})
