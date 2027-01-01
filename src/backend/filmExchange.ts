import z from 'zod'

import type { MetadataPlugin, Response, SearchResult } from '../types/hydrabase-schemas'
import type { Trace } from '../utils/trace'
import type { SearchStore } from './SearchStore'

import { MovieSearchResultSchema, ShowSearchResultSchema } from '../types/hydrabase-schemas'
import { FILM_MAX_AGE_MS } from './filmExpiry'
import { TMDB_PLUGIN_ID } from './metadata/plugins/TMDB'
import { MAX_CLOCK_LEAD_MS } from './PeerMessages'

type FilmType = 'movies' | 'shows'

const timeFields = { fetched_at: z.number().int() }

/** Films as peers exchange them, with the time at which the sender fetched them from TMDB. */
const SharedFilmSchemas: { [T in FilmType]: z.ZodType<SearchResult[T] & { fetched_at: number }> } = {
  movies: MovieSearchResultSchema.extend(timeFields),
  shows: ShowSearchResultSchema.extend(timeFields),
}

/** Both nodes need TMDB. Released versions never answer a film search, and asking them would cost the whole timeout. */
export const canExchangeFilms = (ownPlugins: Pick<MetadataPlugin, 'id'>[], peerPlugins: string[]): boolean =>
  ownPlugins.some(({ id }) => id === TMDB_PLUGIN_ID) && peerPlugins.includes(TMDB_PLUGIN_ID)

/** Picks what a peer may get: films this node fetched itself, as they were saved, so that each has the time that belongs to it. */
export const getFilmsToShare = (repos: Pick<SearchStore, 'movie' | 'show'>, type: FilmType, results: Response): Response<FilmType> => {
  const ids = [...new Set(results.filter(({ address, plugin_id }) => address === '0x0' && plugin_id === TMDB_PLUGIN_ID).map(({ id }) => id))]
  const saved = new Map(repos[type === 'movies' ? 'movie' : 'show'].lookupOwn(TMDB_PLUGIN_ID, ids).map(film => [film.id, film]))
  return ids.flatMap(id => saved.get(id) ?? [])
}

const readFilms = <T extends FilmType>(type: T, answer: unknown[]) => {
  const now = Date.now()
  return answer.flatMap(film => {
    const { data } = SharedFilmSchemas[type].safeParse(film)
    if (data?.plugin_id !== TMDB_PLUGIN_ID) return []
    return data.fetched_at >= now - FILM_MAX_AGE_MS && data.fetched_at <= now + MAX_CLOCK_LEAD_MS ? [data] : []
  })
}

/** Saves the usable films of an answer and returns them without their time, which is only for nodes. */
export const saveFilmsFromPeer = (repos: Pick<SearchStore, 'movie' | 'show'>, type: FilmType, answer: unknown[], peerAddress: `0x${string}`, trace: Trace): Response<FilmType> => {
  const films = type === 'movies' ? readFilms('movies', answer) : readFilms('shows', answer)
  if (films.length < answer.length) trace.step(`[HIP2] Dropped ${answer.length - films.length} of ${answer.length} ${type} from ${peerAddress} that are of another kind or lack a usable fetch time`)
  if (type === 'movies') repos.movie.upsertAllFromPeer(films as z.infer<typeof SharedFilmSchemas['movies']>[], peerAddress)
  else repos.show.upsertAllFromPeer(films as z.infer<typeof SharedFilmSchemas['shows']>[], peerAddress)
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return films.map(({ fetched_at, ...film }) => film)
}
