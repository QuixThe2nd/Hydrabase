// Leaves an address alone for longer than one full connection attempt (authentication plus both
// transports, about 50s) before dialling it again.
const REDIAL_DELAY_MS = 60_000

/** Decides whether an address that somebody else supplied may be dialled now. Maps each address to when it was dialled, oldest first. */
export class RecentDials extends Map<`${string}:${number}`, number> {
  /** Once `limit` addresses were dialled within the delay, further ones have to wait. Bounds both memory and the dial rate if somebody supplies fake addresses. */
  constructor(private readonly limit: number) {
    super()
  }

  /** Whether this address may be dialled now. If so, it may not be again until the delay has passed. */
  public take(hostname: `${string}:${number}`): boolean {
    const now = performance.now()
    for (const [dialled, dialledAt] of this) {
      if (now - dialledAt < REDIAL_DELAY_MS) break
      this.delete(dialled)
    }
    if (this.has(hostname) || this.size >= this.limit) return false
    this.set(hostname, now)
    return true
  }
}
