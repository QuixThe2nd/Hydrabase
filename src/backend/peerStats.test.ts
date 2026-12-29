import { Database } from 'bun:sqlite'
import { beforeEach, describe, expect, it } from 'bun:test'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import path from 'path'

import type { MetadataPlugin } from '../types/hydrabase-schemas'

import { AlbumRepository } from './db/repositories/AlbumRepository'
import { ArtistRepository } from './db/repositories/ArtistRepository'
import { PeerRepository } from './db/repositories/PeerRepository'
import { TrackRepository } from './db/repositories/TrackRepository'
import { schema } from './db/schema'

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

const makeResults = (plugin_id: string, { albums = [], artists = [], tracks = [] }: SavedIds) => {
  const common = (id: string) => ({ address: OTHER_ADDRESS, confidence: 1, external_urls: {}, id, image_url: 'https://image.test/1', name: `Result ${id}`, plugin_id, soul_id: `soul_${id}` })
  return {
    albums: albums.map(id => ({ ...common(id), album_type: 'album', artists: ['Artist'], release_date: '2020-01-01', total_tracks: 9 })),
    artists: artists.map(id => ({ ...common(id), followers: 3, genres: ['Pop'], popularity: 5 })),
    tracks: tracks.map(id => ({ ...common(id), album: 'Album', artists: ['Artist'], duration_ms: 1000, popularity: 5, preview_url: '' })),
  }
}
const saveFromPlugin = (plugin_id: string, ids: SavedIds) => {
  const { albums, artists, tracks } = makeResults(plugin_id, ids)
  repos.album.upsertAllFromPlugin(albums)
  repos.artist.upsertAllFromPlugin(artists)
  repos.track.upsertAllFromPlugin(tracks)
}
const saveFromPeer = (address: `0x${string}`, plugin_id: string, ids: SavedIds) => {
  const { albums, artists, tracks } = makeResults(plugin_id, ids)
  repos.album.upsertAllFromPeer(albums, address)
  repos.artist.upsertAllFromPeer(artists, address)
  repos.track.upsertAllFromPeer(tracks, address)
}

beforeEach(() => {
  const db = drizzle(new Database(':memory:'), { schema })
  migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../drizzle') })
  repos = { album: new AlbumRepository(db), artist: new ArtistRepository(db), peer: new PeerRepository(db, 'x / (x + y)'), track: new TrackRepository(db) }
})

describe('match and mismatch totals of a peer', () => {
  it.each(TABLES)('counts %s from an installed plugin', table => {
    saveFromPlugin(INSTALLED, { [table]: ['1', '2'] })
    saveFromPeer(PEER_ADDRESS, INSTALLED, { [table]: ['1', '2', '3'] })

    expect(repos.peer.collectPeerStats(PEER_ADDRESS, installedPlugins)).toMatchObject({ totalMatches: 2, totalMismatches: 1 })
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
      totalMismatches: 3,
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
