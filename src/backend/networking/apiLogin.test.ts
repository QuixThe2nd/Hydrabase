import type { UTPConnection } from 'utp-socket'

import { afterEach, describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'
import net from 'node:net'
import utp from 'utp-socket'

import type { Config } from '../../types/hydrabase'
import type PeerManager from '../PeerManager'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import { Signature } from '../crypto/Signature'
import { proveClient, proveServer, verifyClient } from '../protocol/HIP1_Identity'
import { signLoginProof } from '../protocol/HIP1_Identity/loginProof'
import { closeTestNodes, createApiClient, createTestNode, recordLogs } from '../testing/peerManager'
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

const REFUSED = { isApiClient: false, message: 'Invalid API Key', status: 401 }
const ACCEPTED = { isApiClient: true, message: '', status: 101 }

interface TestServer {
  account: Account
  config: Config['node']
  hostname: Hostname
  peerManager: PeerManager
}

const clients: net.Socket[] = []
const servers: { stop: (closeConnections: boolean) => Promise<void> }[] = []

afterEach(async () => {
  await closeTestNodes()
  for (const client of clients.splice(0)) client.destroy()
  await Promise.all(servers.splice(0).map(server => server.stop(true)))
  authenticatedPeers.clear()
})

const quietTrace = () => Trace.start('Test', true, true)

/** A node's real server on a free port. Like `startNode`, it passes a missing key on as an empty one. */
const serve = (apiKey?: string): TestServer => {
  const { peerManager } = createTestNode()
  const account = new Account(generatePrivateKey())
  const config: Config['node'] = { ...peerManager.nodeConfig, port: 0 }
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

    expect(await verifyClient(nodeConfig, '127.0.0.1:1', { apiKey: key }, apiKey, quietTrace())).toEqual([401, 'Invalid API Key'])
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
    { claim: { 'x-hostname': 'API:0' }, message: 'Invalid hostname "API:0"', status: 400, what: 'hostname' },
  ])('is refused if it claims the $what of the API client', async ({ claim, message, status }) => {
    const node = serve(apiKey)

    expect(await logIn(node, { ...signLogin(node).headers, ...claim })).toEqual({ isApiClient: false, message, status })
    expect(node.peerManager.connectedPeers).toHaveLength(0)
  })

  it.each([
    { toSignature: () => 'malformed', what: 'is no signature at all' },
    { toSignature: (message: string) => new Signature({ message, recid: 0, signature: new Uint8Array(64) }).toString(), what: 'nobody can have made' },
  ])('is refused if it has a signature that $what', async ({ toSignature }) => {
    const node = serve(apiKey)

    expect(await logIn(node, { ...signLogin(node).headers, 'x-signature': toSignature(`I am connecting to ${node.hostname}`) })).toEqual({ isApiClient: false, message: 'Malformed signature', status: 400 })
    expect(node.peerManager.connectedPeers).toHaveLength(0)
  })

  it('is not told whether the API client is connected if it claims its address', async () => {
    const node = serve(apiKey)
    await node.peerManager.add(createApiClient().socket, quietTrace())

    expect(await shakeHands(node.config.port, { ...signLogin(node).headers, 'x-address': API_ADDRESS })).toEqual({ message: 'Failed to authenticate address', status: 403 })
  })

  it('is told that it is connected already if it logs in again', async () => {
    const node = serve(apiKey)
    const { headers, peer } = signLogin(node)
    await logIn(node, headers)

    expect(await logIn(node, proveClient(peer.account, peer.config, node.hostname, quietTrace(), [], true))).toEqual({ isApiClient: false, message: 'Already connected', status: 409 })
    expect(node.peerManager.connectedPeers).toHaveLength(1)
  })
})

describe('a refused login', () => {
  it.each<{ createHeaders: (node: TestServer) => Record<string, string>; message: string; mistake: string; status: number }>([
    { createHeaders: () => ({ 'x-api-key': WRONG.key }), message: 'Invalid API Key', mistake: 'a wrong key', status: 401 },
    {
      createHeaders: ({ hostname }) => {
        const [peer, other] = [serve(), serve()]
        return { ...proveClient(peer.account, peer.config, hostname, quietTrace(), [], true), 'x-hostname': other.hostname }
      },
      message: 'Invalid address',
      mistake: 'the hostname of another peer',
      status: 500,
    },
  ])('is reported once if it has $mistake', async ({ createHeaders, message, status }) => {
    const node = serve(API_KEY)
    const headers = createHeaders(node)
    const logs = recordLogs()

    expect(await logIn(node, headers)).toEqual({ isApiClient: false, message, status })
    expect(logs.filter(({ lv }) => lv === 'ERROR').map(({ m }) => m)).toEqual([message])
  })

  it('is reported to the connected API client with the status that the refused one got', async () => {
    const node = serve(API_KEY)
    const api = createApiClient()
    await node.peerManager.add(api.socket, quietTrace())

    const { message, status } = await shakeHands(node.config.port, { 'x-api-key': WRONG.key })

    expect({ message, status }).toEqual({ message: 'Invalid API Key', status: 401 })
    expect(api.take().flatMap(({ connection_error }) => connection_error ?? [])).toMatchObject([{ message, status }])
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

    const client = UTPClient.authenticateConnectedPeer(connection, utp(), '0x1', () => undefined)
    const hello = startHost()
    const proof = signLoginProof(new Account(generatePrivateKey()), hello, '0x1', quietTrace())
    connection.emit('data', Buffer.from(`${JSON.stringify({ hello, proof })}\n`))

    expect(await client).toBe(false)
    expect(isDestroyed).toBe(true)
  })
})
