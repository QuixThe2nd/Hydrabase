/* eslint-disable max-lines-per-function */

import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import fs from 'fs'
import os from 'os'
import path from 'path'

import type { Socket } from '../types/hydrabase'
import type { Album, Artist, MetadataPlugin, Request, Track } from '../types/hydrabase-schemas'
import type { Repositories } from './db'
import type PeerManager from './PeerManager'

import { Trace } from '../utils/trace'
import { AlbumRepository } from './db/repositories/AlbumRepository'
import { ArtistRepository } from './db/repositories/ArtistRepository'
import { PeerRepository } from './db/repositories/PeerRepository'
import { TrackRepository } from './db/repositories/TrackRepository'
import { schema } from './db/schema'
import MetadataManager from './metadata'
import { Peer } from './Peer'

// The address every test row claims. Rows must be stored under '0x0' or the peer's own address instead.
const CLAIMED_ADDRESS = '0xc1a1' as const
const PEER_ADDRESS = '0x00000000000000000000000000000000000beef1' as const
const PLUGIN_ID = 'TestPlugin'
// Shared by the seeded artist, the seeded album and every row's artist_id, so follow-up lookups find the batch.
const SEED_ID = 'seed'
const BATCH_IDS = [SEED_ID, 'second', 'third']

const common = (id: string) => ({
  address: CLAIMED_ADDRESS,
  artist_id: SEED_ID,
  confidence: 0.25,
  external_urls: { itunes: `https://example.test/${id}` },
  id,
  image_url: 'https://example.test/cover.png',
  name: `Result ${id}`,
  plugin_id: PLUGIN_ID,
  soul_id: `soul_${id}`,
})
const album = (id: string, overrides: Partial<Album> = {}) => ({ ...common(id), album_type: 'album', artists: ['One', 'Two'], release_date: '2020-01-01', total_tracks: 3, ...overrides })
const artist = (id: string, overrides: Partial<Artist> = {}) => ({ ...common(id), followers: 7, genres: ['Rock', 'Pop'], popularity: 5, ...overrides })
const track = (id: string, overrides: Partial<Track> = {}) => ({ ...common(id), album: 'Album', artists: ['One', 'Two'], duration_ms: 1_000, popularity: 5, preview_url: '', ...overrides })

const makeRow = { albums: album, artists: artist, tracks: track }
type Table = keyof typeof makeRow

const createPlugin = (rows: { albums?: Album[]; artists?: Artist[]; tracks?: Track[] }): MetadataPlugin => ({
  albumTracks: () => Promise.resolve(rows.tracks ?? []),
  artistAlbums: () => Promise.resolve(rows.albums ?? []),
  artistTracks: () => Promise.resolve(rows.tracks ?? []),
  id: PLUGIN_ID,
  searchAlbums: () => Promise.resolve(rows.albums ?? []),
  searchArtists: () => Promise.resolve(rows.artists ?? []),
  searchTracks: () => Promise.resolve(rows.tracks ?? []),
})

const searches: { followsCache: boolean; storedLists: Record<string, string>; table: Table; type: Request['type'] }[] = [
  { followsCache: false, storedLists: { artists: 'One,Two' }, table: 'tracks', type: 'tracks' },
  { followsCache: false, storedLists: { genres: 'Rock,Pop' }, table: 'artists', type: 'artists' },
  { followsCache: false, storedLists: { artists: 'One,Two' }, table: 'albums', type: 'albums' },
  { followsCache: true, storedLists: { artists: 'One,Two' }, table: 'albums', type: 'artist.albums' },
  { followsCache: true, storedLists: { artists: 'One,Two' }, table: 'tracks', type: 'artist.tracks' },
  { followsCache: true, storedLists: { artists: 'One,Two' }, table: 'tracks', type: 'album.tracks' },
]
const followUpSearches = searches.filter(({ followsCache }) => followsCache)

let commitsSeenByHandlers: number[] = []
let dir: string
let initialCommits = 0
let repos: Repositories
let sqlite: Database
const sockets: Socket[] = []

// In rollback-journal mode SQLite increments the file change counter (header bytes 24-27) once per committed write.
const readChangeCounter = () => fs.readFileSync(path.join(dir, 'db.sqlite')).readUInt32BE(24)
const commits = () => readChangeCounter() - initialCommits
const startCounting = () => {
  initialCommits = readChangeCounter()
  commitsSeenByHandlers = []
}
const recordNotification = () => { commitsSeenByHandlers.push(commits()) }
const storedRows = (table: Table) => sqlite.query<Record<string, unknown>, []>(`SELECT * FROM ${table} ORDER BY rowid`).all()

/** Saves an artist and an album for the follow-up searches to start from, then runs `type` against them. */
const createSearch = async (rows: Parameters<typeof createPlugin>[0]) => {
  const seeder = new MetadataManager([createPlugin({ albums: [album(SEED_ID)], artists: [artist(SEED_ID)] })], repos, 32)
  const [seededAlbum] = await seeder.searchAlbums('')
  const [seededArtist] = await seeder.searchArtists('')
  const manager = new MetadataManager([createPlugin(rows)], repos, 32)
  startCounting()
  return (type: Request['type']) => {
    const query = type === 'album.tracks' ? seededAlbum?.soul_id : type.startsWith('artist.') ? seededArtist?.soul_id : 'Result'
    return manager.handleRequest({ query: query ?? '', type }, () => 1)
  }
}

/** A real Peer whose remote end answers every search with `response`, passing through the real message parser. */
const createPeer = (response: unknown[]) => {
  const closeHandlers: (() => void)[] = []
  const messageHandlers: ((message: string) => void)[] = []
  const socket: Socket = {
    close: () => { closeHandlers.forEach(handler => handler()) },
    identity: { address: PEER_ADDRESS, bio: undefined, hostname: 'peer.test:4000', plugins: [], userAgent: 'Hydrabase/test', username: 'RemotePeer' },
    onClose: handler => { closeHandlers.push(handler) },
    onMessage: handler => { messageHandlers.push(handler) },
    send: message => {
      const { nonce } = JSON.parse(message)
      messageHandlers.forEach(handler => handler(JSON.stringify({ nonce, response })))
    },
  }
  sockets.push(socket)
  const peerManager = { connectedPeers: [], notifyDataTransfer: () => undefined } as unknown as PeerManager
  return new Peer(socket, peerManager, repos, [], () => Promise.resolve([]))
}

const trace = Trace.start('Search result saves', true)

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrabase-saves-'))
  sqlite = new Database(path.join(dir, 'db.sqlite'))
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../drizzle') })
  repos = {
    album: new AlbumRepository(db),
    artist: new ArtistRepository(db),
    peer: new PeerRepository(db, '0.5'),
    track: new TrackRepository(db),
  } as unknown as Repositories
  for (const repo of [repos.album, repos.artist, repos.track]) repo.onChanged(recordNotification)
  startCounting()
})

afterEach(() => {
  for (const socket of sockets.splice(0)) socket.close()
  sqlite.close()
  fs.rmSync(dir, { force: true, recursive: true })
})

describe('saving plugin results', () => {
  it.each(searches)('commits a batch of $type once, then notifies once', async ({ table, type }) => {
    const search = await createSearch({ [table]: BATCH_IDS.map(id => makeRow[table](id)) })
    await search(type)

    expect({ commits: commits(), commitsSeenByHandlers }).toEqual({ commits: 1, commitsSeenByHandlers: [1] })
  })

  it.each(searches)('stores $type as own rows and returns them as the plugin sent them', async ({ storedLists, table, type }) => {
    const search = await createSearch({ [table]: BATCH_IDS.map(id => makeRow[table](id)) })
    const returned = await search(type)

    expect(returned.map(({ address, confidence, id }) => ({ address, confidence, id }))).toEqual(BATCH_IDS.map(id => ({ address: '0x0', confidence: 0.25, id })))
    expect(storedRows(table)).toMatchObject(returned.map(({ id, soul_id }) => ({
      ...storedLists, address: '0x0', confidence: 1, external_urls: `{"itunes":"https://example.test/${id}"}`, id, name: `Result ${id}`, soul_id,
    })))
  })

  it.each(followUpSearches)('reads the cache for $type after saving', async ({ table, type }) => {
    const search = await createSearch({ [table]: BATCH_IDS.map(id => makeRow[table](id)) })
    await search(type)
    sqlite.run(`UPDATE ${table} SET address = '${PEER_ADDRESS}'`)

    const merged = await search(type)
    expect(merged.map(({ address }) => address)).toEqual([...BATCH_IDS.map(() => '0x0' as const), ...BATCH_IDS.map(() => PEER_ADDRESS)])

    // Saving refreshes these rows. Reading the cache any earlier would merge the outdated copies in as extra results.
    sqlite.run(`UPDATE ${table} SET soul_id = 'outdated' WHERE address = '0x0'`)
    expect(await search(type)).toEqual(merged)
  })

  it('keeps the last of two rows with the same ID', async () => {
    const search = await createSearch({ tracks: [track('same', { name: 'First' }), track('other'), track('same', { name: 'Last' })] })
    const returned = await search('tracks')

    expect(returned.map(({ name }) => name)).toEqual(['First', 'Result other', 'Last'])
    expect(storedRows('tracks').map(({ id, name }) => ({ id, name }))).toEqual([{ id: 'same', name: 'Last' }, { id: 'other', name: 'Result other' }])
  })

  it('keeps the rows before one that fails to save', async () => {
    const malformed = track('malformed', { preview_url: null as unknown as string })
    const search = await createSearch({ tracks: [track('first'), track('second'), malformed, track('last')] })

    await expect(search('tracks')).rejects.toThrow('NOT NULL constraint failed: tracks.preview_url')
    expect(storedRows('tracks').map(({ id }) => id)).toEqual(['first', 'second'])
    expect(commitsSeenByHandlers.at(-1)).toBe(commits())
  })

  it('reports a full disk rather than the commit that fails because of it', async () => {
    const search = await createSearch({ tracks: [track('first'), track('huge', { name: 'x'.repeat(1_000_000) })] })
    sqlite.run('PRAGMA max_page_count = 100')

    await expect(search('tracks')).rejects.toThrow('database or disk is full')
    expect(sqlite.inTransaction).toBe(false)
  })

  it.each(searches)('does nothing for an empty batch of $type', async ({ type }) => {
    const search = await createSearch({})
    const transaction = spyOn(sqlite, 'transaction')
    await search(type)

    expect(transaction).not.toHaveBeenCalled()
    expect({ commits: commits(), commitsSeenByHandlers }).toEqual({ commits: 0, commitsSeenByHandlers: [] })
  })
})

describe('saving peer results', () => {
  it.each(searches)('commits a batch of $type once, then notifies once', async ({ table, type }) => {
    await createPeer(BATCH_IDS.map(id => makeRow[table](id))).search(type, 'query', trace)

    expect({ commits: commits(), commitsSeenByHandlers }).toEqual({ commits: 1, commitsSeenByHandlers: [1] })
  })

  it.each(searches)("stores $type under the peer's address with their own confidence", async ({ storedLists, table, type }) => {
    const returned = await createPeer(BATCH_IDS.map(id => makeRow[table](id))).search(type, 'query', trace)

    expect(returned.map(({ address, confidence, id }) => ({ address, confidence, id }))).toEqual(BATCH_IDS.map(id => ({ address: CLAIMED_ADDRESS, confidence: 0.25, id })))
    expect(storedRows(table)).toMatchObject(BATCH_IDS.map(id => ({
      ...storedLists, address: PEER_ADDRESS, confidence: 0.25, external_urls: `{"itunes":"https://example.test/${id}"}`, id, name: `Result ${id}`, soul_id: `soul_${id}`,
    })))
  })

  it('keeps the last of two rows with the same ID', async () => {
    await createPeer([track('same', { confidence: 0.1 }), track('other'), track('same', { confidence: 0.9 })]).search('tracks', 'query', trace)

    expect(storedRows('tracks').map(({ confidence, id }) => ({ confidence, id }))).toEqual([{ confidence: 0.9, id: 'same' }, { confidence: 0.25, id: 'other' }])
  })

  it('keeps the rows before one that fails to save', async () => {
    // Rows that pass the response schema all have the same shape, so only the database itself can reject one mid-batch.
    sqlite.run("CREATE TRIGGER reject_bad BEFORE INSERT ON tracks WHEN NEW.id = 'bad' BEGIN SELECT RAISE(ABORT, 'rejected row'); END")
    const peer = createPeer([track('first'), track('second'), track('bad'), track('last')])
    startCounting()

    await expect(peer.search('tracks', 'query', trace)).rejects.toThrow('rejected row')
    expect(storedRows('tracks').map(({ id }) => id)).toEqual(['first', 'second'])
    expect(commitsSeenByHandlers.at(-1)).toBe(commits())
  })

  it('rejects results of another kind than requested without saving or notifying', async () => {
    const peer = createPeer([album('first'), album('second')])

    await expect(peer.search('tracks', 'query', trace)).rejects.toThrow('NOT NULL constraint failed: tracks.album')
    expect(storedRows('tracks')).toEqual([])
    expect({ commits: commits(), commitsSeenByHandlers }).toEqual({ commits: 0, commitsSeenByHandlers: [] })
  })

  it.each(searches)('does nothing for an empty batch of $type', async ({ type }) => {
    const peer = createPeer([])
    const transaction = spyOn(sqlite, 'transaction')

    expect(await peer.search(type, 'query', trace)).toEqual([])
    expect(transaction).not.toHaveBeenCalled()
    expect({ commits: commits(), commitsSeenByHandlers }).toEqual({ commits: 0, commitsSeenByHandlers: [] })
  })
})
