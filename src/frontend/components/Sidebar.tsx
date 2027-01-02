import type { LucideIcon } from 'lucide-react'

import { BarChart3, GitBranch, ListChecks, MessageSquare, Search, Settings, ShieldCheck, Users } from 'lucide-react'

import type { NodeStats, PeerWithCountry } from '../../types/hydrabase'

import { useTraffic } from '../hooks/useTraffic'
import { useHasTab, usePage } from '../page'
import { ACCENT, BORD, MUTED, TEXT } from '../theme'
import { fmtBytes, fmtClock, shortAddr, toEmoji } from '../utils'
import { Identicon } from './Identicon'
import { PublicImage } from './PublicImage'

export type Tab = 'dht' | 'messages' | 'next-steps' | 'overview' | 'peers' | 'search' | 'settings' | 'votes'

type ActiveTab = null | Tab

const NAV_ITEMS: { icon: LucideIcon; label: string; tab: Tab; }[] = [
  { icon: ListChecks, label: 'Next Steps', tab: 'next-steps' },
  { icon: BarChart3, label: 'Overview', tab: 'overview' },
  { icon: Search, label: 'Search', tab: 'search' },
  { icon: MessageSquare, label: 'Messages', tab: 'messages' },
  { icon: Users, label: 'Peers', tab: 'peers' },
  { icon: GitBranch, label: 'DHT', tab: 'dht' },
  { icon: Settings, label: 'Settings', tab: 'settings' },
  { icon: ShieldCheck, label: 'Votes', tab: 'votes' },
]

const getPeerLabel = (peer: PeerWithCountry): string => peer.connection?.username || peer.auth?.username || shortAddr(peer.address)

const sortSidebarPeers = (peers: PeerWithCountry[]): PeerWithCountry[] => [...peers].sort((left, right) => left.address.localeCompare(right.address))

const SidebarNav = ({ hasTab, setTab, tab, unreadMessages }: { hasTab: (tab: Tab) => boolean; setTab: (tab: Tab) => void; tab: ActiveTab; unreadMessages: number }) => <nav style={{ padding: '8px 6px 6px' }}>
  {NAV_ITEMS.filter(({ tab: t }) => hasTab(t)).map(({ icon: Icon, label, tab: t }) => <button key={t} onClick={() => setTab(t)} style={{ alignItems: 'center', background: tab === t ? 'rgba(88,166,255,.1)' : 'none', border: 'none', borderLeft: `2px solid ${tab === t ? ACCENT : 'transparent'}`, borderRadius: '0 6px 6px 0', color: tab === t ? TEXT : MUTED, cursor: 'pointer', display: 'flex', fontFamily: 'inherit', fontSize: 13, fontWeight: tab === t ? 600 : 400, gap: 9, marginBottom: 2, padding: '7px 12px', transition: 'all .15s', width: '100%' }}>
    <Icon size={20} strokeWidth={tab === t ? 2.2 : 1.8} style={{ flexShrink: 0, opacity: tab === t ? 1 : .8 }} />
    {label}
    {t === 'messages' && unreadMessages > 0 && <span style={{ background: '#ff4a5e', borderRadius: 99, color: '#fff', fontSize: 9, fontWeight: 700, marginLeft: 'auto', padding: '1px 5px' }}>{unreadMessages}</span>}
  </button>)}
</nav>

const SidebarPeerButton = ({ isActive, onSelectPeer, peer }: { isActive: boolean; onSelectPeer: (peer: PeerWithCountry) => void; peer: PeerWithCountry }) => <button key={peer.address} onClick={() => onSelectPeer(peer)} style={{ alignItems: 'flex-start', background: isActive ? 'rgba(88,166,255,.1)' : 'rgba(255,255,255,.02)', border: `1px solid ${isActive ? '#58a6ff55' : 'transparent'}`, borderRadius: 6, color: isActive ? TEXT : MUTED, cursor: 'pointer', display: 'flex', flexDirection: 'column', fontFamily: 'inherit', gap: 3, padding: '8px 10px', textAlign: 'left', transition: 'all .15s', width: '100%' }}>
  <div style={{ alignItems: 'center', display: 'flex', gap: 8, width: '100%' }}>
    <Identicon address={peer.address} size={18} />
    <div style={{ display: 'flex', flex: 1, flexDirection: 'column', gap: 3, minWidth: 0 }}>
      <div style={{ alignItems: 'center', display: 'flex', gap: 6, width: '100%' }}>
        <span style={{ color: peer.connection ? '#3fb950' : '#ff4a5e', fontSize: 8, lineHeight: 1 }}>●</span>
        <span style={{ color: isActive ? TEXT : '#d6e2ee', fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{getPeerLabel(peer)}</span>
        <span style={{ fontSize: 11, marginLeft: 'auto' }}>{toEmoji(peer.country)}</span>
      </div>
      <div style={{ color: MUTED, fontFamily: 'monospace', fontSize: 9, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' }}>{shortAddr(peer.address)}</div>
    </div>
  </div>
</button>

const SidebarPeers = ({ onSelectPeer, peerCount, peers, selectedPeerAddress, setTab, tab }: { onSelectPeer: (peer: PeerWithCountry) => void; peerCount: number; peers: PeerWithCountry[]; selectedPeerAddress: null | string; setTab: (tab: Tab) => void; tab: ActiveTab }) => <div style={{ borderTop: `1px solid ${BORD}`, display: 'flex', flex: 1, flexDirection: 'column', minHeight: 0, padding: '10px 6px 12px' }}>
  <button onClick={() => setTab('peers')} style={{ alignItems: 'center', background: 'none', border: 'none', color: tab === 'peers' ? TEXT : MUTED, cursor: 'pointer', display: 'flex', fontFamily: 'inherit', fontSize: 10, fontWeight: 700, justifyContent: 'space-between', letterSpacing: '.08em', padding: '0 10px 8px', textTransform: 'uppercase', width: '100%' }}>
    <span>Peers</span>
    <span style={{ color: ACCENT, fontFamily: 'monospace', fontSize: 10 }}>{peerCount}</span>
  </button>

  <div style={{ display: 'flex', flex: 1, flexDirection: 'column', gap: 4, minHeight: 0, overflowY: 'auto', padding: '0 4px' }}>
    {peers.length === 0 && <div style={{ color: MUTED, fontSize: 11, padding: '4px 8px' }}>No peers online</div>}
    {peers.map((peer) => <SidebarPeerButton isActive={selectedPeerAddress === peer.address} key={peer.address} onSelectPeer={onSelectPeer} peer={peer} />)}
  </div>
</div>

/** The height of the window, which a node has for itself. */
const nodeStyle: React.CSSProperties = { height: 'calc(100vh - 48px - var(--status-wrap))', position: 'sticky', top: 0 }

export const Sidebar = ({ onSelectPeer, peers, selectedPeerAddress, setTab, stats, tab, unreadMessages, uptime }: { onSelectPeer: (peer: PeerWithCountry) => void; peers: PeerWithCountry[]; selectedPeerAddress: null | string; setTab: (tab: Tab) => void; stats: NodeStats | null; tab: ActiveTab; unreadMessages: number; uptime: number }) => {
  const page = usePage()
  const hasTab = useHasTab()
  const connectedPeers = sortSidebarPeers(peers.filter(peer => peer.connection !== undefined && peer.address !== '0x0'))
  const { totalDL, totalUL } = useTraffic(connectedPeers)
  const connectedPeerCount = connectedPeers.length
  const address = page ? page.status.address : stats?.self.address
  const hasPeers = !page || address !== undefined

  return <div className={page || tab === 'search' ? 'search-sidebar' : undefined} style={{ background: '#010409', borderRight: `1px solid ${BORD}`, display: 'flex', flexDirection: 'column', flexShrink: 0, ...page ? { minHeight: 0 } : nodeStyle, width: 196 }}>
    <div style={{ borderBottom: `1px solid ${BORD}`, padding: '16px 16px 14px' }}>
      <PublicImage name="logo-white" style={{ marginRight: '4px', width: '16px' }} />
      <span style={{ fontSize: 20, fontWeight: 700, letterSpacing: '.06em', marginBottom: 4 }}>HYDRABASE</span>
    </div>
    <div style={{ display: 'flex', flex: 1, flexDirection: 'column', minHeight: 0 }}>
      <SidebarNav hasTab={hasTab} setTab={setTab} tab={tab} unreadMessages={unreadMessages} />
      {hasTab('peers') && <SidebarPeers onSelectPeer={onSelectPeer} peerCount={connectedPeerCount} peers={connectedPeers} selectedPeerAddress={selectedPeerAddress} setTab={setTab} tab={tab} />}
    </div>
    <div style={{ borderTop: `1px solid ${BORD}`, padding: '12px 16px' }}>
      {([
        ...hasPeers ? [['↑ UL', fmtBytes(totalUL), ACCENT], ['↓ DL', fmtBytes(totalDL), '#f0883e']] : [],
        ['uptime', fmtClock(uptime), MUTED],
      ] as [string, string, string][]).map(([l, v, c]) => (
        <div key={l} style={{ alignItems: 'center', display: 'flex', justifyContent: 'space-between', marginBottom: 5 }}>
          <span style={{ color: MUTED, fontSize: 10, letterSpacing: '.08em', textTransform: 'uppercase' }}>{l}</span>
          <span style={{ color: c, fontFamily: 'monospace', fontSize: 10, fontWeight: 600 }}>{v}</span>
        </div>
      ))}
      {hasPeers && <div style={{ borderTop: `1px solid ${BORD}`, color: MUTED, fontFamily: 'monospace', fontSize: 9, marginTop: 8, paddingTop: 8, wordBreak: 'break-all' }}>{shortAddr(address)}</div>}
    </div>
  </div>
}
