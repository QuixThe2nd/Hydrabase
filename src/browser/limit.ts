const WINDOW_MS = 60_000

/** Counts one use. Returns whether it is still within `max` per minute. */
export type Limit = () => boolean

export const createLimit = (max: number): Limit => {
  let count = 0
  let until = 0
  return () => {
    const now = Date.now()
    if (now >= until) {
      count = 0
      until = now + WINDOW_MS
    }
    return ++count <= max
  }
}
