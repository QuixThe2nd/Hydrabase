import { useState } from 'react'

import type { FilterState } from '../types/hydrabase'

import { ActivityFeed } from './components/ActivityFeed'
import { ApiKeyGate } from './components/ApiKeyGate'
import { PeerDetail } from './components/PeerDetail'
import { Sidebar } from './components/Sidebar'
import { StatusBar } from './components/StatusBar'
import { useNavigation } from './hooks/useNavigation'
import { useNode } from './hooks/useNode'
import { DHT_SAMPLES } from './hooks/useNodeStats'
import { filterPeers } from './peers'
import { DhtTab } from './tabs/dht'
import { MessagesTab } from './tabs/Messages'
import { NextStepsTab } from './tabs/NextSteps'
import { OverviewTab } from './tabs/Overview'
import { PeersTab } from './tabs/Peers'
import { SearchTab } from './tabs/Search'
import { SettingsTab } from './tabs/Settings'
import { VotesTab } from './tabs/votes'
import { BG, GLOBAL_STYLES, TEXT } from './theme'

const DHT_TIME_LABELS = Array.from({ length: DHT_SAMPLES }, (_, index) => `${index + 1}s`)

const Dashboard = ({ apiKey, socket }: { apiKey: string; socket: string }) => {
  const { closePeer, messageAddress, openRequestedPeer, peer, searchType, selectMessageAddress, selectPeer, setSearchType, setTab, tab } = useNavigation()
  const { attempts, config, eventLog, messages, nodeStats, onPeerStats, ownAddress, restart, search, unreadMessages, wsRef, wsState } = useNode({ apiKey, onPeers: openRequestedPeer, searchType, setSearchType, socket })
  const [filter, setFilter] = useState<FilterState>('all')
  const { bwHistory, dhtNodeCounts, dhtNodes, peers, stats, uptime } = nodeStats

  return <div style={{ background: BG, color: TEXT, display: 'flex', fontFamily: "'JetBrains Mono','Courier New',monospace", fontSize: 13, minHeight: '100vh' }}>
    <style>{GLOBAL_STYLES}</style>
    <Sidebar onSelectPeer={selectPeer} peers={peers} selectedPeerAddress={peer?.address ?? null} setTab={setTab} stats={stats} tab={tab === 'peers' && peer ? null : tab} unreadMessages={unreadMessages} uptime={uptime} />
    <div style={{ animation: 'fadein .3s ease', flex: 1, minWidth: 0, padding: '14px 16px calc(70px + var(--status-wrap))' }}>
      {tab === 'overview' && <OverviewTab bwHistory={bwHistory} onViewMorePeers={() => setTab('peers')} peers={peers} sel={peer} setSel={selectPeer} stats={stats} uptime={uptime} />}
      {tab === 'next-steps' && <NextStepsTab onOpenMessages={() => setTab('messages')} onOpenPeers={() => setTab('peers')} onOpenSearch={() => setTab('search')} onOpenSettings={() => setTab('settings')} peers={peers} runtimeConfig={config.config} stats={stats} />}
      {tab === 'peers' && peer && <PeerDetail callback={onPeerStats} messages={messages.messages} onClose={closePeer} onSelectPeer={selectPeer} ownAddress={ownAddress} peer={peer} peers={peers} sendMessage={messages.sendMessage} wsRef={wsRef} />}
      {tab === 'peers' && !peer && <PeersTab connectionAttempts={attempts.attempts} filter={filter} onRequestConnect={attempts.requestConnect} peers={peers} sel={peer} setFilter={setFilter} setSel={selectPeer} sorted={filterPeers(peers, filter)} />}
      {tab === 'dht' && <DhtTab dhtNodeCounts={dhtNodeCounts} dhtNodes={dhtNodes} socket={socket} stats={stats} tLabels={DHT_TIME_LABELS} wsState={wsState} />}
      {tab === 'votes' && <VotesTab peers={peers} stats={stats} />}
      {tab === 'search' && <SearchTab {...search.tabProps} />}
      {tab === 'settings' && <SettingsTab config={config.config} error={config.error} isLoading={config.isLoading} isRestarting={restart.isRestarting} onPurgePeerCache={config.purgePeerCache} onRefresh={config.refresh} onRestart={restart.restart} onSave={config.save} />}
      {tab === 'messages' && <MessagesTab messages={messages.messages} onMarkRead={messages.markRead} onSelectAddress={selectMessageAddress} ownAddress={ownAddress} peers={peers} readState={messages.readState} selectedAddress={messageAddress} sendMessage={messages.sendMessage} />}
    </div>
    <div style={{ bottom: 0, left: 0, position: 'fixed', right: 0, zIndex: 47 }}>
      <ActivityFeed eventLog={eventLog} />
      <StatusBar dhtNodes={dhtNodes} peers={peers} uptime={uptime} wsState={wsState} />
    </div>
  </div>
}

export default function App() {
  const [socket, setSocket] = useState<null | string>(() => localStorage.getItem('socket'))
  const [key, setKey] = useState<null | string>(() => localStorage.getItem('api_key'))

  if (!socket || !key) return <ApiKeyGate onSubmit={(s, k) => {
    setSocket(s)
    setKey(k)
  }} />

  return <Dashboard apiKey={key} socket={socket} />
}
