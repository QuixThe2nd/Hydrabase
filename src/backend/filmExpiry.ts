import type { SearchStore } from './SearchStore'

import { error } from '../utils/log'

/** TMDB forbids keeping its data for more than 6 months. */
export const FILM_MAX_AGE_MS = 180 * 86_400_000
const EXPIRY_INTERVAL_MS = 3_600_000

/** Deletes films and TV shows that are too old to keep, now and then every hour. */
export const startFilmExpiry = (repos: Pick<SearchStore, 'movie' | 'show'>) => {
  const deleteExpired = () => {
    for (const table of ['movie', 'show'] as const) {
      try {
        repos[table].deleteExpired()
      } catch (err) {
        error('ERROR:', `[DB] Failed to delete old rows of ${table}s`, { err })
      }
    }
  }
  deleteExpired()
  return setInterval(deleteExpired, EXPIRY_INTERVAL_MS)
}
