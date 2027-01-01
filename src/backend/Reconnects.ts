import { warn } from '../utils/log'
import { Trace } from '../utils/trace'

const BASE_DELAY_MS = 5_000
const MAX_ATTEMPTS = 10
const MAX_DELAY_MS = 300_000

/** Dials lost peers again after a growing delay. Maps each address to the number of attempts so far. */
export class Reconnects extends Map<`${string}:${number}`, number> {
  /** Counts the calls to `clear`, so that an attempt can tell that it was abandoned while it ran. */
  private clears = 0
  private readonly timers = new Map<`${string}:${number}`, NodeJS.Timeout>()

  /** `reconnect` returns whether the peer is connected again. */
  constructor(private readonly reconnect: (hostname: `${string}:${number}`, trace: Trace) => Promise<boolean>) {
    super()
  }

  public cancel(hostname: `${string}:${number}`): void {
    clearTimeout(this.timers.get(hostname))
    this.timers.delete(hostname)
    this.delete(hostname)
  }

  public override clear(): void {
    this.clears++
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    super.clear()
  }

  /** Whether an attempt is under way. */
  public isRunning(hostname: `${string}:${number}`): boolean {
    return this.has(hostname) && !this.timers.has(hostname)
  }

  public isScheduled(hostname: `${string}:${number}`): boolean {
    return this.timers.has(hostname)
  }

  public schedule(hostname: `${string}:${number}`): void {
    const attempt = (this.get(hostname) ?? 0) + 1
    if (attempt > MAX_ATTEMPTS) {
      warn('WARN:', `[PEERS] Giving up reconnection to ${hostname} after ${MAX_ATTEMPTS} attempts`)
      this.cancel(hostname)
      return
    }
    const delay = Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), MAX_DELAY_MS)
    clearTimeout(this.timers.get(hostname))
    this.set(hostname, attempt)
    this.timers.set(hostname, setTimeout(async () => {
      // Started here, because a trace that is not ended within 120 seconds is reported as stuck: the delay can be longer, and the attempt can be cancelled.
      const trace = Trace.start(`[PEERS] Reconnecting to ${hostname} (attempt ${attempt}/${MAX_ATTEMPTS}, delay ${delay / 1000}s)`)
      this.timers.delete(hostname)
      const { clears } = this
      let isReconnected = false
      try {
        isReconnected = await this.reconnect(hostname, trace)
      } catch (error) {
        trace.fail(error instanceof Error ? error.message : String(error))
      }
      if (clears !== this.clears) return
      // Only the attempts end here: the peer may have been lost again in the meantime, which set a new timer.
      if (isReconnected) this.delete(hostname)
      else this.schedule(hostname)
    }, delay))
  }
}
