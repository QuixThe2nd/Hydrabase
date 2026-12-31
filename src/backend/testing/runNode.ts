import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import dgram from 'node:dgram'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { z } from 'zod'

import type { Config, RuntimeConfigPatch } from '../../types/hydrabase'
import type { Request } from '../../types/hydrabase-schemas'
import type { RouterOptions } from './scriptedRouter'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import { SettingsRepository } from '../db/repositories/SettingsRepository'
import { WsServerRepository } from '../db/repositories/WsServerRepository'
import { schema } from '../db/schema'
import { proveServer } from '../protocol/HIP1_Identity'
import { Inbox } from './inbox'

type Hostname = `${string}:${number}`

const REPO_DIR = path.resolve(import.meta.dir, '../../..')
const WAIT_TIMEOUT_MS = 30_000
/** Docker kills a container this long after asking it to stop. */
const STOP_GRACE_MS = 10_000
const EVENT_PREFIX = 'EVENT '
const API_KEY = 'test'

const ConnectionSchema = z.object({ hostname: z.string(), type: z.string() })
const PeerStatsSchema = z.object({ stats_peers: z.array(z.object({ connection: ConnectionSchema.optional() })) })
const SearchAnswerSchema = z.object({ response: z.array(z.unknown()) })

const cleanups: (() => Promise<void> | void)[] = []

/** Stops every node and peer started since the last call. */
export const stopAll = async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
}

/** A port that is free for TCP and UDP. A node that finds either in use moves to another port, and tests would talk to nobody. */
const getFreePort = async (): Promise<number> => {
  const server = net.createServer()
  const socket = dgram.createSocket('udp4')
  try {
    server.listen(0)
    await once(server, 'listening')
    const { port } = server.address() as net.AddressInfo
    socket.bind(port)
    return await once(socket, 'listening').then(() => port, getFreePort)
  } finally {
    socket.close()
    server.close()
    await once(server, 'close')
  }
}

const createWorkDir = (cachedPeers: Hostname[], settings: RuntimeConfigPatch, prepareDatabase: (sqlite: Database) => void): string => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrabase-test-'))
  for (const entry of ['drizzle', 'public', 'src']) fs.symlinkSync(path.join(REPO_DIR, entry), path.join(cwd, entry))
  fs.mkdirSync(path.join(cwd, 'data'))
  const sqlite = new Database(path.join(cwd, 'data/db.sqlite'))
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: path.join(REPO_DIR, 'drizzle') })
  new WsServerRepository(db).replaceAll(cachedPeers)
  new SettingsRepository(db).upsertMany([{ key: 'runtime.config.desired', updatedAt: 0, updatedBy: 'test', value: JSON.stringify(settings) }])
  prepareDatabase(sqlite)
  sqlite.close()
  return cwd
}

/** What the scripted router reported, plus `ready` once the node is up and its port request has finished. */
const parseEvents = (stdout: string): string[] => {
  const unfinished = ['STARTUP (', '[UPnP] Requesting port']
  const events: string[] = []
  for (const line of stdout.split('\n')) {
    if (line.startsWith(EVENT_PREFIX)) events.push(line.slice(EVENT_PREFIX.length))
    const finished = unfinished.findIndex(trace => line.includes(trace))
    if (finished === -1) continue
    unfinished.splice(finished, 1)
    if (unfinished.length === 0) events.push('ready')
  }
  return events
}

const connectToApi = (port: number) => {
  // Bun accepts headers here, which the DOM type of WebSocket leaves out.
  const BunWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket
  return new BunWebSocket(`ws://127.0.0.1:${port}`, { headers: { 'x-api-key': API_KEY } })
}

/** Asks a node's dashboard API something, if there is a `request` to send, and waits for the first message that `read` finds the answer in. */
const askApi = async <T>(port: number, read: (message: unknown) => T | undefined, request?: Record<string, unknown>) => {
  const { promise, reject, resolve } = Promise.withResolvers<T>()
  const socket = connectToApi(port)
  if (request) socket.addEventListener('open', () => socket.send(JSON.stringify(request)))
  socket.addEventListener('message', ({ data }) => {
    const answer = read(JSON.parse(String(data)))
    if (answer !== undefined) resolve(answer)
  })
  socket.addEventListener('close', () => reject(new Error('The node closed the dashboard connection')))
  try {
    return await promise
  } finally {
    socket.close()
  }
}

/** Asks a node's dashboard API who it is connected to. */
const getConnections = (port: number) => askApi(port, message => PeerStatsSchema.safeParse(message).data?.stats_peers.flatMap(({ connection }) => connection ? [connection] : []))

/** Asks a node's dashboard API to connect to this peer. */
const requestConnection = (port: number, hostname: Hostname) => {
  const socket = connectToApi(port)
  socket.addEventListener('open', () => socket.send(JSON.stringify({ connect_peer: { hostname }, nonce: 1 })))
  cleanups.push(() => socket.close())
}

/** Runs the real backend entrypoint in its own process and working directory, behind a scripted router. It listens on 127.0.0.1, whatever `hostname` it advertises. */
// eslint-disable-next-line max-lines-per-function
export const runNode = async ({ bootstrapPeers = [], cachedPeers = [], env = {}, hostname = '127.0.0.1', ip = '127.0.0.1', preferTransport = 'TCP', prepareDatabase = () => undefined, settings = {}, ...router }: RouterOptions & {
  bootstrapPeers?: string[]
  cachedPeers?: Hostname[]
  env?: Record<string, string>
  hostname?: string
  ip?: string
  preferTransport?: 'TCP' | 'UTP'
  /** Changes the database that the node starts with. */
  prepareDatabase?: (sqlite: Database) => void
  /** What the user saved in the web UI. */
  settings?: RuntimeConfigPatch
}) => {
  const cwd = createWorkDir(cachedPeers, settings, prepareDatabase)
  const port = await getFreePort()
  const child = Bun.spawn([process.execPath, '--preload', path.join(import.meta.dir, 'scriptedRouter.ts'), 'src/backend/index.ts'], {
    cwd,
    env: {
      HOME: cwd,
      HYDRABASE_APIKEY: API_KEY,
      HYDRABASE_BOOTSTRAPPEERS: bootstrapPeers.join(','),
      HYDRABASE_DEV_WATCH: 'false',
      HYDRABASE_DHT_BOOTSTRAPNODES: '127.0.0.1:1',
      HYDRABASE_NODE_HOSTNAME: hostname,
      HYDRABASE_NODE_IP: ip,
      HYDRABASE_NODE_LISTENADDRESS: '127.0.0.1',
      HYDRABASE_NODE_PORT: String(port),
      HYDRABASE_NODE_PREFERTRANSPORT: preferTransport,
      PATH: process.env['PATH'],
      TEST_ROUTER: JSON.stringify(router),
      ...env,
    },
    stderr: 'pipe',
    stdout: 'pipe',
  })
  let stderr = ''
  let stdout = ''
  const collect = async (stream: ReadableStream<Uint8Array>, append: (text: string) => void) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) append(decoder.decode(chunk, { stream: true }))
  }
  const drained = Promise.all([
    collect(child.stdout, text => { stdout += text }),
    collect(child.stderr, text => { stderr += text }),
  ])
  const events = () => parseEvents(stdout)
  const output = () => stdout + stderr
  cleanups.push(async () => {
    child.kill('SIGKILL')
    await child.exited
    fs.rmSync(cwd, { force: true, recursive: true })
  })

  const waitUntil = async (what: string, isDone: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + WAIT_TIMEOUT_MS
    while (!await isDone()) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Gave up waiting for ${what} (exit code ${child.exitCode})\n${output()}`)
      await Bun.sleep(20)
    }
  }

  return {
    answersHttp: () => waitUntil('HTTP', () => fetch(`http://127.0.0.1:${port}/`).then(res => res.ok, () => false)),
    /** Waits until the node has added the peer with this hostname. Returns `UTP`, `SERVER` if the peer logged in to the node, or `CLIENT` if the node logged in to the peer. */
    connectsTo: async (hostname: Hostname) => {
      let type: string | undefined
      await waitUntil(`a connection to ${hostname}`, async () => {
        type = (await getConnections(port)).find(connection => connection.hostname === hostname)?.type
        return type !== undefined
      })
      return type
    },
    events,
    exits: async () => {
      await child.exited
      await drained
      return { code: child.exitCode, signal: child.signalCode }
    },
    finishesStartup: () => waitUntil('startup to finish', () => /STARTUP \(/u.test(stdout)),
    hostname: `127.0.0.1:${port}` as Hostname,
    kill: (signal: NodeJS.Signals) => child.kill(signal),
    /** Waits until the node has dropped the peer with this hostname. */
    loses: (hostname: Hostname) => waitUntil(`the end of the connection to ${hostname}`, async () => (await getConnections(port)).every(connection => connection.hostname !== hostname)),
    output,
    port,
    prints: (text: string) => waitUntil(`"${text}"`, () => output().includes(text)),
    queryDatabase: (query: string) => {
      const sqlite = new Database(path.join(cwd, 'data/db.sqlite'), { readonly: true })
      try {
        return sqlite.query(query).all()
      } finally {
        sqlite.close()
      }
    },
    reports: (event: string) => waitUntil(`event "${event}"`, () => events().includes(event)),
    /** Searches as an API client would. */
    search: (type: Request['type'], query: string) => askApi(port, message => SearchAnswerSchema.safeParse(message).data?.response, { nonce: 1, request: { query, type } }),
    stderr: () => stderr,
    terminate: async () => {
      child.kill('SIGTERM')
      const exitCode = await Promise.race([child.exited, Bun.sleep(STOP_GRACE_MS).then(() => 'still running')])
      if (exitCode !== 'still running') await drained
      return exitCode
    },
  }
}

/** The settings of a peer that advertises this hostname. */
export const createPeerConfig = (hostname: string, port: number): Config['node'] => ({ connectMessage: '', hostname, ip: '127.0.0.1', listenAddress: '127.0.0.1', port, preferTransport: 'TCP', username: 'TestPeer' })

/**
 * A remote peer that authenticates and accepts connections. Holds its auth answer until `answer` is called if `isHeld`.
 * Sends `early` as soon as a node has logged in. The node has read all of that once `arrived` resolves.
 */
export const startPeer = ({ account = new Account(generatePrivateKey()), early = [], isHeld = false }: { account?: Account; early?: string[]; isHeld?: boolean } = {}) => {
  const arrived = Promise.withResolvers<undefined>()
  const connected = Promise.withResolvers<undefined>()
  const dialed = Promise.withResolvers<undefined>()
  const disconnected = Promise.withResolvers<undefined>()
  const held = Promise.withResolvers<undefined>()
  const login = Promise.withResolvers<Headers>()
  const inbox = new Inbox()
  let socket: Bun.ServerWebSocket<undefined> | undefined
  if (!isHeld) held.resolve(undefined)
  const server = Bun.serve({
    fetch: async (req, self) => {
      if (new URL(req.url).pathname !== '/auth') {
        login.resolve(new Headers(req.headers))
        return self.upgrade(req) ? undefined : new Response(null, { status: 400 })
      }
      dialed.resolve(undefined)
      await held.promise
      const trace = Trace.start('Test peer auth', true, true)
      const node = createPeerConfig('127.0.0.1', Number(self.port))
      const auth = await proveServer(account, node, trace)
      trace.success()
      return Response.json(auth)
    },
    hostname: '127.0.0.1',
    port: 0,
    websocket: {
      close: () => disconnected.resolve(undefined),
      // A node only messages a peer once it has added it, so the first message proves the peer was added.
      message: (_, message) => {
        inbox.receive(String(message))
        connected.resolve(undefined)
      },
      open: ws => {
        socket = ws
        for (const frame of early) ws.send(frame)
        // Answered by the node's WebSocket itself, in order with the messages.
        ws.ping()
      },
      pong: () => arrived.resolve(undefined),
    },
  })
  cleanups.push(async () => {
    // Bun 1.3 waits for open requests even when told to close them, so answer a held one first.
    held.resolve(undefined)
    // It also waits forever once this side has closed the connection, so that is enough.
    await Promise.race([server.stop(true), disconnected.promise])
  })
  return { account, address: account.address, answer: () => held.resolve(undefined), arrived: arrived.promise, connected: connected.promise, dialed: dialed.promise, disconnect: () => socket?.close(), disconnected: disconnected.promise, hostname: `127.0.0.1:${server.port}` as Hostname, inbox, login: login.promise, node: createPeerConfig('127.0.0.1', Number(server.port)), send: (message: string) => socket?.send(message) }
}

/** Waits until the node has sent the requests that it decided on before. By then it has connected to a peer that it dials now. */
export const settle = async ({ port }: { port: number }) => {
  const peer = startPeer()
  requestConnection(port, peer.hostname)
  await peer.connected
}

/** A host that has nothing to do with Hydrabase. Counts the requests that reach it. */
export const startBystander = (address = '127.0.0.1') => {
  let requests = 0
  const server = Bun.serve({
    fetch: () => {
      requests++
      return new Response(null, { status: 404 })
    },
    hostname: address,
    port: 0,
  })
  cleanups.push(() => server.stop(true))
  return { countRequests: () => requests, port: Number(server.port) }
}

/** An address on which nothing listens. */
export const getUnusedHostname = async (): Promise<Hostname> => `127.0.0.1:${await getFreePort()}`
