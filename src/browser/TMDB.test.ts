/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it, setSystemTime, spyOn } from 'bun:test'

import { type Answer, FIGHT_CLUB, neverAnswer, page, redirectTMDB, startTMDB, stopTMDB } from '../backend/testing/fakeTMDB'
import { captureLogs, closeTestNodes } from '../backend/testing/peerManager'
import { FREEKEYS } from './freekeys'
import { createHydrabase, TMDB } from './index'

const OWN_KEY = '0123456789abcdef0123456789abcdef'
const ANY_KEY = /[\da-f]{32}/iu

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  setSystemTime()
  await stopTMDB()
  await closeTestNodes()
})

interface Failure { message: string | undefined; /** Everything that a log could show of it. */ text: string }

const getFailure = async (search: Promise<unknown>): Promise<Failure> => {
  const failure: unknown = await search.then(() => undefined, (e: unknown) => e)
  return { message: failure instanceof Error ? failure.message : undefined, text: `${Bun.inspect(failure, { depth: Infinity })}${JSON.stringify(failure, Object.getOwnPropertyNames(failure ?? {}))}` }
}

const succeed: Answer = () => Response.json(page([]))
const refuse = (status: number, headers: Record<string, string> = {}): Answer => () => new Response(null, { headers, status })

/** Gives these answers to searches in turn, and the last one to all that follow. */
const startScripted = (...answers: [Answer, ...Answer[]]) => {
  const { requests } = startTMDB(url => ((answers.length > 1 ? answers.shift() : undefined) ?? answers[0])(url))
  return { getKeys: () => requests.map(({ key }) => key), requests }
}

/** Searches so often that it would get through all shared keys, even with a single one per search. */
const exhaust = async (tmdb: TMDB) => {
  const failures: Failure[] = []
  while (failures.length < FREEKEYS.length) failures.push(await getFailure(tmdb.searchMovies('x')))
  return failures
}

describe('the key of a website', () => {
  it('that TMDB refuses fails the search, without a shared key and without naming a setting that only nodes have', async () => {
    const { getKeys } = startScripted(refuse(401))

    const { message, text } = await getFailure(new TMDB(OWN_KEY).searchMovies('x'))

    expect(message).toBe('TMDB refused the key of this website (status 401)')
    expect(text).not.toContain(OWN_KEY)
    expect(getKeys()).toEqual([OWN_KEY])
  })

  it('that TMDB limits is waited for, without a shared key', async () => {
    const { getKeys } = startScripted(refuse(429, { 'Retry-After': '0' }), succeed)

    expect(await new TMDB(OWN_KEY).searchMovies('x')).toEqual([])

    expect(getKeys()).toEqual([OWN_KEY, OWN_KEY])
  })

  it('that is empty, as from a setting that somebody forgot, does not turn into a shared key', async () => {
    const { requests } = startScripted(refuse(401))

    expect((await getFailure(new TMDB('').searchMovies('x'))).message).toContain('401')

    expect(requests).toEqual([expect.objectContaining({ key: null })])
  })
})

describe('the shared keys', () => {
  it('serve a website without a key, which stays with one for as long as that works', async () => {
    const { getKeys } = startScripted(() => Response.json(page([FIGHT_CLUB], 1, 2)))
    const tmdb = new TMDB()

    expect(await tmdb.searchMovies('fight club')).toEqual([expect.objectContaining({ genres: ['Drama', 'Thriller'], name: 'Fight Club' })])
    await tmdb.searchMovies('fight club')

    expect(getKeys().length).toBeGreaterThan(3)
    expect(new Set(getKeys()).size).toBe(1)
    expect(FREEKEYS).toContain(String(getKeys()[0]))
  })

  it('are spread over pages, because each starts with a random one', async () => {
    const { getKeys } = startScripted(succeed)

    // Misses one of the keys less often than once in a billion runs
    for (let i = 0; i < 20; i++) await Promise.all(Array.from({ length: 25 }, () => new TMDB().searchMovies('x')))

    expect(new Set(getKeys())).toEqual(new Set(FREEKEYS))
  })

  it.each([
    { headers: {}, problem: 'refuses', status: 401 },
    { headers: { 'Retry-After': '3600' }, problem: 'limits', status: 429 },
    { headers: { 'Retry-After': '0' }, problem: 'limits for no time at all', status: 429 },
  ])('replace one that TMDB $problem at once, also for later searches', async ({ headers, status }) => {
    const { getKeys } = startScripted(refuse(status, headers), succeed)
    const tmdb = new TMDB()

    expect(await tmdb.searchMovies('x')).toEqual([])
    await tmdb.searchMovies('x')

    const [turnedDown, replacement, later] = getKeys()
    expect(replacement).not.toBe(turnedDown)
    expect([later, getKeys().length]).toEqual([replacement, 3])
  })

  it('are given up on by a search after two retries, each with another key', async () => {
    const { getKeys } = startScripted(refuse(401), refuse(429), refuse(401))

    expect((await getFailure(new TMDB().searchMovies('x'))).message).toBe('TMDB turned down 3 shared keys (last with status 401)')

    expect(getKeys()).toHaveLength(3)
    expect(new Set(getKeys()).size).toBe(3)
  })

  it('share those two retries between all requests of a search, which keeps the results it has', async () => {
    const { requests } = startScripted(refuse(429), refuse(429), () => Response.json(page([FIGHT_CLUB], 1, 3)), refuse(429))

    expect(await new TMDB().searchMovies('fight club')).toHaveLength(1)

    expect(requests.filter(({ path }) => path === '/3/search/movie').map(({ query }) => query['page'])).toEqual(['1', '1', '1', '2'])
  })

  it('count the genre names of a search towards its retries', async () => {
    const { requests } = startTMDB(() => Response.json(page([FIGHT_CLUB])), refuse(401))

    expect(await new TMDB().searchMovies('fight club')).toEqual([expect.objectContaining({ genres: [] })])

    expect(requests.filter(({ path }) => path.startsWith('/3/genre/'))).toHaveLength(3)
  })

  it('are each tried once at most when TMDB refuses all of them, and then no more', async () => {
    const { getKeys } = startScripted(refuse(401))
    const tmdb = new TMDB()

    const failures = await exhaust(tmdb)

    expect(getKeys().sort()).toEqual([...FREEKEYS].sort())
    expect(failures.at(-1)?.message).toBe('TMDB turns down all shared keys for now')
  })

  it('come back once TMDB no longer limits them, but not once it refused them', async () => {
    const now = Date.now()
    setSystemTime(now)
    const [revoked] = FREEKEYS
    const { requests } = startTMDB(url => refuse(url.searchParams.get('api_key') === revoked ? 401 : 429, { 'Retry-After': '60' })(url))
    const tmdb = new TMDB()
    await exhaust(tmdb)
    expect(requests).toHaveLength(FREEKEYS.length)

    setSystemTime(now + 60_000)
    await exhaust(tmdb)

    expect(requests.slice(FREEKEYS.length).map(({ key }) => String(key)).sort()).toEqual(FREEKEYS.filter(key => key !== revoked).sort())
  })

  it('are not used up by a connection that fails', async () => {
    redirectTMDB('http://127.0.0.1:1')
    const sent = spyOn(globalThis, 'fetch')
    cleanups.push(() => { sent.mockRestore() })
    const tmdb = new TMDB()

    expect((await getFailure(tmdb.searchMovies('x'))).message).toStartWith('The connection to TMDB failed')
    expect(sent).toHaveBeenCalledTimes(1)
    const key = new URL(String(sent.mock.calls[0]?.[0])).searchParams.get('api_key')

    const { getKeys } = startScripted(succeed)
    await tmdb.searchMovies('x')
    expect(getKeys()).toEqual([key])
  })

  it.each([500, 502, 503, 404])('are not used up by status %i', async status => {
    const { getKeys } = startScripted(refuse(status), succeed)
    const tmdb = new TMDB()

    expect((await getFailure(tmdb.searchMovies('x'))).message).toBe(`TMDB answered with status ${status}`)
    expect(getKeys()).toHaveLength(1)

    await tmdb.searchMovies('x')
    expect(new Set(getKeys()).size).toBe(1)
  })

  it('appear in no error, no log and not in the plugin itself', async () => {
    const logs = captureLogs()
    startTMDB(() => Response.json(page([FIGHT_CLUB])), refuse(401))
    const tmdb = new TMDB()
    await tmdb.searchMovies('x')
    redirectTMDB('http://127.0.0.1:1')
    const failures = [await getFailure(tmdb.searchMovies('x'))]
    startScripted(refuse(401))
    failures.push(...await exhaust(tmdb))

    const shown = [...failures.map(({ text }) => text), ...logs.map(({ text }) => text), Bun.inspect(tmdb, { depth: Infinity }), JSON.stringify(tmdb)]
    expect(logs).not.toEqual([])
    expect(shown.filter(text => ANY_KEY.test(text))).toEqual([])
  })
})

describe('a request of the website itself', () => {
  const PEOPLE = { results: [{ id: 287, media_type: 'person', name: 'Brad Pitt' }], total_pages: 1 }

  it.each(['search/multi', '/search/multi'])('to %s gets the JSON of TMDB as it is, with the key that a search has', async path => {
    const { requests } = startScripted(refuse(401), succeed, () => Response.json(PEOPLE))
    const tmdb = new TMDB()
    await tmdb.searchMovies('x')

    expect(await tmdb.request(path, { page: '2', query: 'brad & pitt' })).toEqual(PEOPLE)

    expect(requests.at(-1)).toEqual({ authorization: null, key: String(requests[1]?.key), path: '/3/search/multi', query: { page: '2', query: 'brad & pitt' } })
  })

  it('moves on to another shared key as a search does, with retries of its own, and says when it gives up', async () => {
    const { getKeys } = startScripted(refuse(401), refuse(429), () => Response.json(PEOPLE), refuse(429))
    const tmdb = new TMDB()

    expect(await tmdb.request('search/multi')).toEqual(PEOPLE)
    const { message, text } = await getFailure(tmdb.request('search/multi'))

    expect(message).toBe('TMDB turned down 3 shared keys (last with status 429)')
    expect(text).not.toMatch(ANY_KEY)
    expect(getKeys()).toHaveLength(6)
  })

  it('uses only the key of the website if there is one', async () => {
    const { getKeys } = startScripted(refuse(401))

    expect((await getFailure(new TMDB(OWN_KEY).request('search/multi'))).message).toBe('TMDB refused the key of this website (status 401)')

    expect(getKeys()).toEqual([OWN_KEY])
  })

  const refuseWithCode = (code: number): Answer => () => Response.json({ status_code: code, status_message: 'No', success: false }, { status: 401 })

  // Otherwise a few requests for something that needs a login would cost the page every shared key
  it('keeps the key if TMDB refuses only the user, not the key', async () => {
    const { getKeys } = startScripted(refuseWithCode(3), refuseWithCode(17), succeed)
    const tmdb = new TMDB()

    expect((await getFailure(tmdb.request('account'))).message).toBe('TMDB answered with status 401')
    expect((await getFailure(new TMDB(OWN_KEY).request('account'))).message).toBe('TMDB answered with status 401')
    await tmdb.searchMovies('x')

    const [first, own, last] = getKeys()
    expect(own).toBe(OWN_KEY)
    expect(last).toBe(first)
  })

  it.each([7, 10])('replaces a shared key that TMDB refuses with code %i, which is about the key', async code => {
    const { getKeys } = startScripted(refuseWithCode(code), () => Response.json(PEOPLE))

    expect(await new TMDB().request('search/multi')).toEqual(PEOPLE)

    expect(new Set(getKeys()).size).toBe(2)
  })

  it('has the time limit of a search', async () => {
    startTMDB(neverAnswer)

    expect((await getFailure(new TMDB(OWN_KEY, 100).request('search/multi'))).message).toBe('TMDB did not answer within 0.1 s')
  })

  // TMDB would get some of these without a key, and refuse them as if the key were wrong
  it.each(['', 'search/multi?query=x', 'search/multi#x', '../4/list/1', 'https://example.com/', '//example.com'])('is not sent to %p, which is no path of the API', async path => {
    const { requests } = startScripted(succeed)

    expect((await getFailure(new TMDB().request(path))).message).toContain('search/multi')

    expect(requests).toEqual([])
  })
})

describe('the recommendation to get a key', () => {
  const open = async (...plugins: TMDB[]) => {
    const warnings: string[] = []
    const db = await createHydrabase({ onWarning: message => warnings.push(message), plugins })
    cleanups.push(() => db.close())
    return { db, warnings }
  }

  it('comes once for every time that a website without one opens Hydrabase, however often it searches', async () => {
    redirectTMDB('http://127.0.0.1:1')
    const tmdb = new TMDB()
    const { db, warnings } = await open(tmdb)
    expect(warnings).toEqual([expect.stringContaining("new TMDB('your key')")])

    for (const query of ['fight', 'dune']) expect(await db.search('movies', query)).toEqual([])

    const failure = expect.stringContaining('searchMovies() failed: The connection to TMDB failed')
    expect(warnings).toEqual([expect.stringContaining("new TMDB('your key')"), failure, failure])
    expect(warnings.filter(warning => ANY_KEY.test(warning))).toEqual([])
    expect((await open(tmdb)).warnings).toEqual(warnings.slice(0, 1))
  })

  it('does not reach a website that has one, or that does not use TMDB', async () => {
    expect((await open(new TMDB(OWN_KEY))).warnings).toEqual([])
    expect((await open()).warnings).toEqual([])
  })
})
