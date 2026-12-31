import type { DB } from '..'
import type { Movie } from '../../../types/hydrabase-schemas'

import { fromFilmRow, isExpired, matchesName, toFilmRow } from '../filmRow'
import { saveBatch } from '../saveBatch'
import { schema } from '../schema'

export class MovieRepository {
  constructor(private readonly db: DB) {}

  deleteExpired(): void {
    this.db.delete(schema.movie).where(isExpired(schema.movie)).run()
  }

  searchByName(query: string): Movie[] {
    return this.db.select().from(schema.movie).where(matchesName(schema.movie, query)).all().map(fromFilmRow)
  }

  upsertAllFromPlugin(results: Movie[]): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = toFilmRow(result)
      tx.insert(schema.movie).values(set).onConflictDoUpdate({ set, target: [schema.movie.id, schema.movie.plugin_id, schema.movie.address] }).run()
    }, [])
  }
}
