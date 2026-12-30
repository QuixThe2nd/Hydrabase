import type { SocketAddress } from 'bun'

import { afterEach, describe, expect, it } from 'bun:test'
import os from 'node:os'

import type { Config } from '../../../types/hydrabase'
import type { WebSocketData } from './server'

import { Trace } from '../../../utils/trace'
import { Account, generatePrivateKey } from '../../crypto/Account'
import { type Identity, proveClient, proveServer } from '../../protocol/HIP1_Identity'
import { closeTestNodes, createTestNode } from '../../testing/peerManager'
import { authenticatedPeers } from '../authenticatedPeers'
import { startServer } from '../http'
import { handleConnection } from './server'

type Hostname = `${string}:${number}`

const PORT = 4545
const PUBLIC_IP = '203.0.113.7'
const NODE: Config['node'] = { connectMessage: '', hostname: 'node.example.com', ip: '192.168.77.5', listenAddress: '127.0.0.1', port: PORT, preferTransport: 'TCP', username: 'TestNode' }
const OWN_LAN_ADDRESS = Object.values(os.networkInterfaces()).flatMap(addresses => addresses ?? []).find(({ family }) => family === 'IPv4')?.address

const { fetch } = globalThis
const servers: { stop: (closeConnections: boolean) => Promise<void> }[] = []

afterEach(async () => {
  globalThis.fetch = fetch
  await closeTestNodes()
  await Promise.all(servers.splice(0).map(server => server.stop(true)))
  authenticatedPeers.clear()
})

const quietTrace = () => Trace.start('Test', true, true)

/** A login as a peer up to 0.1.10 sends it after it dialled this hostname. The peer is up, so the node can check its own hostname. */
const createLogin = (dialled: Hostname) => {
  const account = new Account(generatePrivateKey())
  const server = Bun.serve({
    fetch: async (_req, self) => Response.json(await proveServer(account, { ...NODE, hostname: '127.0.0.1', ip: '127.0.0.1', port: Number(self.port) }, quietTrace())),
    hostname: '127.0.0.1',
    port: 0,
  })
  servers.push(server)
  return { ...proveClient(account, { ...NODE, hostname: '127.0.0.1', port: Number(server.port) }, dialled, quietTrace(), [], true), host: dialled }
}

/** Lets a peer at this address log in to a node. Returns whether it is accepted, or why not. */
const logInFrom = async (address: string, dialled: Hostname) => {
  let isUpgraded = false
  const server = { port: PORT, upgrade: () => { isUpgraded = true; return true } } as unknown as Bun.Server<WebSocketData>
  const { peerManager } = createTestNode()
  const account = new Account(generatePrivateKey())
  const identity: Identity = { address: account.address, hostname: `${NODE.hostname}:${PORT}`, plugins: [], userAgent: 'Hydrabase', username: NODE.username }
  const source: SocketAddress = { address, family: address.includes(':') ? 'IPv6' : 'IPv4', port: 50_000 }
  const refusal = await handleConnection(server, new Request(`http://${dialled}`, { headers: createLogin(dialled) }), source, NODE, '', quietTrace(), peerManager, 'TCP', account, identity)
  return isUpgraded ? 'accepted' : refusal?.res
}

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', ...OWN_LAN_ADDRESS ? [OWN_LAN_ADDRESS] : []]

describe('a login without a proof', () => {
  it.each([PUBLIC_IP, '2001:db8::7'])('is refused from %s if it is signed for a local address, which other machines have too', async source => {
    for (const host of LOCAL_HOSTS) expect(await logInFrom(source, `${host}:${PORT}`)).toEqual([403, 'Failed to authenticate address'])
  })

  it.each(['127.0.0.1', '::1', '::ffff:192.168.1.9', '192.168.1.9', '10.0.0.9', '172.17.0.1'])('is accepted from %s if it is signed for a local address of the node', async source => {
    for (const host of LOCAL_HOSTS) expect(await logInFrom(source, `${host}:${PORT}`)).toBe('accepted')
  })

  it.each(['node.example.com', '192.168.77.5'])('is accepted from anywhere if it is signed for the configured host %s', async host => {
    expect(await logInFrom(PUBLIC_IP, `${host}:${PORT}`)).toBe('accepted')
  })

  it.each(['127.0.0.1', PUBLIC_IP])('is refused from %s if it is signed for another port of the node', async source => {
    for (const host of ['node.example.com', ...LOCAL_HOSTS]) expect(await logInFrom(source, `${host}:${PORT + 1}`)).toEqual([403, 'Failed to authenticate address'])
  })
})

describe('a node that has its external IP looked up', () => {
  /** Runs a node that knows itself only by an address inside its network, while the lookup services give this answer. */
  const startNode = async (externalIp: string) => {
    globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const { host } = new URL(input instanceof Request ? input.url : input)
      return host.startsWith('127.0.0.1') ? fetch(input, init) : Promise.resolve(new Response(externalIp))
    }, fetch)
    const reserved = Bun.serve({ fetch: () => new Response(), hostname: '127.0.0.1', port: 0 })
    const port = Number(reserved.port)
    await reserved.stop(true)
    const server = startServer(new Account(generatePrivateKey()), createTestNode().peerManager, { ...NODE, hostname: '192.168.77.5', port }, '')
    servers.push(server)
    return port
  }

  const logIn = async (port: number, dialled: Hostname) => {
    const { promise, resolve } = Promise.withResolvers<'accepted' | 'refused'>()
    const BunWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket
    const socket = new BunWebSocket(`ws://127.0.0.1:${port}`, { headers: createLogin(dialled) })
    socket.addEventListener('open', () => resolve('accepted'))
    socket.addEventListener('error', () => resolve('refused'))
    return await promise
  }

  it('accepts a login for the IP that it told the peer to use', async () => {
    const port = await startNode(PUBLIC_IP)
    expect(await (await fetch(`http://127.0.0.1:${port}/auth`)).json()).toMatchObject({ hostname: `${PUBLIC_IP}:${port}` })

    expect(await logIn(port, `${PUBLIC_IP}:${port}`)).toBe('accepted')
  })

  it('refuses a login for an IP that it never used', async () => {
    const port = await startNode(PUBLIC_IP)
    await fetch(`http://127.0.0.1:${port}/auth`)

    expect(await logIn(port, `203.0.113.8:${port}`)).toBe('refused')
  })
})
