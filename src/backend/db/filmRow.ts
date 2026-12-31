import { and, type Column, gte, like, lt, or } from 'drizzle-orm'

import type { Movie, Show } from '../../types/hydrabase-schemas'

import { FILM_MAX_AGE_MS } from '../filmExpiry'
import { parseList, serializeList } from './storedList'

/** The columns that films and TV shows are looked up by. */
type FilmTable = Record<'fetched_at' | 'name' | 'original_name', Column>

export const isExpired = (table: FilmTable) => lt(table.fetched_at, Date.now() - FILM_MAX_AGE_MS)

/** Leaves out rows that are too old itself, because they are only deleted once an hour. */
export const matchesName = (table: FilmTable, query: string) => and(
  gte(table.fetched_at, Date.now() - FILM_MAX_AGE_MS),
  or(like(table.name, `%${query}%`), like(table.original_name, `%${query}%`)),
)

export const toFilmRow = <T extends Movie | Show>(film: T) => ({
  ...film,
  address: '0x0' as const,
  confidence: 1,
  external_urls: JSON.stringify(film.external_urls),
  fetched_at: Date.now(),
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
