/// <reference types="bun" />
import { afterEach, expect, it, jest } from 'bun:test'

import { mountDashboard, restoreGlobals } from './testDashboard'

const real = { setInterval, setTimeout }

afterEach(restoreGlobals)

it.each(['fake', 'real'])('gives the next test file the real timers when the last test leaves the clock %s', async (clock) => {
  const app = await mountDashboard()
  await app.unmount()
  if (clock === 'real') jest.useRealTimers()
  restoreGlobals()
  expect(setInterval).toBe(real.setInterval)
  expect(setTimeout).toBe(real.setTimeout)
  // Bun 1.4 has the same functions on both clocks. On the fake one this never ends.
  const { promise: wentOff, resolve } = Promise.withResolvers<undefined>()
  setTimeout(() => resolve(undefined), 0)
  await wentOff
})

it('counts the timers of a page once, also when another page came before it', async () => {
  const counts: number[] = []
  for (let page = 0; page < 2; page += 1) {
    const app = await mountDashboard()
    counts.push(app.pendingTimers())
    await app.unmount()
  }
  expect(counts[0]).toBeGreaterThan(0)
  expect(counts[1]).toBe(counts[0])
})
