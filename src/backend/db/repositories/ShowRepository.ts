import { lte } from 'drizzle-orm'

import type { DB } from '..'
import type { Show } from '../../../types/hydrabase-schemas'

import { fromFilmRow, isExpired, isOwn, matchesName, toFilmRow } from '../filmRow'
import { saveBatch } from '../saveBatch'
import { schema } from '../schema'

export class ShowRepository {
  constructor(private readonly db: DB) {}

  deleteExpired(): void {
    this.db.delete(schema.show).where(isExpired(schema.show)).run()
  }

  /** The TV shows with these IDs that this node fetched itself, with the time of that. */
  lookupOwn(pluginId: string, ids: string[]): (Show & { fetched_at: number })[] {
    return this.db.select().from(schema.show).where(isOwn(schema.show, pluginId, ids)).all().map(row => ({ ...fromFilmRow(row), fetched_at: row.fetched_at }))
  }

  searchByName(query: string): Show[] {
    return this.db.select().from(schema.show).where(matchesName(schema.show, query)).all().map(fromFilmRow)
  }

  /** Keeps the time at which the peer fetched each TV show, and never replaces a newer copy from the same peer. */
  upsertAllFromPeer(results: (Show & { fetched_at: number })[], peerAddress: `0x${string}`): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = toFilmRow(result, { ...result, address: peerAddress })
      tx.insert(schema.show).values(set).onConflictDoUpdate({ set, setWhere: lte(schema.show.fetched_at, result.fetched_at), target: [schema.show.id, schema.show.plugin_id, schema.show.address] }).run()
    }, [])
  }

  upsertAllFromPlugin(results: Show[]): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = toFilmRow(result, { address: '0x0', confidence: 1, fetched_at: Date.now() })
      tx.insert(schema.show).values(set).onConflictDoUpdate({ set, target: [schema.show.id, schema.show.plugin_id, schema.show.address] }).run()
    }, [])
  }
}
