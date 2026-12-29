import { afterEach, describe, expect, it } from 'bun:test'

import type { Album, MetadataPlugin, Track } from '../types/hydrabase-schemas'

import { closeTestNodes, createRemotePeer, createTestNode, recordLogs } from './testing/peerManager'

const QUERY = 'song'

const track = (id: string, confidence = 1): Track => ({
  address: '0x0', album: 'Album', artists: ['Artist'], confidence, duration_ms: 1_000, external_urls: {}, id, image_url: 'https://image.test/1', name: `Song ${id}`, plugin_id: 'iTunes', popularity: 5, preview_url: '', soul_id: `soul_${id}`,
})
const album: Album = { address: '0x0', album_type: 'album', artists: ['Artist'], confidence: 1, external_urls: {}, id: 'album', image_url: 'https://image.test/1', name: 'Song Album', plugin_id: 'iTunes', release_date: '2020-01-01', soul_id: 'soul_album', total_tracks: 9 }

const localPlugin: MetadataPlugin = {
  albumTracks: () => Promise.resolve([]),
  artistAlbums: () => Promise.resolve([]),
  artistTracks: () => Promise.resolve([]),
  id: 'iTunes',
  searchAlbums: () => Promise.resolve([]),
  searchArtists: () => Promise.resolve([]),
  searchTracks: () => Promise.resolve([track('local')]),
}

afterEach(closeTestNodes)

// Like a formula with a typo: it only fails once a result with a negative confidence is scored.
const formulas = { finalConfidence: 'y >= 0 ? y : typo', pluginConfidence: 'x' }

// Every answer starts with a result the healthy peers also return. A lower confidence for it shows if any of the answer was kept.
const halfAnswer = [track('shared', 0.5), track('failing', 0.5)]
const failures: { answer: () => unknown[]; failure: string; reason: string }[] = [
  { answer: () => { throw new Error('socket is gone') }, failure: 'cannot be sent the request', reason: 'socket is gone' },
  { answer: () => [album], failure: 'answers with another kind of result', reason: 'NOT NULL constraint failed: tracks.album' },
  { answer: () => [...halfAnswer, track('unsavable')], failure: 'returns a result that cannot be saved', reason: 'rejected row' },
  { answer: () => [...halfAnswer, track('unscorable', -1)], failure: 'returns a result that cannot be scored', reason: 'undefined variable: typo' },
]
const positions = [
  { peers: ['failing', 'second', 'third'], position: 'first' },
  { peers: ['first', 'failing', 'third'], position: 'middle' },
  { peers: ['first', 'second', 'failing'], position: 'last' },
  { peers: ['failing'], position: 'only' },
]

describe.each(failures)('searching while a peer $failure', ({ answer, reason }) => {
  const connectPeers = async (peers: string[], answerOfFailingPeer: () => unknown[]) => {
    const testNode = createTestNode({ formulas, plugins: [localPlugin] })
    testNode.sqlite.run("CREATE TRIGGER reject_row BEFORE INSERT ON tracks WHEN NEW.id = 'unsavable' BEGIN SELECT RAISE(ABORT, 'rejected row'); END")
    for (const name of peers) await testNode.connect(createRemotePeer(name, name === 'failing' ? answerOfFailingPeer : () => [track('shared'), track(name)]))
    return testNode
  }

  it.each(positions)('keeps all other results and names the peer when it is the $position peer', async ({ peers }) => {
    const { node } = await connectPeers(peers, answer)
    const logs = recordLogs()

    const results = await node.search('tracks', QUERY)

    const healthyPeers = peers.filter(name => name !== 'failing')
    const expectedIds = [...healthyPeers.length > 0 ? ['shared'] : [], ...healthyPeers, 'local']
    expect(results.map(({ confidence, id }) => ({ confidence, id }))).toEqual(expectedIds.map(id => ({ confidence: 1, id })))
    const warnings = logs.filter(({ lv }) => lv === 'WARN').map(({ m }) => m)
    expect(warnings).toEqual([expect.stringContaining('failing.test:4100')])
    expect(warnings).toEqual([expect.stringContaining(reason)])
  })

  it('asks the peer again in the next search', async () => {
    const answers = [answer, () => [track('recovered')]]
    const { node } = await connectPeers(['failing'], () => answers.shift()?.() ?? [])

    await node.search('tracks', QUERY)

    expect((await node.search('tracks', QUERY)).map(({ id }) => id)).toContain('recovered')
  })
})
