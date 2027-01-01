import { getRetryDelay, isKeyRefused, type KeylessRequest, type SendWithKey, type TMDBKeys } from '../backend/metadata/plugins/TMDBKeys'

/** How often one search may repeat a request with another key, over all of its requests together. */
const MAX_RETRIES_PER_SEARCH = 2
/** Even if TMDB asks for less, so that no search gets the key right back that it just gave up. */
const MIN_REST_MS = 1_000

/** Several keys that belong to others. One that TMDB turns down is replaced instead of waited for. */
export class SharedKeys implements TMDBKeys {
  /** Everything that holds keys is really private, so that printing the plugin leaves it out. */
  readonly #blockedUntil = new Map<string, number>()
  #current: string | undefined
  readonly #keys: readonly string[]

  constructor(keys: readonly string[]) {
    this.#keys = keys
  }

  startSearch(): SendWithKey {
    let retries = 0
    return async ({ send }: KeylessRequest) => {
      for (;;) {
        const key = this.pick()
        const response = await send(key)
        const { status } = response
        const isRefused = await isKeyRefused(response)
        if (!isRefused && status !== 429) return response
        // A key that TMDB refuses stays out for as long as the page is open
        this.#blockedUntil.set(key, isRefused ? Infinity : Math.max(this.#blockedUntil.get(key) ?? 0, Date.now() + Math.max(MIN_REST_MS, getRetryDelay(response))))
        if (retries === MAX_RETRIES_PER_SEARCH) throw new Error(`TMDB turned down ${retries + 1} shared keys (last with status ${status})`)
        retries++
      }
    }
  }

  /** Stays with one key while that works. Otherwise a random one, so that pages spread over all keys, also when they leave the same one. */
  private pick(): string {
    const isFree = (key: string) => Date.now() >= (this.#blockedUntil.get(key) ?? 0)
    if (this.#current === undefined || !isFree(this.#current)) {
      const free = this.#keys.filter(isFree)
      this.#current = free[Math.floor(Math.random() * free.length)]
    }
    if (this.#current === undefined) throw new Error('TMDB turns down all shared keys for now')
    return this.#current
  }
}
