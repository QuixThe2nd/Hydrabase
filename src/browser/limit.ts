const WINDOW_MS = 60_000

/** Counts `amount`, or one use. Returns whether it is still within `max` per minute. */
export type Limit = (amount?: number) => boolean

export const createLimit = (max: number): Limit => {
  let count = 0
  let until = 0
  return (amount = 1) => {
    const now = Date.now()
    if (now >= until) {
      count = 0
      until = now + WINDOW_MS
    }
    count += amount
    return count <= max
  }
}
