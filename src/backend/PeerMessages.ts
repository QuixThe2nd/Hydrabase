import type { MessageEnvelope } from '../types/hydrabase-schemas'
import type { Account } from './crypto/Account'
import type { Peer } from './Peer'
import type { PeerMap } from './PeerMap'
import type { MessageBatch, MessagePacket } from './protocol/HIP2_Messaging'

import { Trace } from '../utils/trace'
import { Signature } from './crypto/Signature'

const BATCH_SIZE = 50
const MAX_CLOCK_LEAD_MS = 600_000 // 10 minutes
const MAX_HOPS = 5
const TTL_MS = 21_600_000 // 6 hours

/** The signature does not cover `ttl`, so it can only shorten the life of a message. */
const isExpired = ({ timestamp, ttl }: MessageEnvelope) => timestamp + Math.min(ttl, TTL_MS) <= Date.now()

const getSignedText = ({ from, payload, timestamp, to }: Omit<MessageEnvelope, 'sig' | 'ttl'>) => `${from}:${to}:${timestamp}:${payload}`

/** Identifies a message by what its sender signed, so not by its ttl or by how its signature is written. */
const getKey = (envelope: MessageEnvelope) => Bun.SHA256.hash(getSignedText(envelope), 'base64')

/** The recipient for the logs. Whoever sent the message chose it, so it can hold anything, including the text of a message. */
const describeRecipient = ({ to }: Pick<MessageEnvelope, 'to'>) => /^0x[0-9a-f]{1,40}$/iu.test(to) ? to : 'an invalid address'

/** Unlike `Signature.verify`, this does not fail the trace, because one bad message does not make the rest of a batch fail. */
const isSignedBySender = (envelope: MessageEnvelope): boolean => {
  // Nothing else can hold a colon before the payload, so without one here the text belongs to these fields only.
  if (envelope.to.includes(':')) return false
  const text = getSignedText(envelope)
  try {
    const signature = Signature.fromString(envelope.sig)
    return signature.message === text && signature.recoverSigner(text) === envelope.from
  } catch { return false } // Malformed
}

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
  private readonly held = new Map<`0x${string}`, Map<string, MessageEnvelope>>()
  /** When each message can be forgotten, by key. Until then a copy with a longer ttl could still be accepted. */
  private readonly known = new Map<string, number>()

  constructor(private readonly account: Account, private readonly peers: PeerMap) {}

  public createAndSend(to: `0x${string}`, payload: string, trace: Trace): void {
    const from = this.account.address
    const timestamp = Date.now()
    const sig = this.account.sign(getSignedText({ from, payload, timestamp, to }), trace, `message for ${describeRecipient({ to })}`).toString()
    const envelope: MessageEnvelope = { from, payload, sig, timestamp, to, ttl: TTL_MS }
    const key = getKey(envelope)
    if (!this.known.has(key)) this.record(key, envelope)
    this.send(envelope, trace)
  }

  /** Gives a newly connected peer the messages it missed, and the ones held for others. `history` is what `getHistoryFor` returned before it connected. */
  public deliverTo(peer: Peer, history: MessageEnvelope[]): void {
    const held = this.held.get(peer.address)
    if (held) this.deliverHeld(peer, held)
    if (peer.address === '0x0') return
    const rest = history.filter(envelope => !held?.has(getKey(envelope)))
    if (rest.length > 0) {
      const trace = Trace.start(`[HIP2] Forwarding ${count(rest.length, 'local history message')} to ${peer.username} ${peer.address}`)
      sendInBatches(peer, rest, trace)
      trace.success()
    }
    this.shareHeld(peer)
  }

  public dropExpired(): void {
    this.dropExpiredHeld()
    this.history = this.history.filter(envelope => !isExpired(envelope))
    for (const [key, forgetAt] of this.known) if (forgetAt <= Date.now()) this.known.delete(key)
  }

  /** Every message for this address. Once it is connected, this includes messages that were sent to it right away. */
  public getHistoryFor(address: `0x${string}`): MessageEnvelope[] {
    return this.history.filter(envelope => envelope.to === address && !isExpired(envelope))
  }

  public handle(packet: MessagePacket, peer: Peer, trace: Trace): void {
    trace.step(this.receive(packet, peer, trace).summary)
  }

  public handleBatch({ invalid, packets }: MessageBatch, peer: Peer, trace: Trace): void {
    const counts = { accepted: 0, duplicate: 0, expired: 0, hop_limit: 0, invalid }
    let relayed = 0
    for (const packet of packets) {
      const { forwarded, status } = this.receive(packet, peer, trace)
      counts[status]++
      relayed += forwarded
    }
    trace.step(`[HIP2] Processed message batch from ${peer.username} (${peer.address}): ${counts.accepted} accepted, ${relayed} relayed, ${counts.duplicate} duplicates, ${counts.expired} expired, ${counts.hop_limit} over hop limit, ${counts.invalid} invalid`)
  }

  public send(envelope: MessageEnvelope, trace: Trace): number {
    if (isExpired(envelope)) {
      trace.step(`[HIP2] Not sending expired message for ${describeRecipient(envelope)}`)
      return 0
    }
    this.peers.get('0x0')?.sendMessagePacket({ envelope, hops: 0 }, trace)
    const sent = this.broadcast(envelope, 0, trace)
    this.holdIfOffline(envelope, trace)
    trace.step(`[HIP2] Broadcast message for ${describeRecipient(envelope)} to ${count(sent, 'peer')} at hop 0`)
    return sent
  }

  private broadcast(envelope: MessageEnvelope, hops: number, trace: Trace, sender?: `0x${string}`): number {
    const receivers = this.peers.connected.filter(({ address }) => address !== sender)
    for (const peer of receivers) peer.sendMessagePacket({ envelope, hops }, trace)
    return receivers.length
  }

  private deliverHeld(peer: Peer, held: Map<string, MessageEnvelope>): void {
    const trace = Trace.start(`[HIP2] Forwarding ${count(held.size, 'held message')} to ${peer.username} ${peer.address}`)
    const valid = [...held.values()].filter(envelope => !isExpired(envelope))
    if (valid.length === 0) trace.step('[HIP2] All held messages had expired before delivery')
    sendInBatches(peer, valid, trace)
    this.held.delete(peer.address)
    trace.success()
  }

  private dropExpiredHeld(): void {
    for (const [recipient, envelopes] of this.held) {
      for (const [key, envelope] of envelopes) if (isExpired(envelope)) envelopes.delete(key)
      if (envelopes.size === 0) this.held.delete(recipient)
    }
  }

  private holdIfOffline(envelope: MessageEnvelope, trace: Trace): void {
    // This node is never in its own peer list, but it already has its messages.
    if (envelope.to === this.account.address || this.peers.has(envelope.to)) return
    const held = this.held.get(envelope.to) ?? new Map<string, MessageEnvelope>()
    const key = getKey(envelope)
    if (held.has(key)) {
      trace.step(`[HIP2] Skipped duplicate held message for offline recipient ${describeRecipient(envelope)}`)
      return
    }
    held.set(key, envelope)
    this.held.set(envelope.to, held)
    // Only log the first message for a recipient, to reduce spam
    if (held.size === 1) trace.step(`[HIP2] Storing messages for offline recipient ${describeRecipient(envelope)}`)
  }

  /** Processes a message without logging its outcome, which is `summary`. */
  private receive({ envelope, hops }: MessagePacket, peer: Peer, trace: Trace): { forwarded: number; status: 'accepted' | 'duplicate' | 'expired' | 'hop_limit' | 'invalid'; summary: string } {
    const recipient = describeRecipient(envelope)
    if (isExpired(envelope)) return { forwarded: 0, status: 'expired', summary: `[HIP2] Dropping expired message for ${recipient} from ${peer.address}` }
    if (envelope.timestamp > Date.now() + MAX_CLOCK_LEAD_MS) return { forwarded: 0, status: 'invalid', summary: `[HIP2] Dropping message for ${recipient} from ${peer.address}: timestamp too far in the future` }
    if (hops > MAX_HOPS) return { forwarded: 0, status: 'hop_limit', summary: `[HIP2] Dropping message for ${recipient} from ${peer.address}: hop limit exceeded (${hops})` }
    const key = getKey(envelope)
    if (this.known.has(key)) return { forwarded: 0, status: 'duplicate', summary: `[HIP2] Duplicate message ignored for recipient ${recipient}` }
    if (!isSignedBySender(envelope)) return { forwarded: 0, status: 'invalid', summary: `[HIP2] Dropping message for ${recipient} from ${peer.address}: invalid signature` }
    this.record(key, envelope)

    this.peers.get('0x0')?.sendMessagePacket({ envelope, hops }, trace)
    this.holdIfOffline(envelope, trace)
    if (hops === MAX_HOPS) return { forwarded: 0, status: 'accepted', summary: `[HIP2] Stored message for ${recipient}; reached max hops (${hops})` }

    const forwarded = this.broadcast(envelope, hops + 1, trace, peer.address)
    return { forwarded, status: 'accepted', summary: `[HIP2] Relayed message for ${recipient} to ${count(forwarded, 'peer')} at hop ${hops + 1}` }
  }

  private record(key: string, envelope: MessageEnvelope): void {
    this.known.set(key, envelope.timestamp + TTL_MS)
    this.history.push(envelope)
  }

  private shareHeld(peer: Peer): void {
    const trace = Trace.start(`[HIP2] Syncing held message memory to ${peer.username} ${peer.address}`)
    this.dropExpiredHeld()
    const envelopes = [...this.held.values()].flatMap(held => [...held.values()])
    sendInBatches(peer, envelopes, trace)
    trace.step(`[HIP2] Synced ${count(envelopes.length, 'held message')} to ${peer.address}`)
    trace.success()
  }
}
