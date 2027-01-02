import type { EventEntry } from '../types/hydrabase'

const MAX_EVENTS = 200

/** Returns the newest events together with this one, which happens now. */
export const addEvent = (log: EventEntry[], lv: string, m: string, stack?: string): EventEntry[] => [
  ...log.slice(1 - MAX_EVENTS),
  { lv, m, t: new Date().toISOString().slice(11, 19), ...(stack === undefined ? {} : { stack }) },
]
