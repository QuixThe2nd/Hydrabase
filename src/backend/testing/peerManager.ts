import { Database } from 'bun:sqlite'
import { spyOn } from 'bun:test'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import path from 'node:path'

import type { Config, Identity, Socket } from '../../types/hydrabase'
import type { MetadataPlugin, Request } from '../../types/hydrabase-schemas'
import type { HydrabaseGlobal } from '../../utils/log'
import type { Repositories } from '../db'
import type { RtcOptions } from '../networking/rtc/options'
import type { MessagePacket } from '../protocol/HIP2_Messaging'
import type { RuntimeSettingsManager } from '../RuntimeSettingsManager'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import { AlbumRepository } from '../db/repositories/AlbumRepository'
import { ArtistRepository } from '../db/repositories/ArtistRepository'
import { MovieRepository } from '../db/repositories/MovieRepository'
import { PeerRepository } from '../db/repositories/PeerRepository'
import { SearchHistoryRepository } from '../db/repositories/SearchHistoryRepository'
import { SettingsRepository } from '../db/repositories/SettingsRepository'
import { ShowRepository } from '../db/repositories/ShowRepository'
import { TrackRepository } from '../db/repositories/TrackRepository'
import { WsServerRepository } from '../db/repositories/WsServerRepository'
import { schema } from '../db/schema'
import MetadataManager from '../metadata'
import { Node } from '../Node'
import PeerManager from '../PeerManager'

export interface TestNode {
  account: Account
  address: Account['address']
  connect: (peer: { socket: Socket }) => Promise<boolean>
  node: Node
  peerManager: PeerManager
  repos: Repositories
  sqlite: Database
}

const cleanups: (() => Promise<void> | void)[] = []

/** Closes every connection opened since the last call and cancels the reconnects that closing them schedules. */
export const closeTestNodes = async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
}

const close = (socket: Socket) => {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  socket.onClose(() => resolve(undefined))
  socket.close()
  return promise
}

/** Collects what the node logs for the web UI. */
export const recordLogs = () => {
  const logs: { lv: string; m: string; stack?: string }[] = []
  const hydrabaseGlobal = globalThis as HydrabaseGlobal
  hydrabaseGlobal.__hydrabaseBroadcastLog__ = event => { logs.push(event) }
  cleanups.push(() => { delete hydrabaseGlobal.__hydrabaseBroadcastLog__ })
  return logs
}

/** What one place that logs can end up in was given, as text. */
export interface CapturedLog {
  sink: 'broadcast' | 'console' | 'event' | 'exception' | 'sentry'
  text: string
}

/** Collects everything that is logged, wherever it goes. */
export const captureLogs = () => {
  const logs: CapturedLog[] = []
  const capture = (sink: CapturedLog['sink']) => (...values: unknown[]) => { logs.push({ sink, text: values.map(value => Bun.inspect(value, { depth: Infinity })).join(' ') }) }
  const hydrabaseGlobal = globalThis as HydrabaseGlobal
  hydrabaseGlobal.__hydrabaseBroadcastLog__ = capture('broadcast')
  hydrabaseGlobal.__hydrabaseCaptureException__ = capture('exception')
  hydrabaseGlobal.__hydrabaseLogEvent__ = capture('event')
  hydrabaseGlobal.__hydrabaseSentryLogger__ = { debug: capture('sentry'), error: capture('sentry'), info: capture('sentry'), warn: capture('sentry') }
  const spies = (['debug', 'error', 'info', 'log', 'warn'] as const).map(method => spyOn(console, method).mockImplementation(capture('console')))
  cleanups.push(() => {
    for (const spy of spies) spy.mockRestore()
    delete hydrabaseGlobal.__hydrabaseBroadcastLog__
    delete hydrabaseGlobal.__hydrabaseCaptureException__
    delete hydrabaseGlobal.__hydrabaseLogEvent__
    delete hydrabaseGlobal.__hydrabaseSentryLogger__
  })
  return logs
}

/** A real node on its own in-memory database, without any network of its own. */
export const createTestNode = ({ formulas = { finalConfidence: 'y', pluginConfidence: 'x' }, plugins = [], rtc = {} }: { formulas?: Config['formulas']; plugins?: MetadataPlugin[]; rtc?: RtcOptions } = {}): TestNode => {
  const sqlite = new Database(':memory:')
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../../drizzle') })
  const repos = {
    album: new AlbumRepository(db),
    artist: new ArtistRepository(db),
    movie: new MovieRepository(db),
    peer: new PeerRepository(db, formulas.pluginConfidence),
    searchHistory: new SearchHistoryRepository(db),
    settings: new SettingsRepository(db),
    show: new ShowRepository(db),
    track: new TrackRepository(db),
    wsServer: new WsServerRepository(db),
  } as unknown as Repositories
  const metadataManager = new MetadataManager(plugins, repos, 32)
  const node = new Node(metadataManager, formulas)
  const nodeConfig: Config['node'] = { connectMessage: 'Hello!', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port: 14545, preferTransport: 'TCP', username: 'TestNode' }
  const account = new Account(generatePrivateKey())
  const peerManager = new PeerManager(account, metadataManager, repos, {} as RuntimeSettingsManager, node.search, nodeConfig, null, rtc)
  node.setPeerContext(peerManager, address => peerManager.getConfidence(address))
  cleanups.push(async () => {
    peerManager.rtc.shutdown()
    await Promise.all([...peerManager.peers.values()].map(({ socket }) => close(socket)))
    peerManager.purgePeerCache()
    sqlite.close()
  })

  const connect = async ({ socket }: { socket: Socket }) => {
    const trace = Trace.start(`Connecting ${socket.identity.username}`, true, true)
    const added = await peerManager.add(socket, trace)
    if (added) trace.success()
    return added
  }
  return { account, address: account.address, connect, node, peerManager, repos, sqlite }
}

/** Makes adding a peer fail once it is listed and greeted, until the returned function is called. */
export const breakSaving = ({ sqlite }: TestNode) => {
  sqlite.run("CREATE TRIGGER reject_peer BEFORE INSERT ON ws_servers BEGIN SELECT RAISE(ABORT, 'disk is full'); END")
  return () => { sqlite.run('DROP TRIGGER reject_peer') }
}

export interface RemotePeer {
  /** Everything the node sent, in order. */
  received: { nonce: number; payload: Payload }[]
  /** Delivers a message from this peer to the node. */
  send: (payload: Record<string, unknown>) => void
  /** Delivers text that need not be a message, or even JSON. */
  sendText: (text: string) => void
  socket: Socket
  /** Returns what the node sent since the last call. */
  take: () => Payload[]
}

interface Payload {
  announce?: { hostname: string }
  connection_error?: { hostname: string; message: string; stack?: string; status: number }
  message?: MessagePacket
  message_batch?: { packets: MessagePacket[] }
  pong?: { peers?: string[] }
  refresh_ui?: string
  request?: Request
  response?: unknown[]
}

/** The far end of a connection. `answer` runs while a request is being sent to it, so if it throws, sending throws. */
export const createRemotePeer = (name: string, answer: (request: Request) => undefined | unknown[] = () => [], identity: Partial<Identity> = {}): RemotePeer => {
  const closeHandlers: (() => void)[] = []
  const messageHandlers: ((message: string) => void)[] = []
  const received: RemotePeer['received'] = []
  const sendText: RemotePeer['sendText'] = text => messageHandlers.forEach(handler => handler(text))
  const send: RemotePeer['send'] = payload => sendText(JSON.stringify({ nonce: 1, ...payload }))
  const socket: Socket = {
    close: () => closeHandlers.splice(0).forEach(handler => handler()),
    identity: { address: `0x${Bun.SHA1.hash(name, 'hex')}`, bio: undefined, hostname: `${name}.test:4100`, plugins: [], userAgent: 'Hydrabase/test', username: name, ...identity },
    onClose: handler => { closeHandlers.push(handler) },
    onMessage: handler => { messageHandlers.push(handler) },
    send: message => {
      const { nonce, ...payload } = JSON.parse(message) as Payload & { nonce: number }
      received.push({ nonce, payload })
      const response = payload.request && answer(payload.request)
      if (response) send({ nonce, response })
    },
  }
  return { received, send, sendText, socket, take: () => received.splice(0).map(({ payload }) => payload) }
}

/** The web UI's connection, with the identity a client gets for a valid API key. */
export const createApiClient = () => createRemotePeer('api', undefined, { address: '0x0', hostname: 'API:0' })
