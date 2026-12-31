/* eslint-disable max-lines, max-lines-per-function */
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'

import type { Album, Artist, MetadataPlugin, Track } from '../types/hydrabase-schemas'

import { closeTestNodes, createRemotePeer, createTestNode, recordLogs, type RemotePeer, type TestNode } from './testing/peerManager'

const QUERY = 'song'
const REJECT_UNSAVABLE = "CREATE TRIGGER reject_row BEFORE INSERT ON tracks WHEN NEW.id = 'unsavable' BEGIN SELECT RAISE(ABORT, 'rejected row'); END"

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
  await closeTestNodes()
  jest.useRealTimers()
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
    testNode.sqlite.run(REJECT_UNSAVABLE)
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

const settle = async () => { for (let i = 0; i < 100; i++) await Promise.resolve() }

/** Starts a search that is waiting for the first of two peers. */
const startSearch = async () => {
  const asked = Promise.withResolvers<undefined>()
  const first = createRemotePeer('first', () => { asked.resolve(undefined); return undefined })
  const { connect, node } = createTestNode({ plugins: [localPlugin] })
  await connect(first)
  await connect(createRemotePeer('second', () => [track('second')]))
  const search = node.search('tracks', QUERY)
  await asked.promise
  return { first, search }
}

const getIds = (results: { id: string }[]) => results.map(({ id }) => id)
const getRequests = ({ received }: RemotePeer) => received.flatMap(({ payload }) => payload.request ?? [])

/** Answers the request a peer has received, and waits until the node has handled that answer. */
const answerWith = async (peer: RemotePeer | undefined, response: unknown[]) => {
  const asked = peer?.received.find(({ payload }) => payload.request)
  if (!asked) throw new Error('This peer has not been asked')
  peer?.send({ nonce: asked.nonce, response })
  await settle()
}

/** Starts a search among peers that only answer when told to. */
const searchWaitingPeers = async (names: string[], options: Parameters<typeof createTestNode>[0] = {}) => {
  const testNode = createTestNode({ plugins: [localPlugin], ...options })
  testNode.sqlite.run(REJECT_UNSAVABLE)
  const peers = new Map(names.map(name => [name, createRemotePeer(name, () => undefined)]))
  for (const peer of peers.values()) await testNode.connect(peer)
  const progress: { results?: Track[] } = {}
  const search = testNode.node.search('tracks', QUERY).then(results => { progress.results = results; return results })
  await settle()
  return { ...testNode, peers, progress, search }
}

describe('searching several peers', () => {
  it('asks all of them before any has answered', async () => {
    const { peers, search } = await searchWaitingPeers(['first', 'second', 'third'])

    expect([...peers.values()].map(getRequests)).toEqual([...peers.values()].map(() => [{ query: QUERY, type: 'tracks' }]))

    for (const [name, peer] of peers) await answerWith(peer, [track(name)])
    expect(getIds(await search)).toEqual(['first', 'second', 'third', 'local'])
  })

  it('goes on without a peer that disconnects before answering', async () => {
    const { first, search } = await startSearch()

    first.socket.close()

    expect(getIds(await search)).toEqual(['second', 'local'])
  })

  it('goes on without a peer that has not answered after 15 seconds', async () => {
    jest.useFakeTimers()
    const { search } = await startSearch()
    let isDone = false
    const finished = search.then(results => { isDone = true; return results })

    jest.advanceTimersByTime(14_999)
    await settle()
    expect(isDone).toBe(false)
    jest.advanceTimersByTime(1)
    expect(getIds(await finished)).toEqual(['second', 'local'])
  })

  it('returns only its own results without any peers', async () => {
    expect(getIds(await createTestNode({ plugins: [localPlugin] }).node.search('tracks', QUERY))).toEqual(['local'])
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

describe('peers answering at different times', () => {
  const orders = [['first', 'second', 'third'], ['third', 'second', 'first'], ['second', 'third', 'first']].map(order => ({ order }))

  it.each(orders)('returns the same results when the answers arrive in the order $order', async ({ order }) => {
    const tied = track('tied', 0.5)
    const averaged = track('averaged')
    const answers: Record<string, Track[]> = {
      first: [track('first'), { ...tied, popularity: 1 }, { ...averaged, confidence: 0.1, popularity: 1 }],
      second: [{ ...averaged, confidence: 0.2, popularity: 2 }, track('second'), { ...tied, popularity: 2 }],
      third: [{ ...tied, popularity: 3 }, { ...averaged, confidence: 0.3, popularity: 3 }, track('third')],
    }
    const { peers, search } = await searchWaitingPeers(['first', 'second', 'third'])

    for (const name of order) await answerWith(peers.get(name), answers[name] ?? [])

    expect((await search).map(({ confidence, id, popularity }) => ({ confidence, id, popularity }))).toEqual([
      { confidence: 1, id: 'first', popularity: 5 },
      { confidence: 0.5, id: 'tied', popularity: 1 },
      // The last digits of an average depend on the order in which it is added up.
      { confidence: (0.1 + 0.2 + 0.3) / 3, id: 'averaged', popularity: 3 },
      { confidence: 1, id: 'second', popularity: 5 },
      { confidence: 1, id: 'third', popularity: 5 },
      { confidence: 1, id: 'local', popularity: 5 },
    ])
  })

  it.each([{ order: ['half', 'most'] }, { order: ['most', 'half'] }])('gives each peer the same long-term score when they answer in the order $order', async ({ order }) => {
    const known = ['a', 'b', 'c'].map(id => track(id))
    const forged = (id: string) => ({ ...track(id), name: 'Forged' })
    const answers: Record<string, Track[]> = {
      half: [track('a'), forged('b'), track('half')],
      most: [track('a'), track('b'), forged('c'), track('most')],
    }
    const { peers, search } = await searchWaitingPeers(['half', 'most'], {
      formulas: { finalConfidence: 'z', pluginConfidence: 'x / (x + y)' },
      plugins: [{ ...localPlugin, searchTracks: () => Promise.resolve(known) }],
    })

    for (const name of order) await answerWith(peers.get(name), answers[name] ?? [])

    const scores = new Map((await search).map(({ confidence, id }) => [id, confidence]))
    expect({ half: scores.get('half'), most: scores.get('most') }).toEqual({ half: 1 / 2, most: 2 / 3 })
  })

  it('waits 15 seconds in total for several silent peers', async () => {
    jest.useFakeTimers()
    const { peers, progress } = await searchWaitingPeers(['silent1', 'answering', 'silent2', 'silent3'])
    await answerWith(peers.get('answering'), [track('answered')])

    jest.advanceTimersByTime(14_999)
    await settle()
    expect(progress.results).toBeUndefined()
    jest.advanceTimersByTime(1)
    await settle()

    expect(getIds(progress.results ?? [])).toEqual(['answered', 'local'])
  })

  it('leaves out only the peers that fail and names them in the order in which they connected', async () => {
    const { peers, search } = await searchWaitingPeers(['unsavable', 'healthy', 'leaving', 'invalid'])
    const logs = recordLogs()

    await answerWith(peers.get('invalid'), [album])
    peers.get('leaving')?.socket.close()
    await answerWith(peers.get('healthy'), [track('shared'), track('healthy')])
    await answerWith(peers.get('unsavable'), [...halfAnswer, track('unsavable')])

    expect((await search).map(({ confidence, id }) => ({ confidence, id }))).toEqual(['shared', 'healthy', 'local'].map(id => ({ confidence: 1, id })))
    expect(logs.filter(({ lv }) => lv === 'WARN').map(({ m }) => m)).toEqual([
      expect.stringMatching(/Skipping unsavable .*unsavable\.test:4100 in search: rejected row/u),
      expect.stringMatching(/Skipping invalid .*invalid\.test:4100 in search: NOT NULL constraint failed: tracks\.album/u),
    ])
  })
})

describe('peers that connect or leave during a search', () => {
  it('does not ask a peer that connects after the search has started', async () => {
    const { connect, peers, search } = await searchWaitingPeers(['first'])
    const late = createRemotePeer('late', () => [track('late')])

    await connect(late)
    await answerWith(peers.get('first'), [track('first')])

    expect(getIds(await search)).toEqual(['first', 'local'])
    expect(getRequests(late)).toEqual([])
  })

  it('keeps the answer of a peer that leaves while another is still busy', async () => {
    const { peers, search } = await searchWaitingPeers(['first', 'second'])

    await answerWith(peers.get('first'), [track('first')])
    peers.get('first')?.socket.close()
    await answerWith(peers.get('second'), [track('second')])

    expect(getIds(await search)).toEqual(['first', 'second', 'local'])
  })

  // A request to a connection that is already closed would only end by timing out.
  it('does not ask a peer that leaves while the others are being asked', async () => {
    const leaving = createRemotePeer('leaving', () => undefined)
    const { connect, node } = createTestNode({ plugins: [localPlugin] })
    await connect(createRemotePeer('first', () => { leaving.socket.close(); return [track('first')] }))
    await connect(leaving)

    expect(getIds(await node.search('tracks', QUERY))).toEqual(['first', 'local'])
    expect(getRequests(leaving)).toEqual([])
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

/** A plugin that only finds tracks when told to. */
const createWaitingPlugin = () => {
  const { promise, resolve } = Promise.withResolvers<Track[]>()
  const find = () => promise
  const plugin: MetadataPlugin = { ...localPlugin, albumTracks: find, searchTracks: find }
  return { finish: async (found: Track[]) => { resolve(found); await settle() }, plugin }
}

/** Who saved which track, in the order in which later searches read them. */
const getSavedNames = ({ sqlite }: Pick<TestNode, 'sqlite'>) => sqlite.query("SELECT address || ' ' || name FROM tracks ORDER BY rowid").values().flat()

describe('searching peers during the own lookup', () => {
  it('asks all of them before the own lookup has finished', async () => {
    const own = createWaitingPlugin()
    const { peers, search } = await searchWaitingPeers(['first', 'second'], { plugins: [own.plugin] })

    expect([...peers.values()].map(getRequests)).toEqual([...peers.values()].map(() => [{ query: QUERY, type: 'tracks' }]))

    for (const [name, peer] of peers) await answerWith(peer, [track(name)])
    await own.finish([track('local')])
    expect(getIds(await search)).toEqual(['first', 'second', 'local'])
  })

  const orders = [['own', 'first', 'second'], ['first', 'own', 'second'], ['first', 'second', 'own']].map(order => ({ order }))

  it.each(orders)('gives the same results, confidences and saved rows when the answers arrive in the order $order', async ({ order }) => {
    const own = createWaitingPlugin()
    // Only a copy with the soul ID that this node calculates can match its own.
    const sent = (id: string, changes: Partial<Track> = {}) => ({ ...track(id), soul_id: `soul_${Bun.hash(`iTunes:${id}`)}`, ...changes })
    const answers: Record<string, Track[]> = {
      first: [sent('a'), sent('b', { name: 'Forged' }), sent('first', { confidence: 0.5 })],
      second: [sent('a'), sent('b'), sent('second')],
    }
    const { peers, search, sqlite } = await searchWaitingPeers(['first', 'second'], {
      // Shows the matches and mismatches of the answer, then those of all saved answers of the peer, then twice the confidence it claimed.
      formulas: { finalConfidence: 'x * 1000 + z * 10 + y * 2', pluginConfidence: 'x * 10 + y' },
      plugins: [own.plugin],
    })

    for (const name of order) await (name === 'own' ? own.finish([track('a'), track('b')]) : answerWith(peers.get(name), answers[name] ?? []))

    expect((await search).map(({ confidence, name }) => ({ confidence, name }))).toEqual([
      { confidence: 1, name: 'Song a' },
      { confidence: 12_112, name: 'Forged' },
      { confidence: 12_111, name: 'Song first' },
      { confidence: 1, name: 'Song b' },
      { confidence: 21_202, name: 'Song second' },
    ])
    const [first, second] = [...peers.values()].map(({ socket }) => socket.identity.address)
    expect(getSavedNames({ sqlite })).toEqual([
      '0x0 Song a', '0x0 Song b',
      `${first} Song a`, `${first} Forged`, `${first} Song first`,
      `${second} Song a`, `${second} Song b`, `${second} Song second`,
    ])
  })

  // The own lookup of an album's tracks ends with reading the saved ones, including those of peers.
  it.each(['before', 'after'])('still finds what peers saved earlier, and nothing of a peer that fails, when they answer %s the own lookup finishes', async moment => {
    const own = createWaitingPlugin()
    const testNode = createTestNode({ plugins: [own.plugin] })
    testNode.sqlite.run(REJECT_UNSAVABLE)
    const [changing, failing] = ['changing', 'failing'].map(name => createRemotePeer(name, () => undefined))
    if (!changing || !failing) throw new Error('Expected two peers')
    for (const peer of [changing, failing]) await testNode.connect(peer)
    const onAlbum = (id: string, name = `Song ${id}`) => ({ ...track(id), album: album.name, name })
    testNode.repos.album.upsertAllFromPlugin([album])
    testNode.repos.track.upsertAllFromPeer([onAlbum('changed', 'Old name')], changing.socket.identity.address)
    const answers = async () => {
      await answerWith(changing, [onAlbum('changed', 'New name')])
      await answerWith(failing, [onAlbum('partial'), onAlbum('unsavable')])
    }

    const search = testNode.node.search('album.tracks', album.soul_id)
    await settle()
    if (moment === 'before') await answers()
    await own.finish([onAlbum('own')])
    if (moment === 'after') await answers()

    expect((await search).map(({ name }) => name)).toEqual(['New name', 'Song own', 'Old name'])
    expect(getSavedNames(testNode)).toEqual([
      `${changing.socket.identity.address} New name`,
      '0x0 Song own',
      `${failing.socket.identity.address} Song partial`,
    ])
  })

  it('goes on without a peer that cannot be asked and one that leaves', async () => {
    const own = createWaitingPlugin()
    const { connect, node } = createTestNode({ plugins: [own.plugin] })
    const leaving = createRemotePeer('leaving', () => undefined)
    await connect(createRemotePeer('unreachable', () => { throw new Error('socket is gone') }))
    await connect(leaving)
    await connect(createRemotePeer('healthy', () => [track('healthy')]))

    const search = node.search('tracks', QUERY)
    await settle()
    leaving.socket.close()
    await own.finish([track('local')])

    expect(getIds(await search)).toEqual(['healthy', 'local'])
  })

  it('asks no peers in a search without them', async () => {
    const { connect, node } = createTestNode({ plugins: [localPlugin] })
    const peer = createRemotePeer('peer', () => [track('peer')])
    await connect(peer)

    expect(getIds(await node.search('tracks', QUERY, false))).toEqual(['local'])
    expect(getRequests(peer)).toEqual([])
  })
})

describe('when the own lookup fails', () => {
  const unhandled: unknown[] = []
  const recordUnhandled = (reason: unknown) => { unhandled.push(reason) }
  beforeEach(() => { process.on('unhandledRejection', recordUnhandled) })
  afterEach(() => {
    process.off('unhandledRejection', recordUnhandled)
    unhandled.length = 0
  })

  const answer = (peer: RemotePeer | undefined) => answerWith(peer, [track('answered')])
  const leave = async (peer: RemotePeer | undefined) => { peer?.socket.close(); await settle() }
  // Long enough for an unfinished trace to be reported as well.
  const wait = async () => { jest.advanceTimersByTime(120_000); await settle() }
  const cases: { after?: (peer: RemotePeer | undefined) => Promise<void>; before?: (peer: RemotePeer | undefined) => Promise<void>; peers: string[]; title: string }[] = [
    { before: answer, peers: ['peer'], title: 'a peer that has answered' },
    { after: answer, peers: ['peer'], title: 'a peer that answers later' },
    { before: leave, peers: ['peer'], title: 'a peer that has left' },
    { after: leave, peers: ['peer'], title: 'a peer that leaves later' },
    { after: wait, peers: ['peer'], title: 'a peer that never answers' },
    { after: wait, peers: [], title: 'no peers' },
  ]

  it.each(cases)('fails at once with its error, and neither blames nor saves anything of peers: $title', async ({ after, before, peers: names }) => {
    jest.useFakeTimers()
    const own = createWaitingPlugin()
    const { peers, search, sqlite } = await searchWaitingPeers(names, { plugins: [own.plugin] })
    const errors: unknown[] = []
    const failed = search.catch((error: unknown) => { errors.push(error) })
    const logs = recordLogs()
    await before?.(peers.get('peer'))

    await own.finish([track('unsavable')])
    expect(errors).toEqual([expect.objectContaining({ message: expect.stringContaining('rejected row') })])

    await after?.(peers.get('peer'))
    await failed
    jest.useRealTimers()
    // Unhandled rejections are only reported once all promises have settled.
    const { promise: nextTask, resolve } = Promise.withResolvers<undefined>()
    setImmediate(resolve, undefined)
    await nextTask
    expect(unhandled).toEqual([])
    // The own lookup leaves its trace open when it fails, which is reported after two minutes whether or not there are peers.
    expect(logs.filter(({ lv, stack }) => lv !== 'INFO' && !stack?.includes('[META]'))).toEqual([])
    expect(getSavedNames({ sqlite })).toEqual([])
  })
})
