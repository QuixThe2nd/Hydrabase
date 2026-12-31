const MAX_BYTES = 4 * 1024 * 1024
const MAX_MESSAGES = 4_096

/**
 * Keeps what a peer sends before anything handles its messages, in order. That may never happen, for example because
 * the node refuses the peer, so this only keeps so much. It calls `onTooMuch` once if there is more, and drops all of it.
 */
export class EarlyMessages {
  /** Whether nothing is kept any more. */
  public get isDropped(): boolean {
    return this.held === undefined
  }
  private bytes = 0
  private held: string[] | undefined = []

  constructor(private readonly onTooMuch: () => void) {}

  public readonly drop = (): void => {
    this.held = undefined
  }

  public readonly hold = (data: Buffer | string): void => {
    if (!this.held) return
    this.bytes += Buffer.byteLength(data)
    if (this.bytes > MAX_BYTES || this.held.length === MAX_MESSAGES) {
      this.drop()
      this.onTooMuch()
      return
    }
    this.held.push(data.toString())
  }

  /** Returns everything that is kept, and keeps nothing from now on. */
  public take(): string[] {
    const held = this.held ?? []
    this.drop()
    return held
  }
}
