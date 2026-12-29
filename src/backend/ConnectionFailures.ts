const MAX_FAILURES = 512
const TTL_MS = 3_600_000

interface ConnectionFailure {
  hostname: `${string}:${number}`
  reason: string
  stack: string
  timestamp: number
  transport: 'TCP' | 'UTP'
}

const isExpired = ({ timestamp }: ConnectionFailure) => timestamp + TTL_MS <= Date.now()

/** The message that tells a peer that connecting to it failed, as the web UI parses it. */
export const buildFailureNotice = ({ hostname, reason, stack, timestamp, transport }: ConnectionFailure): string => {
  const fields = new URLSearchParams([['hostname', hostname], ['transport', transport], ['at', new Date(timestamp).toISOString()], ['reason', reason]])
  if (stack) fields.set('stack', stack)
  return `system:connection_attempt_failed|${fields.toString().replaceAll('&', '|')}`
}

/** Failed connections to peers that have not been told about them yet, oldest first. */
export class ConnectionFailures extends Map<`${string}:${number}`, ConnectionFailure> {
  public dropExpired(): void {
    for (const [hostname, failure] of this) if (isExpired(failure)) this.delete(hostname)
  }

  public dropOldest(): void {
    for (const hostname of this.keys()) {
      if (this.size <= MAX_FAILURES) return
      this.delete(hostname)
    }
  }

  public record({ hostname, reason, stack, transport }: Omit<ConnectionFailure, 'timestamp'>): ConnectionFailure {
    const failure: ConnectionFailure = {
      hostname,
      reason: reason.replace(/\s+/gu, ' ').trim().slice(0, 240) || 'Connection failed',
      stack: stack.replaceAll('\r\n', '\n').trim().slice(0, 4000),
      timestamp: Date.now(),
      transport,
    }
    this.delete(hostname)
    this.set(hostname, failure)
    return failure
  }

  /** Removes and returns the failure of this address, unless it is too old to mention. */
  public take(hostname: `${string}:${number}`): ConnectionFailure | undefined {
    const failure = this.get(hostname)
    this.delete(hostname)
    return failure && !isExpired(failure) ? failure : undefined
  }
}
