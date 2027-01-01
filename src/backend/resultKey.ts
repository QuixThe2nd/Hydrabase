import type { SearchResult } from '../types/hydrabase-schemas'

import { hash64 } from '../utils/hash64'

const sortKeys = (_key: string, value: unknown): unknown => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1))
  : value

/**
 * Identifies a result by its content, so the same answer gets the same key whatever its key order.
 * Address and confidence only say who answered and how sure they were. artist_id is a database column that is never sent to peers.
 * Popularity, followers, genres, votes and the time of the fetch change over time, so honest peers may disagree on them.
 * Artists count as one text, because old versions split names at their commas.
 */
export const getResultKey = (result: SearchResult[keyof SearchResult] & { artist_id?: unknown; artists?: string[]; fetched_at?: unknown; followers?: unknown; genres?: unknown; popularity?: unknown; vote_average?: unknown; vote_count?: unknown }): bigint => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { address, artist_id, artists, confidence, fetched_at, followers, genres, popularity, vote_average, vote_count, ...content } = result
  return hash64(JSON.stringify({ ...content, artists: artists?.join(',') }, sortKeys))
}
