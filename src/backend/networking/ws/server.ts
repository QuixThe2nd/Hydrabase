import type { SocketAddress } from 'bun'

import type { Config, Identity as SharedIdentity, Socket } from '../../../types/hydrabase'
import type { HydrabaseTelemetryContext } from '../../../utils/log'
import type { Account } from '../../crypto/Account'
import type PeerManager from '../../PeerManager'

import { logContext, warn, withTelemetryContext } from '../../../utils/log'
import { Trace } from '../../../utils/trace'
import { type Identity, verifyClient } from '../../protocol/HIP1_Identity'
import { isSignedForAnyHostname } from '../../protocol/HIP1_Identity/loginProof'
import { Address, BrokerLogin, READY } from '../rtc/login'

const MAX_PLUGIN_COUNT = 32
const MAX_PLUGIN_LENGTH = 128

export type WebSocketData = Identity & {
  accountOnly?: boolean
  conn?: WebSocketServerConnection
  deadline?: NodeJS.Timeout
  isOpened: boolean
  login?: BrokerLogin
  telemetry?: HydrabaseTelemetryContext
  trace: Trace
}

export class WebSocketServerConnection implements Socket {
  get accountOnly() { return Boolean(this.socket.data.accountOnly) }
  get identity(): SharedIdentity {
    return {
      address: this.socket.data.address,
      bio: this.socket.data.bio,
      hostname: this.socket.data.hostname,
      plugins: this.socket.data.plugins,
      userAgent: this.socket.data.userAgent,
      username: this.socket.data.username
    }
  }
  get isOpened() {
    return this.socket.data.isOpened
  }
  get rtcRole() { return this.accountOnly ? 'client' as const : undefined }
  private closeHandlers: (() => void)[] = []
  private messageHandlers: ((message: string) => void)[] = []

  constructor(private readonly socket: Bun.ServerWebSocket<WebSocketData>) {}

  _handleClose() {
    for (const handler of this.closeHandlers) handler()
  }
  _handleMessage(message: string) {
    if (this.messageHandlers.length === 0) warn('DEVWARN:', `[RPC] Couldn't find message handler ${this.identity.hostname}`)
    this.messageHandlers.forEach(handler => {
      handler(message)
    })
  }
  public readonly close = () => this.socket.close()
  public onClose(handler: () => void) {
    this.closeHandlers.push(() => handler())
  }
  public onMessage(handler: (message: string) => void) {
    this.messageHandlers.push(handler)
  }  public readonly send = (message: string) => {
    if (this.isOpened) {this.socket.send(message)}
  }
}

const pending = new Set<Bun.ServerWebSocket<WebSocketData>>()

const register = async (ws: Bun.ServerWebSocket<WebSocketData>, peerManager: PeerManager) => {
  const conn = new WebSocketServerConnection(ws)
  ws.data = { ...ws.data, conn, isOpened: true }
  try {
    if (await peerManager.add(conn, ws.data.trace)) ws.data.trace.success()
  } catch (error) {
    ws.data.trace.fail(error instanceof Error ? error.message : String(error))
    conn.close()
  }
}

/** An account can only log in once at a time. An ordinary connection to it is replaced by the login instead. */
const isLoggedIn = (manager: PeerManager, address: `0x${string}`) => Boolean(manager.peers.get(address)?.socket.rtcRole)

const continueLogin = (ws: Bun.ServerWebSocket<WebSocketData>, manager: PeerManager, message: Buffer | string) => {
  if (!pending.has(ws)) return ws.terminate()
  try {
    const answer = typeof message === 'string' && ws.data.login?.respond(message)
    if (answer && !isLoggedIn(manager, ws.data.address)) {
      if (typeof answer === 'string') {
        ws.send(answer)
        return undefined
      }
      clearTimeout(ws.data.deadline)
      pending.delete(ws)
      ws.data = { ...answer, accountOnly: true, isOpened: false, trace: ws.data.trace }
      ws.send(READY)
      return register(ws, manager)
    }
  } catch { /* Malformed */ }
  pending.delete(ws)
  return ws.terminate()
}

export const websocketHandlers = (peerManager: PeerManager) => ({
  close(ws: Bun.ServerWebSocket<WebSocketData>) {
    if (ws.data.login) {
      clearTimeout(ws.data.deadline)
      pending.delete(ws)
      ws.data.trace.softFail('RTC login rejected')
      return
    }
    withTelemetryContext(ws.data.telemetry ?? {}, () => {
      logContext('WS', () => {
        ws.data = { ...ws.data, isOpened: false }
        ws.data.conn?._handleClose()
      })
    })
  },
  data: {} as WebSocketData,
  message: (ws: Bun.ServerWebSocket<WebSocketData>, message: Buffer<ArrayBuffer> | string) => {
    if (ws.data.login) return continueLogin(ws, peerManager, message)
    return withTelemetryContext(ws.data.telemetry ?? {}, () => {
      logContext('WS', () => {
        if (typeof message !== 'string') return
        ws.data.conn?._handleMessage(message)
      })
    })
  },
  open: (ws: Bun.ServerWebSocket<WebSocketData>) => {
    if (ws.data.login) {
      if (pending.size >= 32) return ws.terminate()
      pending.add(ws)
      ws.data.deadline = setTimeout(() => ws.terminate(), 5000)
      ws.send(ws.data.login.request())
      return undefined
    }
    return withTelemetryContext(ws.data.telemetry ?? {}, () => {
      logContext('WS', () => register(ws, peerManager))
    })
  }
})

const upgradeBroker = (server: Bun.Server<WebSocketData>, req: Request, account: Account, trace: Trace, manager: PeerManager) => {
  const [, , , user, nonce] = new URL(req.url).pathname.split('/')
  const address = Address.safeParse(user).data
  if (!manager.rtcOptions.broker || !address || address === account.address || isLoggedIn(manager, address) || !nonce || !/^[a-f0-9-]{36}$/u.test(nonce) || pending.size >= 32) return false
  const login = new BrokerLogin(account, address, nonce)
  return server.upgrade(req, { data: { address, hostname: `${address}:0`, isOpened: false, login, plugins: [], trace, userAgent: '', username: '' } })
}

const VERIFY_TIMEOUT_MS = 15_000

// eslint-disable-next-line max-lines-per-function
export const handleConnection = async (
  server: Bun.Server<WebSocketData>,
  req: Request,
  ip: SocketAddress,
  node: Config['node'],
  apiKey: string,
  trace: Trace,
  peerManager: PeerManager,
  preferTransport: 'TCP' | 'UTP' = node.preferTransport,
  account?: Account,
  identity?: Identity
): Promise<undefined | { address?: `0x${string}`, hostname?: `${string}:${number}`, res: [number, string] }> => {
  trace.step(`Client connecting from ${ip.address}:${ip.port}`)
  // Bun's Request.headers does not have .entries() or [Symbol.iterator], so use forEach
  const headers: Record<string, string> = {}
  req.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value
  })
  if (new URL(req.url).pathname.startsWith('/rtc/1/')) {
    if (account && !('x-api-key' in headers || 'sec-websocket-protocol' in headers) && upgradeBroker(server, req, account, trace, peerManager)) return undefined
    trace.softFail('RTC unavailable')
    return { res: [403, 'RTC unavailable'] }
  }
  const rawPlugins = headers['x-plugins'] ?? ''
  const plugins = rawPlugins
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)

  if (plugins.length > MAX_PLUGIN_COUNT || plugins.some(plugin => plugin.length > MAX_PLUGIN_LENGTH)) {
    trace.fail('Invalid x-plugins header')
    warn('DEVWARN:', `Rejected connection from ${ip?.address}: invalid x-plugins header`)
    return { res: [400, 'Invalid x-plugins header'] }
  }

  const auth = 'x-api-key' in headers ? { apiKey: headers['x-api-key'] } : 'sec-websocket-protocol' in headers ? { apiKey: headers['sec-websocket-protocol'].replace('x-api-key-', '') } : { address: headers['x-address'] as `0x${string}`, bio: headers['x-bio'], hostname: headers['x-hostname'] as `${string}:${number}`, plugins, proof: headers['x-proof'], signature: headers['x-signature'] as string, userAgent: headers['x-useragent'] as string, username: headers['x-username'] as string, }
  const isApiKeyAuth = 'apiKey' in auth
  const hasRequiredHeaders = isApiKeyAuth || Boolean(auth.address && auth.hostname && auth.signature && auth.username)
  if (!hasRequiredHeaders) {
    trace.fail('Missing required handshake headers')
    warn('DEVWARN:', `Rejected connection from ${ip?.address}: missing handshake headers`)
    return { res: [400, 'Missing required handshake headers'] }
  }
  trace.step('Parsing auth headers')
  const peer = await Promise.race([
    // The server knows its port even if the config leaves the choice to the system.
    // It throws if the signature is malformed.
    verifyClient({ ...node, port: server.port ?? node.port }, `${ip.address}:${ip.port}`, auth, apiKey, trace, preferTransport, account, identity, ip, peerManager.askFor(ip.address)).catch((): [number, string] => [400, 'Malformed signature']),
    new Promise<[number, string]>(resolve => { setTimeout(() => { resolve([408, `Verification timed out after ${VERIFY_TIMEOUT_MS / 1000}s`]) }, VERIFY_TIMEOUT_MS) })
  ])
  if (Array.isArray(peer)) {
    trace.fail(peer[1])
    if (isApiKeyAuth) return { res: peer }
    // A peer up to 0.1.10 that reached this node by a hostname the node does not know cannot prove who it is, unless it is asked at its own hostname.
    if (peer[0] === 403 && auth.proof === undefined && isSignedForAnyHostname(auth)) peerManager.connectBack(auth.hostname, ip.address)
    return { hostname: auth.hostname, res: peer }
  }
  const { address, bio, hostname, plugins: verifiedPlugins, userAgent, username } = peer
  // Only somebody that has proven who it is may learn whether that address is connected.
  if (!isApiKeyAuth && !peerManager.acceptsConnection(address)) {
    trace.fail('Already connected')
    return { address, hostname, res: [409, 'Already connected'] }
  }
  const telemetryBase = {
    extras: {
      sentry_session_id: `ws-${trace.traceId}`,
      trace_id: trace.traceId,
    },
    tags: {
      auth_method: isApiKeyAuth ? 'api_key' : 'peer_signature',
      sentry_session_id: `ws-${trace.traceId}`,
      transport: 'ws',
    },
  }
  const telemetry: HydrabaseTelemetryContext = address === '0x0' ? telemetryBase : { ...telemetryBase, user: { id: address, username } }
  trace.step(`[WS] [SERVER] Authenticated connection to ${username} ${address} ${hostname} from ${ip?.address}`)
  if (server.upgrade(req, { data: { address, bio, hostname, isOpened: false, plugins: verifiedPlugins, telemetry, trace, userAgent, username } })) return undefined
  trace.fail('Upgrade failed')
  return { address, hostname, res: [500, 'Upgrade failed'] }
}
