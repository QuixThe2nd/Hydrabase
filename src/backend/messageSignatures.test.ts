/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it } from 'bun:test'

import type { MessageEnvelope } from '../types/hydrabase-schemas'

import { Trace } from '../utils/trace'
import { createAuthor, signMessage } from './testing/messages'
import { closeTestNodes, createApiClient, createRemotePeer, createTestNode, recordLogs, type RemotePeer } from './testing/peerManager'

const [author, stranger] = [createAuthor(), createAuthor()]
const OFFLINE = createAuthor().address

/** A node with the web UI open and two peers, none of which wrote the messages that `sender` passes on. */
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

/** Rewrites the parts of a serialised signature, which is JSON. */
const rewriteSignature = ({ sig }: MessageEnvelope, changes: Record<string, unknown>) => {
  const { json, meta } = JSON.parse(sig) as { json: Record<string, unknown>; meta: unknown }
  return JSON.stringify({ json: { ...json, ...changes }, meta })
}

afterEach(closeTestNodes)

describe('a message that its sender did not sign', () => {
  const signed = signMessage(author, OFFLINE)
  const withTimeInPayload = signMessage(author, OFFLINE, `${Date.now()}:hi`)

  it.each<{ envelope: MessageEnvelope; reason: string }>([
    { envelope: { ...signed, from: stranger.address }, reason: 'signed by someone else' },
    { envelope: { ...signed, from: `0x${author.address.slice(2).toUpperCase()}` }, reason: 'from an address in another letter case' },
    { envelope: { ...signed, payload: 'changed' }, reason: 'with another payload' },
    { envelope: { ...signed, to: stranger.address }, reason: 'with another recipient' },
    { envelope: { ...signed, to: '0x0' }, reason: 'turned into global chat' },
    { envelope: { ...signed, timestamp: signed.timestamp + 1 }, reason: 'with another timestamp' },
    // The signed text is from:to:timestamp:payload, so these fields join up to the text that was signed.
    { envelope: { ...withTimeInPayload, payload: 'hi', timestamp: Number(withTimeInPayload.payload.split(':')[0]), to: `${OFFLINE}:${withTimeInPayload.timestamp}` }, reason: 'with the signed text split at another colon' },
    { envelope: { ...signed, sig: '' }, reason: 'without a signature' },
    { envelope: { ...signed, sig: 'signature' }, reason: 'with a signature that is not JSON' },
    { envelope: { ...signed, sig: '{"json":{}}' }, reason: 'with an empty signature' },
    { envelope: { ...signed, sig: rewriteSignature(signed, { recid: 7 }) }, reason: 'with an impossible recovery id' },
    { envelope: { ...signed, sig: rewriteSignature(signed, { signature: [1, 2, 3] }) }, reason: 'with a signature that is too short' },
    { envelope: { ...signed, sig: rewriteSignature(signed, { signature: Array.from({ length: 64 }, () => 0) }) }, reason: 'with a signature of zeros' },
  ])('is not shown, stored, held or relayed: $reason', async ({ envelope }) => {
    const { api, connect, other, peerManager, sender } = await createNode()
    const newcomer = createRemotePeer('newcomer')
    const history = [...peerManager.messageHistory]
    const logs = recordLogs()

    sender.send({ message: { envelope, hops: 0 } })

    for (const peer of [api, other, sender]) expect(peer.take()).toEqual([])
    expect(peerManager.messageHistory).toEqual(history)
    expect(logs.map(({ stack }) => stack).join('\n')).toContain('invalid signature')
    await connect(newcomer)
    expect(takePayloads(newcomer)).not.toContain(envelope.payload)
  })

  it('does not stop the others in its batch', async () => {
    const { api, other, peerManager, sender } = await createNode()
    const logs = recordLogs()
    const [first, last] = [signMessage(author, OFFLINE, 'first'), signMessage(author, OFFLINE, 'last')]

    sender.send({ message_batch: { packets: [
      { envelope: first, hops: 0 },
      { envelope: { ...signMessage(author, OFFLINE, 'malformed'), sig: 'signature' }, hops: 0 },
      { envelope: { ...signMessage(author, OFFLINE, 'forged'), from: stranger.address }, hops: 0 },
      { envelope: last, hops: 0 },
    ] } })

    for (const peer of [api, other]) expect(takePayloads(peer)).toEqual(['first', 'last'])
    expect(peerManager.messageHistory.slice(-2)).toEqual([first, last])
    expect(logs.at(-1)?.stack).toContain('2 accepted, 2 relayed, 0 duplicates, 0 expired, 0 over hop limit, 2 invalid')
  })

  it('does not get its content into the logs', async () => {
    const { sender } = await createNode()
    const logs = recordLogs()

    sender.send({ message: { envelope: { ...signMessage(author, OFFLINE, 'private words'), from: stranger.address }, hops: 0 } })

    expect(JSON.stringify(logs)).not.toContain('private words')
  })
})

describe('a message that its sender signed', () => {
  it.each<{ description: string; envelope: MessageEnvelope }>([
    { description: 'to a peer', envelope: signMessage(author, OFFLINE) },
    { description: 'to global chat', envelope: signMessage(author, '0x0') },
    { description: 'with colons and other scripts in it', envelope: signMessage(author, OFFLINE, 'a:1:🌍') },
    { description: 'with the lifetime of a day that older versions ask for', envelope: signMessage(author, OFFLINE, 'hi', { ttl: 86_400_000 }) },
  ])('is accepted from a third peer: $description', async ({ envelope }) => {
    const { api, other, peerManager, sender } = await createNode()

    sender.send({ message: { envelope, hops: 2 } })

    expect(other.take()).toEqual([{ message: { envelope, hops: 3 } }])
    expect(api.take()).toEqual([{ message: { envelope, hops: 2 } }])
    expect(peerManager.messageHistory.at(-1)).toEqual(envelope)
  })

  it('is accepted in the forms that older versions send', async () => {
    const { other, sender } = await createNode()

    sender.send({ store_message: signMessage(author, OFFLINE, 'store') })
    sender.send({ deliver_message: signMessage(author, OFFLINE, 'deliver') })

    expect(takePayloads(other)).toEqual(['store', 'deliver'])
  })

  it('is accepted by another node that got it from this one', async () => {
    const [from, to] = [createTestNode(), createTestNode()]
    const [receiver, relay] = [createRemotePeer('receiver'), createRemotePeer('relay')]
    await from.connect(receiver)
    await to.connect(relay)
    receiver.take()

    from.peerManager.createAndSendMessage('0x0', 'hello all', Trace.start('Sending test message', true, true))
    const [sent] = receiver.take()
    relay.send(sent as Record<string, unknown>)

    expect(to.peerManager.messageHistory.at(-1)).toMatchObject({ from: from.address, payload: 'hello all', to: '0x0' })
  })
})
