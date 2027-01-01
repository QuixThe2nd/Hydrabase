import SharedTMDB from '../backend/metadata/plugins/TMDB'
import { OwnKey } from '../backend/metadata/plugins/TMDBKeys'

/** Finds films and TV shows on TMDB. */
export default class TMDB extends SharedTMDB {
  constructor(key: string, timeoutMs?: number) {
    super(new OwnKey(key, 'the key of this website'), timeoutMs)
  }
}
