import type { SearchStore } from '../backend/SearchStore'
import type { PluginAccuracy } from '../types/hydrabase'
import type { Album, Artist, Movie, Show, Track } from '../types/hydrabase-schemas'

import { shareName } from '../backend/db/storedList'
import { FILM_MAX_AGE_MS } from '../backend/filmExpiry'
import { scorePlugins } from '../backend/scoring'

/** Of one kind, from one source. */
const MAX_ROWS = 500
/** Peers, and the page itself. */
const MAX_SOURCES = 20
const OWN = '0x0'

type Address = `0x${string}`
type Item = Album | Artist | Movie | Show | Track
interface Row<T> { readonly artistId: string | undefined; readonly fetchedAt: number; readonly item: T }

const getKey = ({ id, plugin_id }: Pick<Item, 'id' | 'plugin_id'>) => JSON.stringify([plugin_id, id])

/** One kind of item, by where it came from. Everything goes in and out as a copy, because websites may change their results. */
class Table<T extends Item> {
  private readonly sources = new Map<Address, Map<string, Row<T>>>()

  /** Checks a peer with what the page found itself. Nothing else shows whether the peer was right. */
  compare(address: Address, isSame: (own: T, other: T) => boolean): PluginAccuracy[] {
    return this.getRows(address).flatMap(({ item }) => {
      const own = this.sources.get(OWN)?.get(getKey(item))
      if (!own) return []
      const match = isSame(own.item, item) ? 1 : 0
      return [{ match, mismatch: 1 - match, plugin_id: item.plugin_id }]
    })
  }

  deleteBefore(time: number): void {
    for (const rows of this.sources.values()) for (const [key, { fetchedAt }] of rows) if (fetchedAt < time) rows.delete(key)
  }

  find(matches: (row: Row<T>) => boolean): T[] {
    return [...this.sources.keys()].flatMap(address => this.getRows(address)).filter(matches).map(({ item }) => structuredClone(item))
  }

  findOwn(matches: (row: Row<T>) => boolean): Row<T>[] {
    return this.getRows(OWN).filter(matches).map(row => structuredClone(row))
  }

  lookupByArtistIds(artistIds: Map<string, string>): T[] {
    return this.find(({ artistId, item }) => artistId !== undefined && artistIds.get(item.plugin_id) === artistId && Boolean(item.name && item.image_url))
  }

  lookupBySoulId(soulId: string): T[] { return this.find(({ item }) => item.soul_id === soulId) }

  /** `artistIds` holds, per plugin, the artist the items were looked up for. Without it, IDs saved earlier are kept. */
  save(items: T[], address: Address, artistIds?: Map<string, string>): void {
    if (items.length === 0) return
    const rows = this.sources.get(address) ?? new Map<string, Row<T>>()
    this.sources.delete(address)
    this.sources.set(address, rows)
    for (const item of items) {
      const key = getKey(item)
      const artistId = artistIds?.get(item.plugin_id) ?? rows.get(key)?.artistId
      rows.delete(key)
      rows.set(key, { artistId, fetchedAt: Date.now(), item: structuredClone({ ...item, address, confidence: address === OWN ? 1 : item.confidence }) })
      const [oldest] = rows.keys()
      if (rows.size > MAX_ROWS && oldest !== undefined) rows.delete(oldest)
    }
    const quietest = this.sources.keys().find(source => source !== OWN)
    if (this.sources.size > MAX_SOURCES && quietest) this.sources.delete(quietest)
  }

  /** Only what the page found itself. Strangers say how sure they are of their answers, so those count only while they are connected to be scored. */
  searchOwnByName(query: string): T[] {
    const text = query.toLowerCase()
    return this.findOwn(({ item }) => item.name.toLowerCase().includes(text)).map(({ item }) => item)
  }

  private getRows(address: Address): Row<T>[] { return [...this.sources.get(address)?.values() ?? []] }
}

const isSameAlbum = (a: Album, b: Album) => a.name === b.name && a.album_type === b.album_type && a.release_date === b.release_date && a.total_tracks === b.total_tracks && a.artists.join(',') === b.artists.join(',')
const isSameArtist = (a: Artist, b: Artist) => a.name === b.name
const isSameTrack = (a: Track, b: Track) => a.name === b.name && a.album === b.album && a.duration_ms === b.duration_ms && a.artists.join(',') === b.artists.join(',')

/** Holds only the films that the page fetched itself, because nothing reads those of peers once they are returned. */
const createFilms = <T extends Movie | Show>() => {
  const table = new Table<T>()
  const getOldest = () => Date.now() - FILM_MAX_AGE_MS
  return {
    deleteExpired: () => { table.deleteBefore(getOldest()) },
    lookupOwn: (pluginId: string, ids: string[]) => {
      const wanted = new Set(ids)
      return table.findOwn(({ fetchedAt, item }) => fetchedAt >= getOldest() && item.plugin_id === pluginId && wanted.has(item.id))
        .map(({ fetchedAt, item }) => ({ ...item, fetched_at: fetchedAt }))
    },
    searchByName: (query: string) => {
      const text = query.toLowerCase()
      return table.findOwn(({ fetchedAt, item }) => fetchedAt >= getOldest() && [item.name, item.original_name].some(name => name.toLowerCase().includes(text)))
        .map(({ item }) => item)
    },
    upsertAllFromPeer: () => undefined,
    upsertAllFromPlugin: (films: T[]) => { table.save(films, OWN) },
  }
}

/** What a page remembers until it is closed. It answers like the database of a node, apart from the limits above. */
export const createMemoryStore = (pluginConfidenceFormula: string): SearchStore => {
  const albums = new Table<Album>()
  const artists = new Table<Artist>()
  const tracks = new Table<Track>()
  return {
    album: {
      lookupByArtistIds: artistIds => albums.lookupByArtistIds(artistIds),
      lookupBySoulId: soulId => albums.lookupBySoulId(soulId),
      searchByName: query => albums.searchOwnByName(query),
      upsertAllFromPeer: (results, address) => { albums.save(results, address) },
      upsertAllFromPlugin: (results, artistIds) => { albums.save(results, OWN, artistIds) },
    },
    artist: {
      lookupBySoulId: soulId => artists.lookupBySoulId(soulId),
      searchByName: query => artists.searchOwnByName(query),
      upsertAllFromPeer: (results, address) => { artists.save(results, address) },
      upsertAllFromPlugin: results => { artists.save(results, OWN) },
    },
    movie: createFilms<Movie>(),
    peer: {
      getHistoricConfidence: (address, installedPlugins) => scorePlugins(pluginConfidenceFormula, [
        ...tracks.compare(address, isSameTrack),
        ...artists.compare(address, isSameArtist),
        ...albums.compare(address, isSameAlbum),
      ], new Set(installedPlugins.map(({ id }) => id))),
    },
    show: createFilms<Show>(),
    track: {
      lookupByAlbum: album => album.name ? tracks.find(({ item }) => item.plugin_id === album.plugin_id && item.album === album.name && shareName(item.artists, album.artists)) : [],
      lookupByArtistIds: artistIds => tracks.lookupByArtistIds(artistIds),
      searchByName: query => tracks.searchOwnByName(query),
      upsertAllFromPeer: (results, address) => { tracks.save(results, address) },
      upsertAllFromPlugin: (results, artistIds) => { tracks.save(results, OWN, artistIds) },
    },
  }
}
