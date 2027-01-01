import { afterEach, describe, expect, it } from 'bun:test'

import { startTMDB, stopTMDB } from '../backend/testing/fakeTMDB'
import { TMDB } from './index'

const OWN_KEY = '0123456789abcdef0123456789abcdef'

afterEach(stopTMDB)

/** What a search throws, as everything that is given the error would show it. */
const getFailure = async (search: Promise<unknown>) => {
  const failure: unknown = await search.then(() => undefined, (e: unknown) => e)
  return { message: failure instanceof Error ? failure.message : undefined, text: `${Bun.inspect(failure, { depth: Infinity })}${JSON.stringify(failure, Object.getOwnPropertyNames(failure ?? {}))}` }
}

describe('the key of a website', () => {
  it('that TMDB refuses fails the search, without naming a setting that only nodes have', async () => {
    const { requests } = startTMDB(() => new Response(null, { status: 401 }))

    const { message, text } = await getFailure(new TMDB(OWN_KEY).searchMovies('x'))

    expect(message).toBe('TMDB refused the key of this website (status 401)')
    expect(text).not.toContain(OWN_KEY)
    expect(requests.map(({ key }) => key)).toEqual([OWN_KEY])
  })
})
