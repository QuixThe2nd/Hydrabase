import type { MessageEnvelope } from '../types/hydrabase-schemas'
import type { Account } from './crypto/Account'
import type { Peer } from './Peer'
import type { PeerMap } from './PeerMap'
import type { MessageBatch, MessagePacket } from './protocol/HIP2_Messaging'

import { Trace } from '../utils/trace'

const BATCH_SIZE = 50
const MAX_HOPS = 5
const TTL_MS = 21_600_000 // 6 hours

const isExpired = ({ timestamp, ttl }: MessageEnvelope) => timestamp + ttl <= Date.now()

const count = (amount: number, noun: string) => `${amount} ${noun}${amount === 1 ? '' : 's'}`

const sendInBatches = (peer: Peer, envelopes: MessageEnvelope[], trace: Trace) => {
  for (let index = 0; index < envelopes.length; index += BATCH_SIZE) {
    peer.sendMessageBatch(envelopes.slice(index, index + BATCH_SIZE).map(envelope => ({ envelope, hops: 0 })), trace)
  }
}

/** Sends, receives and relays messages, and keeps the ones for peers that are offline. */
export class PeerMessages {
  /** Every message sent or received that has not expired, oldest first. */
  public history: MessageEnvelope[] = []
  private readonly held = new Map<`0x${string}`, MessageEnvelope[]>()

  constructor(private readonly account: Account, private readonly peers: PeerMap) {}

  public createAndSend(to: `0x${string}`, payload: string, trace: Trace): void {
    const from = this.account.address
    const timestamp = Date.now()
    const sig = this.account.sign(`${from}:${to}:${timestamp}:${payload}`, trace).toString()
    const envelope: MessageEnvelope = { from, payload, sig, timestamp, to, ttl: TTL_MS }
    this.record(envelope)
    this.send(envelope, trace)
  }

  /** Gives a newly connected peer the messages it missed, and the ones held for others. */
  public deliverTo(peer: Peer): void {
    this.deliverHeld(peer)
    if (peer.address === '0x0') return
    this.deliverHistory(peer)
    this.shareHeld(peer)
  }

  public dropExpired(): void {
    this.dropExpiredHeld()
    this.history = this.history.filter(envelope => !isExpired(envelope))
  }

  public handle(packet: MessagePacket, peer: Peer, trace: Trace): void {
    trace.step(this.receive(packet, peer, trace).summary)
  }

  public handleBatch({ packets }: MessageBatch, peer: Peer, trace: Trace): void {
    const counts = { accepted: 0, duplicate: 0, expired: 0, hop_limit: 0 }
    let relayed = 0
    for (const packet of packets) {
      const { forwarded, status } = this.receive(packet, peer, trace)
      counts[status]++
      relayed += forwarded
    }
    trace.step(`[HIP2] Processed message batch from ${peer.username} (${peer.address}): ${counts.accepted} accepted, ${relayed} relayed, ${counts.duplicate} duplicates, ${counts.expired} expired, ${counts.hop_limit} over hop limit`)
  }

  public send(envelope: MessageEnvelope, trace: Trace): number {
    if (isExpired(envelope)) {
      trace.step(`[HIP2] Not sending expired message for ${envelope.to}`)
      return 0
    }
    this.peers.get('0x0')?.sendMessagePacket({ envelope, hops: 0 }, trace)
    const sent = this.broadcast(envelope, 0, trace)
    this.holdIfOffline(envelope, trace)
    trace.step(`[HIP2] Broadcast message for ${envelope.to} to ${count(sent, 'peer')} at hop 0`)
    return sent
  }

  private broadcast(envelope: MessageEnvelope, hops: number, trace: Trace, sender?: `0x${string}`): number {
    const receivers = this.peers.connected.filter(({ address }) => address !== sender)
    for (const peer of receivers) peer.sendMessagePacket({ envelope, hops }, trace)
    return receivers.length
  }

  private deliverHeld(peer: Peer): void {
    const held = this.held.get(peer.address)
    if (!held) return
    const trace = Trace.start(`[HIP2] Forwarding ${count(held.length, 'held message')} to ${peer.username} ${peer.address}`)
    const valid = held.filter(envelope => !isExpired(envelope))
    if (valid.length === 0) trace.step('[HIP2] All held messages had expired before delivery')
    sendInBatches(peer, valid, trace)
    this.held.delete(peer.address)
    trace.success()
  }

  private deliverHistory(peer: Peer): void {
    const envelopes = this.history.filter(envelope => envelope.to === peer.address && !isExpired(envelope))
    if (envelopes.length === 0) return
    const trace = Trace.start(`[HIP2] Forwarding ${count(envelopes.length, 'local history message')} to ${peer.username} ${peer.address}`)
    sendInBatches(peer, envelopes, trace)
    trace.success()
  }

  private dropExpiredHeld(): void {
    for (const [recipient, envelopes] of this.held) {
      const valid = envelopes.filter(envelope => !isExpired(envelope))
      if (valid.length === 0) this.held.delete(recipient)
      else this.held.set(recipient, valid)
    }
  }

  private holdIfOffline(envelope: MessageEnvelope, trace: Trace): void {
    if (this.peers.has(envelope.to)) return
    const held = this.held.get(envelope.to) ?? []
    if (held.some(({ sig }) => sig === envelope.sig)) {
      trace.step(`[HIP2] Skipped duplicate held message for offline recipient ${envelope.to}`)
      return
    }
    held.push(envelope)
    this.held.set(envelope.to, held)
    // Only log the first message for a recipient, to reduce spam
    if (held.length === 1) trace.step(`[HIP2] Storing messages for offline recipient ${envelope.to}`)
  }

  /** Processes a message without logging its outcome, which is `summary`. */
  private receive({ envelope, hops }: MessagePacket, peer: Peer, trace: Trace): { forwarded: number; status: 'accepted' | 'duplicate' | 'expired' | 'hop_limit'; summary: string } {
    if (isExpired(envelope)) return { forwarded: 0, status: 'expired', summary: `[HIP2] Dropping expired message for ${envelope.to} from ${peer.address}` }
    if (hops > MAX_HOPS) return { forwarded: 0, status: 'hop_limit', summary: `[HIP2] Dropping message for ${envelope.to} from ${peer.address}: hop limit exceeded (${hops})` }
    if (!this.record(envelope)) return { forwarded: 0, status: 'duplicate', summary: `[HIP2] Duplicate message ignored for recipient ${envelope.to}` }

    this.peers.get('0x0')?.sendMessagePacket({ envelope, hops }, trace)
    this.holdIfOffline(envelope, trace)
    if (hops === MAX_HOPS) return { forwarded: 0, status: 'accepted', summary: `[HIP2] Stored message for ${envelope.to}; reached max hops (${hops})` }

    const forwarded = this.broadcast(envelope, hops + 1, trace, peer.address)
    return { forwarded, status: 'accepted', summary: `[HIP2] Relayed message for ${envelope.to} to ${count(forwarded, 'peer')} at hop ${hops + 1}` }
  }

  /** Adds a message to the history and returns whether it was new. */
  private record(envelope: MessageEnvelope): boolean {
    const hash = Bun.hash(JSON.stringify(envelope))
    if (this.history.some(known => Bun.hash(JSON.stringify(known)) === hash)) return false
    this.history.push(envelope)
    return true
  }

  private shareHeld(peer: Peer): void {
    const trace = Trace.start(`[HIP2] Syncing held message memory to ${peer.username} ${peer.address}`)
    this.dropExpiredHeld()
    const envelopes = [...this.held.values()].flat()
    sendInBatches(peer, envelopes, trace)
    trace.step(`[HIP2] Synced ${count(envelopes.length, 'held message')} to ${peer.address}`)
    trace.success()
  }
}
