import { afterEach, describe, expect, it } from 'bun:test'

import type { Config } from '../types/hydrabase'
import type { Account } from './crypto/Account'

import { Trace } from '../utils/trace'
import { authenticatedPeers } from './networking/authenticatedPeers'
import { authenticateServerHTTP } from './networking/http'
import { proveClient, proveServer } from './protocol/HIP1_Identity'
import { createAuthor } from './testing/messages'
import { acceptByUtp, closeRawConnections, greetByUtp, logInByWebSocket } from './testing/rawConnections'
import { createPeerConfig, runNode, startPeer, stopAll } from './testing/runNode'

type Hostname = `${string}:${number}`

interface Peer {
  account: Account
  hostname: Hostname
  node: Config['node']
}

const quietTrace = () => Trace.start('Test', true, true)

// Written out, because peers of other versions have to sign and check exactly this text.
const signProof = (signer: Account, from: string, to: string) => signer.sign(`Hydrabase login from ${from} to ${to}`, quietTrace()).toString()

/** Starts a node, and a peer that wants to log in to it. */
const startBoth = async () => {
  const node = await runNode({})
  await node.finishesStartup()
  const identity = await authenticateServerHTTP(node.hostname, quietTrace())
  if (Array.isArray(identity)) throw new Error(identity[1])
  return { address: identity.address, node, peer: startPeer() }
}

const INVALID_PROOFS: { create: (peer: Peer, node: string) => string; name: string }[] = [
  { create: ({ account, hostname }) => signProof(account, hostname, createAuthor().address), name: 'is for another node' },
  { create: ({ account }, node) => signProof(account, '127.0.0.1:4545', node), name: 'is for another hostname' },
  { create: ({ hostname }, node) => signProof(createAuthor(), hostname, node), name: 'was made by another account' },
  { create: () => 'not a signature', name: 'is malformed' },
]

afterEach(async () => {
  closeRawConnections()
  await stopAll()
  authenticatedPeers.clear()
})

describe('a UTP greeting with a proof', () => {
  it('is taken for the peer that made the proof', async () => {
    const { address, node, peer } = await startBoth()

    expect(await greetByUtp(node.hostname, { hello: peer.hostname, proof: signProof(peer.account, peer.hostname, address) })).toBe(peer.address)
  })

  it.each(INVALID_PROOFS)('is refused if the proof $name, and the node does not connect to that peer', async ({ create }) => {
    const { address, node, peer } = await startBoth()

    expect(await greetByUtp(node.hostname, { hello: peer.hostname, proof: create(peer, address) })).toBe('refused')

    // By the time that the node has connected to a second peer, it would also have logged in to the first one.
    const other = startPeer()
    await Promise.any([other.connected, greetByUtp(node.hostname, { hello: other.hostname })])
    expect(Bun.peek.status(peer.login)).toBe('pending')
  })

  it('is refused with one report if the peer is connected already', async () => {
    const { address, node, peer } = await startBoth()
    const greeting = { hello: peer.hostname, proof: signProof(peer.account, peer.hostname, address) }
    expect(await greetByUtp(node.hostname, greeting)).toBe(peer.address)

    expect(await greetByUtp(node.hostname, greeting)).toBe('refused')

    await node.terminate()
    expect(node.output().split('\n').filter(line => line.includes('✗ [') && line.includes(peer.address))).toHaveLength(1)
  })

  it('is refused by every node but the one it was sent to', async () => {
    const { node } = await startBoth()
    const attacker = startPeer()
    const greeting = acceptByUtp(attacker.node.port)
    const victim = await runNode({ bootstrapPeers: [attacker.hostname], preferTransport: 'UTP' })
    const stolen = JSON.parse(await greeting) as Record<string, unknown>
    expect(stolen).toMatchObject({ hello: victim.hostname })

    expect(await greetByUtp(node.hostname, stolen)).toBe('refused')
  })
})

describe('a WebSocket login with a proof', () => {
  /** The login of a peer that dialled a name the node does not know, for example a DNS alias. */
  const createLogin = ({ account, node }: Peer, proof: string) => {
    const dialled: Hostname = 'alias.example.com:4545'
    return { ...proveClient(account, node, dialled, quietTrace(), [], true), host: dialled, 'x-proof': proof }
  }

  it('is taken for the peer that made the proof, whatever name it dialled', async () => {
    const { address, node, peer } = await startBoth()

    expect(await logInByWebSocket(node.hostname, createLogin(peer, signProof(peer.account, peer.hostname, address)))).toBe(peer.address)
  })

  it.each(INVALID_PROOFS)('is refused if the proof $name, and the node does not connect to that peer', async ({ create }) => {
    const { address, node, peer } = await startBoth()

    expect(await logInByWebSocket(node.hostname, createLogin(peer, create(peer, address)))).toBe('refused')

    const other = startPeer()
    await Promise.any([other.connected, greetByUtp(node.hostname, { hello: other.hostname })])
    expect(Bun.peek.status(peer.login)).toBe('pending')
  })

  it('is still taken for the peer if the proof is for an account that the node had before, but the login is for a hostname of the node', async () => {
    const { node, peer } = await startBoth()
    const login = proveClient(peer.account, peer.node, node.hostname, quietTrace(), [], true)

    expect(await logInByWebSocket(node.hostname, { ...login, 'x-proof': signProof(peer.account, peer.hostname, createAuthor().address) })).toBe(peer.address)
  })

  it('is refused by every node but the one it was sent to', async () => {
    const { node } = await startBoth()
    const attacker = startPeer()
    const victim = await runNode({ bootstrapPeers: [attacker.hostname] })
    const stolen: Record<string, string> = { host: attacker.hostname }
    for (const [name, value] of (await attacker.login).entries()) if (name.startsWith('x-')) stolen[name] = value
    expect(stolen).toMatchObject({ 'x-hostname': victim.hostname })

    expect(await logInByWebSocket(node.hostname, stolen)).toBe('refused')
  })
})

describe('the signature of a login', () => {
  it('does not make a host pass for the peer that logged in to it', async () => {
    const victim = createAuthor()
    const server = Bun.serve({
      fetch: async (_req, self) => {
        const node = createPeerConfig('127.0.0.1', Number(self.port))
        const { signature } = proveClient(victim, node, `127.0.0.1:${Number(self.port)}`, quietTrace())
        // A host signs "I am HOSTNAME", and a login says "I am connecting to HOSTNAME".
        return Response.json({ ...await proveServer(victim, node, quietTrace()), hostname: `connecting to 127.0.0.1:${self.port}`, signature })
      },
      hostname: '127.0.0.1',
      port: 0,
    })
    try {
      expect(await authenticateServerHTTP(`127.0.0.1:${Number(server.port)}`, quietTrace())).toEqual([500, expect.stringContaining('Invalid hostname')])
    } finally {
      await server.stop(true)
    }
  })
})
