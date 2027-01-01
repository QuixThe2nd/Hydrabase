import SharedTMDB from '../backend/metadata/plugins/TMDB'
import { OwnKey } from '../backend/metadata/plugins/TMDBKeys'
import { FREEKEYS } from './freekeys'
import { SharedKeys } from './SharedKeys'

/** Finds films and TV shows on TMDB. Without a key it uses public ones, which belong to others and can stop working at any time. */
export default class TMDB extends SharedTMDB {
  /** Whether it was given no key. With a key, it never uses another one. */
  readonly usesSharedKeys: boolean

  constructor(key?: string, timeoutMs?: number) {
    super(key === undefined ? new SharedKeys(FREEKEYS) : new OwnKey(key, 'the key of this website'), timeoutMs)
    this.usesSharedKeys = key === undefined
  }
}
