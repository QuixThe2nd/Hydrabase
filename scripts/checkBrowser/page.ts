import assert from 'node:assert/strict'
import { join } from 'node:path'
import * as z from 'zod'

import type { HydrabaseOptions } from '../../src/browser/page'

import { answerGenres, FIGHT_CLUB, page as toResults } from '../../src/backend/testing/fakeTMDB'
import { type Browser, openTab } from './chromium'

/** A picture of one pixel. */
const POSTER = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const JAVASCRIPT = { headers: { 'content-type': 'text/javascript' } }

interface Website {
  /** Its TMDB knows only these. */
  readonly films: { id: number; title?: string }[]
  /** The directory with the built library. */
  readonly library: string
  /** If given, it has no TMDB key of its own, and its TMDB refuses this many of the shared ones before it accepts one. */
  readonly refusedKeys?: number
  /** All that its pages may connect to, as in a Content-Security-Policy. */
  readonly servers: string[]
}

/** Answers everything but the API of TMDB. */
const answerFile = ({ href, origin }: URL, library: string, csp: string) => {
  if (href === 'http://localhost/') return new Response('<!doctype html><title>Films</title>', { headers: { 'content-security-policy': csp, 'content-type': 'text/html' } })
  if (href === 'http://localhost/hydrabase.js') return new Response(Bun.file(join(library, 'index.js')), JAVASCRIPT)
  if (href === 'http://localhost/ui.js') return new Response(Bun.file(join(library, 'ui.js')), JAVASCRIPT)
  if (origin === 'https://image.tmdb.org') return new Response(POSTER, { headers: { 'content-type': 'image/png' } })
  return new Response(null, { status: 404 })
}

/** Opens a website with the built library. */
export const openPage = async (browser: Browser, { films, library, refusedKeys, servers }: Website) => {
  // Nothing that evaluates text as code, which strict websites forbid
  const csp = `default-src 'none'; script-src 'self'; img-src https://image.tmdb.org; connect-src https://api.themoviedb.org ${servers.join(' ')}`
  const keys: string[] = []
  const queries: string[] = []
  const { evaluate, logs, press } = await openTab(browser, 'http://localhost/', url => {
    if (url.origin !== 'https://api.themoviedb.org') return answerFile(url, library, csp)
    keys.push(url.searchParams.get('api_key') ?? '')
    if (keys.length <= (refusedKeys ?? 0)) return Response.json({ status_code: 7, status_message: 'Invalid API key: You must be granted a valid key.', success: false }, { status: 401 })
    if (url.pathname.startsWith('/3/genre/')) return answerGenres(url)
    queries.push(url.searchParams.get('query') ?? '')
    return Response.json(toResults(films.map(film => ({ ...FIGHT_CLUB, ...film }))))
  })
  assert.deepEqual(await evaluate(`(async () => {
    const before = new Set(Reflect.ownKeys(window))
    const library = await import('/hydrabase.js')
    const added = Reflect.ownKeys(window).filter(name => !before.has(name)).map(String)
    Object.assign(window, { library, warnings: [] })
    return added
  })()`), [], 'The import changed the page')

  return {
    evaluate,
    join: (room: string, options: Omit<HydrabaseOptions, 'onWarning' | 'plugins' | 'room'>) => evaluate(`(async () => {
      warnings.length = 0
      window.tmdb = new library.TMDB(${refusedKeys === undefined ? "'0123456789abcdef0123456789abcdef'" : ''})
      window.db = await library.createHydrabase({
        ...${JSON.stringify({ ...options, room })},
        onWarning: warning => { warnings.push(warning) },
        plugins: [tmdb],
      })
    })()`),
    /** The key of each request that its TMDB got. */
    keys,
    leave: () => evaluate('db.close()'),
    logs,
    peerCount: async () => z.number().parse(await evaluate('db.peerCount')),
    press,
    /** All that its TMDB was asked, by this page for itself and for others. */
    queries,
    /** What its TMDB plugin gets for a request of the website itself. */
    request: (path: string, query: Record<string, string>) => evaluate(`tmdb.request(${JSON.stringify(path)}, ${JSON.stringify(query)})`),
    search: async (query: string) => z.array(z.object({ address: z.string(), id: z.string(), name: z.string() }))
      .parse(await evaluate(`db.search('movies', ${JSON.stringify(query)})`))
      .map(({ address, id, name }) => ({ id, isReceived: address !== '0x0', name })),
    warnings: async () => z.array(z.string()).parse(await evaluate('warnings')),
  }
}
