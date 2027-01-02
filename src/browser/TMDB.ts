import SharedTMDB from '../backend/metadata/plugins/TMDB'
import { OwnKey } from '../backend/metadata/plugins/TMDBKeys'
import { FREEKEYS } from './freekeys'
import { SharedKeys } from './SharedKeys'

/** Nothing that leads out of the API, or that hides the key from TMDB, which would then refuse a key that works. */
const API_PATH = /^\/?[\w-][\w.%-]*(?:\/[\w-][\w.%-]*)*$/u

/** Finds films and TV shows on TMDB. Without a key it uses public ones, which belong to others and can stop working at any time. */
export default class TMDB extends SharedTMDB {
  /** Whether it was given no key. With a key, it never uses another one. */
  readonly usesSharedKeys: boolean

  constructor(key?: string, timeoutMs?: number) {
    super(key === undefined ? new SharedKeys(FREEKEYS) : new OwnKey(key, 'the key of this website'), timeoutMs)
    this.usesSharedKeys = key === undefined
  }

  /**
   * Gets anything else that TMDB offers, as the JSON it answers with, such as `request('search/multi', { query: 'dune' })`.
   * It uses the same keys as a search. The answer stays on this page, and other pages are not asked.
   */
  async request(path: string, query: Record<string, string> = {}): Promise<unknown> {
    if (!API_PATH.test(path)) throw new Error("TMDB needs a path of its API without a query, such as 'search/multi'")
    return await this.requestAlone(path.replace(/^\//u, ''), query)
  }
}
