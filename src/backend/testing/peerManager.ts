import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import path from 'node:path'

import type { Config, Socket } from '../../types/hydrabase'
import type { MetadataPlugin, Request } from '../../types/hydrabase-schemas'
import type { HydrabaseGlobal } from '../../utils/log'
import type { Repositories } from '../db'
import type { RuntimeSettingsManager } from '../RuntimeSettingsManager'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import { AlbumRepository } from '../db/repositories/AlbumRepository'
import { ArtistRepository } from '../db/repositories/ArtistRepository'
import { PeerRepository } from '../db/repositories/PeerRepository'
import { TrackRepository } from '../db/repositories/TrackRepository'
import { WsServerRepository } from '../db/repositories/WsServerRepository'
import { schema } from '../db/schema'
import MetadataManager from '../metadata'
import { Node } from '../Node'
import PeerManager from '../PeerManager'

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
  const logs: { lv: string; m: string }[] = []
  const hydrabaseGlobal = globalThis as HydrabaseGlobal
  hydrabaseGlobal.__hydrabaseBroadcastLog__ = event => { logs.push(event) }
  cleanups.push(() => { delete hydrabaseGlobal.__hydrabaseBroadcastLog__ })
  return logs
}

/** A real node on its own in-memory database, without any network of its own. */
export const createTestNode = ({ formulas = { finalConfidence: 'y', pluginConfidence: 'x' }, plugins = [] }: { formulas?: Config['formulas']; plugins?: MetadataPlugin[] } = {}) => {
  const sqlite = new Database(':memory:')
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../../drizzle') })
  const repos = {
    album: new AlbumRepository(db),
    artist: new ArtistRepository(db),
    peer: new PeerRepository(db, formulas.pluginConfidence),
    track: new TrackRepository(db),
    wsServer: new WsServerRepository(db),
  } as unknown as Repositories
  const metadataManager = new MetadataManager(plugins, repos, 32)
  const node = new Node(metadataManager, formulas)
  const nodeConfig: Config['node'] = { connectMessage: 'Hello!', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port: 14545, preferTransport: 'TCP', username: 'TestNode' }
  const peerManager = new PeerManager(new Account(generatePrivateKey()), metadataManager, repos, {} as RuntimeSettingsManager, node.search, nodeConfig, null)
  node.setPeerContext(peerManager, address => peerManager.getConfidence(address))
  cleanups.push(async () => {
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
  return { connect, node, peerManager, repos, sqlite }
}

/** The far end of a connection. `answer` runs while a request is being sent to it, so if it throws, sending throws. */
export const createRemotePeer = (name: string, answer: (request: Request) => undefined | unknown[] = () => []) => {
  const closeHandlers: (() => void)[] = []
  const messageHandlers: ((message: string) => void)[] = []
  const socket: Socket = {
    close: () => closeHandlers.splice(0).forEach(handler => handler()),
    identity: { address: `0x${Bun.SHA1.hash(name, 'hex')}`, bio: undefined, hostname: `${name}.test:4100`, plugins: [], userAgent: 'Hydrabase/test', username: name },
    onClose: handler => { closeHandlers.push(handler) },
    onMessage: handler => { messageHandlers.push(handler) },
    send: message => {
      const { nonce, request } = JSON.parse(message) as { nonce: number; request?: Request }
      const response = request && answer(request)
      if (response) messageHandlers.forEach(handler => handler(JSON.stringify({ nonce, response })))
    },
  }
  return { socket }
}

/** The web UI's connection, with the identity a client gets for a valid API key. */
export const createApiClient = () => {
  const { socket } = createRemotePeer('api')
  return { socket: { ...socket, identity: { ...socket.identity, address: '0x0', hostname: 'API:0' } } satisfies Socket }
}
