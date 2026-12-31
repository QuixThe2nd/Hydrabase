/** Everything that the other side of a connection has sent, in order. */
export class Inbox {
  private readonly checks = new Set<() => void>()
  private readonly frames: string[] = []

  public readonly receive = (frame: string) => {
    this.frames.push(frame)
    for (const check of this.checks) check()
  }

  /** Everything received by the time that this frame is. */
  public until(isLast: (frame: string) => boolean): Promise<string[]> {
    const { promise, resolve } = Promise.withResolvers<string[]>()
    const check = () => {
      if (!this.frames.some(isLast)) return
      this.checks.delete(check)
      resolve([...this.frames])
    }
    this.checks.add(check)
    check()
    return promise
  }
}
