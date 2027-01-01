import { openPageConnection } from './connection'
import { createPage, type Hydrabase, type HydrabaseOptions } from './page'

export type { Hydrabase, HydrabaseOptions }
export type { Album, Artist, MetadataPlugin, Movie, Show, Track } from '../types/hydrabase-schemas'
export type { HydrabasePeer, HydrabaseStatus } from './status'
export { default as TMDB } from './TMDB'

/** Makes this page searchable together with all others that are open in the same room. Searching works right away, and covers more once other pages are connected. */
export const createHydrabase = (options: HydrabaseOptions): Promise<Hydrabase> =>
  new Promise(resolve => { resolve(createPage(options, openPageConnection)) })
