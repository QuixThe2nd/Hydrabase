import type { Request } from '../types/hydrabase-schemas'

/** Another page that this one is connected to. Its name, plugins and user agent are only what it says about itself. */
export interface HydrabasePeer {
  /** It has proved that it holds the key of this address. */
  address: `0x${string}`
  /** How long it takes to answer a search on average. Missing until it has answered one. */
  answerMs?: number
  plugins: string[]
  /** Bytes of the messages received from it. */
  totalDL: number
  /** Bytes of the messages sent to it. */
  totalUL: number
  uptimeMs: number
  userAgent: string
  username: string
}

export interface HydrabaseStatus {
  /** What other pages know this one by. Missing if it connects to none. */
  address?: `0x${string}`
  isClosed: boolean
  peers: HydrabasePeer[]
  /** The types of search that the plugins of this page answer. */
  searchTypes: Request['type'][]
  /** Bytes of the messages received from all pages since the start, including those that have left. */
  totalDL: number
  /** Bytes of the messages sent to all pages since the start, including those that have left. */
  totalUL: number
  /** Until now, or until it was closed. */
  uptimeMs: number
}

/** Measures a page from now on. Its connections come and go, but what went through them stays counted. */
export const createMeter = (searchTypes: Request['type'][]) => {
  const startedAt = Date.now()
  let closedAt: number | undefined
  const past = { totalDL: 0, totalUL: 0 }
  return {
    close: () => { closedAt ??= Date.now() },
    get isClosed() { return closedAt !== undefined },
    /** Call this when the connection to `peer` ends. */
    keep: ({ totalDL, totalUL }: HydrabasePeer) => {
      past.totalDL += totalDL
      past.totalUL += totalUL
    },
    read: (peers: HydrabasePeer[]): Omit<HydrabaseStatus, 'address'> => ({
      isClosed: closedAt !== undefined,
      peers,
      searchTypes: [...searchTypes],
      totalDL: peers.reduce((sum, { totalDL }) => sum + totalDL, past.totalDL),
      totalUL: peers.reduce((sum, { totalUL }) => sum + totalUL, past.totalUL),
      uptimeMs: (closedAt ?? Date.now()) - startedAt,
    }),
  }
}
