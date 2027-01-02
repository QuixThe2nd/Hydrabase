// Needs the internet: bun scripts/check-public.ts [ws:// or wss:// URLs, each after --tracker or --relay]
// Says through which public servers two pages find each other. Each is tried on its own, in a room with a random name.
// The servers are real, but the connection between both pages is not, because one computer can rarely reach itself through its router.
import { parseArgs } from 'node:util'

import { createFakeRtc } from '../src/backend/testing/fakeRtc'
import { createPage } from '../src/browser/page'

const TIMEOUT_MS = 45_000
/** Only what this tries by default. The library has no list, because such servers come and go. */
const TRACKERS = ['wss://tracker.openwebtorrent.com', 'wss://tracker.webtorrent.dev']
const RELAYS = ['wss://nos.lol', 'wss://relay.damus.io', 'wss://relay.primal.net', 'wss://nostr.mom', 'wss://relay.snort.social', 'wss://offchain.pub']

const { values } = parseArgs({ args: process.argv.slice(2), options: { relay: { multiple: true, type: 'string' }, tracker: { multiple: true, type: 'string' } } })
const isDefault = !values.relay && !values.tracker

const check = async (kind: 'relays' | 'trackers', url: string) => {
  const rtc = createFakeRtc()
  const room = crypto.randomUUID()
  const warnings = new Set<string>()
  const start = Date.now()
  const pages = [1, 2].map(() => createPage({ [kind]: [url], onWarning: warning => { warnings.add(warning) }, plugins: [], room }, () => rtc.open()))
  const areConnected = () => pages.every(({ peerCount }) => peerCount === 1)
  while (!areConnected() && Date.now() - start < TIMEOUT_MS) await Bun.sleep(50)
  const hasPassed = areConnected()
  const result = hasPassed ? `met after ${((Date.now() - start) / 1000).toFixed(1)} s` : ['did not meet', ...warnings].join(': ')
  await Promise.all(pages.map(page => page.close()))
  process.stdout.write(`${hasPassed ? 'ok  ' : 'FAIL'} ${kind} ${url}: ${result}\n`)
  return hasPassed
}

const results = await Promise.all([
  ...(isDefault ? TRACKERS : values.tracker ?? []).map(url => check('trackers', url)),
  ...(isDefault ? RELAYS : values.relay ?? []).map(url => check('relays', url)),
])
process.stdout.write(`${results.filter(Boolean).length} of ${results.length} servers work\n`)
process.exit(results.every(Boolean) ? 0 : 1)
