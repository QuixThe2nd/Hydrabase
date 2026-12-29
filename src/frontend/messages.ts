import type { MessageEnvelope } from '../types/hydrabase-schemas'
import type { ConversationReadState } from './types'

export const GLOBAL_CHAT_ADDRESS = '0x0'

/** Adds the messages not seen before, in time order. Returns `current` itself if there are none. */
export const mergeMessages = (current: MessageEnvelope[], incoming: MessageEnvelope[]): MessageEnvelope[] => {
  const seen = new Set(current.map(({ sig }) => sig))
  const fresh = incoming.filter(({ sig }) => !seen.has(sig) && seen.add(sig))
  return fresh.length === 0 ? current : [...current, ...fresh].sort((a, b) => a.timestamp - b.timestamp)
}

/** Moves conversations' last-read times forward, never back. */
export const mergeReadState = (current: ConversationReadState, incoming: ConversationReadState): ConversationReadState => {
  const newer = Object.entries(incoming).filter(([address, timestamp]) => timestamp > (current[address] ?? 0))
  return newer.length === 0 ? current : { ...current, ...Object.fromEntries(newer) }
}

export const countUnreadMessages = (messages: MessageEnvelope[], ownAddress: `0x${string}` | undefined, readState: ConversationReadState): number => {
  if (!ownAddress) return 0
  return messages.filter(({ from, timestamp, to }) => {
    const conversation = to === GLOBAL_CHAT_ADDRESS ? GLOBAL_CHAT_ADDRESS : from
    return from !== ownAddress && timestamp > (readState[conversation] ?? 0)
  }).length
}
