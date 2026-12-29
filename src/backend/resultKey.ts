import type { SearchResult } from '../types/hydrabase-schemas'

const sortKeys = (_key: string, value: unknown): unknown => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1))
  : value

/**
 * Identifies a result by its content, so the same answer gets the same key whatever its key order.
 * Address and confidence only say who answered and how sure they were. artist_id is a database column that is never sent to peers.
 */
export const getResultKey = (result: SearchResult[keyof SearchResult] & { artist_id?: unknown }): bigint => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { address, artist_id, confidence, ...content } = result
  return BigInt(Bun.hash(JSON.stringify(content, sortKeys)))
}
