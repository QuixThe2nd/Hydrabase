import type { Mapping, MappingInfo, MappingSpec } from 'node-portmapping'

import { plugin } from 'bun'
import { writeSync } from 'fs'
import * as native from 'node-portmapping'

import type { Config } from '../../types/hydrabase'

import { requestPort } from '../networking/upnp'

/**
 * Preloaded into a child process by shutdown.test.ts so the real entrypoint and
 * its signal handlers run without a router, the network or a database.
 *
 * init() and cleanup() stay native, but cleanup() is delayed for `slow router`
 * and never settles for `silent router`, and `slow addon` takes a while to load.
 * createMapping() is stubbed because its outcome depends on the router the
 * machine is behind.
 */
export type Scenario = 'mapped' | 'silent router' | 'slow addon' | 'slow router' | 'unanswered request' | 'unmapped'

const scenario = process.argv[2] as Scenario
const mappingStates: Partial<Record<Scenario, MappingInfo['state']>> = { 'unanswered request': 'Pending', 'unmapped': 'Failure' }

// Written synchronously so an event is never lost to process.exit().
const report = (event: string): void => { writeSync(1, `EVENT ${event}\n`) }

const createMapping = (spec: MappingSpec): Mapping => {
  const { externalPort = 0, internalPort, protocol = 'TCP' } = spec
  const info: MappingInfo = {
    externalHost: '203.0.113.9',
    externalPort,
    internalPort,
    protocol,
    state: mappingStates[scenario] ?? 'Success',
  }
  report(`create ${protocol}`)
  return { destroy: () => { report(`destroy ${protocol}`) }, getInfo: () => info }
}

const cleanup = async (): Promise<void> => {
  report('cleanup start')
  if (scenario === 'silent router') await Promise.withResolvers().promise
  if (scenario === 'slow router') await Bun.sleep(1_000)
  await native.cleanup()
  report('cleanup done')
}

const startNode = async (config: Config): Promise<void> => {
  await requestPort(config.node)
  report('ready')
  // Keeps the process alive like the real servers do, without outliving a dead test runner.
  setTimeout(() => { process.exit(99) }, 60_000)
}

globalThis.fetch = (() => Promise.resolve(new Response('203.0.113.9'))) as unknown as typeof fetch

await plugin({
  name: 'shutdown-test-stubs',
  setup: build => {
    build.module('node-portmapping', async () => {
      if (scenario === 'slow addon') {
        report('load addon')
        await Bun.sleep(1_000)
      }
      return { exports: { cleanup, createMapping, init: native.init }, loader: 'object' }
    })
    build.onLoad({ filter: /[\\/]backend[\\/]Node\.ts$/u }, () => ({
      exports: { startNode },
      loader: 'object',
    }))
  },
})
