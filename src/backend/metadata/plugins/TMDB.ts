import { z } from 'zod'

import type { MetadataPlugin, Movie, Show } from '../../../types/hydrabase-schemas'

import { warn } from '../../../utils/log'
import { sleep } from '../../../utils/sleep'
import { OwnKey, type SendWithKey, type TMDBKeys } from './TMDBKeys'

export const TMDB_PLUGIN_ID = 'TMDB'

/** What TMDB calls films and TV shows in its paths. */
type Kind = 'movie' | 'tv'

const API_URL = 'https://api.themoviedb.org/3/'
const POSTER_URL = 'https://image.tmdb.org/t/p/w500'
/** TMDB returns 20 results per page. */
const MAX_PAGES = 3
/** Covers everything that one search requests and waits for. */
const SEARCH_TIMEOUT_MS = 10_000
/** Short, because saved results keep the names for up to 180 days more, and TMDB forbids keeping its data for more than 6 months. */
const GENRES_MAX_AGE_MS = 86_400_000

const optionalTextSchema = z.string().nullish().transform(text => text ?? '')

const filmSchema = z.object({
  genre_ids: z.array(z.number()).default([]),
  id: z.number().int(),
  original_language: optionalTextSchema,
  overview: optionalTextSchema,
  popularity: z.number().default(0),
  poster_path: optionalTextSchema,
  vote_average: z.number().default(0),
  vote_count: z.number().default(0),
})
const movieSchema = filmSchema.extend({ original_title: optionalTextSchema, release_date: optionalTextSchema, title: z.string() })
const showSchema = filmSchema.extend({ first_air_date: optionalTextSchema, name: z.string(), original_name: optionalTextSchema })

/** Results are checked one by one, so that an invalid one does not discard the others. */
const pageSchema = z.object({ results: z.array(z.unknown()), total_pages: z.number() })
const genresSchema = z.object({ genres: z.array(z.object({ id: z.number(), name: z.string() })) })

/** One request that all searches of a kind share, so it belongs to none of them. `waiting` counts those that wait for it now. */
interface SharedGenres { controller: AbortController; expiresAt: number; response: Promise<z.infer<typeof genresSchema>>; waiting: number }

const toFilm = (film: z.infer<typeof filmSchema>, kind: Kind, genres: Map<number, string>) => ({
  confidence: 1,
  external_urls: { tmdb: `https://www.themoviedb.org/${kind}/${film.id}` },
  genres: film.genre_ids.flatMap(id => genres.get(id) ?? []),
  id: String(film.id),
  image_url: film.poster_path && `${POSTER_URL}${film.poster_path}`,
  original_language: film.original_language,
  overview: film.overview,
  plugin_id: TMDB_PLUGIN_ID,
  popularity: film.popularity,
  vote_average: film.vote_average,
  vote_count: film.vote_count,
})

/** No error or log may contain the key or the URL, which can hold the key. */
export default class TMDB implements MetadataPlugin {
  public readonly id = TMDB_PLUGIN_ID
  private readonly genres = new Map<Kind, SharedGenres>()
  private readonly keys: TMDBKeys

  constructor(key: string | TMDBKeys, private readonly timeoutMs = SEARCH_TIMEOUT_MS) {
    this.keys = typeof key === 'string' ? new OwnKey(key) : key
  }

  async searchMovies(query: string): Promise<Omit<Movie, 'address' | 'soul_id'>[]> {
    const { films, genres } = await this.search('movie', movieSchema, query)
    return films.map(film => ({ ...toFilm(film, 'movie', genres), name: film.title, original_name: film.original_title, release_date: film.release_date }))
  }

  async searchShows(query: string): Promise<Omit<Show, 'address' | 'soul_id'>[]> {
    const { films, genres } = await this.search('tv', showSchema, query)
    return films.map(film => ({ ...toFilm(film, 'tv', genres), first_air_date: film.first_air_date, name: film.name, original_name: film.original_name }))
  }

  /** A request on its own, with the time limit and the keys of a search. */
  protected requestAlone(path: string, query: Record<string, string>): Promise<unknown> {
    return this.requestJson(z.unknown(), path, query, AbortSignal.timeout(this.timeoutMs), this.keys.startSearch())
  }

  private fetch(path: string, query: Record<string, string>, signal: AbortSignal, sendWithKey: SendWithKey): Promise<Response> {
    const fail = (e: unknown) => { throw this.toSafeError(e, signal) }
    return sendWithKey({
      send: key => {
        const isV3Key = /^[\da-f]{32}$/iu.test(key)
        const params = new URLSearchParams(isV3Key ? { ...query, api_key: key } : query)
        const headers: Record<string, string> = isV3Key ? {} : { Authorization: `Bearer ${key}` }
        return fetch(`${API_URL}${path}?${params.toString()}`, { headers, signal }).catch(fail)
      },
      wait: ms => sleep(ms, signal).catch(fail),
    })
  }

  /** Without the names, a search still has its results, so this never fails. It waits no longer than `signal` allows. */
  private async getGenreNames(kind: Kind, signal: AbortSignal, sendWithKey: SendWithKey): Promise<Map<number, string>> {
    let entry = this.genres.get(kind)
    if (!entry || Date.now() >= entry.expiresAt) {
      entry = this.requestGenres(kind, sendWithKey)
      this.genres.set(kind, entry)
    }
    const { promise: timeout, reject } = Promise.withResolvers<never>()
    const stopWaiting = () => { reject(this.toSafeError(signal.reason, signal)) }
    signal.addEventListener('abort', stopWaiting)
    entry.waiting++
    try {
      if (signal.aborted) stopWaiting()
      const { genres } = await Promise.race([entry.response, timeout])
      return new Map(genres.map(({ id, name }) => [id, name]))
    } catch (err) {
      // Others may still get the names. Without any others, the next search has to ask again.
      if (entry.waiting === 1) {
        if (this.genres.get(kind) === entry) this.genres.delete(kind)
        entry.controller.abort()
      }
      warn('WARN:', '[TMDB] Failed to load genre names, so results have no genres', { err })
      return new Map()
    } finally {
      entry.waiting--
      signal.removeEventListener('abort', stopWaiting)
    }
  }

  /** Has its own time limit, because searches could keep it going forever by joining it. Twice theirs, so that it outlasts all that join in the first half. */
  private requestGenres(kind: Kind, sendWithKey: SendWithKey): SharedGenres {
    const controller = new AbortController()
    const timer = setTimeout(() => { controller.abort() }, 2 * this.timeoutMs)
    const response = this.requestJson(genresSchema, `genre/${kind}/list`, {}, controller.signal, sendWithKey).finally(() => { clearTimeout(timer) })
    return { controller, expiresAt: Date.now() + GENRES_MAX_AGE_MS, response, waiting: 0 }
  }

  private async requestJson<T>(schema: z.ZodType<T>, path: string, query: Record<string, string>, signal: AbortSignal, sendWithKey: SendWithKey): Promise<T> {
    const response = await this.fetch(path, query, signal, sendWithKey)
    if (!response.ok) throw new Error(`TMDB answered with status ${response.status}`)
    const text = await response.text().catch((e: unknown) => { throw this.toSafeError(e, signal) })
    let json: unknown
    try {
      json = JSON.parse(text)
    } catch {
      throw new Error('TMDB answered with malformed JSON')
    }
    const { data, success } = schema.safeParse(json)
    if (!success) throw new Error('TMDB answered with unexpected JSON')
    return data
  }

  private async search<T extends { id: number }>(kind: Kind, schema: z.ZodType<T>, query: string) {
    const signal = AbortSignal.timeout(this.timeoutMs)
    const sendWithKey = this.keys.startSearch()
    const getPage = (page: number) => this.requestJson(pageSchema, `search/${kind}`, { page: String(page), query }, signal, sendWithKey)
    const { results, total_pages: totalPages } = await getPage(1)
    const genres = results.length > 0 ? this.getGenreNames(kind, signal, sendWithKey) : new Map<number, string>()
    try {
      for (let page = 2; page <= Math.min(totalPages, MAX_PAGES); page++) results.push(...(await getPage(page)).results)
    } catch (err) {
      warn('WARN:', '[TMDB] Failed to load a later page, so a search has only the results before it', { err })
    }

    // Pages can overlap if TMDB changes its order between two requests
    const films = new Map<number, T>()
    let invalid = 0
    for (const result of results) {
      const { data, success } = schema.safeParse(result)
      if (!success) invalid++
      else if (!films.has(data.id)) films.set(data.id, data)
    }
    if (invalid > 0) warn('WARN:', `[TMDB] Left out ${invalid} invalid results`)
    return { films: [...films.values()], genres: await genres }
  }

  /** Errors of fetch can contain the URL, so only their code is kept. */
  private toSafeError(e: unknown, signal: AbortSignal): Error {
    if (signal.aborted) return new Error(`TMDB did not answer within ${this.timeoutMs / 1000} s`)
    const code = e instanceof Error && 'code' in e && typeof e.code === 'string' ? ` (${e.code})` : ''
    return new Error(`The connection to TMDB failed${code}`)
  }
}

/** The plugin, if there is a key that a request can carry. TMDB itself decides whether the key is right. */
export const createTMDB = (setting = ''): TMDB[] => {
  const key = setting.trim()
  if (!key) return []
  if (/^[!-~]+$/u.test(key)) return [new TMDB(key)]
  warn('WARN:', '[TMDB] TMDB_API_KEY contains spaces or characters that no key has, so searching for films and TV shows is off')
  return []
}
