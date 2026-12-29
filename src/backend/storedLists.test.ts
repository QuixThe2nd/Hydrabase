/* eslint-disable max-lines-per-function */

import { Database } from 'bun:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import fs from 'fs'
import os from 'os'
import path from 'path'

import type { Album, Artist, MetadataPlugin, Track } from '../types/hydrabase-schemas'

import { AlbumRepository } from './db/repositories/AlbumRepository'
import { ArtistRepository } from './db/repositories/ArtistRepository'
import { PeerRepository } from './db/repositories/PeerRepository'
import { TrackRepository } from './db/repositories/TrackRepository'
import { schema } from './db/schema'

const OWN_ADDRESS = '0x0' as const
const PEER_ADDRESS = `0x${'1'.repeat(40)}` as const
const PLUGIN_ID = 'TestPlugin'
const ALBUM_NAME = 'Igor'
const TABLES: Table[] = ['tracks', 'artists', 'albums']
type Address = typeof OWN_ADDRESS | typeof PEER_ADDRESS
type Table = 'albums' | 'artists' | 'tracks'

const TYLER = 'Tyler, The Creator'
const LISTS: { list: string[]; title: string }[] = [
  { list: [TYLER], title: 'a name with a comma' },
  { list: ['Earth, Wind & Fire', 'The Emotions', 'Crosby, Stills, Nash & Young'], title: 'several names with commas' },
  { list: ['"Weird Al" Yankovic', "Guns N' Roses"], title: 'quotes' },
  { list: ['[unknown]', '[1,2]', '{}'], title: 'brackets' },
  { list: ['["One","Two"]'], title: 'a name that is itself a JSON list' },
  { list: ['AC\\DC', '\\', '\\"', '\\u0041'], title: 'backslashes' },
  { list: ['坂本龍一', 'Би-2', 'فيروز', '🎹, 🎸'], title: 'non-Latin text' },
  { list: ['  leading', 'trailing  ', ' ', '\ttab\n'], title: 'surrounding spaces' },
  { list: [], title: 'no names' },
  { list: [''], title: 'one empty name' },
  { list: ['', 'One', ''], title: 'empty names between others' },
  { list: ['One', 'Two'], title: 'plain names' },
  { list: ['\u001E["One"]', '\u0000'], title: 'control characters' },
  { list: ['\uD800'], title: 'half of a surrogate pair' },
]

/** What an old version stored, and what it read back. */
const OLD_ROWS: { list: string[]; stored: string }[] = [
  { list: ['One'], stored: 'One' },
  { list: ['One', 'Two'], stored: 'One,Two' },
  { list: ['Tyler', ' The Creator'], stored: TYLER },
  { list: ['', ''], stored: ',' },
  { list: ['[unknown]'], stored: '[unknown]' },
  { list: ['[1', '2]'], stored: '[1,2]' },
  { list: ['[]'], stored: '[]' },
  { list: ['["One"', '"Two"]'], stored: '["One","Two"]' },
  { list: ['["One'], stored: '["One' },
  { list: ['null'], stored: 'null' },
  { list: ['\u001Eunknown'], stored: '\u001Eunknown' },
  { list: ['\u001E[1', '2]'], stored: '\u001E[1,2]' },
  { list: ['\u001E{}'], stored: '\u001E{}' },
]

const installedPlugin: MetadataPlugin = {
  albumTracks: () => Promise.resolve([]),
  artistAlbums: () => Promise.resolve([]),
  artistTracks: () => Promise.resolve([]),
  id: PLUGIN_ID,
  searchAlbums: () => Promise.resolve([]),
  searchArtists: () => Promise.resolve([]),
  searchTracks: () => Promise.resolve([]),
}

let dir: string
let repos: { album: AlbumRepository; artist: ArtistRepository; peer: PeerRepository; track: TrackRepository }
let sqlite: Database

const save = (table: Table, id: string, list: string[], address: Address = OWN_ADDRESS) => {
  const common = { address: OWN_ADDRESS, confidence: 1, external_urls: {}, id, image_url: 'https://image.test/1', name: `Result ${id}`, plugin_id: PLUGIN_ID, soul_id: `soul_${id}` }
  const saveRow = <T>(repo: { upsertAllFromPeer: (rows: T[], address: Address) => void; upsertAllFromPlugin: (rows: T[]) => void }, row: T) => {
    if (address === OWN_ADDRESS) repo.upsertAllFromPlugin([row])
    else repo.upsertAllFromPeer([row], address)
  }
  if (table === 'albums') saveRow<Album>(repos.album, { ...common, album_type: 'album', artists: list, name: ALBUM_NAME, release_date: '2019-05-17', total_tracks: 12 })
  else if (table === 'artists') saveRow<Artist>(repos.artist, { ...common, followers: 3, genres: list, popularity: 5 })
  else saveRow<Track>(repos.track, { ...common, album: ALBUM_NAME, artists: list, duration_ms: 1_000, popularity: 5, preview_url: '' })
}
const saveAsOldVersion = (table: Table, id: string, stored: null | string, address: Address = OWN_ADDRESS) => {
  save(table, id, ['Placeholder'], address)
  sqlite.query(`UPDATE ${table} SET ${table === 'artists' ? 'genres' : 'artists'} = ? WHERE id = ? AND address = ?`).run(stored, id, address)
}
const load = (table: Table) => ({
  albums: () => repos.album.searchByName('').map(({ address, artists, id }) => ({ address, id, list: artists })),
  artists: () => repos.artist.searchByName('').map(({ address, genres, id }) => ({ address, id, list: genres })),
  tracks: () => repos.track.searchByName('').map(({ address, artists, id }) => ({ address, id, list: artists })),
})[table]()
const loadLists = (table: Table) => load(table).map(({ list }) => list)

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrabase-lists-'))
  sqlite = new Database(path.join(dir, 'db.sqlite'))
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../drizzle') })
  repos = { album: new AlbumRepository(db), artist: new ArtistRepository(db), peer: new PeerRepository(db, 'x / (x + y)'), track: new TrackRepository(db) }
})

afterEach(() => {
  sqlite.close()
  fs.rmSync(dir, { force: true, recursive: true })
})

describe.each(TABLES)('lists stored in %s', table => {
  it.each(LISTS)('come back unchanged with $title', ({ list }) => {
    save(table, 'own', list)
    save(table, 'peer', list, PEER_ADDRESS)

    expect(loadLists(table)).toEqual([list, list])
  })

  it.each(OLD_ROWS)('load $stored from an old version as before', ({ list, stored }) => {
    saveAsOldVersion(table, 'old', stored)

    expect(loadLists(table)).toEqual([list])
  })

  it('load an empty text from an old version as an empty list', () => {
    saveAsOldVersion(table, 'old', '')

    expect(loadLists(table)).toEqual([[]])
  })

  it('load correctly from a database that holds old and new rows', () => {
    saveAsOldVersion(table, 'same', TYLER)
    save(table, 'same', [TYLER], PEER_ADDRESS)
    saveAsOldVersion(table, 'old', 'One,Two')
    save(table, 'new', ['One', 'Two'])

    expect(load(table)).toEqual([
      { address: OWN_ADDRESS, id: 'same', list: ['Tyler', ' The Creator'] },
      { address: PEER_ADDRESS, id: 'same', list: [TYLER] },
      { address: OWN_ADDRESS, id: 'old', list: ['One', 'Two'] },
      { address: OWN_ADDRESS, id: 'new', list: ['One', 'Two'] },
    ])
  })

  it.each([OWN_ADDRESS, PEER_ADDRESS])('are corrected when the item is saved again by %s', address => {
    saveAsOldVersion(table, 'comma', TYLER, address)
    saveAsOldVersion(table, 'empty', '', address)
    save(table, 'comma', [TYLER], address)
    save(table, 'empty', [], address)

    expect(load(table)).toEqual([{ address, id: 'comma', list: [TYLER] }, { address, id: 'empty', list: [] }])
  })

  it.each([
    { ownIsOld: true, peerIsOld: false },
    { ownIsOld: false, peerIsOld: true },
    { ownIsOld: false, peerIsOld: false },
  ])('do not affect match totals when ownIsOld is $ownIsOld and peerIsOld is $peerIsOld', ({ ownIsOld, peerIsOld }) => {
    const saveAs = (isOld: boolean, id: string, address: Address) => { if (isOld) saveAsOldVersion(table, id, TYLER, address); else save(table, id, [TYLER], address) }
    saveAs(ownIsOld, 'known', OWN_ADDRESS)
    saveAs(peerIsOld, 'known', PEER_ADDRESS)
    saveAs(peerIsOld, 'unknown', PEER_ADDRESS)

    expect(repos.peer.collectPeerStats(PEER_ADDRESS, [installedPlugin])).toMatchObject({ totalMatches: 1, totalMismatches: 1, votes: { [table]: 2 } })
    expect(repos.peer.getHistoricConfidence(PEER_ADDRESS, [installedPlugin])).toBe(0.5)
  })
})

describe('albums without an artists value', () => {
  it('load with an empty list until they are saved again', () => {
    saveAsOldVersion('albums', 'known', null)
    expect(loadLists('albums')).toEqual([[]])

    save('albums', 'known', [TYLER])
    expect(loadLists('albums')).toEqual([[TYLER]])
  })
})

describe('album track lookup', () => {
  const lookup = () => repos.album.lookupBySoulId('soul_album').flatMap(album => repos.track.lookupByAlbum(album)).map(({ id }) => id)

  it.each([
    { albumIsOld: false, trackIsOld: false },
    { albumIsOld: false, trackIsOld: true },
    { albumIsOld: true, trackIsOld: false },
    { albumIsOld: true, trackIsOld: true },
  ])('finds the tracks of an artist with a comma when albumIsOld is $albumIsOld and trackIsOld is $trackIsOld', ({ albumIsOld, trackIsOld }) => {
    if (albumIsOld) saveAsOldVersion('albums', 'album', `Guest,${TYLER}`)
    else save('albums', 'album', ['Guest', TYLER])
    if (trackIsOld) saveAsOldVersion('tracks', 'track', `${TYLER},Someone Else`)
    else save('tracks', 'track', [TYLER, 'Someone Else'])

    expect(lookup()).toEqual(['track'])
  })

  it('does not take part of a name for the same artist', () => {
    save('albums', 'album', [TYLER])
    save('tracks', 'right', [TYLER])
    save('tracks', 'first-part', ['Tyler'])
    save('tracks', 'shared-part', ['Tyler, Someone Else'])
    save('tracks', 'longer-name', [`${TYLER}, Jr.`])

    expect(lookup()).toEqual(['right'])
  })
})
