import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'

import { Trace } from '../../utils/trace'
import { askHost } from './http'
import { fetchPeer } from './peerFetch'

const PEER_URL = 'http://peer.example:4545/auth'

const redirectTo = (location?: string, status = 302) => new Response(null, { headers: location === undefined ? {} : { location }, status })

/** Answers the requests with these responses in order. */
const respondWith = (...responses: Response[]) => mock<(url: string, init: RequestInit) => Promise<Response>>(() => {
  const response = responses.shift()
  return response ? Promise.resolve(response) : Promise.reject(new Error('Unexpected request'))
})

afterEach(() => mock.restore())

describe('fetchPeer redirects', () => {
  it.each([301, 302, 303, 307, 308])('follows a relative location after status %i with the same headers', async status => {
    const request = respondWith(redirectTo('/v2/auth?full=1', status), new Response('identity'))

    const response = await fetchPeer(PEER_URL, { 'x-test': 'kept' }, request)

    expect(await response.text()).toBe('identity')
    expect(request.mock.calls.map(([url]) => url)).toEqual([PEER_URL, 'http://peer.example:4545/v2/auth?full=1'])
    for (const [, init] of request.mock.calls) expect(init).toMatchObject({ headers: { 'x-test': 'kept' }, redirect: 'manual' })
  })

  it.each([
    [PEER_URL, 'http://PEER.example:4545/next', 'http://peer.example:4545/next'],
    [PEER_URL, 'https://peer.example:4545/auth', 'https://peer.example:4545/auth'],
    ['http://peer.example:80/auth', 'https://peer.example/auth', 'https://peer.example/auth'],
  ])('follows %s to %s on the same host', async (from, location, expected) => {
    const request = respondWith(redirectTo(location), new Response('identity'))

    await fetchPeer(from, {}, request)

    expect(request.mock.calls[1]?.[0]).toBe(expected)
  })

  it.each([
    ['another hostname', 'http://other.example:4545/auth', 'another host or port'],
    ['another hostname without a protocol', '//other.example:4545/auth', 'another host or port'],
    ['another port', 'http://peer.example:4546/auth', 'another host or port'],
    ['credentials', 'http://user:secret@peer.example:4545/auth', 'credentials'],
    ['a username', 'http://user@peer.example:4545/auth', 'credentials'],
    ['another protocol', 'ftp://peer.example:4545/auth', 'protocol'],
    ['an invalid location', 'http://[invalid', 'invalid location'],
    ['an empty location', '', 'without a location'],
    ['no location', undefined, 'without a location'],
  ])('does not follow a redirect with %s', async (_name, location, reason) => {
    const request = respondWith(redirectTo(location))

    await expect(fetchPeer(PEER_URL, {}, request)).rejects.toThrow(reason)
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('checks every redirect, not only the first one', async () => {
    const request = respondWith(redirectTo('/next'), redirectTo('http://other.example:4545/auth'))

    await expect(fetchPeer(PEER_URL, {}, request)).rejects.toThrow('another host or port')
    expect(request).toHaveBeenCalledTimes(2)
  })
})

describe('fetchPeer limits', () => {
  it('follows three redirects but not a fourth one', async () => {
    const hops = () => ['/1', '/2', '/3'].map(location => redirectTo(location))
    const allowed = respondWith(...hops(), new Response('identity'))
    const refused = respondWith(...hops(), redirectTo('/4'))

    expect(await (await fetchPeer(PEER_URL, {}, allowed)).text()).toBe('identity')
    await expect(fetchPeer(PEER_URL, {}, refused)).rejects.toThrow('more than 3 redirects')
    expect(refused).toHaveBeenCalledTimes(4)
  })

  it('applies one time limit to the whole chain', async () => {
    const controller = new AbortController()
    const timeout = spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
    const signals: unknown[] = []
    const request = (_url: string, { signal }: RequestInit): Promise<Response> => {
      signals.push(signal)
      if (signals.length < 3) return Promise.resolve(redirectTo('/next'))
      const { promise, reject } = Promise.withResolvers<Response>()
      signal?.addEventListener('abort', () => reject(new Error('Timed out')))
      controller.abort()
      return promise
    }

    await expect(fetchPeer(PEER_URL, {}, request)).rejects.toThrow('Timed out')
    expect(timeout).toHaveBeenCalledTimes(1)
    expect(signals).toHaveLength(3)
    expect(signals.every(signal => signal === controller.signal)).toBe(true)
  })

  it.each([200, 304, 403])('returns a response with status %i unchanged', async status => {
    const response = new Response(null, { headers: { location: '/ignored' }, status })

    expect(await fetchPeer(PEER_URL, {}, respondWith(response))).toBe(response)
  })
})

it('reports a refused redirect as a failed identity request', async () => {
  const request = respondWith(redirectTo('http://other.example:4545/auth'))
  spyOn(globalThis, 'fetch').mockImplementation(request as unknown as typeof fetch)

  expect(await askHost('peer.example:4545', Trace.start('Test redirect', true, true))).toEqual([500, 'Refused redirect to another host or port'])
  expect(request).toHaveBeenCalledTimes(1)
})
