const READY_TIMEOUT_MS = 10_000
/** Whatever talks to a server makes sure that it has something to say every minute. */
const MAX_SILENCE_MS = 150_000
const MIN_DELAY_MS = 1_000
const MAX_DELAY_MS = 60_000
/** A connection that ends sooner counts as one more failure. */
const STABLE_MS = 30_000

/** What is said on one connection. */
export interface Conversation {
  /** Runs once, whoever ended the connection. */
  readonly end: () => void
  readonly open?: () => void
  readonly receive: (data: unknown) => void
  readonly url: string
}

/** One connection to the server. Does nothing any more once that has ended. */
export interface Line {
  /** Gives up this connection. Another one follows later. */
  readonly fail: () => void
  /** Call this in time, as soon as the server has shown that it is of use. */
  readonly ready: () => void
  readonly send: (text: string) => void
}

/** Keeps a page connected to one server, for as long as it is open. */
export class ServerLink {
  /** Counts up with every connection that begins or ends. */
  private connection = 0
  private conversation: Conversation | undefined
  private failures = 0
  private isClosed = false
  private readyAt: number | undefined
  private socket: undefined | WebSocket
  private timer: ReturnType<typeof setTimeout> | undefined

  /**
   * `begin` gets a function that gives the server the whole time again to become ready, for when it has come a step closer.
   * `onOutage` runs at the first failure only, until a connection has worked for a while.
   */
  constructor(private readonly begin: (line: Line, waitAgain: () => void) => Conversation, private readonly onOutage: () => void) {
    this.connect()
  }

  close() {
    this.isClosed = true
    this.disconnect()
  }

  private connect() {
    const connection = ++this.connection
    const isCurrent = () => this.connection === connection
    const conversation = this.begin({
      fail: () => { if (isCurrent()) this.fail() },
      ready: () => {
        if (!isCurrent()) return
        this.readyAt ??= Date.now()
        this.failAfter(MAX_SILENCE_MS)
      },
      send: text => { if (isCurrent() && this.socket?.readyState === WebSocket.OPEN) this.socket.send(text) },
    }, () => { if (isCurrent()) this.failAfter(READY_TIMEOUT_MS) })
    this.conversation = conversation
    let socket: WebSocket
    try {
      socket = new WebSocket(conversation.url)
    } catch { // For example ws:// on a page that came over HTTPS
      this.fail()
      return
    }
    this.socket = socket
    this.failAfter(READY_TIMEOUT_MS)
    socket.addEventListener('close', () => { if (isCurrent()) this.fail() })
    socket.addEventListener('open', () => { if (isCurrent()) conversation.open?.() })
    socket.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
      if (!isCurrent()) return
      if (this.readyAt !== undefined) this.failAfter(MAX_SILENCE_MS)
      conversation.receive(data)
    })
  }

  private disconnect() {
    clearTimeout(this.timer)
    const { conversation, socket } = this
    this.connection++
    this.conversation = undefined
    this.readyAt = undefined
    this.socket = undefined
    socket?.close()
    conversation?.end()
  }

  private fail() {
    const hasWorked = this.readyAt !== undefined && Date.now() - this.readyAt >= STABLE_MS
    this.disconnect()
    if (hasWorked) this.failures = 0
    else if (++this.failures === 1) this.onOutage()
    // Random, so that not all pages come back at once when a server restarts
    if (!this.isClosed) this.timer = setTimeout(() => this.connect(), Math.min(MIN_DELAY_MS * 2 ** this.failures, MAX_DELAY_MS) * (1 + Math.random()) / 2)
  }

  private failAfter(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.fail(), ms)
  }
}
