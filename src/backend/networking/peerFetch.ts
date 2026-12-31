const MAX_REDIRECTS = 3
const TIMEOUT_MS = 10_000
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** The URL that a peer redirects to. Throws unless it is on the same host and port, because only that destination was checked and counted. The default ports of HTTP and HTTPS count as the same. */
const resolveRedirect = (from: URL, location: null | string): URL => {
  if (!location) throw new Error('Refused redirect without a location')
  const to = URL.parse(location, from.href)
  if (!to) throw new Error('Refused redirect to an invalid location')
  if (to.protocol !== 'http:' && to.protocol !== 'https:') throw new Error('Refused redirect to a protocol other than HTTP(S)')
  if (to.username || to.password) throw new Error('Refused redirect with credentials')
  if (to.host !== from.host) throw new Error('Refused redirect to another host or port')
  return to
}

/** Sends a GET request to a peer and follows only redirects that stay on it. The time limit covers all redirects and reading the body. */
export const fetchPeer = async (
  peerUrl: string,
  headers: Record<string, string> = {},
  request: (url: string, init: RequestInit) => Promise<Response> = fetch
): Promise<Response> => {
  const signal = AbortSignal.timeout(TIMEOUT_MS)
  let url = new URL(peerUrl)
  for (let redirects = 0; ; redirects++) {
    const response = await request(url.href, { headers, redirect: 'manual', signal })
    if (!REDIRECT_STATUSES.has(response.status)) return response
    await response.body?.cancel()
    if (redirects === MAX_REDIRECTS) throw new Error(`Refused more than ${MAX_REDIRECTS} redirects`)
    url = resolveRedirect(url, response.headers.get('location'))
  }
}
