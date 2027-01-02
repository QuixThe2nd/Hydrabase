import type { Account } from '../../crypto/Account'
import type { Peer } from '../../Peer'
import type { PeerMap } from '../../PeerMap'
import type { Profile } from './login'
import type { RtcOptions } from './options'

import { warn } from '../../../utils/log'
import { RtcSocket } from './RtcSocket'
import { checkHello, type Exchange, handshake, type Hello, openIce, reverse, type Route, sealIce, Signal } from './signals'

type Address = Account['address']

interface Pending {
  broker: Peer
  deadline: NodeJS.Timeout
  exchange: Exchange
  key?: Buffer
  opening?: boolean
  route: Route
  socket?: RtcSocket
}
const PREFIX = 'RTC1 '
const send = (peer: Peer, signal: Signal) => peer.socket.send(PREFIX + JSON.stringify(signal))

/** One owner per node. The broker matches explicit subscriptions and forwards control frames one hop only. */
export class Negotiation {
  get pendingCount() { return this.pending.size }
  private readonly pending = new Map<Address, Pending>()
  private readonly seen = new Map<string, number>()
  private stopped = false
  private readonly traffic = new WeakMap<Peer, { count: number; until: number }>()
  private readonly watched = new Map<Peer, Address[]>()

  constructor(private readonly account: Account, private readonly profile: Profile, private readonly options: RtcOptions, private readonly peers: PeerMap, private readonly add: (socket: RtcSocket) => void) {}

  connected(peer: Peer) {
    const current = this.pending.get(peer.address)
    if (current) this.cancel(current)
    if (!this.stopped && peer.socket.rtcRole === 'broker' && this.options.peers?.length) send(peer, { kind: 'watch', peers: this.options.peers })
  }

  disconnected(peer: Peer) {
    this.watched.delete(peer)
    for (const session of this.pending.values()) if (session.broker === peer) this.cancel(session)
  }

  receive(peer: Peer, message: string) {
    if (this.stopped || peer.address === '0x0' || this.peers.get(peer.address) !== peer || !peer.socket.rtcRole || peer.socket.rtcRole === 'direct') return
    const now = Date.now()
    let budget = this.traffic.get(peer)
    if (!budget || budget.until <= now) {
      budget = { count: 0, until: now + 60000 }
      this.traffic.set(peer, budget)
    }
    if (++budget.count > 32 || message.length > 6144 || Buffer.byteLength(message) > 6144) return
    try {
      const signal = Signal.parse(JSON.parse(message.slice(PREFIX.length)))
      if (peer.socket.rtcRole === 'client') this.forward(peer, signal)
      else this.endpoint(peer, signal)
    } catch { /* Untrusted control frames, including malformed signatures, are never logged. */ }
  }

  shutdown() {
    this.stopped = true
    for (const session of this.pending.values()) this.cancel(session)
    this.seen.clear()
    this.watched.clear()
    for (const peer of this.peers.values()) if (peer.socket.rtcRole === 'direct') peer.socket.close()
  }

  private begin(broker: Peer, route: Route, incoming?: Hello) {
    const now = Date.now()
    for (const [id, expires] of this.seen) if (expires <= now) this.seen.delete(id)
    if (this.pending.size >= 4 || this.seen.size >= 64 || this.seen.has(route.id)) return
    this.seen.set(route.id, now + 61000)
    const exchange = handshake(this.account, route, incoming?.key)
    const session: Pending = {
      broker, exchange, route,
      ...(incoming ? { key: exchange.finish(incoming) } : {}),
      deadline: setTimeout(() => this.cancel(session), 20000),
    }
    this.pending.set(route.to, session)
    send(broker, exchange.hello)
  }

  private cancel(session: Pending) {
    if (this.pending.get(session.route.to) !== session) return
    clearTimeout(session.deadline)
    this.pending.delete(session.route.to)
    session.socket?.close()
  }

  private endpoint(broker: Peer, signal: Signal) {
    if (signal.kind === 'watch') return
    const other = signal.kind === 'available' ? signal.address : signal.from
    if (!this.options.peers?.includes(other) || this.peers.has(other) || other === this.account.address) return
    const current = this.pending.get(other)
    if (signal.kind === 'available') {
      if (!current && this.account.address < other) this.begin(broker, { broker: broker.address, from: this.account.address, id: crypto.randomUUID(), to: other })
      return
    }
    if (signal.broker !== broker.address || signal.to !== this.account.address) return
    if (signal.kind === 'hello' && !signal.reply) {
      if (!current && checkHello(signal)) this.begin(broker, reverse(signal), signal)
      return
    }
    if (!current || current.broker !== broker || signal.id !== current.route.id) return
    if (signal.kind === 'hello') {
      if (current.key) return
      current.key = current.exchange.finish(signal)
      this.open(current)
    } else if (current.key) {
      const ice = openIce(current.key, signal, signal.body)
      if (!ice) return
      if (current.exchange.hello.reply) {
        if (!current.opening) this.open(current, ice)
      } else current.socket?.setRemote(ice, 'answer')
    }
  }

  private forward(peer: Peer, signal: Signal) {
    if (!this.options.broker || signal.kind === 'available') return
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
    if (signal.broker !== this.account.address || signal.from !== peer.address || signal.to === peer.address) return
    const target = this.peers.get(signal.to)
    if (target && this.watched.get(peer)?.includes(signal.to) && this.watched.get(target)?.includes(signal.from)) send(target, signal)
  }

  private async open(session: Pending, offer?: unknown) {
    const { key, route } = session
    if (!key) return
    session.opening = true
    const live = () => this.pending.get(route.to) === session
    try {
      const socket = await RtcSocket.create(this.options, route)
      const current = this.pending.get(route.to)
      if (current !== session) {
        socket.close()
        return
      }
      current.socket = socket
      socket.onClose(() => this.cancel(session))
      socket.start(this.account, this.profile, ice => {
        if (live()) send(session.broker, { ...route, body: sealIce(key, route, ice), kind: 'ice' })
      }, () => {
        if (!live()) return
        this.pending.delete(route.to)
        clearTimeout(session.deadline)
        this.add(socket)
      }, offer)
    } catch {
      this.cancel(session)
      warn('WARN:', 'RTC negotiation failed')
    }
  }
}
