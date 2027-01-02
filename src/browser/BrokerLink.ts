import * as z from 'zod'

import type { Account } from '../backend/crypto/Account'
import type { RtcPeer } from '../backend/networking/rtc/Negotiation'

import { clientLogin, type Profile } from '../backend/networking/rtc/login'

const LOGIN_TIMEOUT_MS = 10_000
/** Brokers ping every minute. */
const MAX_SILENCE_MS = 150_000
const MIN_DELAY_MS = 1_000
const MAX_DELAY_MS = 60_000
/** A connection that ends sooner counts as one more failure. */
const STABLE_MS = 30_000

interface BrokerEvents {
  /** Returns whether the page wants to stay. */
  readonly onLogin: (broker: RtcPeer) => boolean
  readonly onLogout: (broker: RtcPeer) => void
  /** Runs at the first failure only, until a connection has worked for a while. */
  readonly onOutage: () => void
  readonly onSignal: (broker: RtcPeer, message: string) => void
}

const Question = z.object({ nonce: z.int(), ping: z.unknown(), request: z.unknown() })

/** Brokers ask everybody who is logged in, and wait for an answer. Only directly connected pages get results. */
const answer = (message: string): object | undefined => {
  try {
    const { nonce, ping, request } = Question.parse(JSON.parse(message))
    if (ping) return { nonce, pong: { peers: [], time: Date.now() } }
    return request ? { nonce, response: [] } : undefined
  } catch { return undefined }
}

const respond = (login: ReturnType<typeof clientLogin>, message: unknown) => {
  try {
    return typeof message === 'string' && login.respond(message)
  } catch { return false }
}

/** Keeps a page logged in to one broker, for as long as it is open. */
export class BrokerLink {
  private failures = 0
  private isClosed = false
  private loggedInAt = 0
  private peer: RtcPeer | undefined
  private socket: undefined | WebSocket
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly url: string, private readonly account: Account, private readonly profile: Profile, private readonly events: BrokerEvents) {
    this.connect()
  }

  close() {
    this.isClosed = true
    this.disconnect()
  }

  private accept(socket: WebSocket, address: Account['address']) {
    const peer: RtcPeer = {
      address,
      socket: {
        close: () => socket.close(),
        rtcRole: 'broker',
        send: text => { if (socket.readyState === WebSocket.OPEN) socket.send(text) },
      },
    }
    if (!this.events.onLogin(peer)) {
      this.fail()
      return
    }
    this.peer = peer
    this.loggedInAt = Date.now()
    this.failAfter(MAX_SILENCE_MS)
  }

  private connect() {
    const login = clientLogin(this.account, undefined, this.profile)
    let socket: WebSocket
    try {
      socket = new WebSocket(`${this.url}/rtc/1/${this.account.address}/${login.nonce}`)
    } catch { // For example ws:// on a page that came over HTTPS
      this.fail()
      return
    }
    this.socket = socket
    this.failAfter(LOGIN_TIMEOUT_MS)
    socket.addEventListener('close', () => { if (this.socket === socket) this.fail() })
    socket.addEventListener('message', ({ data }: MessageEvent<unknown>) => { if (this.socket === socket) this.receive(socket, login, data) })
  }

  private disconnect() {
    clearTimeout(this.timer)
    const { peer, socket } = this
    this.peer = undefined
    this.socket = undefined
    socket?.close()
    if (peer) this.events.onLogout(peer)
  }

  private fail() {
    const hasWorked = this.peer && Date.now() - this.loggedInAt >= STABLE_MS
    this.disconnect()
    if (hasWorked) this.failures = 0
    else if (++this.failures === 1) this.events.onOutage()
    // Random, so that not all pages come back at once when a broker restarts
    if (!this.isClosed) this.timer = setTimeout(() => this.connect(), Math.min(MIN_DELAY_MS * 2 ** this.failures, MAX_DELAY_MS) * (1 + Math.random()) / 2)
  }

  private failAfter(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.fail(), ms)
  }

  private receive(socket: WebSocket, login: ReturnType<typeof clientLogin>, message: unknown) {
    if (!this.peer) {
      const response = respond(login, message)
      if (typeof response === 'string') {
        socket.send(response)
        this.failAfter(LOGIN_TIMEOUT_MS)
      }
      else if (response && login.broker) this.accept(socket, login.broker)
      else this.fail()
      return
    }
    this.failAfter(MAX_SILENCE_MS)
    if (typeof message !== 'string') return
    if (message.startsWith('RTC1 ')) {
      this.events.onSignal(this.peer, message)
      return
    }
    const reply = answer(message)
    if (reply) this.peer.socket.send(JSON.stringify(reply))
  }
}
