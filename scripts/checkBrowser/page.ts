import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'

import type { HydrabaseOptions } from '../../src/browser/page'

import { answerGenres, FIGHT_CLUB, page as toResults } from '../../src/backend/testing/fakeTMDB'
import { type Browser, openTab } from './chromium'

interface Website {
  /** Its TMDB knows only these. */
  readonly films: { id: number; title?: string }[]
  /** The directory with the built library. */
  readonly library: string
  /** All that its pages may connect to, as in a Content-Security-Policy. */
  readonly servers: string[]
}

/** Opens a website with the built library. */
export const openPage = async (browser: Browser, { films, library, servers }: Website) => {
  // Nothing that evaluates text as code, which strict websites forbid
  const csp = `default-src 'none'; script-src 'self'; connect-src https://api.themoviedb.org ${servers.join(' ')}`
  const script = await readFile(join(library, 'index.js'), 'utf8')
  const queries: string[] = []
  const { evaluate, logs } = await openTab(browser, 'http://localhost/', url => {
    if (url.href === 'http://localhost/') return new Response('<!doctype html><title>Films</title>', { headers: { 'content-security-policy': csp, 'content-type': 'text/html' } })
    if (url.href === 'http://localhost/hydrabase.js') return new Response(script, { headers: { 'content-type': 'text/javascript' } })
    if (url.origin !== 'https://api.themoviedb.org') return new Response(null, { status: 404 })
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
      window.db = await library.createHydrabase({
        ...${JSON.stringify({ ...options, room })},
        onWarning: warning => { warnings.push(warning) },
        plugins: [new library.TMDB('0123456789abcdef0123456789abcdef')],
      })
    })()`),
    leave: () => evaluate('db.close()'),
    logs,
    peerCount: async () => z.number().parse(await evaluate('db.peerCount')),
    /** All that its TMDB was asked, by this page for itself and for others. */
    queries,
    search: async (query: string) => z.array(z.object({ address: z.string(), id: z.string(), name: z.string() }))
      .parse(await evaluate(`db.search('movies', ${JSON.stringify(query)})`))
      .map(({ address, id, name }) => ({ id, isReceived: address !== '0x0', name })),
    warnings: async () => z.array(z.string()).parse(await evaluate('warnings')),
  }
}
