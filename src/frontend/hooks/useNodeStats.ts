import { useEffect, useRef, useState } from 'react'

import type { ApiPeer, NodeStats, PartialNodeStats, PeerWithCountry, StatsPulseBundle, StatsPulsePayload } from '../../types/hydrabase'
import type { BwPoint } from '../types'

import { keepRecentPulsePoints, toPulsePoint } from '../pulse'
import { getCountryForHost, mergePartialStats } from '../utils'

const isFullStats = (update: NodeStats | PartialNodeStats): update is NodeStats => update.dhtNodes !== undefined && 'peers' in update && 'self' in update
/** Until the node has sent its own address, `mergePartialStats` fills in `0x0`. */
const getOwnAddress = (stats: NodeStats | null) => stats?.self.address === '0x0' ? undefined : stats?.self.address

const locatePeer = async (peer: ApiPeer): Promise<PeerWithCountry> => {
  const host = peer.connection?.hostname ?? peer.auth?.hostname
  return { ...peer, activity: [], country: host ? await getCountryForHost(host) : 'N/A' }
}

const usePulse = () => {
  const [bwHistory, setBwHistory] = useState<BwPoint[]>([])
  const previousRef = useRef<StatsPulsePayload | undefined>(undefined)

  /** History replaces what is shown; `latest` is added to it. */
  const applyPulse = ({ history, latest }: Partial<StatsPulseBundle>) => {
    const newest = history?.at(-1)
    if (history && newest) {
      const points = history.map((pulse, index) => toPulsePoint(pulse, history[index - 1]))
      previousRef.current = newest
      setBwHistory(keepRecentPulsePoints(points, points.at(-1)?.t ?? 0, newest.intervalMs))
    }
    if (latest) {
      const point = toPulsePoint(latest, previousRef.current)
      previousRef.current = latest
      setBwHistory(current => keepRecentPulsePoints([...current, point], point.t, latest.intervalMs))
    }
  }
  return { applyPulse, bwHistory }
}

const useUptime = () => {
  const [uptime, setUptime] = useState(0)
  const startTimeRef = useRef(0)

  useEffect(() => {
    const id = setInterval(() => {
      const start = startTimeRef.current
      setUptime(start > 0 ? Math.floor((Date.now() - start) / 1000) : 0)
    }, 1000)
    return () => clearInterval(id)
  }, [])
  return { startTimeRef, uptime }
}

export const useNodeStats = (onOwnAddress: (address: `0x${string}`) => void, onPeers: (peers: PeerWithCountry[]) => void) => {
  const [stats, setStats] = useState<NodeStats | null>(null)
  const [peers, setPeers] = useState<PeerWithCountry[]>([])
  const [dhtNodes, setDhtNodes] = useState<{ country: string; host: string }[]>([])
  const [dhtNodeCounts, setDhtNodeCounts] = useState<number[]>([])
  /** Ahead of `stats`: several updates can arrive before React renders. */
  const statsRef = useRef<NodeStats | null>(null)
  const { startTimeRef, uptime } = useUptime()
  const pulse = usePulse()

  const apply = (update: NodeStats | PartialNodeStats) => {
    const next = isFullStats(update) ? update : mergePartialStats(statsRef.current, update)
    statsRef.current = next
    setStats(next)
    if (update.self?.nodeStartTime) startTimeRef.current = update.self.nodeStartTime
    const ownAddress = getOwnAddress(next)
    if (ownAddress) onOwnAddress(ownAddress)

    if (update.dhtNodes) {
      setDhtNodeCounts(current => [...current, next.dhtNodes.length])
      Promise.all(next.dhtNodes.map(async host => ({ country: await getCountryForHost(host), host }))).then(setDhtNodes)
    }
    if (update.peers?.known) {
      Promise.all(next.peers.known.map(locatePeer)).then((located) => {
        setPeers(located)
        onPeers(located)
      })
    }
  }

  return {
    ...pulse,
    addDhtNode: (node: string) => {
      const known = statsRef.current?.dhtNodes ?? []
      if (!known.includes(node)) apply({ dhtNodes: [...known, node] })
    },
    addPeer: (peer: ApiPeer) => {
      const others = (statsRef.current?.peers.known ?? []).filter(({ address }) => address !== peer.address)
      apply({ peers: { known: [peer, ...others] } })
    },
    apply,
    dhtNodeCounts,
    dhtNodes,
    ownAddress: getOwnAddress(stats),
    peers,
    stats,
    uptime,
  }
}
