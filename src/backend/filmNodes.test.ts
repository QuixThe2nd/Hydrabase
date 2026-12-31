import { afterEach, describe, expect, it } from 'bun:test'

import { BREAKING_BAD, FIGHT_CLUB, page, startTMDB, stopTMDB } from './testing/fakeTMDB'
import { runNode, stopAll } from './testing/runNode'

const DAY_MS = 86_400_000
const KEYS = { answering: '0123456789abcdef0123456789abcdef', asking: 'fedcba9876543210fedcba9876543210' }

/** Two nodes whose TMDBs return the same first film or TV show, with other votes. Only the TMDB of the answering one returns a second. */
const startNodes = async (dialer: 'answering' | 'asking') => {
  const run = async (name: keyof typeof KEYS, extra: number[], bootstrapPeers: string[]) => {
    const tmdb = startTMDB(({ pathname }) => {
      const film = { ...pathname.endsWith('/movie') ? FIGHT_CLUB : BREAKING_BAD, vote_count: extra.length }
      return Response.json(page([film, ...extra.map(id => ({ ...film, id }))]))
    })
    const node = await runNode({
      bootstrapPeers,
      env: { TMDB_API_KEY: KEYS[name] },
      prepareDatabase: sqlite => {
        if (name === 'answering') sqlite.prepare(`INSERT INTO movies (address, confidence, external_urls, fetched_at, genres, id, image_url, name, original_language, original_name, overview, plugin_id, popularity, release_date, soul_id, vote_average, vote_count)
          VALUES ('0x0', 1, '{"tmdb":"https://www.themoviedb.org/movie/1"}', ?, '', 'saved', '', 'Fight Club Day', 'en', 'Fight Club Day', '', 'TMDB', 1, '', 'soul_1', 1, 1)`).run(Date.now() - 100 * DAY_MS)
      },
      tmdb: tmdb.origin,
    })
    await node.finishesStartup()
    return { node, tmdb }
  }
  const dialed = dialer === 'asking' ? await run('answering', [2], []) : await run('asking', [], [])
  const dialing = dialer === 'asking' ? await run('asking', [], [dialed.node.hostname]) : await run('answering', [2], [dialed.node.hostname])
  await dialing.node.connectsTo(dialed.node.hostname)
  await dialed.node.connectsTo(dialing.node.hostname)
  return dialer === 'asking' ? { answering: dialed, asking: dialing } : { answering: dialing, asking: dialed }
}

const readTimes = ({ queryDatabase }: { queryDatabase: (query: string) => unknown[] }, table: string, source: 'own' | 'peers') => queryDatabase(`SELECT fetched_at, id FROM ${table} WHERE address ${source === 'own' ? '=' : '!='} '0x0' ORDER BY id`)

afterEach(async () => {
  await stopAll()
  await stopTMDB()
})

describe.each(['asking', 'answering'] as const)('two nodes with TMDB, of which the %s one connected', dialer => {
  it('exchange films and TV shows with the time they were fetched, and no key', async () => {
    const { answering, asking } = await startNodes(dialer)

    const movies = await asking.node.search('movies', 'fight club')
    const shows = await asking.node.search('shows', 'breaking bad')

    expect(movies).toHaveLength(3)
    expect(movies).toEqual(expect.arrayContaining(['2', '550', 'saved'].map(id => expect.objectContaining({ id, plugin_id: 'TMDB' }))))
    expect(shows).toHaveLength(2)
    expect(shows).toEqual(expect.arrayContaining(['2', '1396'].map(id => expect.objectContaining({ id, plugin_id: 'TMDB' }))))
    for (const table of ['movies', 'shows']) {
      expect(readTimes(asking.node, table, 'own')).toHaveLength(1)
      expect(readTimes(asking.node, table, 'peers')).toEqual(readTimes(answering.node, table, 'own'))
      expect(readTimes(answering.node, table, 'peers')).toEqual([])
    }
    expect([asking.tmdb.countSearches(), answering.tmdb.countSearches()]).toEqual([2, 2])
    for (const { node } of [asking, answering]) for (const key of Object.values(KEYS)) {
      expect(node.output()).not.toContain(key)
      expect(JSON.stringify([movies, shows])).not.toContain(key)
    }
  })
})

it('a node without TMDB gets no films from a node with it, and causes no request to TMDB', async () => {
  const tmdb = startTMDB(() => Response.json(page([FIGHT_CLUB])))
  const answering = await runNode({ env: { TMDB_API_KEY: KEYS.answering }, tmdb: tmdb.origin })
  await answering.finishesStartup()
  const plain = await runNode({ bootstrapPeers: [answering.hostname] })
  await plain.finishesStartup()
  await plain.connectsTo(answering.hostname)
  await answering.connectsTo(plain.hostname)

  expect(await plain.search('movies', 'fight club')).toEqual([])
  expect(tmdb.requests).toEqual([])
  expect(await answering.search('movies', 'fight club')).toEqual([expect.objectContaining({ id: '550' })])
  expect(readTimes(plain, 'movies', 'peers')).toEqual([])
})
