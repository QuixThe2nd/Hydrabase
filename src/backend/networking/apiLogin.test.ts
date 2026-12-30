import type { UTPConnection } from 'utp-socket'

import { afterEach, describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import net from 'node:net'

import type { Config } from '../../types/hydrabase'
import type { Repositories } from '../db'
import type { RuntimeSettingsManager } from '../RuntimeSettingsManager'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import MetadataManager from '../metadata'
import PeerManager from '../PeerManager'
import { proveClient, proveServer, verifyClient } from '../protocol/HIP1_Identity'
import { authenticatedPeers } from './authenticatedPeers'
import { startServer } from './http'
import { UTPClient } from './utp/client'

type Hostname = `${string}:${number}`

const API_KEY = 'configured-key'
const API_ADDRESS = '0x0'

const NO_KEY = [
  { apiKey: undefined, configured: 'undefined' },
  { apiKey: '', configured: 'an empty string' },
]
const EMPTY = { key: '', sent: 'an empty key' }
const WRONG = { key: 'wrong-key', sent: 'a wrong key' }
const RIGHT = { key: API_KEY, sent: 'the right key' }

/** Both headers that can carry a key. Browsers can only set the second one. */
const HEADERS = [
  { header: 'x-api-key', toValue: (key: string) => key },
  { header: 'sec-websocket-protocol', toValue: (key: string) => `x-api-key-${key}` },
]
const inEachHeader = (keys: { key: string; sent: string }[]) => HEADERS.flatMap(({ header, toValue }) => keys.map(({ key, sent }) => ({ header, sent, value: toValue(key) })))

const REFUSED = { isApiClient: false, message: 'Invalid API Key', status: 500 }
const ACCEPTED = { isApiClient: true, message: '', status: 101 }

interface TestServer {
  account: Account
  config: Config['node']
  hostname: Hostname
  peerManager: PeerManager
}

const clients: net.Socket[] = []
const peerManagers: PeerManager[] = []
const servers: { stop: (closeConnections: boolean) => Promise<void> }[] = []

/** Closes every connection, and then cancels the reconnects that closing them schedules. */
const closePeers = async (peerManager: PeerManager) => {
  await Promise.all([...peerManager.peers.values()].map(({ socket }) => {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    socket.onClose(() => resolve(undefined))
    socket.close()
    return promise
  }))
  peerManager.purgePeerCache()
}

afterEach(async () => {
  await Promise.all(peerManagers.splice(0).map(closePeers))
  for (const client of clients.splice(0)) client.destroy()
  await Promise.all(servers.splice(0).map(server => server.stop(true)))
  authenticatedPeers.clear()
})

const quietTrace = () => Trace.start('Test', true, true)

/** A real peer manager without any network of its own. A login only saves traffic counts and hostnames, which are dropped here. */
const createTestNode = () => {
  const account = new Account(generatePrivateKey())
  const config: Config['node'] = { connectMessage: 'Hello!', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port: 0, preferTransport: 'TCP', username: 'TestNode' }
  const repos = { peer: { accumulateSessionStats: () => undefined }, wsServer: { replaceAll: () => undefined } } as unknown as Repositories
  const peerManager = new PeerManager(account, new MetadataManager([], repos, 32), repos, {} as RuntimeSettingsManager, () => Promise.resolve([]), config, null)
  peerManagers.push(peerManager)
  return { account, config, peerManager }
}

/** A node's real server on a free port. Like `startNode`, it passes a missing key on as an empty one. */
const serve = (apiKey?: string): TestServer => {
  const { account, config, peerManager } = createTestNode()
  const server = startServer(account, peerManager, config, apiKey ?? '')
  servers.push(server)
  config.port = Number(server.port)
  return { account, config, hostname: `127.0.0.1:${config.port}`, peerManager }
}

/** Sends a WebSocket handshake as text, so that no client library can drop or change a header, and reads the answer. */
const shakeHands = async (port: number, headers: Record<string, string>) => {
  const { promise, reject, resolve } = Promise.withResolvers<{ message: string; status: number }>()
  const client = net.connect(port, '127.0.0.1')
  clients.push(client)
  let answer = ''
  client.setEncoding('latin1')
  client.on('data', text => {
    answer += String(text)
    const [head = '', ...body] = answer.split('\r\n\r\n')
    const status = Number(head.split(' ')[1])
    const message = status === 101 ? '' : body.join('\r\n\r\n')
    const length = Number(/^content-length: (?<length>\d+)$/imu.exec(head)?.groups?.['length'] ?? 0)
    if (body.length > 0 && (status === 101 || message.length >= length)) resolve({ message, status })
  })
  client.on('error', reject)
  client.on('close', () => reject(new Error(`Closed after ${JSON.stringify(answer)}`)))
  const lines = Object.entries({ connection: 'Upgrade', host: `127.0.0.1:${port}`, 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==', 'sec-websocket-version': '13', upgrade: 'websocket', ...headers })
  client.write(`GET / HTTP/1.1\r\n${lines.map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`)
  return await promise
}

/** What a client with these headers is told, and whether the node then takes it for the API client. */
const logIn = async ({ config, peerManager }: TestServer, headers: Record<string, string>) => {
  const answer = await shakeHands(config.port, headers)
  return { ...answer, isApiClient: peerManager.apiPeer !== undefined }
}

describe.each(NO_KEY)('a node whose API key is $configured', ({ apiKey }) => {
  it.each(inEachHeader([EMPTY, WRONG, RIGHT]))('refuses $sent in $header', async ({ header, value }) => {
    expect(await logIn(serve(apiKey), { [header]: value })).toEqual(REFUSED)
  })

  it.each([EMPTY, WRONG, RIGHT])('refuses $sent whoever asks verifyClient', async ({ key }) => {
    const { nodeConfig } = createTestNode().peerManager

    expect(await verifyClient(nodeConfig, '127.0.0.1:1', { apiKey: key }, apiKey, quietTrace())).toEqual([500, 'Invalid API Key'])
  })
})

describe('a node with an API key', () => {
  it.each(inEachHeader([EMPTY, WRONG]))('refuses $sent in $header', async ({ header, value }) => {
    expect(await logIn(serve(API_KEY), { [header]: value })).toEqual(REFUSED)
  })

  it.each(inEachHeader([RIGHT]))('accepts $sent in $header', async ({ header, value }) => {
    expect(await logIn(serve(API_KEY), { [header]: value })).toEqual(ACCEPTED)
  })
})

describe.each([...NO_KEY, { apiKey: API_KEY, configured: 'set' }])('a peer that signs its login to a node whose API key is $configured', ({ apiKey }) => {
  const signLogin = (node: TestServer) => {
    const peer = serve()
    return { headers: proveClient(peer.account, peer.config, node.hostname, quietTrace(), [], true), peer }
  }

  it('is accepted as a peer', async () => {
    const node = serve(apiKey)
    const { headers, peer } = signLogin(node)

    expect(await logIn(node, headers)).toEqual({ isApiClient: false, message: '', status: 101 })
    expect(node.peerManager.connectedPeers.map(({ address, hostname }) => ({ address, hostname }))).toEqual([{ address: peer.account.address, hostname: peer.hostname }])
  })

  it.each([
    { claim: { 'x-address': API_ADDRESS }, message: 'Failed to authenticate address', status: 403, what: 'address' },
    // The node looks for a host with this name to confirm the claim. The message is whatever that lookup fails with.
    { claim: { 'x-hostname': 'API:0' }, message: expect.any(String), status: 500, what: 'hostname' },
  ])('is refused if it claims the $what of the API client', async ({ claim, message, status }) => {
    const node = serve(apiKey)

    expect(await logIn(node, { ...signLogin(node).headers, ...claim })).toEqual({ isApiClient: false, message, status })
    expect(node.peerManager.connectedPeers).toHaveLength(0)
  })
})

// The node asks a host for its identity when it dials that host, and when a UTP client says that it is that host.
describe.each([
  { advertised: undefined, what: 'its own hostname' },
  { advertised: 'example.com:4545' as const, what: 'a public hostname' },
])('a host that advertises $what and claims the address of the API client', ({ advertised }) => {
  const startHost = () => {
    const account = new Account(generatePrivateKey())
    const server = Bun.serve({
      fetch: async (_req, self) => {
        const [hostname, port] = (advertised ?? `127.0.0.1:${Number(self.port)}`).split(':') as [string, string]
        const config: Config['node'] = { connectMessage: '', hostname, ip: '127.0.0.1', listenAddress: '127.0.0.1', port: Number(port), preferTransport: 'TCP', username: 'TestHost' }
        return Response.json({ ...await proveServer(account, config, quietTrace()), address: API_ADDRESS })
      },
      hostname: '127.0.0.1',
      port: 0,
    })
    servers.push(server)
    return `127.0.0.1:${Number(server.port)}` as Hostname
  }

  it('is not connected to when it is dialled', async () => {
    const { peerManager } = createTestNode()

    expect(await peerManager.add(startHost(), quietTrace())).toBe(false)
    expect(peerManager.peers.size).toBe(0)
  })

  it('is disconnected when it connects through UTP', async () => {
    let isDestroyed = false
    const connection = Object.assign(new EventEmitter(), { destroy: () => { isDestroyed = true }, remoteAddress: '127.0.0.1' }) as unknown as UTPConnection

    const client = UTPClient.authenticateConnectedPeer(connection)
    connection.emit('data', Buffer.from(`${JSON.stringify({ hello: startHost() })}\n`))

    expect(await client).toBe(false)
    expect(isDestroyed).toBe(true)
  })
})
