import { z } from 'zod'

/** "Invalid API key" and "Suspended API key", from https://developer.themoviedb.org/docs/errors */
const KEY_ERROR_CODES = new Set([7, 10])
const errorSchema = z.object({ status_code: z.number() })
/** A search fails rather than wait longer than this for TMDB to accept requests again. */
const MAX_LIMIT_WAIT_MS = 5_000
const DEFAULT_RETRY_DELAY_MS = 1_000

/** A request that still lacks a key. Both methods fail once its search runs out of time. */
export interface KeylessRequest {
  send: (key: string) => Promise<Response>
  wait: (ms: number) => Promise<void>
}

/** Adds a key to a request, and may repeat it if TMDB turns that key down. */
export type SendWithKey = (request: KeylessRequest) => Promise<Response>

/** Which key each request carries, and what happens when TMDB turns it down. No error may contain a key. */
export interface TMDBKeys {
  /** For all requests of one search, so that they can share a limit. */
  startSearch: () => SendWithKey
}

/** Reads a Retry-After header, which holds seconds or a date. */
export const getRetryDelay = ({ headers }: Response): number => {
  const header = headers.get('Retry-After') ?? ''
  const delay = /^\d+$/u.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()
  return Number.isNaN(delay) ? DEFAULT_RETRY_DELAY_MS : Math.max(0, delay)
}

/** Whether TMDB refuses the key itself. It also answers with status 401 if a request needs a user, which no other key would change. Without a code, it is the key. */
export const isKeyRefused = async (response: Response): Promise<boolean> => {
  if (response.status !== 401) return false
  const { data } = errorSchema.safeParse(await response.clone().json().catch(() => undefined))
  return data === undefined || KEY_ERROR_CODES.has(data.status_code)
}

/** One key and nothing to replace it, so a limit has to be waited out. */
export class OwnKey implements TMDBKeys {
  /** Really private, so that printing the plugin leaves it out. */
  readonly #key: string
  /** When TMDB accepts requests again. */
  private blockedUntil = 0

  /** `name` says in errors which key it is, in terms of whoever can change it. */
  constructor(key: string, private readonly name = 'the key in TMDB_API_KEY') {
    this.#key = key
  }

  startSearch(): SendWithKey {
    return request => this.send(request)
  }

  /** Repeats a request once if TMDB limits it. Later requests wait for the end of that limit too. */
  private async send({ send, wait }: KeylessRequest): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      const ms = this.blockedUntil - Date.now()
      if (ms > MAX_LIMIT_WAIT_MS) throw new Error(`TMDB is limiting requests (status 429) for another ${Math.ceil(ms / 1000)} s`)
      if (ms > 0) await wait(ms)
      const response = await send(this.#key)
      if (await isKeyRefused(response)) throw new Error(`TMDB refused ${this.name} (status 401)`)
      if (response.status !== 429) return response
      this.blockedUntil = Math.max(this.blockedUntil, Date.now() + getRetryDelay(response))
      if (attempt === 2) throw new Error('TMDB is limiting requests (status 429), also after waiting as long as it asked')
    }
  }
}
