import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'

import { createLiveConfig } from './config'
import { RuntimeSettingsManager } from './RuntimeSettingsManager'
import { closeTestNodes, createTestNode } from './testing/peerManager'

/** The configuration of a node with these environment variables, after it has loaded what was saved in the web UI. */
const load = async (env: Record<string, string>, savedApiKey?: string) => {
  const { config, envLockedPaths } = await createLiveConfig({ env: { HYDRABASE_NODE_PORT: '45999', ...env } })
  const { repos } = createTestNode()
  if (savedApiKey !== undefined) repos.settings.upsertMany([{ key: 'runtime.config.desired', updatedAt: 0, updatedBy: '0x0', value: JSON.stringify({ apiKey: savedApiKey }) }])
  const settings = new RuntimeSettingsManager(config, repos, () => undefined, envLockedPaths)
  settings.loadFromStorage()
  return { config, envLockedPaths, settings }
}

let fetchSpy: { mockRestore: () => void }
beforeEach(() => { fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(new Response('203.0.113.9')) })
afterEach(async () => {
  fetchSpy.mockRestore()
  await closeTestNodes()
})

describe('an empty HYDRABASE_APIKEY', () => {
  it('does not override API_KEY', async () => {
    const { config, envLockedPaths } = await load({ API_KEY: 'legacy-key', HYDRABASE_APIKEY: '' })
    expect(config.apiKey).toBe('legacy-key')
    expect(envLockedPaths).toContain('apiKey')
  })

  it('does not override a key saved in the web UI', async () => {
    const { config, envLockedPaths } = await load({ HYDRABASE_APIKEY: '' }, 'saved-key')
    expect(config.apiKey).toBe('saved-key')
    expect(envLockedPaths).not.toContain('apiKey')
  })
})

it('prefers HYDRABASE_APIKEY over API_KEY and a key saved in the web UI', async () => {
  const { config } = await load({ API_KEY: 'legacy-key', HYDRABASE_APIKEY: 'key' }, 'saved-key')
  expect(config.apiKey).toBe('key')
})

it('keeps other settings that are set to nothing, such as no bootstrap peers', async () => {
  const { config, envLockedPaths } = await load({ HYDRABASE_BOOTSTRAPPEERS: '' })
  expect(config.bootstrapPeers).toBe('')
  expect(envLockedPaths).toContain('bootstrapPeers')
})
