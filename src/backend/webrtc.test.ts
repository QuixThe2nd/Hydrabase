import { afterEach, expect, it } from 'bun:test'

import { Account, generatePrivateKey } from './crypto/Account'
import { FIGHT_CLUB, page, startTMDB, stopTMDB } from './testing/fakeTMDB'
import { runNode, startPeer, stopAll } from './testing/runNode'

afterEach(async () => {
  await stopAll()
  await stopTMDB()
})

const key = () => {
  const secret = generatePrivateKey()
  return { address: new Account(secret).address, secret: Buffer.from(secret).toString('hex') }
}

it('two outbound-only nodes exchange a unique film over RTC after their broker exits', async () => {
  const broker = await runNode({ env: { HYDRABASE_RTC_BROKER: 'true' } })
  await broker.finishesStartup()
  const alice = key()
  const bob = key()
  const start = async (own: { secret: string }, other: string, answering: boolean) => {
    const tmdb = startTMDB(() => Response.json(page(answering ? [{ ...FIGHT_CLUB, id: 837462 }] : [])))
    const node = await runNode({
      env: {
        HYDRABASE_RTC_LOOPBACK_ONLY: 'true', HYDRABASE_RTC_PEERS: other, HYDRABASE_RTC_VIA: broker.hostname,
        PRIVATE_KEY: own.secret, TMDB_API_KEY: '0123456789abcdef0123456789abcdef',
      },
      hostname: answering ? 'unreachable-b.invalid' : 'unreachable-a.invalid',
      preferTransport: 'UTP', router: 'refuse:0', tmdb: tmdb.origin,
    })
    await node.finishesStartup()
    return node
  }
  const a = await start(alice, bob.address, false)
  const b = await start(bob, alice.address, true)
  expect(await a.connectsTo(broker.hostname)).toBe('CLIENT')
  expect(await b.connectsTo(broker.hostname)).toBe('CLIENT')
  expect(await broker.connectsTo(`${alice.address}:0`)).toBe('SERVER')
  expect(await broker.connectsTo(`${bob.address}:0`)).toBe('SERVER')
  expect(await a.connectsTo(`${bob.address}:0`)).toBe('RTC')
  expect(await b.connectsTo(`${alice.address}:0`)).toBe('RTC')
  expect(await broker.terminate()).toBe(0)
  await Promise.all([a.loses(broker.hostname), b.loses(broker.hostname)])
  expect(await a.search('movies', 'fight club')).toEqual([expect.objectContaining({ address: bob.address, id: '837462' })])
  for (const node of [a, b, broker]) {
    expect(node.output()).not.toMatch(/ice-pwd|candidate:|unreachable-[ab]\.invalid:\d+\/auth/u)
  }
  expect(await a.terminate()).toBe(0)
  await b.loses(`${alice.address}:0`)
  expect(await b.terminate()).toBe(0)
})

it('does not send introductions or register a non-supporting broker', async () => {
  const old = startPeer()
  const node = await runNode({ env: { HYDRABASE_RTC_PEERS: key().address, HYDRABASE_RTC_VIA: old.hostname } })
  await node.finishesStartup()
  await node.prints('RTC broker handshake failed')
  expect(node.output()).not.toContain('via WS')
})
