/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it, spyOn } from 'bun:test'

import type { Album, Artist, MetadataPlugin, Request, Track } from '../types/hydrabase-schemas'

import { closeTestNodes, createRemotePeer, createTestNode, type RemotePeer, type TestNode } from './testing/peerManager'

const SOUL_ID = 'soul_wanted'
const TYPES = ['artist.albums', 'artist.tracks', 'album.tracks'] as const satisfies Request['type'][]

const common = (id: string) => ({ address: '0x0' as const, confidence: 1, external_urls: {}, id, image_url: 'https://image.test/1', name: `Result ${id}`, plugin_id: 'iTunes', soul_id: `soul_${id}` })
const album = (id: string, changes: Partial<Album> = {}): Album => ({ ...common(id), album_type: 'album', artists: ['Artist'], release_date: '2020-01-01', total_tracks: 9, ...changes })
const artist = (id: string, changes: Partial<Artist> = {}): Artist => ({ ...common(id), followers: 3, genres: ['Pop'], popularity: 5, ...changes })
const track = (id: string, changes: Partial<Track> = {}): Track => ({ ...common(id), album: 'Album', artists: ['Artist'], duration_ms: 1_000, popularity: 5, preview_url: '', ...changes })

/** A plugin that records which artist or album IDs it is asked about and finds one result for each. */
const createPlugin = (id = 'iTunes') => {
  const askedIds: string[] = []
  const find = <T>(result: T) => (askedId: string) => { askedIds.push(askedId); return Promise.resolve([result]) }
  const found = { plugin_id: id }
  const plugin: MetadataPlugin = {
    albumTracks: find(track('found', found)),
    artistAlbums: find(album('found', found)),
    artistTracks: find(track('found', found)),
    id,
    searchAlbums: () => Promise.resolve([]),
    searchArtists: () => Promise.resolve([]),
    searchTracks: () => Promise.resolve([]),
  }
  return { askedIds, plugin }
}

/** Saves a peer's copy of the artist and the album that every follow-up search in this file starts from. */
const saveCopy = ({ repos }: TestNode, { socket }: RemotePeer, id: string, changes: { confidence?: number; plugin_id?: string } = {}) => {
  repos.artist.upsertAllFromPeer([artist(id, { ...changes, soul_id: SOUL_ID })], socket.identity.address)
  repos.album.upsertAllFromPeer([album(id, { ...changes, soul_id: SOUL_ID })], socket.identity.address)
}

/** Gives a peer a long-term score by saving answers of which `right` out of `total` match what the node saved itself. */
const saveHistory = ({ repos }: TestNode, { socket }: RemotePeer, right: number, total: number) => {
  const known = Array.from({ length: total }, (_, i) => track(`known${i}`))
  repos.track.upsertAllFromPlugin(known)
  repos.track.upsertAllFromPeer(known.map((row, i) => i < right ? row : { ...row, name: 'Forged' }), socket.identity.address)
}

const createSearch = async (peerNames: string[], plugins: MetadataPlugin[]) => {
  const testNode = createTestNode({ formulas: { finalConfidence: 'y', pluginConfidence: 'x / (x + y)' }, plugins })
  const peers = peerNames.map(name => createRemotePeer(name))
  for (const peer of peers) await testNode.connect(peer)
  return { peers, scoreReads: spyOn(testNode.repos.peer, 'getHistoricConfidence'), testNode }
}

const addressesOf = (peers: RemotePeer[]) => peers.map(({ socket }) => socket.identity.address)

afterEach(closeTestNodes)

describe('reading the long-term score of peers for a follow-up search', () => {
  it.each(TYPES)('reads it once per peer for %s, however many copies they saved', async type => {
    const { peers, scoreReads, testNode } = await createSearch(['one', 'two', 'three', 'four', 'five'], [createPlugin().plugin])
    // The other peers have no history, so their score is 0, which has to be remembered as well.
    peers.slice(0, 2).forEach(peer => saveHistory(testNode, peer, 2, 4))
    for (const id of ['a', 'b', 'c', 'd']) for (const peer of peers) saveCopy(testNode, peer, id)

    await testNode.node.search(type, SOUL_ID, false)

    expect(scoreReads.mock.calls.map(([address]) => address).sort()).toEqual(addressesOf(peers).sort())
  })

  it.each(TYPES)('reads it once for %s when the peer saved copies for two plugins', async type => {
    const { peers, scoreReads, testNode } = await createSearch(['only'], [createPlugin().plugin, createPlugin('Spotify').plugin])
    for (const peer of peers) for (const plugin_id of ['iTunes', 'Spotify']) saveCopy(testNode, peer, 'a', { plugin_id })

    await testNode.node.search(type, SOUL_ID, false)

    expect(scoreReads.mock.calls.map(([address]) => address)).toEqual(addressesOf(peers))
  })

  it.each(TYPES)('does not read it for %s when this node saved the source itself', async type => {
    const { askedIds, plugin } = createPlugin()
    const { peers, scoreReads, testNode } = await createSearch(['one', 'two'], [plugin])
    for (const peer of peers) saveCopy(testNode, peer, 'theirs')
    testNode.repos.artist.upsertAllFromPlugin([artist('ours', { soul_id: SOUL_ID })])
    testNode.repos.album.upsertAllFromPlugin([album('ours', { soul_id: SOUL_ID })])

    await testNode.node.search(type, SOUL_ID, false)

    expect(askedIds).toEqual(['ours'])
    expect(scoreReads).not.toHaveBeenCalled()
  })

  // Between two searches a peer may answer something that changes its score.
  it('reads it again for the next search', async () => {
    const { askedIds, plugin } = createPlugin()
    const { peers: [first, second], testNode } = await createSearch(['first', 'second'], [plugin])
    if (!first || !second) throw new Error('Expected two peers')
    saveHistory(testNode, first, 3, 4)
    saveHistory(testNode, second, 2, 4)
    saveCopy(testNode, first, 'from-first')
    saveCopy(testNode, second, 'from-second')

    await testNode.node.search('artist.albums', SOUL_ID, false)
    saveHistory(testNode, first, 0, 4)
    await testNode.node.search('artist.albums', SOUL_ID, false)

    expect(askedIds).toEqual(['from-first', 'from-second'])
  })
})

describe('choosing the source of a follow-up search', () => {
  it.each(TYPES)('asks for the ID that trusted peers returned for %s and lowers the confidence by how far they agree', async type => {
    const { askedIds, plugin } = createPlugin()
    const { peers: [honest, forger, otherForger], testNode } = await createSearch(['honest', 'forger', 'otherForger'], [plugin])
    if (!honest || !forger || !otherForger) throw new Error('Expected three peers')
    saveHistory(testNode, honest, 4, 4)
    saveHistory(testNode, forger, 1, 4)
    saveHistory(testNode, otherForger, 0, 4)
    saveCopy(testNode, forger, 'wrong')
    saveCopy(testNode, otherForger, 'wrong')
    saveCopy(testNode, honest, 'right', { confidence: 0.5 })
    saveCopy(testNode, forger, 'right')

    const results = await testNode.node.search(type, SOUL_ID, false)

    expect(askedIds).toEqual(['right'])
    // Votes of 0.5 at a score of 1 and 1 at a score of 0.25 cancel out, which leaves a source confidence of 0.5.
    expect(results.map(({ confidence, id }) => ({ confidence, id }))).toEqual([{ confidence: 0.75, id: 'found' }])
  })
})
