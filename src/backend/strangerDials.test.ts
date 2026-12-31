/* eslint-disable max-lines, max-lines-per-function */
import type { SocketAddress } from 'bun'

import { afterEach, describe, expect, it, spyOn } from 'bun:test'

import type { Account } from './crypto/Account'
import type { WebSocketData } from './networking/ws/server'

import { Trace } from '../utils/trace'
import { authenticatedPeers } from './networking/authenticatedPeers'
import { authenticateServerHTTP, startServer } from './networking/http'
import { handleConnection } from './networking/ws/server'
import { proveClient, proveServer } from './protocol/HIP1_Identity'
import { signLoginProof } from './protocol/HIP1_Identity/loginProof'
import { createAuthor } from './testing/messages'
import { closeTestNodes, createTestNode } from './testing/peerManager'
import { closeRawConnections, greetByUtp, logInByWebSocket, mapPort } from './testing/rawConnections'
import { createPeerConfig, getUnusedHostname, runNode, settle, startBystander, startPeer, stopAll } from './testing/runNode'

type Hostname = `${string}:${number}`

interface NodeAddress {
  address: `0x${string}`
  hostname: Hostname
}

const cleanups: (() => Promise<void> | void)[] = []

afterEach(async () => {
  closeRawConnections()
  for (const cleanup of cleanups.splice(0)) await cleanup()
  await closeTestNodes()
  await stopAll()
  authenticatedPeers.clear()
})

const quietTrace = () => Trace.start('Test', true, true)

const startNode = async () => {
  const node = await runNode({})
  await node.finishesStartup()
  const identity = await authenticateServerHTTP(node.hostname, quietTrace())
  if (Array.isArray(identity)) throw new Error(identity[1])
  return { ...node, address: identity.address }
}

/** The headers with which this account logs in to a node that it dialled at `dialled`, as the peer at `claimed`. Without a proof, like up to 0.1.10. */
const createLogin = (account: Account, dialled: Hostname, claimed: Hostname) => ({ ...proveClient(account, createPeerConfig('127.0.0.1', 1), dialled, quietTrace(), [], true), 'x-hostname': claimed })

type Method = 'greetWithMalformedProof' | 'greetWithoutProof' | 'greetWithOwnProof' | 'logIn' | 'logInByUnknownName' | 'logInWithMalformedProof' | 'logInWithOwnProof'

/** Somebody at the address `source` with an account of its own. Every method names the peer at `claimed`, whoever that is. A node trusts whoever connects from the IP that they name, so a stranger needs another one than the hosts it names. */
const createStranger = ({ address, hostname }: NodeAddress, source = '127.0.0.2', account = createAuthor()): Record<Method, (claimed: Hostname) => Promise<string>> => {
  const logIn = async (claimed: Hostname, headers: Record<string, string> = {}, dialled = hostname) => await logInByWebSocket(await mapPort(hostname, source), { ...createLogin(account, dialled, claimed), host: dialled, ...headers })
  const greet = (greeting: { hello: Hostname; proof?: unknown }) => greetByUtp(hostname, greeting, source)
  return {
    greetWithMalformedProof: claimed => greet({ hello: claimed, proof: 'not a signature' }),
    greetWithoutProof: claimed => greet({ hello: claimed }),
    greetWithOwnProof: claimed => greet({ hello: claimed, proof: signLoginProof(account, claimed, address, quietTrace()) }),
    logIn: claimed => logIn(claimed),
    logInByUnknownName: claimed => logIn(claimed, {}, 'alias.example.com:4545'),
    logInWithMalformedProof: claimed => logIn(claimed, { 'x-proof': 'not a signature' }),
    logInWithOwnProof: claimed => logIn(claimed, { 'x-proof': signLoginProof(account, claimed, address, quietTrace()) }),
  }
}

/** Every way to name a host, and how many requests the node may send to it. */
const METHODS: { method: Method; name: string; requests: number }[] = [
  { method: 'greetWithMalformedProof', name: 'greets over UTP with a malformed proof', requests: 0 },
  { method: 'greetWithOwnProof', name: 'greets over UTP with a proof of its own account', requests: 1 },
  { method: 'greetWithoutProof', name: 'greets over UTP without a proof', requests: 1 },
  { method: 'logInWithMalformedProof', name: 'logs in over WebSocket with a malformed proof', requests: 0 },
  { method: 'logInWithOwnProof', name: 'logs in over WebSocket with a proof of its own account', requests: 1 },
  { method: 'logIn', name: 'logs in over WebSocket without a proof', requests: 1 },
  { method: 'logInByUnknownName', name: 'logs in over WebSocket without a proof to a name that the node does not know', requests: 1 },
]
const ASKING_METHODS = METHODS.filter(({ requests }) => requests > 0).map(({ method }) => method)

/** A host that proves to be `advertised`, but accepts no connection. */
const startHost = (advertised?: Hostname, account = createAuthor()) => {
  const asked = Promise.withResolvers<undefined>()
  let requests = 0
  const server = Bun.serve({
    fetch: async (req, self) => {
      requests++
      asked.resolve(undefined)
      if (req.headers.get('upgrade') === 'websocket') return new Response(null, { status: 403 })
      const [host, port] = (advertised ?? `127.0.0.1:${self.port}`).split(':') as [string, string]
      return Response.json(await proveServer(account, createPeerConfig(host, Number(port)), quietTrace()))
    },
    hostname: '127.0.0.1',
    port: 0,
  })
  cleanups.push(() => server.stop(true))
  return { asked: asked.promise, countRequests: () => requests, port: Number(server.port) }
}

describe('a stranger that names the same host again and again', () => {
  it.each(METHODS)('makes the node send $requests request(s) to it if the stranger $name', async ({ method, requests }) => {
    const node = await startNode()
    const bystander = startBystander()
    const stranger = createStranger(node)

    for (let i = 0; i < 10; i++) expect(await stranger[method](`127.0.0.1:${bystander.port}`)).toBe('refused')
    await settle(node)

    expect(bystander.countRequests()).toBe(requests)
  })

  it('makes the node send one request to it if the stranger does all of that in turn', async () => {
    const node = await startNode()
    const bystander = startBystander()
    const stranger = createStranger(node)

    for (const { method } of [...METHODS, ...METHODS, ...METHODS]) expect(await stranger[method](`127.0.0.1:${bystander.port}`)).toBe('refused')
    await settle(node)

    expect(bystander.countRequests()).toBe(1)
  })

  it('makes the node send one request to it if the stranger does all of that at once', async () => {
    const node = await startNode()
    const bystander = startBystander()
    const stranger = createStranger(node)

    await Promise.all([...METHODS, ...METHODS, ...METHODS].map(({ method }) => stranger[method](`127.0.0.1:${bystander.port}`)))
    await settle(node)

    expect(bystander.countRequests()).toBe(1)
  })

  it('makes the node send one request to it if there are many such strangers', async () => {
    const node = await startNode()
    const bystander = startBystander()

    for (let i = 0; i < 24; i++) expect(await createStranger(node, `127.0.2.${i + 1}`)[ASKING_METHODS[i % ASKING_METHODS.length] as Method](`127.0.0.1:${bystander.port}`)).toBe('refused')
    await settle(node)

    expect(bystander.countRequests()).toBe(1)
  })

  it.each([
    { host: '0x7f000001', like: '127.0.0.1', name: 'in hexadecimal' },
    { host: '0x7F.0.0.0x1', like: '127.0.0.1', name: 'in hexadecimal parts' },
    { host: '0177.0.0.01', like: '127.0.0.1', name: 'in octal' },
    { host: '2130706433', like: '127.0.0.1', name: 'as one number' },
    { host: '127.1', like: '127.0.0.1', name: 'in short' },
    { host: '127.000.000.001', like: '127.0.0.1', name: 'padded with zeros' },
    { host: '127.0.0.1.', like: '127.0.0.1', name: 'with a final dot' },
    { host: '[::ffff:127.0.0.1]', like: '127.0.0.1', name: 'inside an IPv6 address' },
    { host: '[0:0:0:0:0:FFFF:7F00:1]', like: '127.0.0.1', name: 'inside a long IPv6 address' },
    { host: 'LocalHost', like: 'localhost', name: 'in capitals' },
    { host: 'localhost.', like: 'localhost', name: 'with a final dot' },
    { host: '[0:0:0:0:0:0:0:1]', like: '[::1]', name: 'without the abbreviation' },
  ])('makes the node send one request to $like if the stranger also writes it $name, as $host', async ({ host, like }) => {
    const node = await startNode()
    const bystander = startBystander(like === '[::1]' ? '::1' : '127.0.0.1')
    const stranger = createStranger(node)

    expect(await stranger.greetWithoutProof(`${like}:${bystander.port}` as Hostname)).toBe('refused')
    for (const method of ASKING_METHODS) expect(await stranger[method](`${host}:${bystander.port}` as Hostname)).toBe('refused')
    expect(await stranger.logIn(`${host}:0${bystander.port}` as Hostname)).toBe('refused')
    await settle(node)

    expect(bystander.countRequests()).toBe(1)
  })

  it('makes the node send one request to it if hosts of the stranger advertise it', async () => {
    const node = await startNode()
    const bystander = startBystander()
    const stranger = createStranger(node)

    for (const method of ASKING_METHODS) {
      const host = startHost(`127.0.0.1:${bystander.port}`)
      // Reaches 127.0.0.1, but the node only follows what a host advertises if it reached it by a public hostname.
      expect(await stranger[method](`0x7f000001:${host.port}`)).toBe('refused')
      await host.asked
    }
    await settle(node)

    expect(bystander.countRequests()).toBe(1)
  })

  it('makes the node connect to it once if hosts of the stranger lead to it', async () => {
    const node = await startNode()
    const victim = startHost()
    const stranger = createStranger(node)

    expect(await stranger.greetWithoutProof(`127.0.0.1:${victim.port}`)).toBe('refused')
    await settle(node)
    const requests = victim.countRequests()
    for (let i = 0; i < 5; i++) {
      const host = startHost(`127.0.0.1:${victim.port}`)
      expect(await stranger.greetWithoutProof(`0x7f000001:${host.port}`)).toBe('refused')
      await host.asked
    }
    await settle(node)

    expect(victim.countRequests()).toBe(requests)
  })

  it('makes the node ask it once more after a minute', async () => {
    const { peerManager } = createTestNode()
    const account = createAuthor()
    const server = startServer(account, peerManager, { ...peerManager.nodeConfig, port: 0 }, '')
    cleanups.push(() => server.stop(true))
    const bystander = startBystander()
    const stranger = createStranger({ address: account.address, hostname: `127.0.0.1:${Number(server.port)}` })
    const now = performance.now.bind(performance)

    for (let i = 0; i < 3; i++) expect(await stranger.logIn(`127.0.0.1:${bystander.port}`)).toBe('refused')
    expect(bystander.countRequests()).toBe(1)

    const clock = spyOn(performance, 'now').mockImplementation(() => now() + 60_000)
    cleanups.push(() => clock.mockRestore())
    for (let i = 0; i < 3; i++) expect(await stranger.logIn(`127.0.0.1:${bystander.port}`)).toBe('refused')
    expect(bystander.countRequests()).toBe(2)
  })
})

describe('strangers that name a different host each time', () => {
  const countAsked = (bystanders: { countRequests: () => number }[]) => bystanders.filter(({ countRequests }) => countRequests() > 0).length
  const countRequests = (bystanders: { countRequests: () => number }[]) => bystanders.reduce((sum, bystander) => sum + bystander.countRequests(), 0)

  /** Names each host once, by all methods in turn. `perStranger` hosts are named from the same address. */
  const nameAll = async (node: NodeAddress, hostnames: Hostname[], perStranger: number) => {
    for (const [i, hostname] of hostnames.entries()) {
      const stranger = createStranger(node, `127.0.2.${Math.floor(i / perStranger) + 1}`)
      expect(await stranger[ASKING_METHODS[i % ASKING_METHODS.length] as Method](hostname)).toBe('refused')
    }
  }

  it('make the node ask at most 8 hosts if there is one stranger', async () => {
    const node = await startNode()
    const bystanders = Array.from({ length: 20 }, (_, i) => ({ ...startBystander(`127.0.1.${i + 1}`), host: `127.0.1.${i + 1}` }))

    await nameAll(node, bystanders.map(({ host, port }) => `${host}:${port}` as const), 20)
    await settle(node)

    expect({ asked: countAsked(bystanders), requests: countRequests(bystanders) }).toEqual({ asked: 8, requests: 8 })
  })

  it('make the node ask at most 64 hosts if there are many strangers', async () => {
    const node = await startNode()
    const bystanders = Array.from({ length: 100 }, (_, i) => ({ ...startBystander(`127.0.1.${i + 1}`), host: `127.0.1.${i + 1}` }))

    await nameAll(node, bystanders.map(({ host, port }) => `${host}:${port}` as const), 2)
    await settle(node)

    expect({ asked: countAsked(bystanders), requests: countRequests(bystanders) }).toEqual({ asked: 64, requests: 64 })
  })

  it('make the node ask at most 16 ports of the same host', async () => {
    const node = await startNode()
    const bystanders = Array.from({ length: 40 }, () => startBystander())

    await nameAll(node, bystanders.map(({ port }) => `127.0.0.1:${port}` as const), 2)
    await settle(node)

    expect({ asked: countAsked(bystanders), requests: countRequests(bystanders) }).toEqual({ asked: 16, requests: 16 })
  })

  it('count as one stranger if they are in the same IPv6 network', async () => {
    const { peerManager } = createTestNode()
    const node = { ...peerManager.nodeConfig, port: 4545 }
    const account = createAuthor()
    const identity = { address: account.address, bio: undefined, hostname: '127.0.0.1:4545' as Hostname, plugins: [], userAgent: 'Hydrabase', username: 'TestNode' }
    const server = { port: 4545 } as unknown as Bun.Server<WebSocketData>
    const logInFrom = async (address: string, claimed: Hostname) => {
      const source: SocketAddress = { address, family: 'IPv6', port: 50_000 }
      await handleConnection(server, new Request('http://127.0.0.1:4545', { headers: createLogin(createAuthor(), '127.0.0.1:4545', claimed) }), source, node, '', quietTrace(), peerManager, 'TCP', account, identity)
    }
    const bystanders = Array.from({ length: 20 }, (_, i) => ({ ...startBystander(`127.0.1.${i + 1}`), host: `127.0.1.${i + 1}` }))

    for (const [i, { host, port }] of bystanders.entries()) await logInFrom(`2001:db8::${i + 1}:${i + 1}`, `${host}:${port}`)
    expect(countRequests(bystanders)).toBe(8)

    const other = startBystander()
    await logInFrom('2001:db8:0:1::1', `127.0.0.1:${other.port}`)
    expect(other.countRequests()).toBe(1)
  })
})

/** Names more hosts from this address than all strangers together may on one machine. The peers in these tests are on that machine too. */
const useUpShare = async (node: NodeAddress, source: string) => {
  const stranger = createStranger(node, source)
  for (let i = 0; i < 20; i++) expect(await stranger.greetWithOwnProof(await getUnusedHostname())).toBe('refused')
  return stranger
}

describe('a stranger that used up its share', () => {
  it.each(['greetWithOwnProof', 'logIn'] as const)('does not keep a peer at another address from connecting (%s)', async method => {
    const node = await startNode()
    await useUpShare(node, '127.0.0.2')
    const peer = startPeer()

    expect(await createStranger(node, '127.0.0.1', peer.account)[method](peer.hostname)).toBe(peer.address)
  })

  it('does not keep a peer at another address from being connected to if it cannot prove itself', async () => {
    const node = await startNode()
    await useUpShare(node, '127.0.0.2')
    const peer = startPeer()

    expect(await createStranger(node, '127.0.0.1', peer.account).greetWithoutProof(peer.hostname)).toBe('refused')
    await peer.connected
  })

  it('cannot pass for another peer behind the same IP', async () => {
    const node = await startNode()
    const peer = startPeer()
    const stranger = await useUpShare(node, '127.0.0.1')

    // A node accepts whoever claims its own IP if it cannot ask that host, because of peers behind NAT.
    expect(await stranger.logIn(peer.hostname)).toBe('refused')
  })
})

describe('a stranger that names a peer before that peer connects', () => {
  it.each(['greetWithOwnProof', 'logIn'] as const)('does not keep it from connecting (%s)', async method => {
    const node = await startNode()
    const peer = startPeer()
    const stranger = createStranger(node)
    for (const name of [stranger.greetWithOwnProof, stranger.logIn, stranger.greetWithMalformedProof]) expect(await name(peer.hostname)).toBe('refused')

    expect(await createStranger(node, '127.0.0.1', peer.account)[method](peer.hostname)).toBe(peer.address)
  })

  it('does not keep it from being connected to if it cannot prove itself', async () => {
    const node = await startNode()
    const peer = startPeer()
    const stranger = createStranger(node)
    for (const name of [stranger.greetWithOwnProof, stranger.logIn]) expect(await name(peer.hostname)).toBe('refused')

    expect(await createStranger(node, '127.0.0.1', peer.account).greetWithoutProof(peer.hostname)).toBe('refused')
    await peer.connected
  })
})

it('does not count the hosts that the node dials by itself, or refuse to dial them', async () => {
  const { peerManager } = createTestNode()
  const account = createAuthor()
  const server = startServer(account, peerManager, { ...peerManager.nodeConfig, port: 0 }, '')
  cleanups.push(() => server.stop(true))
  const bystander = startBystander()
  const hostname: Hostname = `127.0.0.1:${bystander.port}`
  const stranger = createStranger({ address: account.address, hostname: `127.0.0.1:${Number(server.port)}` })

  for (let i = 0; i < 70; i++) expect(await peerManager.add(hostname, quietTrace())).toBe(false)
  expect(bystander.countRequests()).toBe(70)

  for (let i = 0; i < 3; i++) expect(await stranger.logIn(hostname)).toBe('refused')
  expect(bystander.countRequests()).toBe(71)

  for (let i = 0; i < 3; i++) expect(await peerManager.add(hostname, quietTrace())).toBe(false)
  expect(bystander.countRequests()).toBe(74)
})

describe('a peer that the node does not know yet', () => {
  it.each(['greetWithOwnProof', 'logInWithOwnProof', 'logIn'] as const)('can connect, disconnect and connect again within a minute (%s)', async method => {
    const node = await startNode()
    const peer = startPeer()
    const connection = createStranger(node, '127.0.0.1', peer.account)

    for (let i = 0; i < 3; i++) {
      expect(await connection[method](peer.hostname)).toBe(peer.address)
      closeRawConnections()
      await node.loses(peer.hostname)
    }
  })

  it('is connected if it greets without a proof and logs in while the node is still asking it who it is', async () => {
    const node = await startNode()
    const peer = startPeer({ isHeld: true })
    const connection = createStranger(node, '127.0.0.1', peer.account)

    expect(await connection.greetWithoutProof(peer.hostname)).toBe('refused')
    await peer.dialed
    const takenFor = connection.logIn(peer.hostname)
    peer.answer()

    await Promise.any([peer.connected, takenFor.then(address => address === peer.address ? undefined : Promise.reject(new Error(address)))])
  })

  it('can log in twice within a minute from behind a NAT that the node cannot reach it through', async () => {
    const node = await startNode()
    const account = createAuthor()
    const hostname = await getUnusedHostname()

    for (let i = 0; i < 2; i++) {
      expect(await createStranger(node, '127.0.0.1', account).logIn(hostname)).toBe(account.address)
      closeRawConnections()
      await node.loses(hostname)
    }
  })

  it('can connect along with others behind the same IP', async () => {
    const node = await startNode()
    const peers = Array.from({ length: 6 }, () => startPeer())

    await Promise.all(peers.map(async (peer, i) => {
      const connection = createStranger(node, '127.0.0.1', peer.account)
      if (i % 3 === 0) {
        expect(await connection.greetWithoutProof(peer.hostname)).toBe('refused')
        await peer.connected
      } else expect(await connection[i % 3 === 1 ? 'greetWithOwnProof' : 'logIn'](peer.hostname)).toBe(peer.address)
    }))
  })
})
