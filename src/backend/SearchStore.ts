import type { Repositories } from './db'

/** What searches save and look up, and what peers are scored by. Nodes keep it in SQLite and browsers in memory. */
export interface SearchStore {
  album: Pick<Repositories['album'], 'lookupByArtistIds' | 'lookupBySoulId' | 'searchByName' | 'upsertAllFromPeer' | 'upsertAllFromPlugin'>
  artist: Pick<Repositories['artist'], 'lookupBySoulId' | 'searchByName' | 'upsertAllFromPeer' | 'upsertAllFromPlugin'>
  movie: Pick<Repositories['movie'], 'deleteExpired' | 'lookupOwn' | 'searchByName' | 'upsertAllFromPeer' | 'upsertAllFromPlugin'>
  peer: Pick<Repositories['peer'], 'getHistoricConfidence'>
  show: Pick<Repositories['show'], 'deleteExpired' | 'lookupOwn' | 'searchByName' | 'upsertAllFromPeer' | 'upsertAllFromPlugin'>
  track: Pick<Repositories['track'], 'lookupByAlbum' | 'lookupByArtistIds' | 'searchByName' | 'upsertAllFromPeer' | 'upsertAllFromPlugin'>
}
