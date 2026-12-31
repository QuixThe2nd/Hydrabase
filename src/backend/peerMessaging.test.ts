/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it, jest } from 'bun:test'

import { Trace } from '../utils/trace'
import { Signature } from './crypto/Signature'
import { createAuthor, signMessage } from './testing/messages'
import { closeTestNodes, createApiClient, createRemotePeer, createTestNode, recordLogs, type RemotePeer } from './testing/peerManager'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const author = createAuthor()

/** A message for this peer from someone who is not connected to the node. */
const createEnvelope = ({ socket }: RemotePeer, payload?: string, options?: Parameters<typeof signMessage>[3]) => signMessage(author, socket.identity.address, payload, options)

/** Connects peers and drops what they are sent on connecting. */
const createConnectedNode = async (...peers: RemotePeer[]) => {
  const testNode = createTestNode()
  for (const peer of peers) await testNode.connect(peer)
  for (const peer of peers) peer.take()
  return testNode
}

const takeBatches = (peer: RemotePeer) => peer.take().flatMap(({ message_batch }) => message_batch ? [message_batch.packets] : [])
const takeBatchedPayloads = (peer: RemotePeer) => takeBatches(peer).flat().map(({ envelope }) => envelope.payload)

afterEach(async () => {
  await closeTestNodes()
  jest.useRealTimers()
})

describe('receiving messages', () => {
  it('relays a new message one hop further to everyone but its sender, and shows it to the API client', async () => {
    const [api, other, recipient, sender] = [createApiClient(), createRemotePeer('other'), createRemotePeer('recipient'), createRemotePeer('sender')]
    const { peerManager } = await createConnectedNode(api, other, recipient, sender)
    const envelope = createEnvelope(recipient)

    sender.send({ message: { envelope, hops: 1 } })

    expect(other.take()).toEqual([{ message: { envelope, hops: 2 } }])
    expect(recipient.take()).toEqual([{ message: { envelope, hops: 2 } }])
    expect(sender.take()).toEqual([])
    expect(api.take()).toEqual([{ message: { envelope, hops: 1 } }])
    expect(peerManager.messageHistory.at(-1)).toEqual(envelope)
  })

  it('ignores a message it already has, whoever sends it', async () => {
    const [api, other, sender] = [createApiClient(), createRemotePeer('other'), createRemotePeer('sender')]
    const { peerManager } = await createConnectedNode(api, other, sender)
    const envelope = createEnvelope(other)
    sender.send({ message: { envelope, hops: 0 } })
    const historyLength = peerManager.messageHistory.length
    for (const peer of [api, other, sender]) peer.take()

    sender.send({ message: { envelope, hops: 0 } })
    other.send({ message: { envelope, hops: 1 } })

    for (const peer of [api, other, sender]) expect(peer.take()).toEqual([])
    expect(peerManager.messageHistory).toHaveLength(historyLength)
  })

  it('ignores an expired message', async () => {
    const [api, other, sender] = [createApiClient(), createRemotePeer('other'), createRemotePeer('sender')]
    const { peerManager } = await createConnectedNode(api, other, sender)
    const envelope = createEnvelope(other, 'hi', { timestamp: Date.now() - HOUR })

    sender.send({ message: { envelope, hops: 0 } })

    for (const peer of [api, other]) expect(peer.take()).toEqual([])
    expect(peerManager.messageHistory).not.toContainEqual(envelope)
  })

  it('keeps a message that reached the last hop, but does not relay it', async () => {
    const [api, late, other, sender] = [createApiClient(), createRemotePeer('late'), createRemotePeer('other'), createRemotePeer('sender')]
    const { connect } = await createConnectedNode(api, other, sender)
    const envelope = createEnvelope(late)

    sender.send({ message: { envelope, hops: 5 } })

    expect(other.take()).toEqual([])
    expect(api.take()).toEqual([{ message: { envelope, hops: 5 } }])
    await connect(late)
    expect(takeBatches(late)[0]).toEqual([{ envelope, hops: 0 }])
  })

  it('handles every message of a batch by itself and logs one summary', async () => {
    const [late, other, sender] = [createRemotePeer('late'), createRemotePeer('other'), createRemotePeer('sender')]
    await createConnectedNode(other, sender)
    const logs = recordLogs()
    const fresh = createEnvelope(late, 'fresh')
    const lastHop = createEnvelope(late, 'last hop')

    sender.send({ message_batch: { packets: [
      { envelope: createEnvelope(late, 'expired', { timestamp: 0 }), hops: 0 },
      { envelope: fresh, hops: 0 },
      { envelope: fresh, hops: 0 },
      { envelope: lastHop, hops: 5 },
    ] } })

    expect(other.take()).toEqual([{ message: { envelope: fresh, hops: 1 } }])
    const { address } = sender.socket.identity
    expect(logs.at(-1)?.stack).toContain(`[HIP2] Processed message batch from sender (${address}): 2 accepted, 1 relayed, 1 duplicates, 1 expired, 0 over hop limit`)
  })
})

describe('sending messages', () => {
  it('signs a message of the API client and sends it to everyone, including the API client', async () => {
    const [api, other, recipient] = [createApiClient(), createRemotePeer('other'), createRemotePeer('recipient')]
    const { address, peerManager } = await createConnectedNode(api, other, recipient)
    const to = recipient.socket.identity.address

    api.send({ send_message: { payload: 'hi', to } })

    const [sent] = recipient.take()
    const envelope = sent?.message?.envelope
    if (!envelope) throw new Error('Nothing was sent')
    expect(sent).toEqual({ message: { envelope: { from: address, payload: 'hi', sig: expect.any(String), timestamp: expect.any(Number), to, ttl: 6 * HOUR }, hops: 0 } })
    expect(Signature.fromString(envelope.sig).verify(`${address}:${to}:${envelope.timestamp}:hi`, address, Trace.start('Verifying message', true, true))).toBe(true)
    for (const peer of [api, other]) expect(peer.take()).toEqual([sent as object])
    expect(peerManager.messageHistory.at(-1)).toEqual(envelope)

    other.send({ message: { envelope, hops: 1 } })
    for (const peer of [api, recipient]) expect(peer.take()).toEqual([])
  })
})

describe('messages for an offline peer', () => {
  it('are held for the recipient and shared with every newcomer until the recipient has connected', async () => {
    const [before, after, late, sender] = [createRemotePeer('before'), createRemotePeer('after'), createRemotePeer('late'), createRemotePeer('sender')]
    const { connect } = await createConnectedNode(sender)
    sender.send({ message: { envelope: createEnvelope(late), hops: 0 } })

    await connect(before)
    expect(takeBatchedPayloads(before)).toEqual(['hi'])
    await connect(late)
    expect(takeBatchedPayloads(late)).toEqual(['hi'])
    await connect(after)
    expect(takeBatchedPayloads(after)).toEqual([])
  })

  it('are delivered 50 at a time', async () => {
    const [late, sender] = [createRemotePeer('late'), createRemotePeer('sender')]
    const { connect } = await createConnectedNode(sender)
    sender.send({ message_batch: { packets: Array.from({ length: 120 }, (_, index) => ({ envelope: createEnvelope(late, `message ${index}`), hops: 0 })) } })

    await connect(late)

    expect(takeBatches(late).map(packets => packets.length)).toEqual([50, 50, 20])
  })

  it('are held for the web UI when they are global chat messages, and shared only while it is closed', async () => {
    const [api, late, sender] = [createApiClient(), createRemotePeer('late'), createRemotePeer('sender')]
    const { connect } = await createConnectedNode(sender)
    sender.send({ message: { envelope: signMessage(author, '0x0', 'hi all'), hops: 0 } })

    await connect(api)
    expect(takeBatchedPayloads(api)).toEqual(['hi all'])
    await connect(late)
    expect(takeBatchedPayloads(late)).toEqual([])
  })

  it('are not delivered or shared once they have expired', async () => {
    const [late, other, sender] = [createRemotePeer('late'), createRemotePeer('other'), createRemotePeer('sender')]
    const { connect } = await createConnectedNode(sender)
    sender.send({ message: { envelope: createEnvelope(late, 'short', { ttl: MINUTE }), hops: 0 } })
    sender.send({ message: { envelope: createEnvelope(late, 'long'), hops: 0 } })
    jest.useFakeTimers({ now: Date.now() + MINUTE })

    await connect(other)
    expect(takeBatchedPayloads(other)).toEqual(['long'])
    await connect(late)
    expect(takeBatchedPayloads(late)).toEqual(['long'])
  })
})

it('sends a peer each message once per connection: the greeting, what was held for it, and then the rest of its history', async () => {
  const start = Date.now()
  jest.useFakeTimers({ now: start })
  const [firstConnection, secondConnection, sender] = [createRemotePeer('recipient'), createRemotePeer('recipient'), createRemotePeer('sender')]
  const { connect } = await createConnectedNode(sender)
  await connect(firstConnection)
  sender.send({ message: { envelope: createEnvelope(firstConnection, 'while connected'), hops: 0 } })
  firstConnection.socket.close()
  jest.setSystemTime(start + 1)
  sender.send({ message: { envelope: createEnvelope(firstConnection, 'while away'), hops: 0 } })

  await connect(secondConnection)

  const sent = secondConnection.take().flatMap(({ message, message_batch }) => message ? [[message]] : message_batch ? [message_batch.packets] : [])
  expect(sent.map(packets => packets.map(({ envelope: { payload, timestamp } }) => [payload, timestamp - start]))).toEqual([
    [['Hello!', 1]],
    [['while away', 1]],
    [['Hello!', 0], ['while connected', 0]],
  ])
})

describe('messages for this node itself', () => {
  it('are shown and stored, but not shared with a newcomer', async () => {
    const [api, newcomer, sender] = [createApiClient(), createRemotePeer('newcomer'), createRemotePeer('sender')]
    const { address, connect, peerManager } = await createConnectedNode(api, sender)
    const envelope = signMessage(author, address, 'for this node')

    sender.send({ message: { envelope, hops: 0 } })

    expect(api.take()).toEqual([{ message: { envelope, hops: 0 } }])
    expect(peerManager.messageHistory.at(-1)).toEqual(envelope)
    await connect(newcomer)
    expect(takeBatchedPayloads(newcomer)).not.toContain('for this node')
  })

  it('are not shared with a newcomer when this node wrote them', async () => {
    const newcomer = createRemotePeer('newcomer')
    const { address, connect, peerManager } = await createConnectedNode()

    peerManager.createAndSendMessage(address, 'note to self', Trace.start('Sending test message', true, true))

    await connect(newcomer)
    expect(takeBatchedPayloads(newcomer)).not.toContain('note to self')
  })
})

it('drops expired messages from the history every 10 seconds', async () => {
  jest.useFakeTimers()
  const sender = createRemotePeer('sender')
  const { peerManager } = await createConnectedNode(sender)
  const [expiring, lasting] = [createEnvelope(sender, 'expiring', { ttl: 1_000 }), createEnvelope(sender, 'lasting')]
  sender.send({ message: { envelope: expiring, hops: 0 } })
  sender.send({ message: { envelope: lasting, hops: 0 } })

  jest.advanceTimersByTime(9_999)
  expect(peerManager.messageHistory).toContainEqual(expiring)
  jest.advanceTimersByTime(1)
  expect(peerManager.messageHistory).not.toContainEqual(expiring)
  expect(peerManager.messageHistory).toContainEqual(lasting)
})
