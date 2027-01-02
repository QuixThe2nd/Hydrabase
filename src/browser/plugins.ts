import type { MetadataPlugin, Request } from '../types/hydrabase-schemas'

import { SearchResultSchemas } from '../types/hydrabase-schemas'

/** Which kind of search each method of a plugin answers. */
const TYPES = {
  albumTracks: 'album.tracks',
  artistAlbums: 'artist.albums',
  artistTracks: 'artist.tracks',
  searchAlbums: 'albums',
  searchArtists: 'artists',
  searchMovies: 'movies',
  searchShows: 'shows',
  searchTracks: 'tracks',
} as const satisfies Record<Exclude<keyof MetadataPlugin, 'id'>, Request['type']>
const METHODS = Object.keys(TYPES) as (keyof typeof TYPES)[]

/** What the page adds to each result itself. The checks need some value. */
const ADDED = { address: '0x0', soul_id: '' }

/** The types of search that at least one of the plugins answers. */
export const findSearchTypes = (plugins: MetadataPlugin[]): Request['type'][] =>
  METHODS.filter(method => plugins.some(plugin => typeof plugin[method] === 'function')).map(method => TYPES[method])

/**
 * Plugins come from the website, so types say little about what they return. One unusable row would make other pages
 * refuse all others with it. Nothing is logged, so `onWarning` is how the website learns that a plugin fails.
 */
export const checkPlugin = (plugin: MetadataPlugin, onWarning: (message: string) => void): MetadataPlugin => {
  const call = async (method: keyof typeof TYPES, input: string) => {
    try {
      const rows: unknown = await plugin[method]?.(input)
      if (!Array.isArray(rows)) throw new Error('It returned no array')
      const checked = rows.map((row: unknown) => SearchResultSchemas[TYPES[method]].safeParse(typeof row === 'object' ? { ...row, ...ADDED } : row))
      const failures = checked.flatMap(({ error }) => error ?? [])
      if (failures[0]) onWarning(`Plugin ${plugin.id}: ${method}() returned ${failures.length} unusable results. The first one: ${failures[0].issues.map(({ message, path }) => `${path.join('.')}: ${message}`).join(', ')}`)
      return checked.flatMap(({ data }) => {
        if (!data) return []
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { address, soul_id, ...row } = data
        return [row]
      })
    } catch (e) {
      onWarning(`Plugin ${plugin.id}: ${method}() failed: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }
  }
  const methods = METHODS.filter(method => typeof plugin[method] === 'function').map(method => [method, (input: string) => call(method, input)] as const)
  return { ...Object.fromEntries(methods), id: plugin.id }
}
