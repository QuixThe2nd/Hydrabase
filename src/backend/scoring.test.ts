import { afterEach, expect, it } from 'bun:test'

import type { MetadataPlugin, Track } from '../types/hydrabase-schemas'

import { closeTestNodes, createRemotePeer, createTestNode } from './testing/peerManager'

const track = (id: string, plugin_id: string): Track => ({
  address: '0x0', album: 'Album', artists: ['Artist'], confidence: 1, duration_ms: 1_000, external_urls: {}, id, image_url: 'https://image.test/1', name: `Song ${id}`, plugin_id, popularity: 5, preview_url: '', soul_id: `soul_${Bun.hash(`${plugin_id}:${id}`)}`,
})
const plugin: MetadataPlugin = { id: 'iTunes', searchTracks: () => Promise.resolve([track('shared', 'iTunes')]) }

afterEach(async () => {
  for (const key of ['match', 'mismatch']) Reflect.deleteProperty(Object.prototype, key)
  await closeTestNodes()
})

it.each(['__proto__', 'constructor', 'toString'])('a peer that names its plugin %s is scored by its other answers and changes no other object', async pluginId => {
  const { connect, node } = createTestNode({ formulas: { finalConfidence: 'x', pluginConfidence: 'x / (x + y)' }, plugins: [plugin] })
  await connect(createRemotePeer('hostile', () => [track('shared', 'iTunes'), track('odd', pluginId)]))

  const results = await node.search('tracks', 'song')

  expect(results.find(({ id }) => id === 'odd')?.confidence).toBe(1)
  expect('match' in {}).toBe(false)
  expect('mismatch' in {}).toBe(false)
})
