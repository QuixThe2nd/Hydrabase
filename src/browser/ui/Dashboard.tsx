import { useState } from 'react'

import type { Tab } from '../../frontend/components/Sidebar'
import type { PeerWithCountry } from '../../types/hydrabase'
import type { HydrabasePeer } from '../status'
import type { HydrabaseSource } from './source'
import type { View } from './view'

import { ActivityFeed } from '../../frontend/components/ActivityFeed'
import { Layout } from '../../frontend/components/Layout'
import { PeerInfo } from '../../frontend/components/PeerDetail'
import { Sidebar } from '../../frontend/components/Sidebar'
import { StatusBar } from '../../frontend/components/StatusBar'
import { getPageTabs, type Page, PageContext } from '../../frontend/page'
import { OverviewTab } from '../../frontend/tabs/Overview'
import { PeerCards } from '../../frontend/tabs/Peers'
import { SearchTab } from '../../frontend/tabs/Search'
import { MUTED } from '../../frontend/theme'
import { LOGOS } from './logos'
import { usePageSearch } from './usePageSearch'

interface Props extends View {
  addStyles: Page['addStyles']
  db: HydrabaseSource
}

const toPeer = ({ address, answerMs = 0, plugins, totalDL, totalUL, uptimeMs, userAgent, username }: HydrabasePeer): PeerWithCountry => ({
  activity: [],
  address,
  // A stranger can name a plugin twice
  connection: { address, lookupTime: answerMs, plugins: [...new Set(plugins)], totalDL, totalUL, type: 'RTC', uptime: uptimeMs, userAgent, username },
})

/** The dashboard of a node, for what runs in a web page. */
export const Dashboard = ({ addStyles, db, history, log, status }: Props) => {
  const [chosenTab, setChosenTab] = useState<Tab>('overview')
  const [chosenPeer, setChosenPeer] = useState<string>()
  const search = usePageSearch(db, status.searchTypes)

  const tab = getPageTabs(status).includes(chosenTab) ? chosenTab : 'overview'
  const peers = status.peers.map(toPeer)
  const peer = peers.find(({ address }) => address === chosenPeer) ?? null
  const uptime = Math.floor(status.uptimeMs / 1_000)

  const setTab = (next: Tab) => {
    setChosenTab(next)
    setChosenPeer(undefined)
  }
  const selectPeer = (selected: null | PeerWithCountry) => {
    setChosenTab('peers')
    setChosenPeer(selected?.address)
  }

  return <PageContext value={{ addStyles, images: LOGOS, status }}>
    <Layout
      footer={<>
        <ActivityFeed eventLog={log} />
        <StatusBar dhtNodes={[]} peers={peers} uptime={uptime} wsState="open" />
      </>}
      sidebar={<Sidebar onSelectPeer={selectPeer} peers={peers} selectedPeerAddress={peer?.address ?? null} setTab={setTab} stats={null} tab={peer ? null : tab} unreadMessages={0} uptime={uptime} />}
    >
      {tab === 'overview' && <OverviewTab bwHistory={history} onViewMorePeers={() => setTab('peers')} peers={peers} sel={null} setSel={selectPeer} stats={null} uptime={uptime} />}
      {tab === 'search' && <SearchTab {...search} />}
      {tab === 'peers' && peer && <PeerInfo onClose={() => setTab('peers')} onSelectPeer={selectPeer} peer={peer} peers={peers} />}
      {tab === 'peers' && !peer && <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {peers.length === 0 && <div style={{ color: MUTED, fontSize: 11, padding: '20px 14px', textAlign: 'center' }}>No peers yet…</div>}
        <PeerCards peers={peers} sel={null} setSel={selectPeer} sorted={peers} />
      </div>}
    </Layout>
  </PageContext>
}
