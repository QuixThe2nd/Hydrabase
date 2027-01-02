import type { FilterState, PeerWithCountry } from '../types/hydrabase'

const hasPopulatedPeerStats = ({ auth, connection }: PeerWithCountry): boolean => {
  if (auth?.username || auth?.hostname || auth?.bio) return true
  if (!connection) return false
  const { confidence, latency, lookupTime, plugins, totalDL, totalUL, uptime } = connection
  return [confidence, latency, lookupTime, plugins.length, totalDL, totalUL, uptime].some(value => value !== undefined && value > 0)
}

export const filterPeers = (peers: PeerWithCountry[], filter: FilterState): PeerWithCountry[] => peers
  .filter(({ connection }) => filter === 'all' || (connection !== undefined) === (filter === 'connected'))
  .sort((a, b) => Number(hasPopulatedPeerStats(b)) - Number(hasPopulatedPeerStats(a)) || Number(b.connection !== undefined) - Number(a.connection !== undefined))
