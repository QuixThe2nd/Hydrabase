/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it, setSystemTime } from 'bun:test'

import { type Answer, FIGHT_CLUB, neverAnswer, page, redirectTMDB, startTMDB, stopTMDB } from '../../testing/fakeTMDB'
import { captureLogs, closeTestNodes } from '../../testing/peerManager'
import { SafeMetadataPlugin } from '../SafeMetadataPlugin'
import TMDB, { createTMDB } from './TMDB'

const V3_KEY = '0123456789abcdef0123456789abcdef'
const V4_TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ0ZXN0In0.c2lnbmF0dXJlLW9mLWEtdGVzdA'

afterEach(async () => {
  setSystemTime()
  await stopTMDB()
  await closeTestNodes()
})

/** What the plugin throws, as every log that is given the error would show it. */
const getFailure = async (search: Promise<unknown>) => {
  const failure: unknown = await search.then(() => undefined, (e: unknown) => e)
  return { message: failure instanceof Error ? failure.message : undefined, text: `${Bun.inspect(failure, { depth: Infinity })}${JSON.stringify(failure, Object.getOwnPropertyNames(failure ?? {}))}` }
}

describe('failures', () => {
  it('name the setting to fix when TMDB refuses the key', async () => {
    const { requests } = startTMDB(() => Response.json({ status_code: 7, status_message: 'Invalid API key: You must be granted a valid key.', success: false }, { status: 401 }))

    const { message } = await getFailure(new TMDB(V3_KEY).searchMovies('x'))

    expect(message).toContain('TMDB_API_KEY')
    expect(message).toContain('401')
    expect(requests).toHaveLength(1)
  })

  it.each([
    { answer: () => new Response('<html>'), problem: 'malformed JSON', says: 'malformed JSON' },
    { answer: () => Response.json({ results: 'none' }), problem: 'JSON of another shape', says: 'unexpected' },
    { answer: () => new Response('down', { status: 502 }), problem: 'an error status', says: '502' },
  ])('say what was wrong with the answer: $problem', async ({ answer, says }) => {
    startTMDB(answer)

    expect((await getFailure(new TMDB(V3_KEY).searchMovies('x'))).message).toContain(says)
  })

  it('end a search that TMDB does not answer in time', async () => {
    startTMDB(neverAnswer)

    expect((await getFailure(new TMDB(V3_KEY, 100).searchMovies('x'))).message).toBe('TMDB did not answer within 0.1 s')
  })

  it('end a search whose answer stops halfway', async () => {
    startTMDB(() => new Response(new ReadableStream({ start: controller => { controller.enqueue(new TextEncoder().encode('{"results":[')) } })))

    expect((await getFailure(new TMDB(V3_KEY, 100).searchMovies('x'))).message).toBe('TMDB did not answer within 0.1 s')
  })
})

describe('the rate limit', () => {
  /** Refuses the first `refusals` searches. */
  const startLimited = (retryAfter: string | undefined, refusals = 1) => {
    let left = refusals
    const times: number[] = []
    const tmdb = startTMDB(() => {
      times.push(performance.now())
      return left-- > 0 ? new Response('', { headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter }, status: 429 }) : Response.json(page([FIGHT_CLUB]))
    })
    return { ...tmdb, times }
  }

  it.each([
    { how: 'as seconds', retryAfter: () => '1' },
    { how: 'as a date', retryAfter: () => new Date(Date.now() + 2_000).toUTCString() },
    { how: 'not at all', retryAfter: () => undefined },
    { how: 'as nonsense', retryAfter: () => 'soon' },
  ])('is waited out before asking again when TMDB says how long $how', async ({ retryAfter }) => {
    const { times } = startLimited(retryAfter())

    expect(await new TMDB(V3_KEY).searchMovies('x')).toHaveLength(1)

    const [first = 0, second = 0] = times
    expect(times).toHaveLength(2)
    expect(second - first).toBeGreaterThan(900)
    expect(second - first).toBeLessThan(5_000)
  })

  it('is not waited out if that takes too long, and no request is sent until then', async () => {
    const { countSearches } = startLimited('3600')
    const plugin = new TMDB(V3_KEY)

    expect((await getFailure(plugin.searchMovies('x'))).message).toContain('3600 s')
    expect((await getFailure(plugin.searchShows('x'))).message).toContain('limiting requests')
    expect(countSearches()).toBe(1)
    setSystemTime(Date.now() + 3_601_000)

    expect(await plugin.searchMovies('x')).toHaveLength(1)
  })

  it('fails the search if TMDB refuses the repeated request too', async () => {
    const { countSearches } = startLimited('0', Infinity)

    expect((await getFailure(new TMDB(V3_KEY).searchMovies('x'))).message).toContain('429')
    expect(countSearches()).toBe(2)
  })

  it('cannot keep a search waiting past its own time limit', async () => {
    const { countSearches } = startLimited('4', Infinity)
    const start = performance.now()

    expect((await getFailure(new TMDB(V3_KEY, 200).searchMovies('x'))).message).toBe('TMDB did not answer within 0.2 s')
    expect(performance.now() - start).toBeLessThan(3_000)
    expect(countSearches()).toBe(1)
  })
})

describe('the key', () => {
  it('is sent as a parameter if it is a v3 key, and as a header if it is a v4 token', async () => {
    const { requests } = startTMDB(() => Response.json(page([FIGHT_CLUB])))

    await new TMDB(V3_KEY).searchMovies('x')
    await new TMDB(V4_TOKEN).searchMovies('x')

    expect(requests.map(({ authorization, key }) => ({ authorization, key }))).toEqual([
      ...Array.from({ length: 2 }, () => ({ authorization: null, key: V3_KEY })),
      ...Array.from({ length: 2 }, () => ({ authorization: `Bearer ${V4_TOKEN}`, key: null })),
    ])
  })

  it.each([
    { description: 'v3 key', key: V3_KEY },
    { description: 'v4 token', key: V4_TOKEN },
  ])('and the search stay out of errors and logs, whatever goes wrong: $description', async ({ key }) => {
    const query = 'secretquery'
    const echo: Answer = url => Response.json({ status_message: `Invalid key ${key} for ${url.href}` }, { status: 401 })
    const problems: Record<string, () => unknown> = {
      'limited': () => startTMDB(url => new Response(url.href, { headers: { 'Retry-After': '600' }, status: 429 })),
      'malformed': () => startTMDB(url => new Response(`{ ${url.href}`)),
      'refused': () => startTMDB(echo),
      'silent': () => startTMDB(neverAnswer),
      // Nothing listens on port 1. Bun adds the URL of the request to this error.
      'unreachable': () => { redirectTMDB('http://127.0.0.1:1') },
      'without genres': () => startTMDB(() => Response.json(page([FIGHT_CLUB])), echo),
    }
    const logs = captureLogs()
    for (const [problem, start] of Object.entries(problems)) {
      start()
      const plugin = new TMDB(key, 200)
      const { text } = await getFailure(plugin.searchMovies(query))
      logs.splice(0)
      await new SafeMetadataPlugin(plugin).searchMovies(query)

      expect(logs.length, problem).toBeGreaterThan(0)
      for (const secret of [key, query]) expect([text, ...logs.map(log => log.text)].filter(entry => entry.includes(secret)), problem).toEqual([])
      expect(Bun.inspect(plugin, { depth: Infinity }), problem).not.toContain(key)
    }
  })

  it.each([
    { key: undefined, what: 'missing' },
    { key: '', what: 'empty' },
    { key: ' \n', what: 'blank' },
  ])('that is $what leaves the plugin switched off without a word', ({ key }) => {
    const logs = captureLogs()

    expect(createTMDB(key)).toEqual([])
    expect(logs).toEqual([])
  })

  it('may be surrounded by whitespace', async () => {
    const { requests } = startTMDB(() => Response.json(page([])))

    for (const plugin of createTMDB(` ${V3_KEY}\n`)) await plugin.searchMovies('x')

    expect(requests.map(({ key }) => key)).toEqual([V3_KEY])
  })

  it('that no request could carry switches the plugin off with a warning that does not repeat it', () => {
    const logs = captureLogs()

    expect(createTMDB(`${V4_TOKEN}\nsecond line`)).toEqual([])

    expect(logs.find(({ sink, text }) => sink === 'console' && text.includes('TMDB_API_KEY'))).toBeDefined()
    expect(logs.filter(({ text }) => text.includes(V4_TOKEN))).toEqual([])
  })
})
