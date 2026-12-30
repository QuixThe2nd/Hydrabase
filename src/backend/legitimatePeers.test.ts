import { afterEach, describe, expect, it } from 'bun:test'

import { Trace } from '../utils/trace'
import { Signature } from './crypto/Signature'
import { authenticatedPeers } from './networking/authenticatedPeers'
import { proveClient } from './protocol/HIP1_Identity'
import { acceptByUtp, closeRawConnections, dial, greetByUtp, logInByWebSocket, mapPort } from './testing/rawConnections'
import { runNode, startPeer, stopAll } from './testing/runNode'

// Every peer up to 0.1.10 greets and logs in like this. They cannot be updated from here, so these texts must not change.
const createOldGreeting = (hostname: string) => ({ hello: hostname })
const createOldLoginText = (hostname: string) => `I am connecting to ${hostname}`

afterEach(async () => {
  closeRawConnections()
  await stopAll()
  authenticatedPeers.clear()
})

describe('a peer that runs 0.1.9 and dials', () => {
  it('ends up connected after it greets over UTP', async () => {
    const node = await runNode({})
    await node.finishesStartup()
    const peer = startPeer()

    const takenFor = greetByUtp(node.hostname, createOldGreeting(peer.hostname))
    // The node may also hang up and connect to the peer by itself.
    const connected = Promise.any([
      peer.connected.then(() => peer.address),
      takenFor.then(address => address === peer.address ? address : Promise.reject(new Error(address))),
    ])

    expect(await connected).toBe(peer.address)
  })

  it.each([
    { host: 'node.example.com', name: 'its hostname' },
    { host: '192.168.77.5', name: 'its configured IP' },
    { host: '127.0.0.1', name: '127.0.0.1' },
    { host: 'localhost', name: 'localhost' },
  ])('can log in to a node that it dialled by $name', async ({ host }) => {
    const node = await runNode({ hostname: 'node.example.com', ip: '192.168.77.5' })
    await node.finishesStartup()
    const peer = startPeer()
    const dialled = `${host}:${node.port}` as const
    const trace = Trace.start('Test login', true, true)
    const login = proveClient(peer.account, peer.node, dialled, trace, [], true)
    expect(Signature.fromString(String(login['x-signature'])).verify(createOldLoginText(dialled), peer.address, trace)).toBe(true)
    trace.success()

    expect(await logInByWebSocket(node.hostname, { ...login, host: dialled })).toBe(peer.address)
  })
})

// Neither can log in as before: the node can no longer tell them from an impersonator, so it has to connect to them.
describe('a peer that runs 0.1.9 in an unusual setup', () => {
  /** Waits until the peer is connected, whoever opened the connection. */
  const connects = async (peer: { address: string; connected: Promise<undefined> }, takenFor: Promise<string>) => await Promise.any([
    peer.connected.then(() => 'connected'),
    takenFor.then(address => address === peer.address ? 'connected' : Promise.reject(new Error(address))),
  ])

  it('ends up connected after it greets over UTP from a port outside 4000-5000', async () => {
    const node = await runNode({})
    await node.finishesStartup()
    const peer = startPeer()

    // Reaches 127.0.0.1, but the node treats it like a public hostname, and only those have to be in that range.
    expect(await connects(peer, greetByUtp(node.hostname, createOldGreeting(`0x7f000001:${peer.node.port}`)))).toBe('connected')
  })

  it('ends up connected after it logs in through a mapped port that the node does not know', async () => {
    const node = await runNode({ hostname: 'node.example.com' })
    await node.finishesStartup()
    const peer = startPeer()
    const mapped = await mapPort(node.hostname)
    const trace = Trace.start('Test login', true, true)
    const login = proveClient(peer.account, peer.node, mapped, trace, [], true)
    trace.success()

    expect(await connects(peer, logInByWebSocket(mapped, login))).toBe('connected')
  })
})

describe('a peer that runs 0.1.9 and is dialled', () => {
  it('gets a greeting over UTP that names the host of the node', async () => {
    const peer = startPeer()
    const greeting = acceptByUtp(peer.node.port)
    const node = await runNode({ bootstrapPeers: [peer.hostname], preferTransport: 'UTP' })

    expect(JSON.parse(await greeting)).toMatchObject(createOldGreeting(node.hostname))
  })

  it('gets a login that is signed for the hostname that the node dialled', async () => {
    const peer = startPeer()
    const node = await runNode({ bootstrapPeers: [peer.hostname] })
    const login = await peer.login
    const trace = Trace.start('Test login', true, true)

    expect(login.get('x-hostname')).toBe(node.hostname)
    expect(Signature.fromString(String(login.get('x-signature'))).verify(createOldLoginText(peer.hostname), String(login.get('x-address')), trace)).toBe(true)
    trace.success()
  })
})

describe('a peer that runs this version', () => {
  it('stays connected over UTP', async () => {
    const node = await runNode({})
    await node.finishesStartup()
    const peer = await runNode({ bootstrapPeers: [node.hostname], preferTransport: 'UTP' })

    expect(await node.connectsTo(peer.hostname)).toBe('UTP')
  })

  it('can log in through a mapped port that the node does not know', async () => {
    const node = await runNode({ hostname: 'node.example.com' })
    await node.finishesStartup()
    const peer = startPeer()

    await dial(peer, await mapPort(node.hostname))

    expect(await node.connectsTo(peer.hostname)).toBe('SERVER')
  })
})
