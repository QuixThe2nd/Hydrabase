import type { MetadataPlugin, Movie, Request, Show } from '../../types/hydrabase-schemas'
import type { RemotePeer } from './peerManager'

type PluginResult<T> = Omit<T, 'address' | 'soul_id'>

export const FILM_TYPES: ('movies' | 'shows')[] = ['movies', 'shows']

const film = (id: string) => ({
  confidence: 1,
  external_urls: { tmdb: `https://www.themoviedb.org/movie/${id}` },
  genres: ['Drama'],
  id,
  image_url: '',
  name: `Fight ${id}`,
  original_language: 'en',
  original_name: `Kampf ${id}`,
  overview: '',
  plugin_id: 'TMDB',
  popularity: 1.5,
  vote_average: 8.4,
  vote_count: 3,
})
export const movie = (id: string): PluginResult<Movie> => ({ ...film(id), release_date: '' })
export const show = (id: string): PluginResult<Show> => ({ ...film(id), first_air_date: '' })

/** A plugin for films only, with the ID of the real one. It has no methods for music. */
export const createFilmPlugin = (ids: string[]) => {
  const queries: string[] = []
  const find = <T>(create: (id: string) => T) => (query: string) => {
    queries.push(query)
    return Promise.resolve(ids.map(create))
  }
  const plugin: MetadataPlugin = { id: 'TMDB', searchMovies: find(movie), searchShows: find(show) }
  return { plugin, queries }
}

/** A plugin for one type of music only. */
export const MUSIC_PLUGIN: MetadataPlugin = {
  id: 'music',
  searchArtists: () => Promise.resolve([{ confidence: 1, external_urls: {}, followers: 0, genres: [], id: '1', image_url: '', name: 'Artist', plugin_id: 'music', popularity: 0 }]),
}

/** Asks the node as `client` would, and returns its answer. */
export const ask = async (client: RemotePeer, request: Request) => {
  client.take()
  client.send({ nonce: 7, request })
  while (!client.received.some(({ payload }) => payload.response)) await Bun.sleep(1)
  return client.received.filter(({ payload }) => payload.response).map(({ nonce, payload }) => ({ nonce, response: payload.response }))
}
