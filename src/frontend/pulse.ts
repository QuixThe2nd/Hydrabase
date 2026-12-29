import type { StatsPulsePayload } from '../types/hydrabase'
import type { BwPoint } from './types'

const PULSE_WINDOW_MS = 6 * 60 * 60 * 1000
const PULSE_MIN_INTERVAL_MS = 500

export const keepRecentPulsePoints = (history: BwPoint[], latestTimestamp: number, intervalMs: number): BwPoint[] => {
  const maxPoints = Math.ceil(PULSE_WINDOW_MS / Math.max(intervalMs, PULSE_MIN_INTERVAL_MS)) + 4
  const bounded = history.slice(-maxPoints)
  const firstRecentIndex = bounded.findIndex(point => point.t >= latestTimestamp - PULSE_WINDOW_MS)
  return firstRecentIndex > 0 ? bounded.slice(firstRecentIndex) : bounded
}

/** Turns running totals into the amount transferred since the sample before. */
export const toPulsePoint = (pulse: StatsPulsePayload, previous: StatsPulsePayload | undefined): BwPoint => ({
  dl: previous ? Math.max(0, pulse.totalDL - previous.totalDL) : 0,
  t: Number(new Date(pulse.timestamp)) || Date.now(),
  ul: previous ? Math.max(0, pulse.totalUL - previous.totalUL) : 0,
})
