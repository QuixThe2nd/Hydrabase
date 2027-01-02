import type { Socket } from '../../../types/hydrabase'
import type { Account } from '../../crypto/Account'
import type { RtcConnection } from './connection'
import type { Profile } from './login'
import type { RtcOptions } from './options'

import { warn } from '../../../utils/log'
import { utf8Length } from '../../../utils/utf8Length'
import { Introductions, type Room } from './Introductions'
import { MAX_LINKS, Rooms } from './Rooms'
import { RtcSocket } from './RtcSocket'
import { checkHello, type Exchange, GOODBYE, handshake, type Hello, isGoodbye, openIce, reverse, type Route, sealIce, Signal } from './signals'

/** A connected peer, as far as signalling through it or to it goes. */
export interface RtcPeer { readonly address: Address; readonly socket: Pick<Socket, 'close' | 'rtcRole' | 'send'> }

type Address = Account['address']

interface RtcPeers {
  readonly get: (address: Address) => RtcPeer | undefined
  readonly has: (address: Address) => boolean
  readonly values: () => Iterable<RtcPeer>
}

interface Session {
  broker: RtcPeer
  deadline?: NodeJS.Timeout
  exchange?: Exchange
  /** Whether the other side began this session, so that it makes the offer. */
  isAnswering: boolean
  key?: CryptoKey
  route: Route
  socket?: RtcSocket
  readonly steps: Set<Step>
  work: Promise<void>
}
/** What brings a session closer to a connection. Each is something that the other side has to do its part for, except for `description`. */
type Step = 'answer' | 'channel' | 'description' | 'key' | 'offer' | 'route'

export const SIGNAL_PREFIX = 'RTC1 '
/** How long a session may take to get one step further. */
export const STEP_TIMEOUT_MS = 20_000
const send = (peer: RtcPeer, signal: Signal) => peer.socket.send(SIGNAL_PREFIX + JSON.stringify(signal))

/** One owner per node. The broker matches explicit subscriptions and room members, and forwards control frames one hop only. */
export class Negotiation {
  get pendingCount() { return this.pending.size }
  private readonly introductions?: Introductions
  private readonly pending = new Map<Address, Session>()
  private readonly rooms = new Rooms(send)
  private readonly seen = new Map<string, number>()
  private stopped = false
  private readonly traffic = new WeakMap<RtcPeer, { count: number; until: number }>()
  private readonly watched = new Map<RtcPeer, Address[]>()

  constructor(
    private readonly account: Account,
    private readonly profile: Profile,
    private readonly options: Pick<RtcOptions, 'broker' | 'loopbackOnly' | 'peers'> & { room?: Room },
    private readonly peers: RtcPeers,
    private readonly openConnection: () => Promise<RtcConnection> | RtcConnection,
    private readonly add: (socket: RtcSocket) => void,
  ) {
    if (options.room) this.introductions = new Introductions(options.room, send, (broker, address) => this.offer(broker, address))
  }

  connected(peer: RtcPeer) {
    const current = this.pending.get(peer.address)
    if (current) this.cancel(current)
    if (this.stopped || peer.socket.rtcRole !== 'broker') return
    if (this.options.peers?.length) send(peer, { kind: 'watch', peers: this.options.peers })
    this.introductions?.join(peer)
  }

  disconnected(peer: RtcPeer) {
    this.watched.delete(peer)
    this.rooms.leave(peer)
    this.introductions?.leave(peer)
    for (const session of this.pending.values()) if (session.broker === peer) this.cancel(session)
    if (!this.stopped && peer.socket.rtcRole === 'direct') this.introductions?.lost(peer.address, true)
  }

  receive(peer: RtcPeer, message: string) {
    if (this.stopped || peer.address === '0x0' || this.peers.get(peer.address) !== peer || !peer.socket.rtcRole || peer.socket.rtcRole === 'direct') return
    const now = Date.now()
    let budget = this.traffic.get(peer)
    if (!budget || budget.until <= now) {
      budget = { count: 0, until: now + 60000 }
      this.traffic.set(peer, budget)
    }
    const limit = this.rooms.has(peer) || this.introductions ? 96 : 32
    if (++budget.count > limit || message.length > 6144 || utf8Length(message) > 6144) return
    try {
      const signal = Signal.parse(JSON.parse(message.slice(SIGNAL_PREFIX.length)))
      if (peer.socket.rtcRole === 'client') this.forward(peer, signal)
      else this.endpoint(peer, signal)
    } catch { /* Untrusted control frames, including malformed signatures, are never logged. */ }
  }

  shutdown() {
    this.stopped = true
    this.introductions?.clear()
    this.rooms.clear()
    for (const session of this.pending.values()) this.cancel(session)
    this.seen.clear()
    this.watched.clear()
    for (const peer of this.peers.values()) if (peer.socket.rtcRole === 'direct') peer.socket.close()
  }

  /** Gives a session that got further the time for another step. Each step counts once, so nobody can keep a session going by repeating one. */
  private advance(session: Session, step: Step) {
    if (!this.isLive(session) || session.steps.has(step)) return
    session.steps.add(step)
    this.limit(session)
  }

  private async agree(session: Session, reply: Hello) {
    if (session.key || !session.exchange) return
    const key = await session.exchange.finish(reply)
    if (!this.isLive(session)) return
    session.key = key
    this.advance(session, 'key')
    await this.open(session)
  }

  private begin(broker: RtcPeer, route: Route, incoming?: Hello) {
    const now = Date.now()
    for (const [id, expires] of this.seen) if (expires <= now) this.seen.delete(id)
    const abandoned = this.pending.get(route.to)
    if (!abandoned && this.isFull() || this.seen.size >= 64 || this.seen.has(route.id)) return
    if (this.introductions?.has(broker, route.to) && !this.introductions.attempt(broker, route.to)) return
    if (abandoned) this.drop(abandoned)
    this.seen.set(route.id, now + 61000)
    const session: Session = { broker, isAnswering: Boolean(incoming), route, steps: new Set(), work: Promise.resolve() }
    this.limit(session)
    this.pending.set(route.to, session)
    this.queue(session, async () => {
      try {
        const exchange = await handshake(this.account, route, incoming?.key)
        const key = incoming && await exchange.finish(incoming)
        if (!this.isLive(session)) return
        session.exchange = exchange
        if (key) session.key = key
        send(broker, exchange.hello)
      } catch { this.cancel(session) }
    })
  }

  private cancel(session: Session) {
    if (!this.isLive(session)) return
    this.drop(session)
    if (!this.stopped && !this.peers.has(session.route.to)) this.introductions?.lost(session.route.to, false)
  }

  /** Ends a session without counting it as a failure. */
  private drop(session: Session) {
    clearTimeout(session.deadline)
    this.pending.delete(session.route.to)
    session.socket?.close()
  }

  private endpoint(broker: RtcPeer, signal: Signal) {
    this.introductions?.receive(broker, signal)
    if (signal.kind === 'left') {
      const current = this.pending.get(signal.address)
      if (this.introductions && current?.broker === broker) this.cancel(current)
      return
    }
    if (signal.kind !== 'available' && signal.kind !== 'hello' && signal.kind !== 'ice') return
    const other = signal.kind === 'available' ? signal.address : signal.from
    if (!this.options.peers?.includes(other) && !this.introductions?.has(broker, other)) return
    if (this.peers.has(other) || other === this.account.address) return
    if (signal.kind === 'available') {
      this.offer(broker, other)
      return
    }
    const current = this.pending.get(other)
    if (signal.broker !== broker.address || signal.to !== this.account.address) return
    if (signal.kind === 'hello' && !signal.reply) {
      // The other side never begins two sessions at a time, so a new one means that it gave up the one that waits here
      if ((!current || current.isAnswering) && checkHello(signal)) this.begin(broker, reverse(signal), signal)
      return
    }
    if (!current || current.broker !== broker || signal.id !== current.route.id) return
    this.queue(current, () => signal.kind === 'hello' ? this.agree(current, signal) : this.exchangeIce(current, signal))
  }

  private async exchangeIce(session: Session, signal: Signal & { kind: 'ice' }) {
    if (!session.key) return
    const ice = await openIce(session.key, signal, signal.body)
    if (!ice || !this.isLive(session)) return
    if (isGoodbye(ice)) this.cancel(session)
    else if (!session.isAnswering) {
      await session.socket?.accept(ice)
      this.advance(session, 'answer')
    } else if (!session.socket) {
      this.advance(session, 'offer')
      await this.open(session, ice)
    }
  }

  private forward(peer: RtcPeer, signal: Signal) {
    if (!this.options.broker) return
    if (signal.kind === 'join') {
      this.rooms.join(peer, signal.room)
      return
    }
    if (signal.kind === 'watch') {
      if (this.watched.has(peer) || this.watched.size >= 256) return
      this.watched.set(peer, signal.peers)
      for (const address of new Set(signal.peers)) {
        const other = this.peers.get(address)
        if (!other || other === peer || !this.watched.get(other)?.includes(peer.address)) continue
        send(peer, { address, kind: 'available' })
        send(other, { address: peer.address, kind: 'available' })
      }
      return
    }
    if (signal.kind !== 'hello' && signal.kind !== 'ice') return
    if (signal.broker !== this.account.address || signal.from !== peer.address || signal.to === peer.address) return
    const target = this.peers.get(signal.to)
    if (!target) return
    const isWatched = this.watched.get(peer)?.includes(signal.to) && this.watched.get(target)?.includes(signal.from)
    if (isWatched || this.rooms.areLinked(peer, target)) send(target, signal)
  }

  /** Ends a session that got nowhere, and tells the other side, which may not be able to notice by itself. */
  private giveUp(session: Session) {
    if (!this.isLive(session)) return
    this.cancel(session)
    const { broker, key, route } = session
    if (!key) return
    sealIce(key, route, GOODBYE).then(body => {
      if (!this.stopped && this.peers.get(broker.address) === broker) send(broker, { ...route, body, kind: 'ice' })
    }).catch(() => undefined)
  }

  /** In a room others are strangers, so the limit counts the connections that are already open as well. */
  private isFull() {
    if (!this.introductions) return this.pending.size >= 4
    let links = this.pending.size
    for (const { socket } of this.peers.values()) if (socket.rtcRole === 'direct') links++
    return links >= MAX_LINKS
  }

  private isLive(session: Session) { return this.pending.get(session.route.to) === session }

  /** Ends a session unless it gets further in time. */
  private limit(session: Session) {
    clearTimeout(session.deadline)
    session.deadline = setTimeout(() => this.giveUp(session), STEP_TIMEOUT_MS)
  }

  /** Only the lower address offers, so that two sides never offer at the same time. */
  private offer(broker: RtcPeer, to: Address) {
    if (this.account.address >= to || this.pending.has(to) || this.peers.has(to)) return
    this.begin(broker, { broker: broker.address, from: this.account.address, id: crypto.randomUUID(), to })
  }

  private async open(session: Session, offer?: unknown) {
    const { key, route } = session
    if (!key) return
    try {
      const socket = new RtcSocket(await this.openConnection(), route, Boolean(this.options.loopbackOnly))
      if (!this.isLive(session)) {
        socket.close()
        return
      }
      session.socket = socket
      socket.onClose(() => this.giveUp(session))
      socket.start(this.account, this.profile, () => {
        if (!this.isLive(session)) return
        this.pending.delete(route.to)
        clearTimeout(session.deadline)
        this.add(socket)
      }, step => this.advance(session, step))
      const ice = await socket.describe(offer)
      if (!ice) return
      const body = await sealIce(key, route, ice)
      if (!this.isLive(session)) return
      send(session.broker, { ...route, body, kind: 'ice' })
      this.advance(session, 'description')
    } catch {
      this.giveUp(session)
      warn('WARN:', 'RTC negotiation failed')
    }
  }

  /** Handles one signal after the other, because each may need what the previous one set up. Untrusted signals that fail are ignored. */
  private queue(session: Session, step: () => Promise<void>) {
    session.work = session.work.then(async () => { if (this.isLive(session)) await step() }).catch(() => undefined)
  }
}
