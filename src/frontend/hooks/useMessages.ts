import { useCallback, useRef, useState } from 'react'

import type { MessageEnvelope } from '../../types/hydrabase-schemas'
import type { ConversationReadState } from '../types'
import type { Send } from './useNodeSocket'

import { GLOBAL_CHAT_ADDRESS, mergeMessages, mergeReadState } from '../messages'

const isFromOrTo = ({ from, to }: MessageEnvelope, address: `0x${string}` | undefined): boolean => from === address || to === address

export const useMessages = (send: Send) => {
  const [messages, setMessages] = useState<MessageEnvelope[]>([])
  const [readState, setReadState] = useState<ConversationReadState>({})
  const ownAddressRef = useRef<`0x${string}` | undefined>(undefined)
  /** Direct messages that arrived before this node's own address. */
  const unaddressedRef = useRef<MessageEnvelope[]>([])

  const append = (incoming: MessageEnvelope[]) => setMessages(current => mergeMessages(current, incoming))

  // MessagesTab runs an effect whenever this callback changes, so it has to stay the same.
  const markRead = useCallback((conversation: `0x${string}`, timestamp: number) => {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return
    setReadState(current => mergeReadState(current, { [conversation]: timestamp }))
    send({ mark_message_read: { conversation, timestamp } })
  }, [send])

  return {
    append,
    markRead,
    messages,
    readState,
    /** Takes messages to the global chat, to this node, and from it: the node echoes what it sends. */
    receive: (envelope: MessageEnvelope) => {
      if (envelope.to === GLOBAL_CHAT_ADDRESS || isFromOrTo(envelope, ownAddressRef.current)) append([envelope])
      else if (!ownAddressRef.current) unaddressedRef.current.push(envelope)
    },
    receiveReadState: (incoming: ConversationReadState) => setReadState(current => mergeReadState(current, incoming)),
    sendMessage: (to: `0x${string}`, payload: string) => { send({ send_message: { payload, to } }) },
    setOwnAddress: (address: `0x${string}`) => {
      ownAddressRef.current = address
      append(unaddressedRef.current.filter(envelope => isFromOrTo(envelope, address)))
      unaddressedRef.current = unaddressedRef.current.filter(envelope => !isFromOrTo(envelope, address))
    },
  }
}
