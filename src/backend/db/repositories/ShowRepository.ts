import type { DB } from '..'
import type { Show } from '../../../types/hydrabase-schemas'

import { fromFilmRow, isExpired, matchesName, toFilmRow } from '../filmRow'
import { saveBatch } from '../saveBatch'
import { schema } from '../schema'

export class ShowRepository {
  constructor(private readonly db: DB) {}

  deleteExpired(): void {
    this.db.delete(schema.show).where(isExpired(schema.show)).run()
  }

  searchByName(query: string): Show[] {
    return this.db.select().from(schema.show).where(matchesName(schema.show, query)).all().map(fromFilmRow)
  }

  upsertAllFromPlugin(results: Show[]): void {
    saveBatch(this.db, results, (tx, result) => {
      const set = toFilmRow(result)
      tx.insert(schema.show).values(set).onConflictDoUpdate({ set, target: [schema.show.id, schema.show.plugin_id, schema.show.address] }).run()
    }, [])
  }
}
