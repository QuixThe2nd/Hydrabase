import { and, eq, type InferSelectModel, like, or } from 'drizzle-orm'

import type { DB } from '..'
import type { Album, Track } from '../../../types/hydrabase-schemas'

import { saveBatch } from '../saveBatch'
import { schema } from '../schema'
import { parseList, serializeList, shareName } from '../storedList'

type TrackRow = InferSelectModel<typeof schema.track>

const map = (row: TrackRow): Track & { artist_id: null } => ({
  ...row,
  address: row.address as `0x${string}`,
  artist_id: null, // Only used by lookups. Results have always carried null here, so a stored ID must not show up in them.
  artists: parseList(row.artists),
  external_urls: JSON.parse(row.external_urls),
})

export class TrackRepository {
  private readonly changedHandlers: (() => void)[] = []
  constructor(private readonly db: DB) {}

  /** Tracks store no album ID, so this matches the album's name and at least one of its artists within the same plugin. */
  lookupByAlbum({ artists, name, plugin_id }: Album): Track[] {
    if (!name || artists.every(artist => artist === '')) return []
    return this.db.select().from(schema.track)
      .where(and(eq(schema.track.plugin_id, plugin_id), eq(schema.track.album, name)))
      .all()
      .filter(row => row.name && row.image_url && row.external_urls)
      .map(map)
      .filter(track => shareName(track.artists, artists))
  }

  lookupByArtistIds(artistIds: Map<string, string>, includePeers = true): Track[] {
    if (artistIds.size === 0) return [] // Drizzle drops an empty or(), which would select every row
    return this.db.select().from(schema.track)
      .where(and(or(...Array.from(artistIds.entries()).map(([pluginId, artistId]: [string, string]) => and(eq(schema.track.plugin_id, pluginId), eq(schema.track.artist_id, artistId)))), includePeers ? undefined : eq(schema.track.address, '0x0')))
      .all()
      .filter(row => row.name && row.image_url && row.external_urls)
      .map(map)
  }

  onChanged(handler: () => void): void {
    this.changedHandlers.push(handler)
  }

  searchByName(query: string, includePeers = true): Track[] {
    return this.db.select().from(schema.track)
      .where(and(like(schema.track.name, `%${query}%`), includePeers ? undefined : eq(schema.track.address, '0x0')))
      .all()
      .map(map)
  }

  upsertAllFromPeer(results: Track[], peerAddress: `0x${string}`): void {
    this.upsertAll(results, { address: peerAddress })
  }

  /** `artistIds` holds, per plugin, the artist the results were looked up for. Without it, IDs stored earlier are kept. */
  upsertAllFromPlugin(results: Track[], artistIds?: Map<string, string>): void {
    this.upsertAll(results, { address: '0x0', confidence: 1 }, artistIds)
  }

  private upsertAll(results: Track[], source: { address: `0x${string}`; confidence?: number }, artistIds?: Map<string, string>): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = {
        ...result,
        ...source,
        artist_id: artistIds?.get(result.plugin_id), // Drizzle does not update a column whose value is undefined
        artists: serializeList(result.artists),
        external_urls: JSON.stringify(result.external_urls),
      }
      tx.insert(schema.track).values(set).onConflictDoUpdate({ set, target: [schema.track.id, schema.track.plugin_id, schema.track.address] }).run()
    }, this.changedHandlers)
  }
}
