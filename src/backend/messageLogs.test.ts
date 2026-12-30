import { afterEach, describe, expect, it } from 'bun:test'

import type { MessageEnvelope } from '../types/hydrabase-schemas'

import { Trace } from '../utils/trace'
import { type Auth, verifyClient, verifyServer } from './protocol/HIP1_Identity'
import { createAuthor, signMessage } from './testing/messages'
import { type CapturedLog, captureLogs, closeTestNodes, createApiClient, createRemotePeer, createTestNode, type RemotePeer } from './testing/peerManager'

const HOUR = 3_600_000
const ALL_SINKS: CapturedLog['sink'][] = ['broadcast', 'console', 'event', 'exception', 'sentry']

const [author, stranger] = [createAuthor(), createAuthor()]
const OFFLINE = createAuthor().address

/** Text that no log contains by chance. */
const createSecret = () => `secret${crypto.randomUUID().replaceAll('-', '')}`

/** A node with the web UI open and two peers. */
const createNode = async () => {
  const [api, other, sender] = [createApiClient(), createRemotePeer('other'), createRemotePeer('sender')]
  const testNode = createTestNode()
  for (const peer of [api, other, sender]) await testNode.connect(peer)
  for (const peer of [api, other, sender]) peer.take()
  return { ...testNode, api, other, sender }
}

const takePayloads = (peer: RemotePeer) => peer.take()
  .flatMap(({ message, message_batch }) => message ? [message] : message_batch?.packets ?? [])
  .map(({ envelope }) => envelope.payload)

const getSinks = (logs: CapturedLog[]) => [...new Set(logs.map(({ sink }) => sink))].sort()
const getLeaks = (logs: CapturedLog[], secret: string) => logs.filter(({ text }) => text.includes(secret))

afterEach(closeTestNodes)

describe('a message that the API client sends', () => {
  it.each<{ description: string; to: `0x${string}` }>([
    { description: 'to a connected peer', to: createRemotePeer('other').socket.identity.address },
    { description: 'to an offline peer', to: OFFLINE },
    { description: 'to global chat', to: '0x0' },
  ])('arrives, and the logs say whom it is for but not what it says: $description', async ({ to }) => {
    const { api, other } = await createNode()
    const secret = createSecret()
    const logs = captureLogs()

    api.send({ send_message: { payload: secret, to } })

    for (const peer of [api, other]) expect(takePayloads(peer)).toEqual([secret])
    expect(getSinks(logs)).toEqual(['broadcast', 'console', 'event', 'sentry'])
    expect(logs.filter(({ sink, text }) => sink === 'broadcast' && text.includes(to))).not.toEqual([])
    expect(getLeaks(logs, secret)).toEqual([])
  })

  it('is held, delivered and sent again after a reconnect without getting into the logs', async () => {
    const { api, connect } = await createNode()
    const late = createRemotePeer('late')
    const secret = createSecret()
    const logs = captureLogs()

    api.send({ send_message: { payload: secret, to: late.socket.identity.address } })
    await connect(late)
    expect(takePayloads(late)).toContain(secret)
    late.socket.close()
    await connect(late)

    expect(takePayloads(late)).toContain(secret)
    expect(getLeaks(logs, secret)).toEqual([])
  })

  it('stays out of the logs when part of it is in the place of the recipient', async () => {
    const { api, other } = await createNode()
    const secret = createSecret()
    const logs = captureLogs()

    api.send({ send_message: { payload: 'hi', to: `0x${secret}` } })

    for (const peer of [api, other]) expect(takePayloads(peer)).toEqual(['hi'])
    expect(getLeaks(logs, secret)).toEqual([])
  })
})

describe('a message from another node', () => {
  it.each<{ description: string; toPacket: (envelope: MessageEnvelope) => Record<string, unknown> }>([
    { description: 'on its own', toPacket: envelope => ({ message: { envelope, hops: 0 } }) },
    { description: 'in a batch', toPacket: envelope => ({ message_batch: { packets: [{ envelope, hops: 0 }] } }) },
    { description: 'to store, from an older version', toPacket: envelope => ({ store_message: envelope }) },
    { description: 'to deliver, from an older version', toPacket: envelope => ({ deliver_message: envelope }) },
  ])('is shown, relayed, held and delivered without getting into the logs: $description', async ({ toPacket }) => {
    const { api, connect, other, sender } = await createNode()
    const late = createRemotePeer('late')
    const secret = createSecret()
    const envelope = signMessage(author, late.socket.identity.address, secret)
    const logs = captureLogs()

    sender.send(toPacket(envelope))
    sender.send(toPacket(envelope))
    await connect(late)

    for (const peer of [api, other]) expect(takePayloads(peer).filter(payload => payload === secret)).toEqual([secret])
    expect(takePayloads(late)).toContain(secret)
    expect(getLeaks(logs, secret)).toEqual([])
  })

  it.each<{ reason: string; toEnvelope: (secret: string) => MessageEnvelope }>([
    { reason: 'signed by someone else', toEnvelope: secret => ({ ...signMessage(author, OFFLINE, secret), from: stranger.address }) },
    { reason: 'expired', toEnvelope: secret => signMessage(author, OFFLINE, secret, { timestamp: Date.now() - 2 * HOUR }) },
    { reason: 'from the future', toEnvelope: secret => signMessage(author, OFFLINE, secret, { timestamp: Date.now() + HOUR }) },
    {
      reason: 'with the signed text split at another colon',
      // The signed text is from:to:timestamp:payload, so these fields join up to the text that was signed.
      toEnvelope: secret => {
        const signed = signMessage(author, OFFLINE, `${secret}:${Date.now()}:hi`)
        return { ...signed, payload: 'hi', timestamp: Number(signed.payload.split(':')[1]), to: `${OFFLINE}:${signed.timestamp}:${secret}` }
      },
    },
  ])('is refused without getting into the logs: $reason', async ({ toEnvelope }) => {
    const { api, other, sender } = await createNode()
    const secret = createSecret()
    const envelope = toEnvelope(secret)
    const logs = captureLogs()

    sender.send({ message: { envelope, hops: 0 } })
    sender.send({ message_batch: { packets: [{ envelope, hops: 0 }] } })

    for (const peer of [api, other]) expect(peer.take()).toEqual([])
    expect(getSinks(logs)).toEqual(['broadcast', 'console', 'event', 'sentry'])
    expect(getLeaks(logs, secret)).toEqual([])
  })
})

describe('a message that cannot be read', () => {
  const envelope = signMessage(author, OFFLINE)

  it.each<{ reason: string; toText: (secret: string) => string }>([
    { reason: 'not JSON', toText: secret => `{"message":{"envelope":{"payload":${secret}` },
    { reason: 'only text', toText: secret => JSON.stringify(secret) },
    { reason: 'a list', toText: secret => JSON.stringify([secret]) },
    { reason: 'of an unknown type', toText: secret => JSON.stringify({ new_message: { payload: secret } }) },
    { reason: 'with its text in the place of the type', toText: secret => JSON.stringify({ [secret]: envelope }) },
    { reason: 'text in the place of the packet', toText: secret => JSON.stringify({ message: secret }) },
    { reason: 'with too many hops', toText: secret => JSON.stringify({ message: { envelope: { ...envelope, payload: secret }, hops: 6 } }) },
    { reason: 'with its text in every field', toText: secret => JSON.stringify({ message: { envelope: { from: secret, payload: [secret], sig: { [secret]: secret }, timestamp: secret, to: secret, ttl: secret }, hops: secret } }) },
    { reason: 'a batch of text', toText: secret => JSON.stringify({ message_batch: { packets: secret } }) },
    { reason: 'a request to send something other than text', toText: secret => JSON.stringify({ send_message: { payload: { [secret]: secret }, to: secret } }) },
  ])('is refused without getting into the logs: $reason', async ({ toText }) => {
    const { api, other, sender } = await createNode()
    const secret = createSecret()
    const logs = captureLogs()

    for (const peer of [api, sender]) peer.sendText(toText(secret))

    for (const peer of [api, other]) expect(peer.take()).toEqual([])
    expect(getSinks(logs)).toEqual(ALL_SINKS)
    expect(getLeaks(logs, secret)).toEqual([])
  })

  it('does not get text in the place of its nonce into the logs', async () => {
    const { other, sender } = await createNode()
    const secret = createSecret()
    const logs = captureLogs()

    sender.send({ message: { envelope, hops: 0 }, nonce: secret })

    expect(takePayloads(other)).toEqual(['hi'])
    expect(getLeaks(logs, secret)).toEqual([])
  })
})

describe('the signature of a message that is used to authenticate', () => {
  const hostname = '127.0.0.1:14545'
  const node = { connectMessage: '', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port: 14545, preferTransport: 'TCP' as const, username: 'TestNode' }
  const createAuth = (secret: string): Auth => ({ address: author.address, hostname, plugins: [], signature: signMessage(author, OFFLINE, secret).sig, userAgent: 'Hydrabase/test', username: 'Replayer' })

  it('is refused from a client without getting the message into the logs', async () => {
    const secret = createSecret()
    const auth = createAuth(secret)
    const logs = captureLogs()

    expect(await verifyClient(node, hostname, auth, 'key', Trace.start('Verifying client'))).toEqual([403, expect.any(String)])

    expect(getSinks(logs)).toEqual(ALL_SINKS)
    expect(getLeaks(logs, secret)).toEqual([])
  })

  it('is refused from a server without getting the message into the logs', () => {
    const secret = createSecret()
    const auth = createAuth(secret)
    const logs = captureLogs()

    expect(verifyServer(auth, hostname, Trace.start('Verifying server'))).toEqual([500, expect.any(String)])

    expect(getSinks(logs)).toEqual(ALL_SINKS)
    expect(getLeaks(logs, secret)).toEqual([])
  })
})
