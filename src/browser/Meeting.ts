import * as z from 'zod'

import type { BrokerEvents } from './BrokerLink'
import type { SealedRoom } from './sealedRoom'
import type { Conversation, Line } from './ServerLink'

import { Address } from '../backend/networking/rtc/login'
import { type RtcPeer, SIGNAL_PREFIX, STEP_TIMEOUT_MS } from '../backend/networking/rtc/Negotiation'
import { MAX_LINKS, WANTED_LINKS } from '../backend/networking/rtc/Rooms'
import { Signal } from '../backend/networking/rtc/signals'
import { createLimit } from './limit'

type Address = RtcPeer['address']

/** Seals do not say when they were made, so a server could bring up old ones again. */
const MAX_SKEW_MS = 30_000
/** How long to wait after each time this page looked for others. */
const SEARCH_DELAYS_MS = [5_000, 15_000, 30_000]
const SEARCH_INTERVAL_MS = 60_000
/** How many pages that know enough others still answer a new one. In a large room a few answers will do. */
const ANSWER_CHANCE = 0.25
/** For how long a page that was answered can stay silent before others get its place. */
const ANSWER_TIMEOUT_MS = 15_000
/** Longer than a negotiation can go on without a signal: a description, a route, a channel and a proof. */
const MEMBER_TIMEOUT_MS = 4 * STEP_TIMEOUT_MS + 10_000
const MIN_COOLDOWN_MS = 60_000
const MAX_COOLDOWN_MS = 3_600_000
const MAX_HISTORY = 256

const MAX_MESSAGE_LENGTH = 16_384
const MAX_MESSAGES_PER_MINUTE = 600
const MAX_LENGTH_PER_MINUTE = 4 * 1024 * 1024
const MAX_GREETINGS_PER_MINUTE = 60

/** Without `to` a page looks for others, and without `signal` it only says that it listens. The negotiation checks the rest of `signal`. */
const Envelope = z.strictObject({
  at: z.int(),
  from: Address,
  signal: z.looseObject({ from: Address, kind: z.enum(['hello', 'ice']), to: Address }).optional(),
  to: Address.optional(),
})

/** Which pages this one met, how often, and until when it does not meet them again. Outlasts a connection to the server. */
export type History = Map<Address, { readonly count: number; readonly until: number }>

export interface MeetingOptions {
  readonly events: BrokerEvents
  readonly history: History
  readonly method: PublicMethod
  readonly own: Address
  /** The ones that this page is connected to. */
  readonly pages: Pick<ReadonlySet<Address>, 'has' | 'size'>
  readonly room: SealedRoom
  readonly url: string
}

/** How to reach other pages through one kind of public server. Texts are sealed already. */
export interface PublicChannel {
  /** Brings `text` to some of the pages in the room. Without it, only shows the server that this page is still there. */
  readonly announce: (text?: string) => void
  /** The server forgets this page unless it says something this often. */
  readonly intervalMs: number
  /** Gets ready to exchange messages with one page. */
  readonly meet: (address: Address) => void
  readonly open: () => void
  readonly part: (address: Address) => void
  readonly receive: (message: unknown) => void
  readonly send: (address: Address, text: string) => void
}

export interface PublicContext {
  /** Names something in this room at this server. */
  readonly hash: (...parts: string[]) => string
  readonly line: Line
  readonly own: Address
  /** `reply` reaches whoever sent `text`, also before both have met. */
  readonly receive: (text: string, reply?: (text: string) => void) => void
}

export interface PublicMethod {
  readonly name: string
  readonly open: (context: PublicContext) => PublicChannel
}

interface Member {
  expiry: ReturnType<typeof setTimeout>
  /** Whether it has shown that it listens. Only then does the negotiation get to know it. */
  isListening: boolean
}

/** Lets pages of one room find each other through a public server that knows nothing about them. To the negotiation it looks like a broker. */
export class Meeting implements Conversation {
  readonly url: string
  private readonly channel: PublicChannel
  private isLoggedIn = false
  private readonly mayGreet = createLimit(MAX_GREETINGS_PER_MINUTE)
  private readonly mayRead = createLimit(MAX_LENGTH_PER_MINUTE)
  private readonly mayReceive = createLimit(MAX_MESSAGES_PER_MINUTE)
  private readonly members = new Map<Address, Member>()
  private searches = 0
  private readonly server: RtcPeer
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly line: Line, private readonly options: MeetingOptions) {
    const { method, own, room, url } = options
    this.url = url
    // Signals name it, so all pages must come to the same one
    const address = Address.parse(`0x${room.hash('server', method.name, url).slice(0, 40)}`)
    this.server = { address, socket: { close: line.fail, rtcRole: 'broker', send: text => this.send(text) } }
    this.channel = method.open({
      hash: (...parts) => room.hash(address, ...parts),
      line: { ...line, ready: () => this.logIn() },
      own,
      receive: (text, reply) => { this.hear(text, reply) },
    })
  }

  end() {
    clearTimeout(this.timer)
    for (const { expiry } of this.members.values()) clearTimeout(expiry)
    this.members.clear()
    if (!this.isLoggedIn) return
    this.isLoggedIn = false
    this.options.events.onLogout(this.server)
  }

  open() { this.channel.open() }

  receive(data: unknown) {
    if (typeof data !== 'string' || !this.mayRead(data.length)) {
      this.line.fail()
      return
    }
    if (!this.mayReceive() || data.length > MAX_MESSAGE_LENGTH) return
    let message: unknown
    try {
      message = JSON.parse(data)
    } catch { return }
    this.channel.receive(message)
  }

  private add(address: Address) {
    const member = { expiry: this.forgetAfter(address, ANSWER_TIMEOUT_MS), isListening: false }
    this.members.set(address, member)
    this.channel.meet(address)
    return member
  }

  /** Somebody looks for others. */
  private answer(from: Address, reply?: (text: string) => void) {
    const { pages } = this.options
    if (pages.has(from)) return
    if (!this.members.has(from)) {
      const isNeeded = pages.size < WANTED_LINKS || Math.random() < ANSWER_CHANCE
      if (!isNeeded || !this.canMeet(from, MAX_LINKS)) return
      this.add(from)
    }
    this.greet(from, reply)
  }

  private canMeet(address: Address, maxLinks: number) {
    const { history, pages } = this.options
    if (pages.has(address) || Date.now() < (history.get(address)?.until ?? 0)) return false
    let links = pages.size
    for (const member of this.members.keys()) if (!pages.has(member)) links++
    return links < maxLinks
  }

  private forget(address: Address) {
    const isListening = this.members.get(address)?.isListening
    this.members.delete(address)
    this.channel.part(address)
    if (this.options.pages.has(address)) this.options.history.delete(address)
    if (isListening) this.signal({ address, kind: 'left' })
  }

  private forgetAfter(address: Address, ms: number) { return setTimeout(() => this.forget(address), ms) }

  private greet(address: Address, reply?: (text: string) => void) {
    if (this.mayGreet()) this.tell(address, undefined, reply)
  }

  private async hear(text: string, reply?: (text: string) => void) {
    let message: z.infer<typeof Envelope>
    try {
      message = Envelope.parse(await this.options.room.open(this.server.address, text))
    } catch { return } // Anybody can send anything to a public server
    const { at, from, signal, to } = message
    if (!this.isLoggedIn || from === this.options.own || Math.abs(Date.now() - at) > MAX_SKEW_MS) return
    if (to === undefined) this.answer(from, reply)
    else if (to === this.options.own && (!signal || signal.from === from && signal.to === to)) this.listen(from, signal)
  }

  /** Somebody speaks to this page. Takes only a few that it did not answer itself, so that not every page is soon full. */
  private listen(from: Address, signal?: Record<string, unknown>) {
    let member = this.members.get(from)
    if (!member) {
      if (!this.canMeet(from, WANTED_LINKS)) return
      member = this.add(from)
      this.greet(from)
    }
    clearTimeout(member.expiry)
    member.expiry = this.forgetAfter(from, MEMBER_TIMEOUT_MS)
    if (!member.isListening) {
      member.isListening = true
      this.remember(from)
      this.signal({ address: from, kind: 'available' })
    }
    if (signal) this.signal(signal)
  }

  private logIn() {
    if (this.isLoggedIn) return
    if (!this.options.events.onLogin(this.server)) {
      this.line.fail()
      return
    }
    this.isLoggedIn = true
    this.line.ready()
    this.search()
  }

  /** The negotiation tries a few times whenever somebody becomes available, so a page that comes and goes must wait ever longer. */
  private remember(address: Address) {
    const { history } = this.options
    const count = (history.get(address)?.count ?? 0) + 1
    history.delete(address)
    const [oldest] = history.keys()
    if (oldest && history.size >= MAX_HISTORY) history.delete(oldest)
    history.set(address, { count, until: Date.now() + Math.min(MIN_COOLDOWN_MS * 2 ** (count - 1), MAX_COOLDOWN_MS) })
  }

  private seal(message: { signal?: Signal | undefined; to?: Address }) {
    return this.options.room.seal(this.server.address, { at: Date.now(), from: this.options.own, ...message })
  }

  private search() {
    const delay = Math.min(SEARCH_DELAYS_MS[this.searches++] ?? SEARCH_INTERVAL_MS, this.channel.intervalMs)
    // Random, so that pages that were opened together do not stay in step
    this.timer = setTimeout(() => this.search(), delay * (0.75 + Math.random() / 2))
    if (this.options.pages.size >= WANTED_LINKS) this.channel.announce()
    else this.seal({}).then(text => { if (this.isLoggedIn) this.channel.announce(text) })
  }

  /** Takes what the negotiation has to say to a broker. */
  private send(text: string) {
    const signal = Signal.parse(JSON.parse(text.slice(SIGNAL_PREFIX.length)))
    if (signal.kind === 'join') this.signal({ kind: 'joined', room: signal.room })
    else if (signal.kind === 'hello' || signal.kind === 'ice') this.tell(signal.to, signal)
  }

  private signal(signal: Record<string, unknown>) { this.options.events.onSignal(this.server, SIGNAL_PREFIX + JSON.stringify(signal)) }

  private async tell(to: Address, signal?: Signal, reply = (text: string) => this.channel.send(to, text)) {
    const text = await this.seal({ signal, to })
    if (this.members.has(to)) reply(text)
  }
}
