import { openPageConnection } from './connection'
import { createPage, type Hydrabase, type HydrabaseOptions } from './page'

export { default as TMDB } from '../backend/metadata/plugins/TMDB'
export type { Hydrabase, HydrabaseOptions }
export type { Album, Artist, MetadataPlugin, Movie, Show, Track } from '../types/hydrabase-schemas'

/** Makes this page searchable together with all others that are open in the same room. Searching works right away, and covers more once other pages are connected. */
export const createHydrabase = (options: HydrabaseOptions): Promise<Hydrabase> =>
  new Promise(resolve => { resolve(createPage(options, openPageConnection)) })
