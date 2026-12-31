/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test'

import type { MetadataPlugin, Movie, Request, Show } from '../types/hydrabase-schemas'

import { captureLogs, closeTestNodes, createApiClient, createRemotePeer, createTestNode, type RemotePeer } from './testing/peerManager'
import { runNode, startPeer, stopAll } from './testing/runNode'

type PluginResult<T> = Omit<T, 'address' | 'soul_id'>

const DAY_MS = 86_400_000
const V3_KEY = '0123456789abcdef0123456789abcdef'

const film = (id: string) => ({
  confidence: 1,
  external_urls: { tmdb: `https://www.themoviedb.org/movie/${id}` },
  genres: ['Drama'],
  id,
  image_url: '',
  name: `Fight ${id}`,
  original_language: 'en',
  original_name: `Kampf ${id}`,
  overview: '',
  plugin_id: 'films',
  popularity: 1.5,
  vote_average: 8.4,
  vote_count: 3,
})
const movie = (id: string): PluginResult<Movie> => ({ ...film(id), release_date: '' })
const show = (id: string): PluginResult<Show> => ({ ...film(id), first_air_date: '' })

/** A plugin for films only. It has no methods for music. */
const createFilmPlugin = (ids: string[]) => {
  const queries: string[] = []
  const find = <T>(create: (id: string) => T) => (query: string) => {
    queries.push(query)
    return Promise.resolve(ids.map(create))
  }
  const plugin: MetadataPlugin = { id: 'films', searchMovies: find(movie), searchShows: find(show) }
  return { plugin, queries }
}

/** A plugin for one type of music only. */
const MUSIC_PLUGIN: MetadataPlugin = {
  id: 'music',
  searchArtists: () => Promise.resolve([{ confidence: 1, external_urls: {}, followers: 0, genres: [], id: '1', image_url: '', name: 'Artist', plugin_id: 'music', popularity: 0 }]),
}

/** Asks the node as `client` would, and returns its answer. */
const ask = async (client: RemotePeer, request: Request) => {
  client.take()
  client.send({ nonce: 7, request })
  while (!client.received.some(({ payload }) => payload.response)) await Bun.sleep(1)
  return client.received.filter(({ payload }) => payload.response).map(({ nonce, payload }) => ({ nonce, response: payload.response }))
}

afterEach(async () => {
  setSystemTime()
  await stopAll()
  await closeTestNodes()
})

describe.each(['movies', 'shows'] as const)('searching for %s', type => {
  it('gives an API client the results, and saves the search in its history', async () => {
    const { connect, repos } = createTestNode({ plugins: [MUSIC_PLUGIN, createFilmPlugin(['1', '2']).plugin] })
    const api = createApiClient()
    await connect(api)

    const answer = await ask(api, { query: 'fight', type })

    const create = type === 'movies' ? movie : show
    expect(answer).toEqual([{ nonce: 7, response: ['1', '2'].map(id => ({ ...create(id), address: '0x0', soul_id: expect.stringMatching(/^soul_\d+$/u) })) }])
    expect(repos.searchHistory.getAll()).toEqual([expect.objectContaining({ query: 'fight', resultCount: 2, type })])
  })

  it('sends a connected peer nothing, and does not wait for it', async () => {
    const { connect, node } = createTestNode({ plugins: [createFilmPlugin(['1']).plugin] })
    const peer = createRemotePeer('silent', () => undefined)
    await connect(peer)
    peer.take()

    const results = await node.search(type, 'fight')

    expect(results.map(({ id }) => id)).toEqual(['1'])
    expect(peer.take()).toEqual([])
  })

  it('gives a peer an empty answer at once, without asking the plugins', async () => {
    const { plugin, queries } = createFilmPlugin(['1'])
    const { connect, node } = createTestNode({ plugins: [plugin] })
    await node.search(type, 'fight')
    queries.splice(0)
    const peer = createRemotePeer('curious')
    await connect(peer)

    expect(await ask(peer, { query: 'fight', type })).toEqual([{ nonce: 7, response: [] }])
    expect(queries).toEqual([])
  })

  it('adds saved results that the plugins no longer return, until they are 180 days old', async () => {
    const start = Date.now()
    const ids = ['1', '2']
    const { node } = createTestNode({ plugins: [createFilmPlugin(ids).plugin] })
    await node.search(type, 'fight')
    ids.pop()

    setSystemTime(start + 179 * DAY_MS)
    expect((await node.search(type, 'fight')).map(({ id }) => id)).toEqual(['1', '2'])
    setSystemTime(start + 181 * DAY_MS)
    expect((await node.search(type, 'fight')).map(({ id }) => id)).toEqual(['1'])
  })

  it('finds nothing on a node without a plugin for it, which is not an error', async () => {
    const { node } = createTestNode({ plugins: [MUSIC_PLUGIN] })
    const logs = captureLogs()

    expect(await node.search(type, 'fight')).toEqual([])
    expect(logs.filter(({ text }) => /ERROR|WARN|failed/u.test(text))).toEqual([])
  })
})

describe('films and TV shows', () => {
  it('with the same ID get different soul IDs, because TMDB numbers them separately', async () => {
    const { node } = createTestNode({ plugins: [createFilmPlugin(['550']).plugin] })

    const [movies, shows] = [await node.search('movies', 'x'), await node.search('shows', 'x')]

    expect(movies[0]?.id).toBe('550')
    expect(shows[0]?.id).toBe('550')
    expect(movies[0]?.soul_id).not.toBe(shows[0]?.soul_id)
  })

  it('do not change which plugins answer a search for music', async () => {
    const { node } = createTestNode({ plugins: [createFilmPlugin(['1']).plugin, MUSIC_PLUGIN] })

    expect((await node.search('artists', 'artist')).map(({ plugin_id }) => plugin_id)).toEqual(['music'])
    expect(await node.search('tracks', 'track')).toEqual([])
  })
})

describe('a node', () => {
  const FIGHT_CLUB = { genre_ids: [18], id: 550, original_language: 'en', original_title: 'Fight Club', overview: '', popularity: 1, poster_path: null, release_date: '1999-10-15', title: 'Fight Club', vote_average: 8, vote_count: 9 }

  const startTMDB = () => {
    const keys: (null | string)[] = []
    const server = Bun.serve({
      fetch: ({ url }) => {
        const { pathname, searchParams } = new URL(url)
        keys.push(searchParams.get('api_key'))
        return Response.json(pathname.startsWith('/3/genre/') ? { genres: [{ id: 18, name: 'Drama' }] } : { page: 1, results: [FIGHT_CLUB], total_pages: 1, total_results: 1 })
      },
      hostname: '127.0.0.1',
      port: 0,
    })
    return { keys, origin: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }
  }

  it('with TMDB_API_KEY finds films, announces the plugin and never prints the key', async () => {
    const tmdb = startTMDB()
    const peer = startPeer()
    const node = await runNode({ bootstrapPeers: [peer.hostname], env: { TMDB_API_KEY: V3_KEY }, tmdb: tmdb.origin })
    await node.finishesStartup()

    const results = await node.search('movies', 'fight club')
    const login = await peer.login
    await tmdb.stop()

    expect(results).toEqual([expect.objectContaining({ genres: ['Drama'], id: '550', name: 'Fight Club', plugin_id: 'TMDB' })])
    expect(tmdb.keys).toEqual([V3_KEY, V3_KEY])
    expect(JSON.stringify([...login])).toContain('TMDB')
    expect(node.output()).not.toContain(V3_KEY)
  })

  it('without TMDB_API_KEY starts as before, finds no films and still deletes old ones', async () => {
    const peer = startPeer()
    const node = await runNode({
      bootstrapPeers: [peer.hostname],
      prepareDatabase: sqlite => {
        const insert = sqlite.prepare(`INSERT INTO movies (address, confidence, external_urls, fetched_at, genres, id, image_url, name, original_language, original_name, overview, plugin_id, popularity, release_date, soul_id, vote_average, vote_count)
          VALUES ('0x0', 1, '{"tmdb":"https://www.themoviedb.org/movie/1"}', ?, '', ?, '', 'Fight', 'en', 'Fight', '', 'TMDB', 1, '', 'soul_1', 1, 1)`)
        insert.run(Date.now() - 181 * DAY_MS, 'old')
        insert.run(Date.now() - 179 * DAY_MS, 'recent')
      },
    })
    await node.finishesStartup()

    expect(await node.search('movies', 'fight')).toEqual([expect.objectContaining({ id: 'recent' })])
    expect(await node.search('shows', 'fight')).toEqual([])
    expect(node.queryDatabase('SELECT id FROM movies')).toEqual([{ id: 'recent' }])
    expect(JSON.stringify([...await peer.login])).not.toContain('TMDB')
    expect(node.output()).not.toContain('TMDB')
  })
})
