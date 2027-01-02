/// <reference types="bun" />
import { afterAll, afterEach, expect, it } from 'bun:test'

import { mountDashboard, restoreGlobals, type TestDashboard } from './testDashboard'

const ALICE = '0xa11ce'
let app: TestDashboard

const openPeer = async (writeText?: (text: string) => Promise<void>) => {
  if (writeText) Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  app = await mountDashboard(`/peers/${ALICE}`)
  await app.open()
  await app.receive({ stats_peers: [{ address: ALICE }] })
  expect(app.isShown('PeerDetail')).toBe(true)
}

afterEach(async () => {
  await app.unmount()
  Reflect.deleteProperty(navigator, 'clipboard')
})
afterAll(restoreGlobals)

it('copies the address of a peer and says so for a moment', async () => {
  const copied: string[] = []
  await openPeer(text => { copied.push(text); return Promise.resolve() })
  await app.click('⎘')
  expect(copied).toEqual([ALICE])
  expect(app.text()).toContain('✓ copied')
  await app.advance(1_500)
  expect(app.text()).not.toContain('✓ copied')
})

it('does not say so if the browser refuses', async () => {
  await openPeer(() => Promise.reject(new DOMException('Not allowed', 'NotAllowedError')))
  await app.click('⎘')
  expect(app.text()).not.toContain('✓ copied')
})

it('leaves no timer behind when the peer is closed', async () => {
  await openPeer(() => Promise.resolve())
  const before = app.pendingTimers()
  await app.click('⎘')
  expect(app.pendingTimers()).toBe(before + 1)
  await app.click('Back')
  expect(app.pendingTimers()).toBe(before)
})

it('only shows the address where browsers have no clipboard, as over plain HTTP', async () => {
  await openPeer()
  expect(app.text()).toContain(ALICE)
  expect(app.text()).not.toContain('⎘')
})
