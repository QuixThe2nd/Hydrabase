/* eslint-disable max-lines, max-lines-per-function */
import type { UTPConnection, UTPSocket } from 'utp-socket'

import { afterEach, describe, expect, it, mock } from 'bun:test'
import { EventEmitter } from 'node:events'
import utp from 'utp-socket'

import type { Config } from '../../types/hydrabase'
import type { DhtNodeRepository } from '../db/repositories/DhtNodeRepository'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import { proveClient, proveServer } from '../protocol/HIP1_Identity'
import { signLoginProof } from '../protocol/HIP1_Identity/loginProof'
import { upgradeHostname } from '../protocol/HIP4_HostnameUpgrades'
import { closeTestNodes, createApiClient, createRemotePeer, createTestNode, recordLogs } from '../testing/peerManager'
import { authenticatedPeers } from './authenticatedPeers'
import { DHT_Node } from './dht'
import { authenticateServerHTTP, startServer } from './http'
import { UTPClient } from './utp/client'

type Hostname = `${string}:${number}`
type HostnameCase = [form: string, create: (port: number) => string]

const NODE: Config['node'] = { connectMessage: '', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port: 4100, preferTransport: 'TCP', username: 'TestHost' }
const API_KEY = 'test-key'

/** Every form that a node can dial. Names below `localhost` stand in for public ones, which have no address here. */
const DIALLABLE: HostnameCase[] = [
  ['an IPv4 address', port => `127.0.0.1:${port}`],
  ['an IPv4 address in hexadecimal', port => `0x7f000001:${port}`],
  ['a port with a leading zero', port => `127.0.0.1:0${port}`],
  ['localhost', port => `localhost:${port}`],
  ['a name in capitals', port => `LOCALHOST:${port}`],
  ['a domain name', port => `peer.localhost:${port}`],
  ['a domain name with a final dot', port => `localhost.:${port}`],
  ['a container name with an underscore', port => `my_container.localhost:${port}`],
  ['an internationalised name', port => `bücher.localhost:${port}`],
  ['an internationalised name in its ASCII form', port => `xn--bcher-kva.localhost:${port}`],
  ['an IPv4 address inside an IPv6 one', port => `[::ffff:127.0.0.1]:${port}`],
]

/** Hostnames that a peer can advertise although this node reaches it through a local address. */
const ADVERTISED_ELSEWHERE = [
  '203.0.113.7:4545',
  'example.com:4545',
  'my_container:4545',
  'bücher.example:4545',
  '例え.テスト:4545',
  'نامه\u200cای.com:4545',
  '[2001:db8::1]:4545',
  // A node up to 0.1.10 whose public address is IPv6 advertises it without brackets.
  '2001:db8::1:4545',
  'example.com:1',
  'example.com:65535',
]

/** `port` is that of a real server on this machine, so a request that should not be sent would be recorded. */
const INVALID: HostnameCase[] = [
  ['a path and a query', port => `127.0.0.1:${port}/admin?x=`],
  ['a path and a query that end like a port', port => `127.0.0.1:${port}/admin?x=:4545`],
  ['a query', port => `127.0.0.1:${port}?x=:4545`],
  ['a fragment', port => `127.0.0.1:${port}#:4545`],
  ['a path behind an IPv6 address', port => `[::ffff:127.0.0.1]:${port}/admin?x=:4545`],
  ['a backslash', port => `127.0.0.1:${port}\\admin?x=:4545`],
  ['a user', () => 'a@b:4545'],
  ['a user at a real host', port => `a@127.0.0.1:${port}`],
  ['a user and a password', port => `a:b@127.0.0.1:${port}`],
  ['a scheme', port => `http://127.0.0.1:${port}`],
  ['a newline in the host', port => `127.0.0.1\n:${port}`],
  ['a newline after the port', port => `127.0.0.1:${port}\n`],
  ['a tab', port => `127.0.0.1\t:${port}`],
  ['a space', port => `127.0.0.1 :${port}`],
  ['a null character', port => `127.0.0.1\0:${port}`],
  ['a percent-encoded name', port => `%6cocalhost:${port}`],
  ['port 0', () => '127.0.0.1:0'],
  ['port 65536', () => '127.0.0.1:65536'],
  ['a signed port', port => `127.0.0.1:+${port}`],
  ['two ports', port => `127.0.0.1:${port}:${port}`],
  ['an empty port', () => '127.0.0.1:'],
  ['no port', () => '127.0.0.1'],
  ['no host', port => `:${port}`],
  ['a name in brackets', port => `[localhost]:${port}`],
]

const runningServers: { stop: (closeConnections: boolean) => Promise<void> }[] = []

afterEach(async () => {
  await closeTestNodes()
  await Promise.all(runningServers.splice(0).map(server => server.stop(true)))
  authenticatedPeers.clear()
})

const quietTrace = () => Trace.start('Test', true, true)

/** A real server that records every path it is asked for. Whatever the path, it proves that it is `advertised`. */
class TestHost {
  readonly account = new Account(generatePrivateKey())
  advertised: string
  /** Resolves once a node has added this host as a peer, because a node only messages its peers. */
  readonly connected: Promise<undefined>
  readonly hostname: Hostname
  readonly paths: string[] = []
  readonly port: number
  private readonly connection = Promise.withResolvers<undefined>()

  constructor(address = '127.0.0.1') {
    const server = Bun.serve({
      fetch: async (req, self) => {
        const { pathname, search } = new URL(req.url)
        this.paths.push(pathname + search)
        if (req.headers.get('upgrade') === 'websocket') return self.upgrade(req) ? undefined : new Response(null, { status: 400 })
        return Response.json(await this.prove())
      },
      hostname: address,
      port: 0,
      websocket: { message: () => this.connection.resolve(undefined) },
    })
    runningServers.push(server)
    this.connected = this.connection.promise
    this.port = Number(server.port)
    this.hostname = `127.0.0.1:${this.port}`
    this.advertised = this.hostname
  }

  private async prove() {
    const trace = quietTrace()
    const signature = this.account.sign(`I am ${this.advertised}`, trace).toString()
    const auth = { ...await proveServer(this.account, NODE, trace), hostname: this.advertised, signature }
    trace.success()
    return auth
  }
}

const authenticate = async (hostname: string) => {
  const trace = quietTrace()
  const result = await authenticateServerHTTP(hostname as Hostname, trace)
  trace.success()
  return result
}

const refusal = (hostname: string) => `Invalid hostname ${JSON.stringify(hostname)}`

/** What a node that only accepted `host` has done: authenticated it once and opened one connection. */
const CONNECTED_ONCE = ['/auth', '/']

/** Invalid hostnames for `port`, including those that only the port check of a dial would stop. */
const createInvalidHostnames = (port: number) => [...INVALID.map(([, create]) => create(port)), 'no-port']

describe('asking a host who it is', () => {
  it.each(DIALLABLE)('asks %s for /auth', async (_form, create) => {
    const host = new TestHost()
    const hostname = create(host.port)
    host.advertised = hostname

    expect(await authenticate(hostname)).toMatchObject({ address: host.account.address, hostname })
    expect(host.paths).toEqual(['/auth'])
  })

  it.each(['[::1]', '[0:0:0:0:0:0:0:1]'])('asks the IPv6 address %s for /auth', async address => {
    const host = new TestHost('::1')
    const hostname = `${address}:${host.port}`
    host.advertised = hostname

    expect(await authenticate(hostname)).toMatchObject({ address: host.account.address, hostname })
    expect(host.paths).toEqual(['/auth'])
  })

  it.each(INVALID)('refuses a hostname with %s and asks nobody', async (_form, create) => {
    const host = new TestHost()
    const hostname = create(host.port)

    const result = await authenticate(hostname)

    expect({ paths: host.paths, result }).toEqual({ paths: [], result: [500, refusal(hostname)] })
  })
})

describe('the hostname that a host advertises', () => {
  /** Reaches the host by an address that does not count as a local route, so that the node follows what it advertises. */
  const getPublicName = (host: TestHost) => `0x7f000001:${host.port}`

  it.each(DIALLABLE)('is followed if it is %s', async (_form, create) => {
    const [first, second] = [new TestHost(), new TestHost()]
    first.advertised = create(second.port)
    second.advertised = first.advertised

    expect(await authenticate(getPublicName(first))).toMatchObject({ address: second.account.address, hostname: first.advertised })
    expect([first.paths, second.paths]).toEqual([['/auth'], ['/auth']])
  })

  it.each(INVALID)('is refused with %s, and no other host is asked', async (_form, create) => {
    const [first, second] = [new TestHost(), new TestHost()]
    first.advertised = create(second.port)

    const result = await authenticate(getPublicName(first))

    expect({ paths: second.paths, result }).toEqual({ paths: [], result: [500, expect.stringContaining(refusal(first.advertised))] })
    expect(first.paths).toEqual(['/auth'])
  })

  it.each(ADVERTISED_ELSEWHERE)('may be %s when the host is reached through a local address', async advertised => {
    const host = new TestHost()
    host.advertised = advertised

    expect(await authenticate(host.hostname)).toMatchObject({ address: host.account.address, hostname: host.hostname })
    expect(host.paths).toEqual(['/auth'])
  })

  it.each(['example.com:4545/admin?x=', 'a@b:4545', 'example.com:0', 'example.com:65536', 'example.com:4545\n', 'fe80::1%eth0:4545'])('is refused as %j even when the host is reached through a local address', async advertised => {
    const host = new TestHost()
    host.advertised = advertised

    expect(await authenticate(host.hostname)).toEqual([500, expect.stringContaining(refusal(advertised))])
  })
})

describe('the hostname that an inbound WebSocket client claims', () => {
  /** Connects to a real node as the owner of `host`, claiming the hostname that `host` advertises. */
  const connectAs = async (host: TestHost) => {
    const { connect, peerManager } = createTestNode()
    const api = createApiClient()
    await connect(api)
    const server = startServer(new Account(generatePrivateKey()), peerManager, { ...peerManager.nodeConfig, port: 0 }, API_KEY)
    runningServers.push(server)
    const address: Hostname = `127.0.0.1:${Number(server.port)}`
    const trace = quietTrace()
    const headers = { ...proveClient(host.account, NODE, address, trace, [], true), 'x-hostname': host.advertised }
    trace.success()
    const { promise, resolve } = Promise.withResolvers<'accepted' | 'refused'>()
    const BunWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket
    const socket = new BunWebSocket(`ws://${address}`, { headers })
    // A node only messages a client once it has added it as a peer.
    socket.addEventListener('message', () => resolve('accepted'))
    socket.addEventListener('error', () => resolve('refused'))
    const outcome = await promise
    return { errors: api.take().flatMap(({ connection_error }) => connection_error ?? []), outcome, peers: peerManager.connectedPeers.map(({ hostname }) => hostname) }
  }

  // Header values cannot hold characters outside Latin-1, so names in other scripts cannot be claimed.
  it.each(DIALLABLE)('is accepted if it is %s', async (_form, create) => {
    const host = new TestHost()
    host.advertised = create(host.port)

    expect(await connectAs(host)).toEqual({ errors: [], outcome: 'accepted', peers: [host.advertised as Hostname] })
    expect(host.paths).toEqual(['/auth'])
  })

  // Headers cannot hold line breaks or null characters, and lose spaces and tabs around the value.
  it.each(INVALID.filter(([, create]) => !/[\0\n]/u.test(create(1))))('is refused with %s, and no host is asked', async (_form, create) => {
    const host = new TestHost()
    host.advertised = create(host.port)

    const { errors, outcome, peers } = await connectAs(host)

    expect({ outcome, paths: host.paths, peers }).toEqual({ outcome: 'refused', paths: [], peers: [] })
    expect(errors).toMatchObject([{ hostname: host.advertised, message: refusal(host.advertised), status: 400 }])
  })

  it('does not matter for the API client, which has none', async () => {
    const { peerManager } = createTestNode()
    const server = startServer(new Account(generatePrivateKey()), peerManager, { ...peerManager.nodeConfig, port: 0 }, API_KEY)
    runningServers.push(server)
    const { promise, resolve } = Promise.withResolvers<'accepted' | 'refused'>()
    const socket = new WebSocket(`ws://127.0.0.1:${Number(server.port)}`, [`x-api-key-${API_KEY}`])
    socket.addEventListener('open', () => resolve('accepted'))
    socket.addEventListener('error', () => resolve('refused'))

    expect(await promise).toBe('accepted')
  })
})

describe('the hostname in a UTP greeting', () => {
  const greet = async ({ account, advertised }: TestHost) => {
    let isDestroyed = false
    const connection = Object.assign(new EventEmitter(), { destroy: () => { isDestroyed = true }, remoteAddress: '203.0.113.1', setTimeout: () => undefined }) as unknown as UTPConnection
    const { address } = new Account(generatePrivateKey())
    const client = UTPClient.authenticateConnectedPeer(connection, utp(), address, () => undefined)
    const proof = signLoginProof(account, advertised as Hostname, address, Trace.start('Test greeting', true, true))
    connection.emit('data', Buffer.from(`${JSON.stringify({ hello: advertised, proof })}\n`))
    return { client: await client, isDestroyed }
  }

  it.each(DIALLABLE)('is accepted if it is %s', async (_form, create) => {
    const host = new TestHost()
    host.advertised = create(host.port)

    const { client, isDestroyed } = await greet(host)

    expect(client).toMatchObject({ identity: { address: host.account.address, hostname: host.advertised } })
    expect(isDestroyed).toBe(false)
    expect(host.paths).toEqual(['/auth'])
  })

  // A greeting without any colon is already refused as malformed.
  it.each(INVALID.filter(([, create]) => create(1).includes(':')))('disconnects the peer if it has %s, and no host is asked', async (_form, create) => {
    const host = new TestHost()
    host.advertised = create(host.port)
    const logs = recordLogs()

    const { client, isDestroyed } = await greet(host)

    expect({ client, isDestroyed, paths: host.paths }).toEqual({ client: false, isDestroyed: true, paths: [] })
    expect(logs.map(({ m }) => m)).toEqual([expect.stringContaining(refusal(host.advertised))])
  })
})

describe.each(['[2001:db8::1]:4545', '2001:db8::1:4545'])('the IPv6 hostname %s', hostname => {
  const claim = { address: new Account(generatePrivateKey()).address, bio: undefined, hostname: hostname as Hostname, plugins: [], signature: '', userAgent: 'Test', username: 'IPv6' }

  it('is dialled over UTP at its address and port', async () => {
    const connection = Object.assign(new EventEmitter(), { setTimeout: () => undefined, write: () => true })
    const connect = mock<(port: number, host: string) => EventEmitter>(() => connection)

    const client = UTPClient.connectToAuthenticatedPeer(claim, { connect } as unknown as UTPSocket, { hello: '127.0.0.1:4100', proof: '' }, quietTrace())
    connection.emit('connect')
    await client

    expect(connect.mock.calls).toEqual([[4545, '2001:db8::1']])
  })

  it.each<{ outcome: string; result: [number, string] | true; source: string }>([
    { outcome: 'is accepted from', result: true, source: '2001:db8::1' },
    { outcome: 'is refused from', result: [500, 'Unreachable'], source: '2001:db8::2' },
  ])('$outcome $source if its host cannot be reached', async ({ result, source }) => {
    expect(await upgradeHostname(`${source}:50000`, claim, quietTrace(), 'TCP', claim, { address: source }, () => Promise.resolve([500, 'Unreachable']))).toEqual(result)
  })
})

describe('hostnames that a connected peer announces', () => {
  const connectAnnouncer = async () => {
    const { connect, peerManager } = createTestNode()
    const announcer = createRemotePeer('announcer')
    await connect(announcer)
    return { announcer, getAnnounced: () => peerManager.getAnnouncedHostnames(announcer.socket.identity.address), peerManager }
  }

  it('are dialled one by one, and an invalid one is ignored', async () => {
    const host = new TestHost()
    const { announcer, getAnnounced, peerManager } = await connectAnnouncer()

    for (const hostname of createInvalidHostnames(host.port)) announcer.send({ announce: { hostname } })
    announcer.send({ announce: { hostname: host.hostname } })
    await host.connected

    expect(getAnnounced()).toEqual([host.hostname])
    expect(host.paths).toEqual(CONNECTED_ONCE)
    expect(peerManager.connectedPeers.map(({ hostname }) => hostname)).toEqual([announcer.socket.identity.hostname, host.hostname])
  })

  it('are named in the log when they are invalid', async () => {
    const { announcer } = await connectAnnouncer()
    const logs = recordLogs()

    announcer.send({ announce: { hostname: 'a@b:4545' } })
    announcer.send({ ping: { peers: ['c@d:4545'], time: 1 } })

    const output = logs.map(({ m, stack }) => `${m}\n${stack}`).join('\n')
    expect(output).toMatch(/invalid hostname.*a@b:4545/iu)
    expect(output).toMatch(/invalid hostname.*c@d:4545/iu)
  })

  it('are all dialled from one ping, except for the invalid ones', async () => {
    const [first, second] = [new TestHost(), new TestHost()]
    const { announcer, getAnnounced } = await connectAnnouncer()
    announcer.take()

    announcer.send({ ping: { peers: [first.hostname, ...createInvalidHostnames(first.port), second.hostname], time: 1 } })
    // Older peers disconnect if the answer repeats a hostname that they consider malformed.
    expect(announcer.take()).toMatchObject([{ pong: { peers: [first.hostname, second.hostname] } }])
    await Promise.all([first.connected, second.connected])

    expect(getAnnounced()).toEqual([first.hostname, second.hostname])
    expect([first.paths, second.paths]).toEqual([CONNECTED_ONCE, CONNECTED_ONCE])
  })
})

describe('the hostname that the API client asks to connect to', () => {
  /** Returns the answer to the request. The node also copies its welcome message to a new peer to the API client. */
  const requestConnection = async (hostname: string) => {
    const { connect } = createTestNode()
    const api = createApiClient()
    const { promise: answer, resolve } = Promise.withResolvers<ReturnType<typeof api.take>[number]>()
    const send = (message: string) => {
      api.socket.send(message)
      for (const payload of api.take()) if (payload.connection_error ?? payload.refresh_ui) resolve(payload)
    }
    await connect({ socket: { ...api.socket, send } })
    api.send({ connect_peer: { hostname } })
    return answer
  }

  it('is dialled if it is valid', async () => {
    const host = new TestHost()

    expect(await requestConnection(host.hostname)).toEqual({ refresh_ui: 'peer_connected' })
    expect(host.paths).toEqual(CONNECTED_ONCE)
  })

  it.each(INVALID.filter(([, create]) => create(1).endsWith(':4545')))('is refused with %s, and no host is asked', async (_form, create) => {
    const host = new TestHost()
    const hostname = create(host.port)

    const answer = await requestConnection(hostname)

    expect(host.paths).toEqual([])
    expect(answer).toMatchObject({ connection_error: { hostname, message: 'Failed to connect to peer', stack: expect.stringContaining(refusal(hostname)), status: 500 } })
  })

  it.each(['example.com', 'example.com:', 'example.com:http', '2001:db8::1:http', ''])('is refused as %j, which has no port', async hostname => {
    expect(await requestConnection(hostname)).toMatchObject({ connection_error: { hostname, message: 'Failed to connect to peer', status: 500 } })
  })
})

describe('hostnames that are saved or configured', () => {
  it('are dialled one by one, and an invalid saved one is skipped', async () => {
    const host = new TestHost()
    const { peerManager, repos } = createTestNode()
    repos.wsServer.replaceAll([...createInvalidHostnames(host.port), host.hostname] as Hostname[])

    await peerManager.loadCache([], repos.wsServer.getAll())

    expect(host.paths).toEqual(CONNECTED_ONCE)
    expect(peerManager.connectedPeers.map(({ hostname }) => hostname)).toEqual([host.hostname])
  })

  it('are all dialled as bootstrap peers, except for the invalid ones', async () => {
    const host = new TestHost()
    const { peerManager } = createTestNode()

    await peerManager.loadCache([...createInvalidHostnames(host.port), host.hostname], [])

    expect(host.paths).toEqual(CONNECTED_ONCE)
    expect(peerManager.connectedPeers.map(({ hostname }) => hostname)).toEqual([host.hostname])
  })
})

describe('addresses found through the DHT', () => {
  it('are dialled, unless they are not a plain host and port', async () => {
    // Stands in for bittorrent-dht and opens no socket. The real one only reports IPv4 addresses with a port from 1 to 65535.
    const dht = Object.assign(new EventEmitter(), {
      addNode: () => undefined,
      listen: () => undefined,
      lookup: () => undefined,
      toJSON: () => ({ nodes: Array.from({ length: 20 }, (_, i) => ({ host: '127.0.0.1', port: i + 1 })), values: {} }),
    })
    await mock.module('bittorrent-dht', () => ({ default: mock(() => dht) }))
    const host = new TestHost()
    const { peerManager } = createTestNode()
    const repo = { getAll: () => [], replaceAll: () => undefined } as unknown as DhtNodeRepository
    new DHT_Node(peerManager, { bootstrapNodes: '127.0.0.1:1', reannounce: 60_000, requireReady: true, roomSeed: 'test' }, peerManager.nodeConfig, repo)

    dht.emit('peer', { host: `127.0.0.1:${host.port}/admin?x=`, port: 4545 })
    dht.emit('peer', { host: '127.0.0.1', port: host.port })
    await host.connected

    expect(host.paths).toEqual(CONNECTED_ONCE)
  })
})
