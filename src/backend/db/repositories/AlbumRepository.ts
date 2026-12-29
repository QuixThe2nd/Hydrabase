import { and, eq, type InferSelectModel, like, or } from 'drizzle-orm'

import type { DB } from '..'
import type { Album } from '../../../types/hydrabase-schemas'

import { saveBatch } from '../saveBatch'
import { schema } from '../schema'
import { parseList, serializeList } from '../storedList'

type AlbumRow = InferSelectModel<typeof schema.album>

const map = (row: AlbumRow): Album & { artist_id: null } => ({
  ...row,
  address: row.address as `0x${string}`,
  album_type: row.album_type ?? '',
  artist_id: null, // Only used by lookups. Results have always carried null here, so a stored ID must not show up in them.
  artists: parseList(row.artists),
  external_urls: JSON.parse(row.external_urls ?? ''),
  image_url: row.image_url ?? '',
  name: row.name ?? '',
  release_date: row.release_date ?? '',
  total_tracks: row.total_tracks ?? 0,
})

export class AlbumRepository {
  private readonly changedHandlers: (() => void)[] = []
  constructor(private readonly db: DB) {}

  lookupByArtistIds(artistIds: Map<string, string>, includePeers = true): Album[] {
    if (artistIds.size === 0) return [] // Drizzle drops an empty or(), which would select every row
    return this.db.select().from(schema.album)
      .where(and(or(...Array.from(artistIds.entries()).map(([pluginId, artistId]: [string, string]) => and(eq(schema.album.plugin_id, pluginId), eq(schema.album.artist_id, artistId)))), includePeers ? undefined : eq(schema.album.address, '0x0')))
      .all()
      .filter(row => row.name && row.image_url && row.external_urls)
      .map(map)
  }

  lookupBySoulId(soulId: string, includePeers = true): Album[] {
    return this.db.select().from(schema.album)
      .where(and(eq(schema.album.soul_id, soulId), includePeers ? undefined : eq(schema.album.address, '0x0')))
      .all()
      .map(map)
  }
  
  onChanged(handler: () => void): void {
    this.changedHandlers.push(handler)
  }

  searchByName(query: string, includePeers = true): Album[] {
    return this.db.select().from(schema.album)
      .where(and(like(schema.album.name, `%${query}%`), includePeers ? undefined : eq(schema.album.address, '0x0')))
      .all()
      .filter(row => row.name && row.image_url && row.external_urls) // Nullable cols
      .map(map)
  }
  
  upsertAllFromPeer(results: Album[], peerAddress: `0x${string}`): void {
    this.upsertAll(results, { address: peerAddress })
  }

  /** `artistIds` holds, per plugin, the artist the results were looked up for. Without it, IDs stored earlier are kept. */
  upsertAllFromPlugin(results: Album[], artistIds?: Map<string, string>): void {
    this.upsertAll(results, { address: '0x0', confidence: 1 }, artistIds)
  }

  private upsertAll(results: Album[], source: { address: `0x${string}`; confidence?: number }, artistIds?: Map<string, string>): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = {
        ...result,
        ...source,
        artist_id: artistIds?.get(result.plugin_id), // Drizzle does not update a column whose value is undefined
        artists: serializeList(result.artists),
        external_urls: JSON.stringify(result.external_urls),
      }
      tx.insert(schema.album).values(set).onConflictDoUpdate({ set, target: [schema.album.id, schema.album.plugin_id, schema.album.address] }).run()
    }, this.changedHandlers)
  }
}
