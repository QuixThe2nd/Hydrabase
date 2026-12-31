import { and, type Column, eq, gte, like, lt, or, sql } from 'drizzle-orm'

import type { Movie, Show } from '../../types/hydrabase-schemas'

import { FILM_MAX_AGE_MS } from '../filmExpiry'
import { parseList, serializeList } from './storedList'

/** The columns that films and TV shows are looked up by. */
type FilmTable = Record<'address' | 'fetched_at' | 'id' | 'name' | 'original_name' | 'plugin_id', Column>

export const isExpired = (table: FilmTable) => lt(table.fetched_at, Date.now() - FILM_MAX_AGE_MS)

const isFresh = (table: FilmTable) => gte(table.fetched_at, Date.now() - FILM_MAX_AGE_MS)

/** Leaves out rows that are too old itself, because they are only deleted once an hour. */
export const matchesName = (table: FilmTable, query: string) => and(
  isFresh(table),
  or(like(table.name, `%${query}%`), like(table.original_name, `%${query}%`)),
)

/** Rows this node fetched itself. The IDs are one parameter, because SQLite limits how many a query may have. */
export const isOwn = (table: FilmTable, pluginId: string, ids: string[]) => and(
  isFresh(table),
  eq(table.address, '0x0'),
  eq(table.plugin_id, pluginId),
  sql`${table.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
)

/** Who a film came from, and when it was fetched from its service. */
interface Source { address: `0x${string}`; confidence: number; fetched_at: number }

export const toFilmRow = <T extends Movie | Show>(film: T, { address, confidence, fetched_at }: Source) => ({
  ...film,
  address,
  confidence,
  external_urls: JSON.stringify(film.external_urls),
  fetched_at,
  genres: serializeList(film.genres),
})

export const fromFilmRow = <T extends { address: string; external_urls: string; fetched_at: number; genres: string }>(row: T) => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { fetched_at, ...film } = row
  return {
    ...film,
    address: row.address as `0x${string}`,
    external_urls: JSON.parse(row.external_urls) as Movie['external_urls'],
    genres: parseList(row.genres),
  }
}
