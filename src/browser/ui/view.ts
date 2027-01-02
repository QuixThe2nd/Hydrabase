import type { BwPoint } from '../../frontend/types'
import type { EventEntry, StatsPulsePayload } from '../../types/hydrabase'
import type { HydrabasePeer, HydrabaseStatus } from '../status'

import { addEvent } from '../../frontend/eventLog'
import { keepRecentPulsePoints, toPulsePoint } from '../../frontend/pulse'
import { shortAddr } from '../../frontend/utils'

/** What the UI shows of a Hydrabase object, as of its latest status. */
export interface View {
  /** What was transferred between one status and the next. */
  history: BwPoint[]
  log: EventEntry[]
  status: HydrabaseStatus
}

export const UPDATE_MS = 1_000

const toPulse = ({ totalDL, totalUL }: HydrabaseStatus): StatsPulsePayload => ({ intervalMs: UPDATE_MS, timestamp: new Date().toISOString(), totalDL, totalUL })

const findMissing = (peers: HydrabasePeer[], others: HydrabasePeer[]) => {
  const known = new Set(others.map(({ address }) => address))
  return peers.filter(({ address }) => !known.has(address))
}

/** Starts with what has happened so far on the page, maybe with another Hydrabase object. */
export const startView = (status: HydrabaseStatus, log: EventEntry[] = []): View => ({ history: [], log, status })

export const logLine = (view: View, text: string): View => ({ ...view, log: addEvent(view.log, 'INFO', text) })

/** Call this every `UPDATE_MS`. */
export const updateView = (view: View, status: HydrabaseStatus): View => {
  const point = toPulsePoint(toPulse(status), toPulse(view.status))
  const lines = [
    ...findMissing(status.peers, view.status.peers).map(({ address }) => `Peer connected: ${shortAddr(address)}`),
    ...findMissing(view.status.peers, status.peers).map(({ address }) => `Peer disconnected: ${shortAddr(address)}`),
  ]
  return lines.reduce(logLine, { ...view, history: keepRecentPulsePoints([...view.history, point], point.t, UPDATE_MS), status })
}
