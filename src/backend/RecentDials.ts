// Leaves an address alone for longer than one full connection attempt (authentication plus both
// transports, about 50s) before dialling it again.
const REDIAL_DELAY_MS = 60_000

interface Dial {
  dialledAt: number
  groups: string[]
}

/** Decides whether an address that somebody else supplied may be dialled now. Holds the addresses dialled within the delay, oldest first. */
export class RecentDials extends Map<`${string}:${number}`, Dial> {
  /** Once `limit` addresses were dialled within the delay, further ones have to wait. Bounds both memory and the dial rate if somebody supplies fake addresses. */
  constructor(private readonly limit: number) {
    super()
  }

  /** Whether this address may be dialled now. If so, it may not be again until the delay has passed. `groupLimits` has a lower limit for each group that the address belongs to. */
  public take(hostname: `${string}:${number}`, groupLimits: Record<string, number> = {}): boolean {
    const now = performance.now()
    for (const [dialled, { dialledAt }] of this) {
      if (now - dialledAt < REDIAL_DELAY_MS) break
      this.delete(dialled)
    }
    if (this.has(hostname) || this.size >= this.limit) return false
    const dials = [...this.values()]
    if (Object.entries(groupLimits).some(([group, limit]) => dials.filter(({ groups }) => groups.includes(group)).length >= limit)) return false
    this.set(hostname, { dialledAt: now, groups: Object.keys(groupLimits) })
    return true
  }
}
