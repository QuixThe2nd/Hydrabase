import type { Config } from '../../types/hydrabase'
import type { Account } from '../crypto/Account'
import type PeerManager from '../PeerManager'

import { debug, logContext } from '../../utils/log'
import { Trace } from '../../utils/trace'
import { type Auth, AuthSchema, type Identity, proveServer, verifyServer } from '../protocol/HIP1_Identity'
import { serveStaticFile } from '../webui'
import { authenticatedPeers } from './authenticatedPeers'
import { fetchPeer } from './peerFetch'
import { describeInvalidHostname, isLocalHost, isPeerHostname } from './utils'
import { handleConnection, websocketHandlers } from './ws/server'

const parseHost = (hostname: `${string}:${number}`): string => {
  const separatorIndex = hostname.lastIndexOf(':')
  if (separatorIndex === -1) return hostname
  return hostname.slice(0, separatorIndex)
}

const isLocalRouteHostname = (hostname: `${string}:${number}`): boolean => isLocalHost(parseHost(hostname))

const AUTH_CACHE_TTL_MS = 60 * 60 * 1000

const getCachedAuthentication = (hostname: `${string}:${number}`, trace: Trace): Identity | undefined => {
  const cache = authenticatedPeers.get(hostname)
  if (!cache) return undefined
  const cachedAt = authenticatedPeers.getCachedAt(hostname)
  if (cachedAt === undefined) {
    // Timestamp not in memory (e.g. after a process restart); keep the entry and
    // trigger re-verification rather than deleting a still-valid persisted record.
    trace.step('[HTTP] Cached auth timestamp unknown, re-authenticating')
    return undefined
  }
  const age = Date.now() - cachedAt
  if (age < AUTH_CACHE_TTL_MS) {
    trace.step('[HTTP] Using cached auth')
    return cache
  }
  trace.step('[HTTP] Cached auth expired, re-authenticating')
  authenticatedPeers.delete(hostname)
  return undefined
}

const verifyAuthenticatedServer = (auth: Auth, hostname: `${string}:${number}`, trace: Trace): [number, string] | Identity => {
  const authResults = verifyServer(auth, hostname, trace)
  if (authResults !== true) {
    trace.step('[HIP1] Failed to verify server')
    return authResults
  }
  trace.step('[HIP1] Successfully verified server')
  authenticatedPeers.set(hostname, auth)
  return auth
}

const handleAdvertisedHostname = (
  auth: Auth,
  hostname: `${string}:${number}`,
  trace: Trace,
  advertisedBy: `${string}:${number}` | undefined,
  authenticate: (nextHostname: `${string}:${number}`, nextTrace: Trace) => Promise<[number, string] | Identity>
): Promise<[number, string] | Identity> => {
  const requestedIsLocalRoute = isLocalRouteHostname(hostname)
  const advertisedIsLocalRoute = isLocalRouteHostname(auth.hostname)
  if (requestedIsLocalRoute && !advertisedIsLocalRoute) {
    trace.step(`[HTTP] Keeping local route ${hostname} (ignoring advertised hostname ${auth.hostname})`)
    const authResults = verifyServer(auth, auth.hostname, trace)
    if (authResults !== true) {
      trace.step('[HIP1] Failed to verify server')
      return Promise.resolve(authResults)
    }
    trace.step('[HIP1] Successfully verified server')
    const routedAuth: Identity = { ...auth, hostname }
    authenticatedPeers.set(hostname, routedAuth)
    return Promise.resolve(routedAuth)
  }
  // A node advertises the same hostname wherever it is asked, so an upgrade takes one step. Hosts that keep advertising others would be asked forever.
  if (advertisedBy) {
    trace.step(`[HTTP] Not following a second advertised hostname ${auth.hostname}`)
    return Promise.resolve([500, `${advertisedBy} advertised ${hostname}, which advertised ${auth.hostname} instead of itself`])
  }
  trace.step(`Upgrading hostname → ${auth.hostname}`)
  return authenticate(auth.hostname, trace)
}

/** Asks a host who it is. Returns why that failed instead of throwing. */
export type Ask = (hostname: `${string}:${number}`, trace: Trace) => Promise<[number, string] | Auth>

export const askHost: Ask = async (hostname, trace) => {
  try {
    trace.step('[HTTP] Fetching auth')
    const response = await fetchPeer(`http://${hostname}/auth`)
    trace.step(`[HTTP] Fetched auth → ${response.status}`)
    const body = await response.text()
    const { data: auth, error } = AuthSchema.safeParse(JSON.parse(body))
    if (auth) return auth
    const invalidHostname = error.issues.find(({ path }) => path[0] === 'hostname')
    const message = `[HIP1] Failed to parse server authentication${invalidHostname ? `: ${invalidHostname.message}` : ''}`
    trace.step(message)
    return [500, message]
  } catch (err) {
    return [500, err instanceof Error ? err.message : 'Unknown error']
  }
}

/** `ask` limits the requests if a stranger named the host. `advertisedBy` is the host that led to this hostname, unless it is the first one to be asked. */
export const authenticateServerHTTP = async (hostname: `${string}:${number}`, trace: Trace, ask = askHost, advertisedBy?: `${string}:${number}`): Promise<[number, string] | Identity> => {
  if (!isPeerHostname(hostname)) {
    trace.step('[HTTP] Refusing to ask an invalid hostname')
    return [500, describeInvalidHostname(hostname)]
  }
  const cache = getCachedAuthentication(hostname, trace)
  if (cache) return cache

  const auth = await ask(hostname, trace)
  if (Array.isArray(auth)) return auth
  try {
    if (auth.hostname !== hostname) {
      return handleAdvertisedHostname(auth, hostname, trace, advertisedBy, (nextHostname, nextTrace) => authenticateServerHTTP(nextHostname, nextTrace, ask, hostname))
    }

    return verifyAuthenticatedServer(auth, hostname, trace)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return [500, message]
  }
}

export const authenticatePeer = async (hostname: `${string}:${number}`, preferTransport: 'TCP' | 'UTP', trace: Trace, ask?: Ask): Promise<[number, string] | Identity> => {
  trace.step(`Authenticating peer with ${preferTransport}`)
  return await logContext('HTTP', () => authenticateServerHTTP(hostname, trace, ask))
}

export const startServer = (
  account: Account,
  peerManager: PeerManager,
  node: Config['node'],
  apiKey: string,
  identity: Identity = { address: account.address, bio: node.bio?.slice(0, 140), hostname: `${node.hostname}:${node.port}`, plugins: [], userAgent: 'Hydrabase', username: node.username }
) => logContext('HTTP', () => {
  // Peers log in to the hostname that /auth tells them. It can be an external IP that is not in the config.
  let advertisedHostname = identity.hostname
  const server = Bun.serve({
    fetch: async (req, server) => {
      const url = new URL(req.url)
      if (req.headers.get('upgrade') !== 'websocket') return serveStaticFile(url.pathname)
      const trace = Trace.start('Inbound WS connection')
      const ip = server.requestIP(req)
      if (!ip) {
        trace.fail('Failed to get client IP')
        return new Response('Failed to get client IP', { status: 500 })
      }
      const response = await handleConnection(server, req, ip, node, apiKey, trace, peerManager, node.preferTransport, account, { ...identity, hostname: advertisedHostname })
      if (response === undefined) return new Response(null)
      const {res} = response
      const {apiPeer} = peerManager
      if (apiPeer) {
        const fallbackHostname = `${ip.address}:${ip.port}` as `${string}:${number}`
        const hostname = response.hostname ?? fallbackHostname
        apiPeer.sendConnectionError({
          hostname,
          message: res[1],
          stack: trace.getFullTrace(),
          status: res[0],
        }, apiPeer.nonce++, trace)
      }
      trace.fail(res[1])
      return new Response(res[1], { status: res[0] })
    },
    hostname: node.listenAddress,
    port: node.port,
    routes: { '/auth': async () => {
      const trace = Trace.start('Peer requested server auth')
      const auth = await proveServer(account, node, trace, identity.plugins)
      if (!isLocalRouteHostname(auth.hostname)) advertisedHostname = auth.hostname
      trace.success()
      return new Response(JSON.stringify(auth))
    } },
    websocket: websocketHandlers(peerManager)
  })
  debug(`Listening on port ${server.port}`)
  return server
})
