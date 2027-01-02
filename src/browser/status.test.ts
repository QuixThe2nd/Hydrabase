import { afterEach, expect, it, spyOn } from 'bun:test'

import { createFakeRtc } from '../backend/testing/fakeRtc'
import { createFilmPlugin, MUSIC_PLUGIN } from '../backend/testing/films'
import { startRelay } from '../backend/testing/publicServers'
import { cleanUp, cleanUpLater, open, until } from './testPages'

afterEach(cleanUp)

it('describes itself and the pages it is connected to, and keeps count of what it sent after they left', async () => {
  const relay = startRelay()
  cleanUpLater(relay.stop)
  const rtc = createFakeRtc()
  const join = (id: string) => open({ plugins: [createFilmPlugin([id]).plugin], relays: [relay.url], room: 'films' }, rtc).page
  const a = join('1')
  const b = join('2')
  await until(() => a.peerCount === 1 && b.peerCount === 1)
  expect(a.status()).toMatchObject({ isClosed: false, peers: [{ plugins: ['TMDB'], totalDL: 0, totalUL: 0, userAgent: 'Hydrabase/browser', username: 'Website' }], searchTypes: ['movies', 'shows'], totalDL: 0, totalUL: 0 })
  expect(a.status().peers[0]).not.toHaveProperty('answerMs') // Nothing has been measured yet

  await a.search('movies', 'fight')
  const [ownA, ownB] = [a.status(), b.status()]
  expect(ownA.address).toMatch(/^0x[0-9a-f]{40}$/u)
  expect([ownA.peers[0]?.address, ownB.peers[0]?.address]).toEqual([ownB.address, ownA.address])
  expect(ownA.totalUL).toBeGreaterThan(0)
  expect(ownA.totalDL).toBeGreaterThan(ownA.totalUL) // The answer is longer than the question
  expect([ownA.totalDL, ownA.totalUL]).toEqual([ownB.totalUL, ownB.totalDL])
  expect(ownA.peers[0]).toMatchObject({ totalDL: ownA.totalDL, totalUL: ownA.totalUL })
  expect(ownA.peers[0]?.answerMs).toBeGreaterThanOrEqual(0)

  await b.close()
  await until(() => a.peerCount === 0)
  expect(a.status()).toMatchObject({ address: ownA.address, peers: [], totalDL: ownA.totalDL, totalUL: ownA.totalUL })
})

it('stops its clock when it is closed', async () => {
  let now = 1_000_000
  const clock = spyOn(Date, 'now').mockImplementation(() => now)
  cleanUpLater(() => clock.mockRestore())
  const { page } = open({ plugins: [MUSIC_PLUGIN] })
  now += 5_000
  expect(page.status()).toEqual({ isClosed: false, peers: [], searchTypes: ['artists'], totalDL: 0, totalUL: 0, uptimeMs: 5_000 })
  await page.close()
  now += 5_000
  await page.close()
  expect(page.status()).toMatchObject({ isClosed: true, uptimeMs: 5_000 })
})
