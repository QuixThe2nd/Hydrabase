/* eslint-disable no-console */
// Preloaded into a node under test (see runNode.ts). Replaces the native port mapping addon with a scripted router and
// blocks outside HTTP, so tests need neither a real router nor the internet.
import type { MappingCallback, MappingInfo, MappingSpec, Protocol } from 'node-portmapping'

import { plugin } from 'bun'

/** How the router treats port requests: answer after N ms, answer N ms after SIGTERM, or never answer. */
export type RouterScript = 'silent' | `${'grant' | 'grant-after-sigterm' | 'refuse'}:${number}`

const [answer, delay = '0'] = (process.env['TEST_ROUTER'] ?? 'grant:0').split(':')
const hangsOnCleanup = process.env['TEST_ROUTER_CLEANUP'] === 'hang'
const openPorts = new Set<Protocol>()

const report = () => console.log(`[ROUTER] open ports: ${[...openPorts].join(',') || 'none'}`)

const createMapping = (spec: MappingSpec, callback: MappingCallback) => {
  const { internalPort, protocol = 'TCP' } = spec
  const info: MappingInfo = { externalHost: '203.0.113.7', externalPort: internalPort, internalPort, protocol, state: 'Pending' }
  let isDestroyed = false
  console.log(`[ROUTER] asked to open ${protocol}`)

  const settle = () => {
    info.state = answer === 'refuse' ? 'Failure' : 'Success'
    if (info.state === 'Success') {
      openPorts.add(protocol)
      report()
    }
    if (!isDestroyed) callback({ ...info })
  }
  if (answer === 'grant-after-sigterm') process.once('SIGTERM', () => setTimeout(settle, Number(delay)))
  else if (answer !== 'silent') setTimeout(settle, Number(delay))

  return {
    destroy: () => {
      isDestroyed = true
      // Same as libplum: a mapping destroyed before the router answered is never unmapped, even if it is granted later.
      if (info.state === 'Success' && openPorts.delete(protocol)) report()
    },
    getInfo: () => ({ ...info }),
  }
}

plugin({
  name: 'scripted-router',
  setup: build => {
    build.module('node-portmapping', () => ({
      exports: {
        cleanup: () => hangsOnCleanup ? Promise.withResolvers().promise : Promise.resolve(),
        createMapping,
        init: () => undefined,
      },
      loader: 'object',
    }))
  },
})

const realFetch = globalThis.fetch
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const { hostname } = new URL(input instanceof Request ? input.url : input)
  return hostname === '127.0.0.1' ? realFetch(input, init) : Promise.reject(new Error(`Outside network blocked in tests: ${hostname}`))
}) as typeof fetch
