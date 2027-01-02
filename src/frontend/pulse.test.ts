/// <reference types="bun" />
import { describe, expect, it } from 'bun:test'

import { drawSeries } from './components/Pulse'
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

it.each([[[8, 4]], [[8, 4, 2, 6]]])('fills the whole area between the line of %j and the bottom', (data) => {
  let path: string[] = []
  const filled: string[][] = []
  const ctx = {
    arc: () => path.push('arc'),
    beginPath: () => { path = [] },
    closePath: () => path.push('close'),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    fill: () => filled.push(path),
    lineTo: (x: number, y: number) => path.push(`line ${x},${y}`),
    moveTo: (x: number, y: number) => path.push(`move ${x},${y}`),
    quadraticCurveTo: () => path.push('curve'),
    stroke: () => undefined,
  }
  drawSeries(data, '#ffffff', '#ffffff', 8, 300, 100, ctx as unknown as CanvasRenderingContext2D)
  const [area] = filled
  // A second move would start another shape, which closes at the first value instead of at the bottom
  expect(area?.filter(step => step.startsWith('move'))).toEqual(['move 0,100'])
  expect(area?.slice(-2)).toEqual(['line 300,100', 'close'])
})
