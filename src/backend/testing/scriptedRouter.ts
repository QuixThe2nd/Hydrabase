// Preloaded into a node under test (see runNode.ts). Puts a scripted router behind the port mapping addon and blocks
// outside HTTP, so tests need neither a real router nor the internet. init() and cleanup() stay native, because the
// addon can crash the process on exit.
import type { MappingCallback, MappingInfo, MappingSpec, Protocol } from 'node-portmapping'

import { plugin } from 'bun'
import * as native from 'node-portmapping'
import { writeSync } from 'node:fs'

export interface RouterOptions {
  /** `slow` takes a second to load the addon. */
  addon?: 'fast' | 'slow'
  /** How long the router takes to confirm the removals. `slow` is a second. */
  cleanup?: 'finish' | 'hang' | 'slow'
  /** Simulated public IP lookup for the signed server address. */
  externalIp?: string
  /** Explicit virtual peers in the Linux network namespace check. */
  peerOrigins?: string[]
  router?: RouterScript
  /** Where the node finds TMDB instead of at its real address. */
  tmdb?: string
}

/** How the router treats port requests: answer after N ms, answer N ms after SIGTERM, or never answer. */
type RouterScript = 'silent' | `${'grant' | 'grant-after-sigterm' | 'refuse'}:${number}`

const { addon, cleanup: cleanupSpeed, externalIp, peerOrigins = [], router = 'grant:0', tmdb } = JSON.parse(process.env['TEST_ROUTER'] ?? '{}') as RouterOptions
const [answer, delay = '0'] = router.split(':')
const openPorts = new Set<Protocol>()
const answersOnTheirWay: Promise<undefined>[] = []

// Written synchronously so nothing is lost to process.exit().
const reportEvent = (event: string): void => { writeSync(1, `EVENT ${event}\n`) }
const reportOpenPorts = (): void => { writeSync(1, `[ROUTER] open ports: ${[...openPorts].join(',') || 'none'}\n`) }

const createMapping = (spec: MappingSpec, callback: MappingCallback) => {
  const { internalPort, protocol = 'TCP' } = spec
  const info: MappingInfo = { externalHost: '203.0.113.7', externalPort: internalPort, internalPort, protocol, state: 'Pending' }
  const answered = Promise.withResolvers<undefined>()
  let isDestroyed = false
  reportEvent(`create ${protocol}`)

  const decide = () => {
    info.state = answer === 'refuse' ? 'Failure' : 'Success'
    if (info.state === 'Failure') return
    openPorts.add(protocol)
    reportOpenPorts()
  }
  const notify = () => {
    answered.resolve(undefined)
    if (!isDestroyed) callback({ ...info })
  }
  const settle = () => {
    decide()
    notify()
  }
  if (answer !== 'silent') answersOnTheirWay.push(answered.promise)
  if (answer === 'grant-after-sigterm') process.once('SIGTERM', () => setTimeout(settle, Number(delay)))
  else if (delay !== '0') setTimeout(settle, Number(delay))
  else if (answer !== 'silent') {
    // Already known to the first getInfo(), before the callback.
    decide()
    setTimeout(notify, 0)
  }

  return {
    destroy: () => {
      reportEvent(`destroy ${protocol}`)
      isDestroyed = true
      // Same as libplum with a UPnP router: a port granted after destroy() is never closed.
      if (info.state === 'Success' && openPorts.delete(protocol)) reportOpenPorts()
    },
    getInfo: () => ({ ...info }),
  }
}

const cleanup = async (): Promise<void> => {
  reportEvent('cleanup start')
  if (cleanupSpeed === 'hang') await Promise.withResolvers().promise
  if (cleanupSpeed === 'slow') await Bun.sleep(1_000)
  // Same as libplum, which joins the thread that is talking to the router.
  await Promise.all(answersOnTheirWay)
  await native.cleanup()
  reportEvent('cleanup done')
}

await plugin({
  name: 'scripted-router',
  setup: build => {
    build.module('node-portmapping', async () => {
      if (addon === 'slow') {
        reportEvent('load addon')
        await Bun.sleep(1_000)
      }
      return { exports: { cleanup, createMapping, init: native.init }, loader: 'object' }
    })
  },
})

/** Every way in which a URL can name this machine. Names below `localhost` stand in for public ones, which have no address here. */
const LOOPBACK = /^(?:127\.[\d.]+|(?:.+\.)?localhost\.?|\[::1\]|\[::ffff:7f[\da-f]{2}:[\da-f]+\])$/u

const realFetch = globalThis.fetch
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const { hostname, origin, pathname, search } = new URL(input instanceof Request ? input.url : input)
  if (externalIp && hostname === 'icanhazip.com') return Promise.resolve(new Response(externalIp))
  if (tmdb && hostname === 'api.themoviedb.org') return realFetch(`${tmdb}${pathname}${search}`, init)
  if (hostname.endsWith('.sentry.io')) reportEvent('send to Sentry')
  return LOOPBACK.test(hostname) || peerOrigins.includes(origin) ? realFetch(input, init) : Promise.reject(new Error(`Outside network blocked in tests: ${hostname}`))
}) as typeof fetch

// A node must not outlive a test runner that died.
setTimeout(() => process.exit(99), 60_000).unref()
