import type { PeerWithCountry } from '../../types/hydrabase'

import { usePage } from '../page'

/** Bytes exchanged with other peers. A node sums up those that are connected, a page also knows of those that have left. */
export const useTraffic = (connected: PeerWithCountry[]): { totalDL: number; totalUL: number } => {
  const page = usePage()
  if (page) return page.status
  return {
    totalDL: connected.reduce((sum, { connection }) => sum + (connection?.totalDL ?? 0), 0),
    totalUL: connected.reduce((sum, { connection }) => sum + (connection?.totalUL ?? 0), 0),
  }
}
