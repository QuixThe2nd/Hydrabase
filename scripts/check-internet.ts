// Needs the internet, and somebody who runs the other side on another network at the same time. See USAGE below.
// Proves that two real browsers meet through real public servers, and that each gets a film that only the other one has.
// Prints no addresses and no connection details, because anybody can read the logs of GitHub Actions.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import * as z from 'zod'

import { RoomName } from '../src/backend/networking/rtc/signals'
import { buildBrowserLibrary } from '../src/browser/build'
import { getVersion, startBrowser } from './checkBrowser/chromium'
import { atEnd, cleanUp } from './checkBrowser/cleanUp'
import { watchConnections } from './checkBrowser/connections'
import { openPage } from './checkBrowser/page'
import { PUBLIC_SERVERS } from './publicServers'

const USAGE = `bun scripts/check-internet.ts --room NAME --side a|b --method trackers|relays
  [--server URL]...    instead of some public ones, the same on both sides
  [--stun URL]...      instead of some public ones
  [--timeout SECONDS]  how long to wait for the film of the other side, 300 by default
  [--chromium PATH]`
/** Two, because only then does it show whether the router gives each of them another port. */
const STUN = ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478']
const FILMS = { a: { id: 1, title: 'The Film of Side A' }, b: { id: 2, title: 'The Film of Side B' } }
/** Pages answer each other 30 times a minute. */
const SEARCH_INTERVAL_MS = 3_000
/** How long to stay for the other side once this one has its film. */
const STAY_MS = 60_000
/** For the build and the start of Chromium. */
const START_MS = 60_000

const IPV4 = /(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.]*\d)/gu
const IPV6 = /(?:[\da-f]{1,4}:){7}[\da-f]{1,4}|(?:[\da-f]{1,4}(?::[\da-f]{1,4})*)?::(?:[\da-f]{1,4}(?::[\da-f]{1,4})*)?/giu
const report = (text: string) => process.stdout.write(`${text.replace(IPV4, '[address]').replace(IPV6, '[address]')}\n`)

const Options = z.object({
  chromium: z.string().optional(),
  method: z.enum(['relays', 'trackers']),
  room: RoomName,
  server: z.array(z.string()).optional(),
  side: z.enum(['a', 'b']),
  stun: z.array(z.string()).default(STUN),
  timeout: z.coerce.number().int().min(1).max(3600).default(300),
})
const readOptions = () => {
  const single = { type: 'string' } as const
  const several = { multiple: true, type: 'string' } as const
  try {
    const { values } = parseArgs({ args: process.argv.slice(2), options: { chromium: single, method: single, room: single, server: several, side: single, stun: several, timeout: single } })
    return Options.parse(values)
  } catch (e) {
    report(e instanceof z.ZodError ? z.prettifyError(e) : String(e))
    report(USAGE)
    return process.exit(2)
  }
}
const { chromium, method, room, server: servers = PUBLIC_SERVERS[method], side, stun, timeout } = readOptions()
const other = side === 'a' ? 'b' : 'a'
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`

const start = async () => {
  const library = await mkdtemp(join(tmpdir(), 'hydrabase-library-'))
  atEnd(() => rm(library, { force: true, recursive: true }))
  await buildBrowserLibrary(library)
  const browser = await startBrowser(chromium)
  report(`Side ${side} in ${await getVersion(browser)}, with nothing but these ${method}: ${servers.join(', ')}`)
  const page = await openPage(browser, { films: [FILMS[side]], library, servers })
  const readConnections = await watchConnections(page)
  await page.join(room, { iceServers: [{ urls: stun }], [method]: servers })
  return { ...page, joinedAt: Date.now(), readConnections }
}
type Page = Awaited<ReturnType<typeof start>>

const findFilm = async ({ joinedAt, peerCount, search }: Page) => {
  for (let count = 1; Date.now() - joinedAt < timeout * 1000; count++) {
    while (await peerCount() === 0) {
      if (Date.now() - joinedAt >= timeout * 1000) return undefined
      await Bun.sleep(100)
    }
    const films = await search(`Side ${side} looks for a film, search ${count}`)
    const film = films.find(({ id, isReceived }) => isReceived && id === String(FILMS[other].id))
    if (film) return film
    await Bun.sleep(SEARCH_INTERVAL_MS)
  }
  return undefined
}

/** Each side says that it has its film by what it searches for, because the other one is asked for that too. Returns whether the other side did. */
const waitForOther = async ({ peerCount, queries, search }: Page) => {
  const hasFilm = () => queries.some(query => query.startsWith(`Side ${other} has its film`))
  const deadline = Date.now() + STAY_MS
  for (let count = 1; Date.now() < deadline; count++) {
    const isLast = hasFilm()
    if (await peerCount() > 0) await search(`Side ${side} has its film, search ${count}`)
    if (isLast) return true
    await Bun.sleep(SEARCH_INTERVAL_MS)
  }
  return hasFilm()
}

const explainFailure = async ({ joinedAt, logs, readConnections, warnings }: Page) => {
  const connections = await readConnections()
  const introduced = connections.filter(({ introducedAt }) => introducedAt !== undefined)
  const details = [
    ...await warnings(),
    ...logs.map(log => z.object({ entry: z.object({ text: z.string() }) }).safeParse(JSON.parse(log)).data?.entry.text ?? 'Something else went to the console'),
  ]
  if (connections.length > 0 && !connections.some(({ hasPublicAddress }) => hasPublicAddress)) details.push('No STUN server told this side its public address, so it had none to offer.')
  if (connections.some(({ hasPortPerServer }) => hasPortPerServer)) details.push('The router of this side gives each destination another port. Such networks often need TURN.')
  if (introduced.some(({ isSameNetwork }) => isSameNetwork)) details.push('Both sides have the same public address, so their router would have to reach itself.')
  for (const detail of new Set(details)) report(`- ${detail}`)

  if (connections.length === 0) return `Never introduced. Within ${timeout} s, this side did not learn how to reach side ${other}. Either that was not in this room, or it had no public address to offer, which it then says itself.`
  if (introduced.length === 0) return 'Never introduced. Another page appeared, but the two did not tell each other how to connect.'
  const introduction = `Introduced after ${seconds(Math.min(...introduced.map(({ introducedAt = 0 }) => introducedAt)) - joinedAt)}`
  if (!introduced.some(({ connectedAt }) => connectedAt !== undefined)) return `${introduction}, but no direct connection came about. Attempts: ${introduced.length}.`
  return `${introduction} and connected directly, but the film of side ${other} did not arrive.`
}

const check = async () => {
  const page = await start()
  report(`Waiting up to ${timeout} s for side ${other}`)
  const film = await findFilm(page)
  if (!film) throw new Error(await explainFailure(page))
  const receivedAt = Date.now()
  for (const { connectedAt, introducedAt, isSameNetwork, route } of await page.readConnections()) {
    if (connectedAt === undefined || introducedAt === undefined) continue
    report(`Introduced after ${seconds(introducedAt - page.joinedAt)}, which includes the wait for side ${other}. Connected ${seconds(connectedAt - introducedAt)} later`)
    report(route ? `${[route.other, route.own].includes('relay') ? 'Relayed by TURN' : 'Direct connection'}. Selected ICE candidates: ${route.own} here, ${route.other} there` : 'That connection has ended')
    report(isSameNetwork ? 'Both sides have the same public address, so this does not prove that two networks can connect' : 'The sides have different public addresses')
  }
  report(`Received "${film.name}" after ${seconds(receivedAt - page.joinedAt)}. Only side ${other} has it`)
  report(await waitForOther(page) ? `Side ${other} has its film too` : `Side ${other} did not say within ${STAY_MS / 1000} s that it has its film`)
  await page.leave()
}

const stop = Promise.withResolvers<never>()
setTimeout(() => stop.reject(new Error('Took too long')), START_MS + timeout * 1000 + STAY_MS + START_MS)
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => stop.reject(new Error(`Stopped by ${signal}`)))
try {
  await Promise.race([check(), stop.promise])
  report('Passed')
} catch (e) {
  report(`FAILED: ${e instanceof Error ? e.message : String(e)}`)
  process.exitCode = 1
} finally {
  await cleanUp()
  process.exit()
}
