import type { Hydrabase } from '../page'

/** All that the UI needs of a Hydrabase object. */
export type HydrabaseSource = Pick<Hydrabase, 'search' | 'status'>
