import type { RtcPeer } from './Negotiation'
import type { Signal } from './signals'

/** Brokers up to 0.1.11 do not know rooms, and never answer. */
const JOIN_TIMEOUT_MS = 5_000
/** Longer than the other side can take to notice that the previous attempt failed. */
const RETRY_DELAY_MS = 3_000
/** Counts for as long as both stay in the room, so that a stranger cannot make a page connect forever. */
const MAX_ATTEMPTS = 3
/** More than a broker introduces at a time. */
const MAX_INTRODUCED = 32

/** A room whose members connect to each other without knowing each other's accounts. */
export interface Room { readonly name: string; readonly onProblem: (problem: RoomProblem) => void }
export type RoomProblem = 'full' | 'unreachable' | 'unsupported'

type Address = RtcPeer['address']
interface Introduced { attempts: number; retry?: NodeJS.Timeout }
interface Joining { readonly deadline: NodeJS.Timeout; readonly members: Map<Address, Introduced> }

/** Whom each broker has introduced in the room of this page. Nobody else may connect to it. */
export class Introductions {
  private readonly brokers = new Map<RtcPeer, Joining>()

  constructor(
    private readonly room: Room,
    private readonly send: (peer: RtcPeer, signal: Signal) => void,
    private readonly connect: (broker: RtcPeer, address: Address) => void,
  ) {}

  /** Whether one more attempt is allowed. Counts it if so. */
  attempt(broker: RtcPeer, address: Address) {
    const introduced = this.brokers.get(broker)?.members.get(address)
    if (!introduced || introduced.attempts >= MAX_ATTEMPTS) return false
    introduced.attempts++
    return true
  }

  clear() { for (const broker of this.brokers.keys()) this.leave(broker) }

  has(broker: RtcPeer, address: Address) { return this.brokers.get(broker)?.members.has(address) ?? false }

  join(broker: RtcPeer) {
    const deadline = setTimeout(() => this.room.onProblem('unsupported'), JOIN_TIMEOUT_MS)
    this.brokers.set(broker, { deadline, members: new Map() })
    this.send(broker, { kind: 'join', room: this.room.name })
  }

  leave(broker: RtcPeer) {
    const joining = this.brokers.get(broker)
    if (!joining) return
    this.brokers.delete(broker)
    clearTimeout(joining.deadline)
    for (const { retry } of joining.members.values()) clearTimeout(retry)
  }

  /** Call this when a connection to somebody was lost or never came about. */
  lost(address: Address, hadConnected: boolean) {
    const introductions = [...this.brokers].flatMap(([broker, { members }]) => {
      const introduced = members.get(address)
      return introduced ? [{ broker, introduced }] : []
    })
    if (introductions.length === 0) return
    const next = introductions.find(({ introduced }) => introduced.attempts < MAX_ATTEMPTS)
    if (next) {
      clearTimeout(next.introduced.retry)
      next.introduced.retry = setTimeout(() => this.connect(next.broker, address), RETRY_DELAY_MS)
    } else if (!hadConnected) this.room.onProblem('unreachable')
  }

  /** Takes in what the broker says about the room. Everything else is left to the negotiation. */
  receive(broker: RtcPeer, signal: Signal) {
    const joining = this.brokers.get(broker)
    if (!joining) return
    if (signal.kind === 'joined' || signal.kind === 'full') {
      if (signal.room !== this.room.name) return
      clearTimeout(joining.deadline)
      if (signal.kind === 'full') this.room.onProblem('full')
    } else if (signal.kind === 'left') {
      clearTimeout(joining.members.get(signal.address)?.retry)
      joining.members.delete(signal.address)
    } else if (signal.kind === 'available' && !joining.members.has(signal.address) && joining.members.size < MAX_INTRODUCED) {
      joining.members.set(signal.address, { attempts: 0 })
    }
  }
}
