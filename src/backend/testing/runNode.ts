import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import type { RouterScript } from './scriptedRouter'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import { WsServerRepository } from '../db/repositories/WsServerRepository'
import { schema } from '../db/schema'
import { proveServer } from '../protocol/HIP1_Identity'

type Hostname = `${string}:${number}`

const REPO_DIR = path.resolve(import.meta.dir, '../../..')
const WAIT_TIMEOUT_MS = 30_000
/** Docker kills a container this long after asking it to stop. */
const STOP_GRACE_MS = 10_000

const cleanups: (() => Promise<void> | void)[] = []

/** Stops every node and peer started since the last call. */
export const stopAll = async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
}

const getFreePort = () => {
  const { promise, reject, resolve } = Promise.withResolvers<number>()
  const server = net.createServer()
  server.once('error', reject)
  server.listen(0, () => {
    const { port } = server.address() as net.AddressInfo
    server.close(() => resolve(port))
  })
  return promise
}

const createWorkDir = (cachedPeers: Hostname[]): string => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hydrabase-test-'))
  for (const entry of ['drizzle', 'public', 'src']) fs.symlinkSync(path.join(REPO_DIR, entry), path.join(cwd, entry))
  fs.mkdirSync(path.join(cwd, 'data'))
  const sqlite = new Database(path.join(cwd, 'data/db.sqlite'))
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: path.join(REPO_DIR, 'drizzle') })
  new WsServerRepository(db).replaceAll(cachedPeers)
  sqlite.close()
  return cwd
}

/** Runs the real backend entrypoint in its own process and working directory, behind a scripted router. */
// eslint-disable-next-line max-lines-per-function
export const runNode = async ({ bootstrapPeers = [], cachedPeers = [], cleanup = 'finish', router = 'grant:0' }: {
  bootstrapPeers?: Hostname[]
  cachedPeers?: Hostname[]
  cleanup?: 'finish' | 'hang'
  router?: RouterScript
}) => {
  const cwd = createWorkDir(cachedPeers)
  const port = await getFreePort()
  const child = Bun.spawn([process.execPath, '--preload', path.join(import.meta.dir, 'scriptedRouter.ts'), 'src/backend/index.ts'], {
    cwd,
    env: {
      HOME: cwd,
      HYDRABASE_BOOTSTRAPPEERS: bootstrapPeers.join(','),
      HYDRABASE_DEV_WATCH: 'false',
      HYDRABASE_DHT_BOOTSTRAPNODES: '127.0.0.1:1',
      HYDRABASE_NODE_HOSTNAME: '127.0.0.1',
      HYDRABASE_NODE_IP: '127.0.0.1',
      HYDRABASE_NODE_LISTENADDRESS: '127.0.0.1',
      HYDRABASE_NODE_PORT: String(port),
      HYDRABASE_NODE_PREFERTRANSPORT: 'TCP',
      PATH: process.env['PATH'],
      TEST_ROUTER: router,
      TEST_ROUTER_CLEANUP: cleanup,
    },
    stderr: 'pipe',
    stdout: 'pipe',
  })
  let output = ''
  const collect = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) output += decoder.decode(chunk, { stream: true })
  }
  const drained = Promise.all([collect(child.stdout), collect(child.stderr)])
  cleanups.push(async () => {
    child.kill('SIGKILL')
    await child.exited
    fs.rmSync(cwd, { force: true, recursive: true })
  })

  const waitUntil = async (what: string, isDone: () => boolean | Promise<boolean>) => {
    const deadline = Date.now() + WAIT_TIMEOUT_MS
    while (!await isDone()) {
      if (child.exitCode !== null || Date.now() > deadline) throw new Error(`Gave up waiting for ${what} (exit code ${child.exitCode})\n${output}`)
      await Bun.sleep(20)
    }
  }

  return {
    answersHttp: () => waitUntil('HTTP', () => fetch(`http://127.0.0.1:${port}/`).then(res => res.ok, () => false)),
    finishesStartup: () => waitUntil('startup to finish', () => /STARTUP \(/u.test(output)),
    output: () => output,
    prints: (text: string) => waitUntil(`"${text}"`, () => output.includes(text)),
    terminate: async () => {
      child.kill('SIGTERM')
      const exitCode = await Promise.race([child.exited, Bun.sleep(STOP_GRACE_MS).then(() => 'still running')])
      if (exitCode !== 'still running') await drained
      return exitCode
    },
  }
}

/** A remote peer that authenticates and accepts connections. Holds its auth answer until `answer` is called if `isHeld`. */
export const startPeer = ({ isHeld = false } = {}) => {
  const account = new Account(generatePrivateKey())
  const connected = Promise.withResolvers<undefined>()
  const dialed = Promise.withResolvers<undefined>()
  const held = Promise.withResolvers<undefined>()
  if (!isHeld) held.resolve(undefined)
  const server = Bun.serve({
    fetch: async (req, self) => {
      if (new URL(req.url).pathname !== '/auth') return self.upgrade(req) ? undefined : new Response(null, { status: 400 })
      dialed.resolve(undefined)
      await held.promise
      const trace = Trace.start('Test peer auth', true, true)
      const node = { connectMessage: '', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port: Number(self.port), preferTransport: 'TCP' as const, username: 'TestPeer' }
      const auth = await proveServer(account, node, trace)
      trace.success()
      return Response.json(auth)
    },
    hostname: '127.0.0.1',
    port: 0,
    // A node only messages a peer once it has added it, so the first message proves the peer was added.
    websocket: { message: () => connected.resolve(undefined) },
  })
  cleanups.push(async () => {
    // Bun 1.3 waits for open requests even when told to close them, so answer a held one first.
    held.resolve(undefined)
    await server.stop(true)
  })
  return { answer: () => held.resolve(undefined), connected: connected.promise, dialed: dialed.promise, hostname: `127.0.0.1:${server.port}` as Hostname }
}

/** An address on which nothing listens. */
export const getUnusedHostname = async (): Promise<Hostname> => `127.0.0.1:${await getFreePort()}`
