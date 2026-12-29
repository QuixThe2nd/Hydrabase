import { afterEach, describe, expect, it, jest } from 'bun:test'

import type { Album, Artist, MetadataPlugin, Track } from '../types/hydrabase-schemas'

import { closeTestNodes, createRemotePeer, createTestNode, recordLogs } from './testing/peerManager'

const QUERY = 'song'

const track = (id: string, confidence = 1): Track => ({
  address: '0x0', album: 'Album', artists: ['Artist'], confidence, duration_ms: 1_000, external_urls: {}, id, image_url: 'https://image.test/1', name: `Song ${id}`, plugin_id: 'iTunes', popularity: 5, preview_url: '', soul_id: `soul_${id}`,
})
const album: Album = { address: '0x0', album_type: 'album', artists: ['Artist'], confidence: 1, external_urls: {}, id: 'album', image_url: 'https://image.test/1', name: 'Song Album', plugin_id: 'iTunes', release_date: '2020-01-01', soul_id: 'soul_album', total_tracks: 9 }
const artist: Artist = { address: '0x0', confidence: 1, external_urls: {}, followers: 3, genres: ['Pop'], id: 'artist', image_url: 'https://image.test/1', name: 'Song Artist', plugin_id: 'iTunes', popularity: 5, soul_id: 'soul_artist' }

const localPlugin: MetadataPlugin = {
  albumTracks: () => Promise.resolve([]),
  artistAlbums: () => Promise.resolve([]),
  artistTracks: () => Promise.resolve([]),
  id: 'iTunes',
  searchAlbums: () => Promise.resolve([]),
  searchArtists: () => Promise.resolve([]),
  searchTracks: () => Promise.resolve([track('local')]),
}

afterEach(async () => {
  jest.useRealTimers()
  await closeTestNodes()
})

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

/** Starts a search that is waiting for the first of two peers. */
const startSearch = async () => {
  const asked = Promise.withResolvers<undefined>()
  const first = createRemotePeer('first', () => { asked.resolve(undefined); return undefined })
  const second = createRemotePeer('second', () => [track('second')])
  const { connect, node } = createTestNode({ plugins: [localPlugin] })
  await connect(first)
  await connect(second)
  second.take()
  const search = node.search('tracks', QUERY)
  await asked.promise
  return { first, search, second }
}

const getIds = (results: { id: string }[]) => results.map(({ id }) => id)

describe('searching several peers', () => {
  it('asks them one at a time in the order in which they connected', async () => {
    const { first, search, second } = await startSearch()
    for (let i = 0; i < 100; i++) await Promise.resolve()
    expect(second.received).toEqual([])

    first.send({ nonce: first.received.at(-1)?.nonce, response: [track('first')] })

    expect(getIds(await search)).toEqual(['first', 'second', 'local'])
  })

  it('goes on without a peer that disconnects before answering', async () => {
    const { first, search } = await startSearch()

    first.socket.close()

    expect(getIds(await search)).toEqual(['second', 'local'])
  })

  it('goes on without a peer that has not answered after 15 seconds', async () => {
    jest.useFakeTimers()
    const { search, second } = await startSearch()

    jest.advanceTimersByTime(14_999)
    for (let i = 0; i < 100; i++) await Promise.resolve()
    expect(second.received).toEqual([])
    jest.advanceTimersByTime(1)
    expect(getIds(await search)).toEqual(['second', 'local'])
  })

  it('averages the confidence of a result over every time it was returned', async () => {
    const { connect, node } = createTestNode({ plugins: [localPlugin] })
    await connect(createRemotePeer('first', () => [track('shared', 0.2), track('shared', 0.6)]))
    await connect(createRemotePeer('second', () => [track('shared', 1)]))

    const [shared] = await node.search('tracks', QUERY)

    expect(shared?.id).toBe('shared')
    expect(shared?.confidence).toBeCloseTo(0.6)
  })
})

describe('peers returning the same result with different details', () => {
  const sure: Partial<Artist & Track> = { confidence: 0.8, followers: 80, genres: ['Rock'], popularity: 80 }
  const unsure: Partial<Artist & Track> = { confidence: 0.2, followers: 20, genres: ['Pop'], popularity: 20 }
  const searchCopies = async <T extends 'artists' | 'tracks'>(type: T, copies: Partial<Artist & Track>[]) => {
    const { connect, node } = createTestNode()
    for (const [i, copy] of copies.entries()) await connect(createRemotePeer(`peer${i}`, () => [{ ...type === 'artists' ? artist : track('shared'), ...copy }]))
    return node.search(type, QUERY)
  }

  const orders: { copies: Partial<Artist & Track>[]; order: string }[] = [
    { copies: [sure, unsure], order: 'first' },
    { copies: [unsure, sure], order: 'last' },
  ]

  it.each(orders)('keeps the copy with the highest confidence when it comes $order', async ({ copies }) => {
    const tracks = await searchCopies('tracks', copies)
    const artists = await searchCopies('artists', copies)

    expect(tracks).toEqual([expect.objectContaining({ confidence: 0.5, id: 'shared', popularity: 80 })])
    expect(artists).toEqual([expect.objectContaining({ confidence: 0.5, followers: 80, genres: ['Rock'], id: 'artist', popularity: 80 })])
  })

  it('compares each copy with the best one so far instead of with the average', async () => {
    const results = await searchCopies('tracks', [{ confidence: 0.75, popularity: 1 }, { confidence: 0, popularity: 2 }, { confidence: 0.5, popularity: 3 }])

    expect(results.map(({ popularity }) => popularity)).toEqual([1])
  })

  it('keeps the first copy when the confidence is the same', async () => {
    const results = await searchCopies('tracks', [{ popularity: 1 }, { popularity: 2 }])

    expect(results.map(({ popularity }) => popularity)).toEqual([1])
  })

  const spellings: { best: string[]; other: string[]; title: string }[] = [
    { best: ['Tyler, The Creator'], other: ['Tyler', ' The Creator'], title: 'whole' },
    { best: ['Tyler', ' The Creator'], other: ['Tyler, The Creator'], title: 'split' },
  ]

  it.each(spellings)('merges whole and split names and keeps the $title one of the surest peer', async ({ best, other }) => {
    const results = await searchCopies('tracks', [{ artists: other, confidence: 0.2 }, { artists: best, confidence: 0.8 }])

    expect(results.map(({ artists }) => artists)).toEqual([best])
  })
})
