import type { ReactNode } from 'react'

import type { ConnectionType, NodeStats, PeerWithCountry } from '../../types/hydrabase'
import type { Page } from '../page'
import type { BwPoint } from '../types'

import { CopyableAddress } from '../components/CopyableAddress'
import { Identicon } from '../components/Identicon'
import { NetworkPulseCanvas } from '../components/Pulse'
import { StatCard } from '../components/StatCard'
import { Styles } from '../components/Styles'
import { useClickable } from '../hooks/useClickable'
import { useTraffic } from '../hooks/useTraffic'
import { useHasTab, usePage } from '../page'
import { ACCENT, ACCENT2, BG2, BORD, confColor, DIM, GREEN, MUTED, ORANGE, panel, PURPLE, TEXT, YELLOW } from '../theme'
import { fmtPercent, fmtTimeAgo, fmtUptime, parseEndpoint, shortAddr, toEmoji } from '../utils'
import { transports } from './connectionTypes'

interface Props {
  bwHistory: BwPoint[]
  onViewMorePeers: () => void
  peers: PeerWithCountry[]
  sel: null | PeerWithCountry
  setSel: (p: null | PeerWithCountry) => void
  stats: NodeStats | null
  uptime: number
}

const StatusDotPulse = ({ status }: { status: boolean }) => <div style={{ animation: status ? 'pulse-dot 1.4s ease infinite' : undefined, background: status ? GREEN : '#ff4a5e66', borderRadius: '50%', flexShrink: 0, height: 7, width: 7 }} />

const CONF_BAR_W = 38

const NODE_COLUMNS = '36px 1fr 100px 70px 72px 92px 60px 60px 80px 50px'
/** Without latency, the last ping and confidence. */
const PAGE_COLUMNS = '36px 1fr 100px 70px 72px 60px 80px'

/** For narrow boxes, where the columns do not fit: the values of a peer go below its name, each with its label. Has to override inline styles. */
const peerListStyles = `
  .peer-overview-more { display: none; }
  @container (max-width: 760px) {
    .peer-overview-head { display: none !important; }
    .peer-overview-row { align-items: start !important; gap: 6px 20px !important; grid-template-columns: repeat(auto-fill, minmax(min(100%, 150px), 1fr)) !important; padding: 10px; }
    .peer-overview-row > * { padding: 0 !important; }
    .peer-overview-row > :first-child { grid-area: 1 / 1; }
    .peer-overview-row > :nth-child(2) { grid-area: 1 / 1 / auto / -1; margin-left: 32px; }
    .peer-overview-row > :nth-child(2) * { overflow-wrap: anywhere; white-space: normal !important; }
    .peer-overview-row > :nth-child(2) > :last-child { color: ${MUTED} !important; }
    .peer-overview-row > [data-label] { column-gap: 8px; display: grid !important; grid-template-columns: 1fr auto; }
    .peer-overview-row > [data-label]::before { color: ${MUTED}; content: attr(data-label); font-size: 9px; text-transform: uppercase; }
    .peer-overview-row > [data-label] > * { grid-column: 2; justify-self: end; }
    .peer-overview-row > [data-label=Plugins] { display: flex !important; grid-column: 1 / -1; }
    .peer-overview-more { display: inline; }
    .peer-overview-count { display: none; }
  }
`

const formatBytes = (bytes: number): string => {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${(bytes / (k ** i)).toFixed(1)} ${sizes[i]}`
}

const ConnectionTypeLabel = ({ type }: { type: ConnectionType | undefined }) => {
  const transport = type && transports[type]
  return <span style={{ color: transport?.color ?? MUTED, fontSize: 10, fontWeight: 600 }}>{transport?.label ?? 'Unknown'}</span>
}

const ConfidenceCell = ({ confidence, peerAddress }: { confidence: number; peerAddress: `0x${string}` }) => {
  const confidenceColor = confColor(confidence)
  if (peerAddress === '0x0') return <span style={{ color: MUTED, fontSize: 10 }}>—</span>
  return <>
    <span style={{ color: confidenceColor, fontSize: 10, fontWeight: 600 }}>{fmtPercent(confidence)}</span>
    <div style={{ background: '#111820', borderRadius: 2, height: 3, overflow: 'hidden', width: CONF_BAR_W }}>
      <div style={{ background: confidenceColor, borderRadius: 2, height: '100%', transition: 'width .5s ease', width: `${confidence * 100}%` }} />
    </div>
  </>
}

/** What takes pings to measure, which pages do not send to each other. */
const PingCells = ({ connection }: Pick<PeerWithCountry, 'connection'>) => <>
  <div data-label="Latency" style={{ padding: '8px 6px' }}><span style={{ color: connection?.latency ? (connection.latency < 100 ? GREEN : connection.latency < 250 ? YELLOW : ORANGE) : MUTED, fontSize: 10, fontWeight: 600 }}>{connection?.latency ? `${Math.round(connection.latency)}ms` : '—'}</span></div>
  <div data-label="Last Ponged Ping" style={{ padding: '8px 6px' }}><span style={{ color: '#a5d6ff', fontSize: 10, fontWeight: 600 }}>{fmtTimeAgo(connection?.lastPongedPingSentAt)}</span></div>
</>

const PeerRow = ({ isSelected, onSelect, peer }: { isSelected: boolean; onSelect: () => void; peer: PeerWithCountry }) => {
  const page = usePage()
  const clickable = useClickable(onSelect)
  const confidence = peer.connection?.confidence ?? 0
  const parsedPeerEndpoint = peer.connection?.hostname ? parseEndpoint(peer.connection.hostname) : null
  const peerIp = parsedPeerEndpoint?.hostname ?? 'unknown'
  const peerPort = parsedPeerEndpoint?.port ?? 'N/A'
  const plugins = peer.connection?.plugins ?? []
  const peerUserAgent = peer.connection?.userAgent ?? peer.auth?.userAgent
  const peerUptime = peer.connection?.uptime ?? 0
  const peerUptimeColor = peerUptime / 1_000 > 90 ? GREEN : peerUptime / 1_000 > 60 ? YELLOW : ORANGE
  return <div className={isSelected ? 'peer-overview-row selected' : 'peer-overview-row'} data-addr={peer.address} {...clickable} style={{ alignItems: 'center', background: isSelected ? 'rgba(0,200,255,.06)' : 'transparent', borderBottom: `1px solid ${BORD}`, cursor: 'pointer', display: 'grid', gap: 0, gridTemplateColumns: page ? PAGE_COLUMNS : NODE_COLUMNS, transition: 'background .1s' }}>
    <div style={{ padding: '8px 6px 8px 10px' }}>
      <Identicon address={peer.address} size={22} />
    </div>
    <div style={{ minWidth: 0, padding: '8px 10px' }}>
      <div style={{ alignItems: 'center', display: 'flex', gap: 6, marginBottom: 2 }}>
        <StatusDotPulse status={peer.connection !== undefined} />
        <span style={{ color: TEXT, fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{peer.connection?.username}</span>
        <span style={{ fontSize: 11 }}>{toEmoji(peer.country)}</span>
      </div>
      <div style={{ color: MUTED, fontSize: 9, overflow: 'hidden', paddingLeft: 13, textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {page ? <span>{shortAddr(peer.address)}</span> : <span title={`${peerIp}:${peerPort}`}>{shortAddr(peer.address)} · {peerIp}:{peerPort}</span>}
      </div>
      {peerUserAgent && <div style={{ color: DIM, fontSize: 9, overflow: 'hidden', paddingLeft: 13, textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        <span style={{ color: MUTED, fontWeight: 600, letterSpacing: '.04em', marginRight: 4, textTransform: 'uppercase' }}>Client</span>
        <span title={peerUserAgent}>{peerUserAgent}</span>
      </div>}
    </div>
    <div data-label="Plugins" style={{ display: 'flex', flexWrap: 'wrap', gap: 3, padding: '8px 6px' }}>
      {plugins.map((pl, index) => <span className={index < 2 ? undefined : 'peer-overview-more'} key={pl} style={{ background: 'rgba(0,200,255,.08)', border: '1px solid rgba(0,200,255,.18)', borderRadius: 3, color: ACCENT, fontSize: 8, letterSpacing: '.03em', padding: '1px 5px' }}>{pl}</span>)}
      {plugins.length > 2 && <span className="peer-overview-count" style={{ background: 'rgba(0,200,255,.08)', border: '1px solid rgba(0,200,255,.18)', borderRadius: 3, color: MUTED, fontSize: 8, padding: '1px 5px' }}>+{plugins.length - 2}</span>}
      {plugins.length === 0 && <span style={{ background: 'rgba(0,200,255,.08)', border: '1px solid rgba(0,200,255,.18)', borderRadius: 3, color: MUTED, fontSize: 8, letterSpacing: '.03em', padding: '1px 5px' }}>unknown</span>}
    </div>
    <div data-label="Type" style={{ padding: '8px 6px' }}><ConnectionTypeLabel type={peer.connection?.type} /></div>
    <div data-label="Uptime" style={{ padding: '8px 6px' }}><span style={{ color: peer.connection ? peerUptimeColor : MUTED, fontSize: 10, fontWeight: 600 }}>{peer.connection ? fmtUptime(peerUptime) : '—'}</span></div>
    {!page && <PingCells connection={peer.connection} />}
    <div data-label="Lookup Time" style={{ padding: '8px 6px' }}><span style={{ color: peer.connection !== undefined && peer.connection?.lookupTime ? (peer.connection?.lookupTime < 100 ? GREEN : peer.connection?.lookupTime < 250 ? YELLOW : ORANGE) : MUTED, fontSize: 10, fontWeight: 600 }}>{peer.connection !== undefined && peer.connection?.lookupTime ? `${Math.round(peer.connection?.lookupTime)}ms` : '—'}</span></div>
    <div data-label="UL / DL" style={{ display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 6px' }}>
      <span style={{ color: ACCENT, fontSize: 10, fontWeight: 600 }}>{formatBytes(peer.connection?.totalUL ?? 0)}</span>
      <span style={{ color: ORANGE, fontSize: 10, fontWeight: 600 }}>{formatBytes(peer.connection?.totalDL ?? 0)}</span>
    </div>
    {!page && <div data-label="Conf" style={{ padding: '8px 8px 8px 4px' }}>
      <div style={{ alignItems: 'center', display: 'flex', flexDirection: 'column', gap: 3 }}>
        <ConfidenceCell confidence={confidence} peerAddress={peer.address} />
      </div>
    </div>}
  </div>
}

const PeerList = ({ onViewMorePeers, peers, sel, setSel }: Pick<Props, 'onViewMorePeers' | 'peers' | 'sel' | 'setSel'>) => {
  const page = usePage()
  return <div style={{ background: BG2, border: `1px solid ${BORD}`, borderRadius: 8, containerType: 'inline-size', overflow: 'hidden' }}>
    <Styles css={peerListStyles} />
    <div className="peer-overview-head" style={{ alignItems: 'center', borderBottom: `1px solid ${BORD}`, color: MUTED, display: 'grid', fontSize: 9, fontWeight: 700, gap: 0, gridTemplateColumns: page ? PAGE_COLUMNS : NODE_COLUMNS, letterSpacing: '.08em', padding: '6px 0', textTransform: 'uppercase' }}>
      <div />
      <div style={{ padding: '0 10px' }}>Peer</div>
      <div style={{ padding: '0 6px' }}>Plugins</div>
      <div style={{ padding: '0 6px' }}>Type</div>
      <div style={{ padding: '0 6px' }}>Uptime</div>
      {!page && <>
        <div style={{ padding: '0 6px' }}>Latency</div>
        <div style={{ padding: '0 6px' }}>Last Ponged Ping</div>
      </>}
      <div style={{ padding: '0 6px' }}>Lookup Time</div>
      <div style={{ padding: '0 6px' }}>UL / DL</div>
      {!page && <div style={{ padding: '0 8px 0 4px' }}>Conf</div>}
    </div>
    {peers.length === 0 && <div style={{ color: MUTED, fontSize: 11, padding: '20px 14px', textAlign: 'center' }}>No peers yet…</div>}
    {peers.map(p => <PeerRow isSelected={sel?.address === p.address} key={p.address} onSelect={() => setSel(sel?.address === p.address ? null : p)} peer={p} />)}
    <div style={{ display: 'flex', justifyContent: 'center', padding: '10px 12px' }}>
      <button onClick={onViewMorePeers} style={{ background: 'rgba(0,200,255,.08)', border: '1px solid rgba(0,200,255,.2)', borderRadius: 6, color: ACCENT, cursor: 'pointer', fontFamily: 'inherit', fontSize: 11, fontWeight: 600, letterSpacing: '.04em', padding: '6px 12px', textTransform: 'uppercase' }}>
        View More
      </button>
    </div>
  </div>
}

const LookupCard = ({ peers }: { peers: PeerWithCountry[] }) => {
  const measured = peers.filter(p => p.connection?.lookupTime)
  const avgLookup = measured.length ? measured.reduce((a, p) => a + (p.connection?.lookupTime ?? 0), 0) / measured.length : 0
  return <StatCard color={avgLookup ? (avgLookup < 100 ? GREEN : avgLookup < 250 ? YELLOW : ORANGE) : MUTED} label="Avg Lookup Time" sub={`${measured.length} peers measured`} value={avgLookup ? `${Math.round(avgLookup)}ms` : '—'} />
}

/** Four columns, or fewer if that leaves less than the 150px that a value such as "1023.9 MB" needs. */
const Cards = ({ children }: { children: ReactNode }) => <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, max(150px, (100% - 24px) / 4)), 1fr))' }}>{children}</div>

const NodeCards = ({ peers: knownPeers, stats, uptime }: Pick<Props, 'peers' | 'stats' | 'uptime'>) => {
  const knownNetworkPeers = knownPeers.filter(peer => peer.address !== '0x0')
  const peerConnections = knownNetworkPeers.filter(p => p.connection !== undefined)
  const peerCount = peerConnections.length
  const avgConf = peerCount ? peerConnections.reduce((a, p) => a + (p.connection?.confidence ?? 0), 0) / peerCount : 0
  const avgLat = (() => {
    const measured = peerConnections.filter(p => p.connection?.latency)
    return measured.length ? measured.reduce((a, p) => a + (p.connection?.latency ?? 0), 0) / measured.length : 0
  })()
  const { totalDL, totalUL } = useTraffic(peerConnections)
  const lifetimeDL = peerConnections.reduce((a, p) => a + (p.connection?.lifetimeDL ?? 0), 0)
  const lifetimeUL = peerConnections.reduce((a, p) => a + (p.connection?.lifetimeUL ?? 0), 0)

  return <Cards>
    <StatCard color={ACCENT2} label="DHT Nodes" sub="bootstrap nodes" value={stats?.dhtNodes.length ?? 0} />
    <StatCard color={ACCENT} label="Connected Peers" sub={`of ${knownNetworkPeers.length} known`} value={peerCount} />
    <StatCard color={confColor(avgConf)} label="Avg Confidence" sub="network-wide" value={peerCount ? fmtPercent(avgConf) : 'N/A'} />
    <StatCard color={PURPLE} label="Your Votes" sub={`${stats?.self.votes.tracks} tracks · ${stats?.self.votes.artists} artists · ${stats?.self.votes.albums} albums`} value={(stats?.self.votes.tracks ?? 0) + (stats?.self.votes.artists ?? 0) + (stats?.self.votes.albums ?? 0)} />

    <StatCard color={avgLat ? (avgLat < 100 ? GREEN : avgLat < 250 ? YELLOW : ORANGE) : MUTED} label="Avg Latency" sub={`${peerConnections.filter(p => p.connection?.latency).length} peers measured`} value={avgLat ? `${Math.round(avgLat)}ms` : '—'} />
    <LookupCard peers={peerConnections} />
    <StatCard color="#58a6ff" label="Session Uploaded" sub={`across ${peerCount} connections`} value={formatBytes(totalUL)} />
    <StatCard color="#58a6ff" label="Lifetime Uploaded" sub="across all connections" value={formatBytes(lifetimeUL)} />

    <StatCard color={YELLOW} label="Node Uptime" sub="how long running" value={fmtUptime(uptime * 1_000)} />
    <StatCard color={ORANGE} label="Session Transfer" sub={`${formatBytes(totalDL)} down · ${formatBytes(totalUL)} up`} value={formatBytes(totalDL + totalUL)} />
    <StatCard color={ORANGE} label="Session Downloaded" sub={`across ${peerCount} connections`} value={formatBytes(totalDL)} />
    <StatCard color={ORANGE} label="Lifetime Downloaded" sub="across all connections" value={formatBytes(lifetimeDL)} />
  </Cards>
}

const PageCards = ({ page: { status: { address, isClosed, totalDL, totalUL } }, peers, uptime }: Pick<Props, 'peers' | 'uptime'> & { page: Page }) => <>
  {address && <div style={panel({ padding: '12px 14px' })}>
    <div style={{ color: MUTED, fontSize: 9, letterSpacing: '0.12em', marginBottom: 5, textTransform: 'uppercase' }}>Your Address</div>
    <CopyableAddress address={address} />
  </div>}
  <Cards>
    {address && !isClosed && <>
      <StatCard color={ACCENT} label="Connected Peers" sub="right now" value={peers.length} />
      <LookupCard peers={peers} />
    </>}
    <StatCard color={YELLOW} label="Uptime" sub={isClosed ? 'until it was closed' : 'how long running'} value={fmtUptime(uptime * 1_000)} />
    {address && <>
      <StatCard color="#58a6ff" label="Session Uploaded" sub="to all peers so far" value={formatBytes(totalUL)} />
      <StatCard color={ORANGE} label="Session Downloaded" sub="from all peers so far" value={formatBytes(totalDL)} />
    </>}
  </Cards>
</>

export const OverviewTab = ({ bwHistory, onViewMorePeers, peers: knownPeers, sel, setSel, stats, uptime }: Props) => {
  const page = usePage()
  const hasTab = useHasTab()
  const peerConnections = knownPeers.filter(p => p.connection !== undefined && p.address !== '0x0')

  return <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
    {page ? <PageCards page={page} peers={peerConnections} uptime={uptime} /> : <NodeCards peers={knownPeers} stats={stats} uptime={uptime} />}
    {hasTab('peers') && <>
      <NetworkPulseCanvas bwHistory={bwHistory} />
      <PeerList onViewMorePeers={onViewMorePeers} peers={peerConnections} sel={sel} setSel={setSel} />
    </>}
  </div>
}
