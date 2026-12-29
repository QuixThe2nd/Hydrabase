import { and, eq, type InferSelectModel, like } from 'drizzle-orm'

import type { DB } from '..'
import type { Artist } from '../../../types/hydrabase-schemas'

import { saveBatch } from '../saveBatch'
import { schema } from '../schema'
import { parseList, serializeList } from '../storedList'

type ArtistRow = InferSelectModel<typeof schema.artist>

const map = (row: ArtistRow): Artist => ({
  ...row,
  address: row.address as `0x${string}`,
  external_urls: JSON.parse(row.external_urls),
  genres: parseList(row.genres),
})

export class ArtistRepository {
  private readonly changedHandlers: (() => void)[] = []
  constructor(private readonly db: DB) {}

  lookupBySoulId(soulId: string, includePeers = true): Artist[] {
    return this.db.select().from(schema.artist)
      .where(and(eq(schema.artist.soul_id, soulId), includePeers ? undefined : eq(schema.artist.address, '0x0')))
      .all()
      .map(map)
  }

  onChanged(handler: () => void): void {
    this.changedHandlers.push(handler)
  }

  searchByName(query: string, includePeers = true): Artist[] {
    return this.db.select().from(schema.artist)
      .where(and(like(schema.artist.name, `%${query}%`), includePeers ? undefined : eq(schema.artist.address, '0x0')))
      .all()
      .map(map)
  }

  upsertAllFromPeer(results: Artist[], peerAddress: `0x${string}`): void {
    this.upsertAll(results, { address: peerAddress })
  }

  upsertAllFromPlugin(results: Artist[]): void {
    this.upsertAll(results, { address: '0x0', confidence: 1 })
  }

  private upsertAll(results: Artist[], source: { address: `0x${string}`; confidence?: number }): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = {
        ...result,
        ...source,
        external_urls: JSON.stringify(result.external_urls),
        genres: serializeList(result.genres),
      }
      tx.insert(schema.artist).values(set).onConflictDoUpdate({ set, target: [schema.artist.id, schema.artist.plugin_id, schema.artist.address] }).run()
    }, this.changedHandlers)
  }
}
