import { lte } from 'drizzle-orm'

import type { DB } from '..'
import type { Movie } from '../../../types/hydrabase-schemas'

import { fromFilmRow, isExpired, isOwn, matchesName, toFilmRow } from '../filmRow'
import { saveBatch } from '../saveBatch'
import { schema } from '../schema'

export class MovieRepository {
  constructor(private readonly db: DB) {}

  deleteExpired(): void {
    this.db.delete(schema.movie).where(isExpired(schema.movie)).run()
  }

  /** The films with these IDs that this node fetched itself, with the time of that. */
  lookupOwn(pluginId: string, ids: string[]): (Movie & { fetched_at: number })[] {
    return this.db.select().from(schema.movie).where(isOwn(schema.movie, pluginId, ids)).all().map(row => ({ ...fromFilmRow(row), fetched_at: row.fetched_at }))
  }

  searchByName(query: string): Movie[] {
    return this.db.select().from(schema.movie).where(matchesName(schema.movie, query)).all().map(fromFilmRow)
  }

  /** Keeps the time at which the peer fetched each film, and never replaces a newer copy from the same peer. */
  upsertAllFromPeer(results: (Movie & { fetched_at: number })[], peerAddress: `0x${string}`): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = toFilmRow(result, { ...result, address: peerAddress })
      tx.insert(schema.movie).values(set).onConflictDoUpdate({ set, setWhere: lte(schema.movie.fetched_at, result.fetched_at), target: [schema.movie.id, schema.movie.plugin_id, schema.movie.address] }).run()
    }, [])
  }

  upsertAllFromPlugin(results: Movie[]): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = toFilmRow(result, { address: '0x0', confidence: 1, fetched_at: Date.now() })
      tx.insert(schema.movie).values(set).onConflictDoUpdate({ set, target: [schema.movie.id, schema.movie.plugin_id, schema.movie.address] }).run()
    }, [])
  }
}
