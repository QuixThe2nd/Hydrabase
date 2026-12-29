/* global window */

import { type Dispatch, type SetStateAction, useMemo, useRef, useState } from 'react'

import type { ApiPeer, EventEntry, NodeStats, PeerConnectionError, PeerStats, PeerWithCountry, RuntimeConfigSnapshot, StatsPulseBundle, StatsVotesPayload } from '../../types/hydrabase'
import type { MessageEnvelope, SearchHistoryEntry } from '../../types/hydrabase-schemas'
import type { ConversationReadState, SearchType } from '../types'

import { error, warn } from '../../utils/log'
import { countUnreadMessages } from '../messages'
import { useConnectionAttempts } from './useConnectionAttempts'
import { useMessages } from './useMessages'
import { type AddLog, useNodeConnection, useRestart, useSend } from './useNodeSocket'
import { useNodeStats } from './useNodeStats'
import { useRuntimeConfig } from './useRuntimeConfig'
import { useSearch } from './useSearch'

/** Returning `false`, and only that, passes the message on to the next handler. */
type HandlePayload<Kind extends keyof Payloads> = (payload: Payloads[Kind], data: Incoming) => unknown
/** Returns whether it handled the message. */
type Handler = (data: Incoming) => boolean
type Incoming = Partial<Payloads> & { nonce?: unknown }
type OnPeerStats = (data: { nonce: number; peer_stats: PeerStats }) => void
interface Options {
  apiKey: string
  onPeers: (peers: PeerWithCountry[]) => void
  searchType: SearchType
  setSearchType: Dispatch<SetStateAction<SearchType>>
  socket: string
}

interface Payloads {
  config_error: unknown
  connection_error: PeerConnectionError
  log_event: { lv: string; m: string; stack?: string }
  message: { envelope?: MessageEnvelope }
  message_history: MessageEnvelope[]
  message_read_state: ConversationReadState
  peer_cache_purged: unknown
  peer_stats: PeerStats
  ping: unknown
  refresh_ui: unknown
  response: unknown[]
  runtime_config: RuntimeConfigSnapshot
  runtime_config_updated: RuntimeConfigSnapshot
  search_history: SearchHistoryEntry[]
  stats: NodeStats
  stats_dht_node_connected: string
  stats_dht_nodes: string[]
  stats_peer_connected: ApiPeer
  stats_peers: ApiPeer[]
  stats_pulse: StatsPulseBundle
  stats_self: NodeStats['self']
  stats_votes: StatsVotesPayload
}

const isSet = <Kind extends keyof Payloads>(kind: Kind, handle: HandlePayload<Kind>): Handler => data => data[kind] !== undefined && handle(data[kind] as Payloads[Kind], data) !== false
const isTruthy = <Kind extends keyof Payloads>(kind: Kind, handle: HandlePayload<Kind>): Handler => data => Boolean(data[kind]) && handle(data[kind] as Payloads[Kind], data) !== false

/** Everything the dashboard knows about the node, and the handling of every message it sends. */
// eslint-disable-next-line max-lines-per-function
export const useNode = ({ apiKey, onPeers, searchType, setSearchType, socket }: Options) => {
  const { send, wsRef } = useSend()
  const [eventLog, setEventLog] = useState<EventEntry[]>([])
  const onPeerStatsRef = useRef<OnPeerStats>(() => warn('DEVWARN:', '[WEBUI] onPeerStatsRef not initialised'))
  const addLog: AddLog = (lv, m, stack) => {
    const entry: EventEntry = { lv, m, t: new Date().toISOString().slice(11, 19), ...(stack === undefined ? {} : { stack }) }
    setEventLog(current => [...current.slice(-199), entry])
  }
  const attempts = useConnectionAttempts(send, addLog)
  const config = useRuntimeConfig(send)
  const messages = useMessages(send)
  const search = useSearch(send, searchType, setSearchType)
  const nodeStats = useNodeStats(messages.setOwnAddress, onPeers)

  // Order matters: a message can carry several of these, and the first handler to accept it wins.
  const receive = (data: Incoming): boolean => [
    isSet('response', (results, { nonce }) => search.receiveResults(nonce, results)),
    isSet('runtime_config', config.receive),
    isSet('config_error', (reason, { nonce }) => config.settle(nonce, { error: String(reason) })),
    isSet('runtime_config_updated', (snapshot, { nonce }) => config.settle(nonce, { snapshot }, 'runtime_config_updated')),
    isSet('peer_cache_purged', (_, { nonce }) => config.settle(nonce, {}, 'peer_cache_purged')),
    isSet('ping', (_, { nonce }) => nonce !== undefined && wsRef.current?.send(JSON.stringify({ nonce, pong: { time: Date.now() } }))),
    isSet('search_history', search.receiveHistory),
    isSet('message_history', messages.append),
    isSet('message_read_state', messages.receiveReadState),
    isTruthy('message', ({ envelope }) => { if (envelope) messages.receive(envelope) }),
    isTruthy('stats', nodeStats.apply),
    isTruthy('stats_self', self => nodeStats.apply({ self })),
    isTruthy('stats_peers', known => nodeStats.apply({ peers: { known } })),
    isTruthy('stats_votes', ({ peers, self }) => nodeStats.apply({ peers, self })),
    isTruthy('stats_dht_nodes', dhtNodes => nodeStats.apply({ dhtNodes })),
    isTruthy('stats_pulse', nodeStats.applyPulse),
    isTruthy('stats_peer_connected', (peer) => {
      nodeStats.addPeer(peer)
      addLog('INFO', `Peer connected: ${peer.auth?.username ?? peer.connection?.username ?? peer.address}`)
    }),
    isTruthy('stats_dht_node_connected', (node) => {
      nodeStats.addDhtNode(node)
      addLog('INFO', `DHT node connected: ${node}`)
    }),
    isSet('refresh_ui', () => {
      addLog('INFO', 'Received refresh_ui from backend. Reloading UI...')
      window.location.reload()
    }),
    isTruthy('connection_error', (reason, { nonce }) => attempts.receiveError(reason, nonce)),
    isTruthy('log_event', ({ lv, m, stack }) => addLog(lv, m, stack)),
    isSet('config_error', reason => addLog('ERROR', `Config update failed: ${String(reason)}`)),
    isTruthy('peer_stats', (peer_stats, { nonce }) => { onPeerStatsRef.current({ nonce: nonce as number, peer_stats }) }),
  ].some(handle => handle(data))

  const wsState = useNodeConnection({
    addLog,
    apiKey,
    onMessage: (raw) => {
      try {
        const data = JSON.parse(raw) as Incoming
        if (!receive(data)) addLog('DEBUG', `WS msg: ${raw.slice(0, 80)}`)
      } catch (err) {
        error('ERROR:', '[WEBUI] onMessage', { err })
        addLog('WARN', `Unparseable message: ${raw.slice(0, 60)}`)
      }
    },
    onOpen: () => {
      config.startLoading()
      send({ search_history: 'get' })
      send({ message_history: 'get' })
      send({ message_read_state: 'get' })
    },
    socket,
    wsRef,
  })
  const restart = useRestart(send, wsState)
  const ownAddress = nodeStats.stats?.self.address
  const unreadMessages = useMemo(() => countUnreadMessages(messages.messages, ownAddress, messages.readState), [messages.messages, messages.readState, ownAddress])

  return {
    attempts,
    config,
    eventLog,
    messages,
    nodeStats,
    onPeerStats: (callback: OnPeerStats) => { onPeerStatsRef.current = callback },
    ownAddress,
    restart,
    search,
    unreadMessages,
    wsRef,
    wsState,
  }
}
