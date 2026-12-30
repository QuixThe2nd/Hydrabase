/* eslint-disable max-lines, max-lines-per-function */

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
import { getResultKey } from './resultKey'

// The address every test row claims. Rows must be stored under '0x0' or the peer's own address instead.
const CLAIMED_ADDRESS = '0xc1a1' as const
const PEER_ADDRESS = '0x00000000000000000000000000000000000beef1' as const
const OTHER_PEER_ADDRESS = '0x00000000000000000000000000000000000beef2' as const
const PLUGIN_ID = 'TestPlugin'
const OTHER_PLUGIN_ID = 'OtherPlugin'
// Shared by the seeded artist and the seeded album, which every track is on, so follow-up lookups find the batch.
const SEED_ID = 'seed'
const BATCH_IDS = [SEED_ID, 'second', 'third']

const common = (id: string) => ({
  address: CLAIMED_ADDRESS,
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
const track = (id: string, overrides: Partial<Track> = {}) => ({ ...common(id), album: `Result ${SEED_ID}`, artists: ['One', 'Two'], duration_ms: 1_000, popularity: 5, preview_url: '', ...overrides })

const makeRow = { albums: album, artists: artist, tracks: track }
interface Rows { albums?: Album[]; artists?: Artist[]; tracks?: Track[] }
type Table = keyof typeof makeRow

const createPlugin = (rows: Rows, id = PLUGIN_ID): MetadataPlugin => ({
  albumTracks: () => Promise.resolve(rows.tracks ?? []),
  artistAlbums: () => Promise.resolve(rows.albums ?? []),
  artistTracks: () => Promise.resolve(rows.tracks ?? []),
  id,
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
const createSearch = async (rows: Rows) => {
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

describe('follow-up searches of saved results', () => {
  const artistSearches = followUpSearches.filter(({ type }) => type.startsWith('artist.'))
  const offline = createPlugin({})
  const otherOffline = createPlugin({}, OTHER_PLUGIN_ID)
  const fromOtherPlugin = { plugin_id: OTHER_PLUGIN_ID }
  const soulId = (id: string, pluginId = PLUGIN_ID) => `soul_${Bun.hash(`${pluginId}:${id}`)}`
  const idsOf = (results: { id: string }[]) => results.map(({ id }) => id)

  /** Saves `rows` the way ordinary searches do. */
  const save = async (rows: Rows, pluginId = PLUGIN_ID) => {
    const manager = new MetadataManager([createPlugin(rows, pluginId)], repos, 32)
    await manager.searchAlbums('')
    await manager.searchArtists('')
    await manager.searchTracks('')
  }
  const ask = (type: Request['type'], query: string, ...plugins: MetadataPlugin[]) => new MetadataManager(plugins, repos, 32).handleRequest({ query, type }, () => 1)

  it.each(followUpSearches)('returns nothing from $type for an unknown soul ID', async ({ type }) => {
    await save({ albums: [album('saved')], tracks: [track('saved')] })

    expect(await ask(type, 'soul_unknown', offline)).toEqual([])
  })

  it.each(['album', 'track'] as const)('does not query for the %ss of no artists', async table => {
    await save({ albums: [album('saved')], tracks: [track('saved')] })
    const prepare = spyOn(sqlite, 'prepare')

    expect(repos[table].lookupByArtistIds(new Map())).toEqual([])
    expect(prepare).not.toHaveBeenCalled()
  })

  it.each(artistSearches)('returns only the saved rows of a known artist from $type once the plugin returns nothing', async ({ table, type }) => {
    await save({ artists: [artist('known'), artist('other')], [table]: [makeRow[table]('unrelated')] })
    await ask(type, soulId('known'), createPlugin({ [table]: [makeRow[table]('first'), makeRow[table]('second')] }))
    await ask(type, soulId('other'), createPlugin({ [table]: [makeRow[table]('third')] }))

    expect(idsOf(await ask(type, soulId('known'), offline))).toEqual(['first', 'second'])
  })

  it.each(artistSearches)('still finds rows from $type after an ordinary search saved them again', async ({ table, type }) => {
    await save({ artists: [artist('known')] })
    await ask(type, soulId('known'), createPlugin({ [table]: [makeRow[table]('first')] }))
    await save({ [table]: [makeRow[table]('first', { name: 'Renamed' })] })

    expect((await ask(type, soulId('known'), offline)).map(({ id, name }) => ({ id, name }))).toEqual([{ id: 'first', name: 'Renamed' }])
  })

  it('returns only the saved tracks that share the name and an artist of a known album', async () => {
    await save({
      albums: [album('known', { artists: ['One', 'Two'], name: 'Greatest Hits' })],
      tracks: [
        track('on-album', { album: 'Greatest Hits' }),
        track('one-shared-artist', { album: 'Greatest Hits', artists: ['Guest', 'Two'] }),
        track('other-album', { album: 'Greatest Hits II' }),
        track('other-artist', { album: 'Greatest Hits', artists: ['Someone Else'] }),
        track('part-of-a-name', { album: 'Greatest Hits', artists: ['Two Tone'] }),
        track('no-artist', { album: 'Greatest Hits', artists: [] }),
      ],
    })

    expect(idsOf(await ask('album.tracks', soulId('known'), offline))).toEqual(['on-album', 'one-shared-artist'])
  })

  const incompleteAlbums: { artists: string[]; missing: string; name: string }[] = [
    { artists: ['One'], missing: 'a name', name: '' },
    { artists: [], missing: 'artists', name: 'Untitled' },
  ]
  it.each(incompleteAlbums)('returns no saved tracks for an album without $missing', async ({ artists, name }) => {
    await save({ albums: [album('known', { artists, name })], tracks: [track('same-gap', { album: name, artists })] })

    expect(await ask('album.tracks', soulId('known'), offline)).toEqual([])
  })

  it('keeps two plugins that use the same IDs and names apart', async () => {
    await save({ albums: [album(SEED_ID)], artists: [artist(SEED_ID)] })
    await save({ albums: [album(SEED_ID, fromOtherPlugin)], artists: [artist(SEED_ID, fromOtherPlugin)] }, OTHER_PLUGIN_ID)
    await ask('artist.tracks', soulId(SEED_ID), createPlugin({ tracks: [track('ours')] }))
    await ask('artist.tracks', soulId(SEED_ID, OTHER_PLUGIN_ID), createPlugin({ tracks: [track('theirs', fromOtherPlugin)] }, OTHER_PLUGIN_ID))

    for (const type of ['artist.tracks', 'album.tracks'] as const) {
      expect(idsOf(await ask(type, soulId(SEED_ID), offline, otherOffline))).toEqual(['ours'])
      expect(idsOf(await ask(type, soulId(SEED_ID, OTHER_PLUGIN_ID), offline, otherOffline))).toEqual(['theirs'])
    }
  })

  it("saves each plugin's rows under its own artist ID when peers link one soul ID to two plugins", async () => {
    const linked = { soul_id: 'soul_linked' }
    await createPeer([artist('a', linked), artist('b', { ...linked, ...fromOtherPlugin })]).search('artists', 'query', trace)
    await ask('artist.tracks', 'soul_linked', createPlugin({ tracks: [track('first')] }), createPlugin({ tracks: [track('second', fromOtherPlugin)] }, OTHER_PLUGIN_ID))

    expect(storedRows('tracks')).toMatchObject([{ artist_id: 'a', id: 'first' }, { artist_id: 'b', id: 'second' }])
    expect(idsOf(await ask('artist.tracks', 'soul_linked', offline, otherOffline))).toEqual(['first', 'second'])
  })

  it('returns the tracks of an album that peers saved, under their address', async () => {
    await save({ albums: [album(SEED_ID)] })
    await createPeer([track('on-album'), track('elsewhere', { album: 'Elsewhere' })]).search('tracks', 'query', trace)

    expect((await ask('album.tracks', soulId(SEED_ID), offline)).map(({ address, id }) => ({ address, id }))).toEqual([{ address: PEER_ADDRESS, id: 'on-album' }])
  })

  it('uses the most trusted copy of an album when peers disagree about its name', async () => {
    const linked = { soul_id: 'soul_linked' }
    repos.album.upsertAllFromPeer([album('known', { ...linked, name: 'Wrong' })], OTHER_PEER_ADDRESS)
    repos.album.upsertAllFromPeer([album('known', { ...linked, name: 'Right' })], PEER_ADDRESS)
    await save({ tracks: [track('wrong', { album: 'Wrong' }), track('right', { album: 'Right' })] })

    const manager = new MetadataManager([offline], repos, 32)
    expect(idsOf(await manager.albumTracks('soul_linked', address => address === PEER_ADDRESS ? 0.9 : 0.1))).toEqual(['right'])
  })

  it.each(followUpSearches)('averages the confidence of $type results with that of a source only peers saved', async ({ table, type }) => {
    await save({ albums: [album(SEED_ID)], artists: [artist(SEED_ID)] })
    repos.album.upsertAllFromPeer([album('known', { soul_id: 'soul_peers' })], PEER_ADDRESS)
    repos.artist.upsertAllFromPeer([artist('known', { soul_id: 'soul_peers' })], PEER_ADDRESS)
    const plugin = createPlugin({ [table]: [makeRow[table]('found')] })

    const [ownSource] = await ask(type, soulId(SEED_ID), plugin)
    const [peerSource] = await ask(type, 'soul_peers', plugin)
    expect(ownSource?.confidence).toBe(0.25)
    expect(peerSource?.confidence).toBeCloseTo(0.425) // The peer's 0.25 at full trust gives the source 0.6
  })

  it.each(searches)('hashes the shortened plugin and result ID into the soul ID of $type results', async ({ followsCache, table, type }) => {
    await save({ albums: [album(SEED_ID)], artists: [artist(SEED_ID)] })
    const manager = new MetadataManager([createPlugin({ [table]: [makeRow[table]('found')] })], repos, 12)

    const results = await manager.handleRequest({ query: followsCache ? soulId(SEED_ID) : 'found', type }, () => 1)
    expect(results.map(({ soul_id }) => soul_id)).toEqual([`soul_${Bun.hash('TestPlugin:f')}`])
  })

  it.each(artistSearches)('does not let a peer add rows to an artist through $type', async ({ table, type }) => {
    await save({ artists: [artist('known')] })
    await createPeer([{ ...makeRow[table]('claimed'), artist_id: 'known' }]).search(type, soulId('known'), trace)

    expect(storedRows(table)).toMatchObject([{ artist_id: null, id: 'claimed' }])
    expect(await ask(type, soulId('known'), offline)).toEqual([])
  })

  it.each(artistSearches)('returns the same $table and result keys whether or not $type stored their artist ID', async ({ table, type }) => {
    await save({ artists: [artist('known')], [table]: [makeRow[table]('first')] })
    const before = await ask(table, 'Result', offline)
    const found = await ask(type, soulId('known'), createPlugin({ [table]: [makeRow[table]('first')] }))
    expect(storedRows(table)).toMatchObject([{ artist_id: 'known', id: 'first' }])

    const after = await ask(table, 'Result', offline)
    const saved = await ask(type, soulId('known'), offline)
    expect(JSON.stringify(after)).toBe(JSON.stringify(before))
    expect(JSON.stringify(saved)).toBe(JSON.stringify(before))
    expect(found.map(result => 'artist_id' in result)).toEqual([false])
    expect([...found, ...after, ...saved].map(getResultKey)).toEqual([...before, ...before, ...before].map(getResultKey))
  })
})
