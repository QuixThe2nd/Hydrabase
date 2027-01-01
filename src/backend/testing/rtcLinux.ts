// One driver per network namespace. Only the local dashboard and fake TMDB use loopback.
import assert from 'node:assert/strict'
import { networkInterfaces } from 'node:os'
import { createInterface } from 'node:readline'
import z from 'zod'

import { Account, generatePrivateKey } from '../crypto/Account'
import { getConnections } from './dashboardApi'
import { FIGHT_CLUB, page, startTMDB, stopTMDB } from './fakeTMDB'
import { runNode, stopAll } from './runNode'

const [, , name, ip, broker, rawPort] = process.argv
assert(name && ip && broker && rawPort)
assert(networkInterfaces()['rtc0']?.some(entry => entry.address === ip), 'Run via the isolated Linux harness')
const port = Number(rawPort)
const secret = generatePrivateKey()
const { address } = new Account(secret)
const reply = (text: string) => process.stdout.write(`${text}\n`)
const input = createInterface({ input: process.stdin })
const lines = input[Symbol.asyncIterator]()

const run = async () => {
  reply(address)
  const other = z.string().parse((await lines.next()).value)
  const film = { ...FIGHT_CLUB, id: 837462 }
  const tmdb = startTMDB(() => Response.json(page(name === 'B' ? [film] : [])))
  const node = await runNode({
    env: {
      ...name === 'C' ? { HYDRABASE_RTC_BROKER: 'true' } : { HYDRABASE_RTC_PEERS: other, HYDRABASE_RTC_VIA: broker },
      HYDRABASE_NODE_LISTENADDRESS: '0.0.0.0', PRIVATE_KEY: Buffer.from(secret).toString('hex'), TMDB_API_KEY: '0123456789abcdef0123456789abcdef',
    },
    externalIp: ip, hostname: ip, ip, peerOrigins: process.argv.slice(6), port, preferTransport: 'UTP', router: 'refuse:0', tmdb: tmdb.origin,
  })
  await node.finishesStartup()
  reply('ready')
  for await (const command of lines) {
    if (command === 'stop') {
      assert.equal(await node.terminate(), 0)
      reply('exit 0')
      return
    }
    if (command === 'search') {
      const result = await node.search('movies', 'fight club')
      const answers = z.array(z.object({ address: z.string(), id: z.string() })).parse(result)
      assert.deepEqual(answers, [{ address: other, id: String(film.id) }])
      reply(JSON.stringify(answers))
      continue
    }
    if (command === 'searches') {
      reply(String(tmdb.countSearches()))
      continue
    }
    assert.equal(command, 'peers')
    reply(JSON.stringify(await getConnections(port)))
  }
}

try {
  await run()
} finally {
  input.close()
  process.stdin.unref()
  await stopAll()
  await stopTMDB()
}
