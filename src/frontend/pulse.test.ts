/// <reference types="bun" />
import { describe, expect, it } from 'bun:test'

import { keepRecentPulsePoints } from './pulse'

const HOUR = 3_600_000
const points = (...times: number[]) => times.map(t => ({ dl: 1, t, ul: 1 }))

describe('keepRecentPulsePoints', () => {
  it('keeps a point exactly six hours old and drops anything older', () => {
    expect(keepRecentPulsePoints(points(0, 1, 6 * HOUR), (6 * HOUR) + 1, 30_000)).toEqual(points(1, 6 * HOUR))
  })

  it('caps the number of points at what the interval can fill, plus four', () => {
    const history = points(...Array.from({ length: 50 }, (_, index) => index))
    const kept = keepRecentPulsePoints(history, 49, HOUR)
    expect(kept).toEqual(history.slice(-10))
  })

  it('treats intervals under 500ms as 500ms', () => {
    const history = points(...Array.from({ length: 43_210 }, (_, index) => index))
    expect(keepRecentPulsePoints(history, 43_210, 0)).toHaveLength(43_204)
    expect(keepRecentPulsePoints(history, 43_210, 500)).toHaveLength(43_204)
  })

  it('keeps everything when no point falls inside the window', () => {
    expect(keepRecentPulsePoints(points(0, 1), 100 * HOUR, 30_000)).toEqual(points(0, 1))
  })
})
