import { afterEach, describe, expect, it } from 'bun:test'

import type { Account } from './crypto/Account'

import { Trace } from '../utils/trace'
import { authenticatedPeers } from './networking/authenticatedPeers'
import { authenticateServerHTTP } from './networking/http'
import { signLoginProof } from './protocol/HIP1_Identity/loginProof'
import { Inbox } from './testing/inbox'
import { createAuthor } from './testing/messages'
import { acceptByUtpAndSend, closeRawConnections, connectByUtp, dial, greetByUtp } from './testing/rawConnections'
import { runNode, settle, startBystander, startPeer, stopAll } from './testing/runNode'

/** The side of a connection that is not the node, whoever opened it. */
interface Connection {
  inbox: Inbox
  send: (message: string) => unknown
}

type Hostname = `${string}:${number}`

interface NodeAddress {
  address: `0x${string}`
  hostname: Hostname
}

interface PeerAccount {
  account: Account
  hostname: Hostname
}

const quietTrace = () => Trace.start('Test', true, true)

afterEach(async () => {
  closeRawConnections()
  await stopAll()
  authenticatedPeers.clear()
})

const createPing = (nonce: number) => JSON.stringify({ nonce, ping: { peers: [], time: 0 } })
const createSearch = (nonce: number) => JSON.stringify({ nonce, request: { query: 'jay z', type: 'artists' } })
/** Makes a node contact this host, if it handles the message. */
const createAnnouncement = (port: number) => JSON.stringify({ announce: { hostname: `127.0.0.1:${port}` }, nonce: 1 })

/** Which messages the node has answered by the time that it answers `last`, in the order of its answers. */
const getAnswered = async (inbox: Inbox, type: 'pong' | 'response', last: number) => {
  const parse = (frame: string) => JSON.parse(frame) as Record<string, unknown>
  const frames = await inbox.until(frame => type in parse(frame) && parse(frame)['nonce'] === last)
  return frames.map(parse).filter(frame => type in frame).map(({ nonce }) => nonce)
}

const startNode = async () => {
  const node = await runNode({})
  await node.finishesStartup()
  const identity = await authenticateServerHTTP(node.hostname, quietTrace())
  if (Array.isArray(identity)) throw new Error(identity[1])
  return { ...node, address: identity.address }
}

const createGreeting = (node: NodeAddress, { account, hostname }: PeerAccount, signer = account) => ({ hello: hostname, proof: signLoginProof(signer, hostname, node.address, quietTrace()) })

/** Greets a node over UTP, and sends it `early` while it waits for the answer of the peer about who that is. The first message shares a packet with the greeting. */
const greetAndSend = async (node: NodeAddress, peer: PeerAccount & { dialed: Promise<undefined> }, [first = '', ...rest]: string[], signer?: Account) => {
  const connection = await connectByUtp(node.hostname)
  await connection.send(`${JSON.stringify(createGreeting(node, peer, signer))}\n${first}`, ...rest)
  await peer.dialed
  return connection
}

const TRANSPORTS: { connect: (early: string[]) => Promise<Connection>; name: string }[] = [
  {
    connect: async early => {
      const peer = startPeer({ isHeld: true })
      const connection = await greetAndSend(await startNode(), peer, early)
      peer.answer()
      expect(await connection.outcome).toBe(peer.address)
      return connection
    },
    name: 'an incoming UTP connection',
  },
  {
    connect: async early => {
      const peer = startPeer()
      const accepted = acceptByUtpAndSend(peer.node.port, early)
      await runNode({ bootstrapPeers: [peer.hostname], preferTransport: 'UTP' })
      return await accepted
    },
    name: 'an outgoing UTP connection',
  },
  {
    connect: async early => {
      const node = await startNode()
      const client = await dial(startPeer(), node.hostname)
      const inbox = new Inbox()
      client.onMessage(inbox.receive)
      for (const message of early) client.send(message)
      return { inbox, send: message => client.send(message) }
    },
    name: 'an incoming WebSocket',
  },
  {
    connect: async early => {
      const peer = startPeer({ early })
      await runNode({ bootstrapPeers: [peer.hostname] })
      await peer.connected
      return peer
    },
    name: 'an outgoing WebSocket',
  },
]

describe('messages that a peer sends as soon as it can', () => {
  it.each(TRANSPORTS)('are each handled once and in order over $name', async ({ connect }) => {
    const { inbox, send } = await connect([1, 2, 3].map(nonce => createPing(nonce)))
    send(createPing(4))

    expect(await getAnswered(inbox, 'pong', 4)).toEqual([1, 2, 3, 4])
  })

  it('can be a search over UTP, which is answered', async () => {
    const peer = startPeer({ isHeld: true })
    const { inbox, outcome, send } = await greetAndSend(await startNode(), peer, [createPing(1), createSearch(2)])
    peer.answer()
    await outcome
    // The node looks up both in the same way, so it answers the first one first.
    send(createSearch(3))

    expect(await getAnswered(inbox, 'response', 3)).toEqual([2, 3])
  })
})

/** What can happen while a node checks the login of a peer that has sent messages already. */
const LOGINS: { connect: (node: NodeAddress & { answersHttp: () => Promise<void> }, early: string[]) => Promise<PeerAccount & { address: string; answer: () => void; outcome: Promise<string> }>; isAccepted: boolean; name: string }[] = [
  {
    connect: async (node, early) => {
      const peer = startPeer({ isHeld: true })
      return { ...peer, ...await greetAndSend(node, peer, early) }
    },
    isAccepted: true,
    name: 'the login is valid',
  },
  {
    connect: async (node, early) => {
      const peer = startPeer({ isHeld: true })
      return { ...peer, ...await greetAndSend(node, peer, early, createAuthor()) }
    },
    isAccepted: false,
    name: 'another account made the proof',
  },
  {
    connect: async (node, early) => {
      const connected = startPeer()
      expect(await greetByUtp(node.hostname, createGreeting(node, connected))).toBe(connected.address)
      const peer = startPeer({ account: connected.account, isHeld: true })
      return { ...peer, ...await greetAndSend(node, peer, early) }
    },
    isAccepted: false,
    name: 'the peer is connected already',
  },
  {
    connect: async (node, early) => {
      const peer = startPeer({ isHeld: true })
      const connection = await greetAndSend(node, peer, early)
      connection.reset()
      // The node has seen the end of the connection by the time that it answers a later request.
      await node.answersHttp()
      return { ...peer, ...connection }
    },
    isAccepted: false,
    name: 'the peer has hung up',
  },
]

describe('messages that a peer sends over UTP before the node has checked its login', () => {
  it.each(LOGINS)('are handled: $isAccepted, if $name', async ({ connect, isAccepted }) => {
    const node = await startNode()
    const bystander = startBystander()
    // The first one shares a packet with the greeting, so the node keeps it in another way than the second one.
    const peer = await connect(node, [createAnnouncement(bystander.port), createAnnouncement(bystander.port)])
    peer.answer()

    expect(await peer.outcome).toBe(isAccepted ? peer.address : 'refused')
    await settle(node)
    expect(bystander.countRequests() > 0).toBe(isAccepted)
    await (isAccepted ? node.connectsTo(peer.hostname) : node.loses(peer.hostname))
  })
})
