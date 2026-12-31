/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test'

import type { Request } from '../types/hydrabase-schemas'

import { ask, createFilmPlugin, FILM_TYPES, movie, MUSIC_PLUGIN, show } from './testing/films'
import { closeTestNodes, createRemotePeer, createTestNode, type RemotePeer, type TestNode } from './testing/peerManager'

type FilmType = typeof FILM_TYPES[number]
type Row = Record<string, unknown>

const DAY_MS = 86_400_000
const MAX_AGE_MS = 180 * DAY_MS
const START = Date.parse('2026-01-01T00:00:00Z')

/** A film as a node with TMDB sends it to a peer. */
const sharedFilm = (type: FilmType, id: string, changes: Row = {}): Row => ({
  ...(type === 'movies' ? movie : show)(id),
  address: '0x0',
  fetched_at: START,
  soul_id: `soul_${Bun.hash(`TMDB:${type}:${id}`)}`,
  ...changes,
})

/** A connected peer that runs TMDB and answers with whatever `films` holds then. */
const connectFilmPeer = async ({ connect }: TestNode, films: Row[], name = 'filmpeer') => {
  const peer = createRemotePeer(name, () => [...films], { plugins: ['iTunes', 'TMDB'] })
  await connect(peer)
  peer.take()
  return peer
}

const takeRequests = (peer: RemotePeer) => peer.take().flatMap(({ request }) => request ? [request] : [])

const readRows = ({ sqlite }: TestNode, type: FilmType) => sqlite.query(`SELECT address, fetched_at, id, vote_count FROM ${type} ORDER BY address, id`).all()

const searchIds = async ({ node }: TestNode, type: Request['type']) => (await node.search(type, 'fight')).map(({ id }) => id).sort()

afterEach(async () => {
  setSystemTime()
  await closeTestNodes()
})

describe('searching for music', () => {
  it('asks every peer, whether or not it runs TMDB', async () => {
    const testNode = createTestNode({ plugins: [createFilmPlugin([]).plugin, MUSIC_PLUGIN] })
    const peers = [await connectFilmPeer(testNode, []), createRemotePeer('music', () => [], { plugins: ['iTunes'] }), createRemotePeer('plain')]
    for (const peer of peers.slice(1)) await testNode.connect(peer)

    await testNode.node.search('artists', 'artist')

    expect(peers.map(takeRequests)).toEqual(peers.map(() => [{ query: 'artist', type: 'artists' }]))
  })

  it.each(['tracks', 'albums', 'artists'] as const)('for %s skips a peer that answers with films', async type => {
    const testNode = createTestNode({ plugins: [MUSIC_PLUGIN] })
    await connectFilmPeer(testNode, [sharedFilm('movies', '1')])

    expect((await testNode.node.search(type, 'artist')).map(({ plugin_id }) => plugin_id)).toEqual(type === 'artists' ? ['music'] : [])
    expect(testNode.sqlite.query(`SELECT id FROM ${type} WHERE address != '0x0'`).all()).toEqual([])
  })
})

describe.each(FILM_TYPES)('asking peers for %s', type => {
  it('asks those that run TMDB, and neither asks nor waits for the others', async () => {
    setSystemTime(START)
    const testNode = createTestNode({ plugins: [createFilmPlugin(['1']).plugin] })
    const filmPeer = await connectFilmPeer(testNode, [sharedFilm(type, '2')])
    const silent = createRemotePeer('silent', () => undefined, { plugins: ['iTunes', 'Spotify'] })
    await testNode.connect(silent)

    const results = await testNode.node.search(type, 'fight')

    expect(results.map(({ id }) => id).sort()).toEqual(['1', '2'])
    expect(results.filter(result => 'fetched_at' in result)).toEqual([]) // API clients get the same fields as before
    expect(takeRequests(filmPeer)).toEqual([{ query: 'fight', type }])
    expect(takeRequests(silent)).toEqual([])
  })

  it('asks nobody on a node without TMDB', async () => {
    const testNode = createTestNode({ plugins: [MUSIC_PLUGIN] })
    const filmPeer = await connectFilmPeer(testNode, [sharedFilm(type, '2')])

    expect(await searchIds(testNode, type)).toEqual([])
    expect(takeRequests(filmPeer)).toEqual([])
  })

  it('trusts a peer whose votes and popularity of a film differ', async () => {
    setSystemTime(START)
    const testNode = createTestNode({ formulas: { finalConfidence: 'x', pluginConfidence: 'x / (x + y)' }, plugins: [createFilmPlugin(['1']).plugin] })
    await connectFilmPeer(testNode, [sharedFilm(type, '1', { popularity: 9, vote_average: 1, vote_count: 9 }), sharedFilm(type, '2')])

    const results = await testNode.node.search(type, 'fight')

    // One of its two films is confirmed. That one is returned as this node has it.
    expect(results.map(({ confidence, id }) => ({ confidence, id }))).toEqual([{ confidence: 1, id: '1' }, { confidence: 0.5, id: '2' }])
    expect(results[0]).toMatchObject({ address: '0x0', vote_count: 3 })
  })

  it('ignores results of another kind or plugin', async () => {
    setSystemTime(START)
    const testNode = createTestNode({ plugins: [createFilmPlugin(['1']).plugin] })
    const other = type === 'movies' ? 'shows' : 'movies'
    await connectFilmPeer(testNode, [sharedFilm(other, 'other')], 'other')
    await connectFilmPeer(testNode, [sharedFilm(type, 'plugin', { plugin_id: 'Other' }), sharedFilm(type, '2')], 'plugin')
    const [artist] = await MUSIC_PLUGIN.searchArtists?.('') ?? []
    await connectFilmPeer(testNode, [{ ...artist, address: '0x0', soul_id: 'soul_1' }], 'music')

    expect(await searchIds(testNode, type)).toEqual(['1', '2'])
    expect(readRows(testNode, type)).toHaveLength(2)
    expect(readRows(testNode, other)).toEqual([])
  })
})

describe.each(FILM_TYPES)('answering a peer that asks for %s', type => {
  it('sends only what this node fetched itself, with the time of that', async () => {
    setSystemTime(START)
    const ids = ['1', '2']
    const { plugin, queries } = createFilmPlugin(ids)
    const testNode = createTestNode({ plugins: [plugin] })
    await connectFilmPeer(testNode, [sharedFilm(type, '3')])
    expect(await searchIds(testNode, type)).toEqual(['1', '2', '3'])
    const curious = await connectFilmPeer(testNode, [], 'curious')
    ids.pop()
    queries.splice(0)
    setSystemTime(START + DAY_MS)

    const answer = await ask(curious, { query: 'fight', type })

    expect(answer).toEqual([{ nonce: 7, response: [sharedFilm(type, '1', { fetched_at: START + DAY_MS }), sharedFilm(type, '2')] }])
    expect(queries).toEqual(['fight'])
  })

  it('sends nothing without TMDB, also when it once fetched some', async () => {
    const testNode = createTestNode({ plugins: [MUSIC_PLUGIN] })
    const own = { address: '0x0' as const, soul_id: 'soul_1' }
    testNode.repos.movie.upsertAllFromPlugin([{ ...movie('1'), ...own }])
    testNode.repos.show.upsertAllFromPlugin([{ ...show('1'), ...own }])
    const curious = await connectFilmPeer(testNode, [], 'curious')

    expect(await searchIds(testNode, type)).toEqual(['1'])
    expect(await ask(curious, { query: 'fight', type })).toEqual([{ nonce: 7, response: [] }])
  })
})

describe.each(FILM_TYPES)('%s from a peer', type => {
  const start = async (films: Row[], ownIds: string[] = []) => {
    setSystemTime(START)
    const testNode = createTestNode({ plugins: [createFilmPlugin(ownIds).plugin] })
    return { peer: await connectFilmPeer(testNode, films), testNode }
  }

  it('are found without that peer until 180 days after they were fetched from TMDB', async () => {
    const fetched_at = START - 100 * DAY_MS
    const { peer, testNode } = await start([sharedFilm(type, '1', { fetched_at })])
    await searchIds(testNode, type)
    peer.socket.close()

    expect(readRows(testNode, type)).toEqual([{ address: peer.socket.identity.address, fetched_at, id: '1', vote_count: 3 }])
    setSystemTime(fetched_at + MAX_AGE_MS)
    expect(await searchIds(testNode, type)).toEqual(['1'])
    setSystemTime(fetched_at + MAX_AGE_MS + 1)
    expect(await searchIds(testNode, type)).toEqual([])
  })

  it('are dropped without a usable time, and the others are kept', async () => {
    const times = { expired: START - MAX_AGE_MS - 1, fraction: START - 0.5, future: START + DAY_MS / 24, huge: 1e300, missing: undefined, negative: -1, null: null, seconds: START / 1000, text: String(START) }
    const usable = { 'clock is ahead': START + 60_000, new: START, old: START - MAX_AGE_MS }
    const { testNode } = await start(Object.entries({ ...times, ...usable }).map(([id, fetched_at]) => sharedFilm(type, id, { fetched_at })))

    expect(await searchIds(testNode, type)).toEqual(Object.keys(usable))
    expect(readRows(testNode, type)).toMatchObject(Object.entries(usable).map(([id, fetched_at]) => ({ fetched_at, id })))
  })

  it('replace an older copy from the same peer, and never a newer one', async () => {
    const films = [sharedFilm(type, '1', { fetched_at: START - 2, vote_count: 20 }), sharedFilm(type, '1', { fetched_at: START - 3, vote_count: 10 })]
    const { testNode } = await start(films)
    await searchIds(testNode, type)
    expect(readRows(testNode, type)).toMatchObject([{ fetched_at: START - 2, vote_count: 20 }])

    films.splice(0, 2, sharedFilm(type, '1', { fetched_at: START - 1, vote_count: 30 }))
    await searchIds(testNode, type)
    expect(readRows(testNode, type)).toMatchObject([{ fetched_at: START - 1, vote_count: 30 }])
  })

  it("are saved next to the node's own copy, and found once", async () => {
    const { peer, testNode } = await start([sharedFilm(type, '1', { fetched_at: START + 1, vote_count: 99 }), sharedFilm(type, '2')], ['1'])

    expect(await searchIds(testNode, type)).toEqual(['1', '2'])
    peer.socket.close()

    const { address } = peer.socket.identity
    expect(readRows(testNode, type)).toEqual([
      { address: '0x0', fetched_at: START, id: '1', vote_count: 3 },
      { address, fetched_at: START + 1, id: '1', vote_count: 99 },
      { address, fetched_at: START, id: '2', vote_count: 3 },
    ])
    expect((await testNode.node.search(type, 'fight')).map(({ address, id }) => ({ address, id }))).toEqual([{ address: '0x0', id: '1' }, { address, id: '2' }])
  })
})
