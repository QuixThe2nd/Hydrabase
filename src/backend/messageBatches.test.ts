import { afterEach, describe, expect, it } from 'bun:test'

import { createAuthor, signMessage } from './testing/messages'
import { captureLogs, closeTestNodes, createApiClient, createRemotePeer, createTestNode, type RemotePeer } from './testing/peerManager'

const author = createAuthor()
const OFFLINE = createAuthor().address
const envelope = signMessage(author, OFFLINE, 'unreadable')

/** A node with the web UI open and two peers. `sendBatch` returns the traces it causes. */
const createNode = async () => {
  const [api, other, sender] = [createApiClient(), createRemotePeer('other'), createRemotePeer('sender')]
  const testNode = createTestNode()
  for (const peer of [api, other, sender]) await testNode.connect(peer)
  for (const peer of [api, other, sender]) peer.take()
  const logs = captureLogs()
  const sendBatch = (message_batch: unknown) => {
    sender.send({ message_batch })
    return logs.filter(({ sink }) => sink === 'broadcast').map(({ text }) => text).join('\n')
  }
  return { ...testNode, api, other, sendBatch }
}

const takePayloads = (peer: RemotePeer) => peer.take()
  .flatMap(({ message, message_batch }) => message ? [message] : message_batch?.packets ?? [])
  .map(({ envelope: { payload } }) => payload)

afterEach(closeTestNodes)

describe('a batch with a packet that cannot be read', () => {
  it.each<{ packet: unknown; reason: string }>([
    { packet: { envelope, hops: 6 }, reason: 'with too many hops' },
    { packet: { envelope }, reason: 'without hops' },
    { packet: { envelope: { ...envelope, timestamp: 'now' }, hops: 0 }, reason: 'with a malformed envelope' },
    { packet: { hops: 0 }, reason: 'without an envelope' },
    { packet: 'text', reason: 'that is text' },
    { packet: null, reason: 'that is null' },
  ])('still delivers the others and counts that one as invalid: $reason', async ({ packet }) => {
    const { api, other, peerManager, sendBatch } = await createNode()
    const [first, last] = [signMessage(author, OFFLINE, 'first'), signMessage(author, OFFLINE, 'last')]

    const logs = sendBatch({ packets: [{ envelope: first, hops: 0 }, packet, { envelope: last, hops: 0 }] })

    for (const peer of [api, other]) expect(takePayloads(peer)).toEqual(['first', 'last'])
    expect(peerManager.messageHistory.slice(-2)).toEqual([first, last])
    expect(logs).toContain('2 accepted, 2 relayed, 0 duplicates, 0 expired, 0 over hop limit, 1 invalid')
  })

  it('counts it together with the ones that are invalid for another reason', async () => {
    const { api, other, sendBatch } = await createNode()
    const forged = { ...signMessage(author, OFFLINE, 'forged'), from: createAuthor().address }

    const logs = sendBatch({ packets: [{ envelope, hops: 6 }, { envelope: forged, hops: 0 }] })

    for (const peer of [api, other]) expect(peer.take()).toEqual([])
    expect(logs).toContain('0 accepted, 0 relayed, 0 duplicates, 0 expired, 0 over hop limit, 2 invalid')
  })
})

it.each<{ batch: unknown; reason: string }>([
  { batch: {}, reason: 'without packets' },
  { batch: { packets: { envelope, hops: 0 } }, reason: 'with one packet in place of a list' },
  { batch: { packets: [] }, reason: 'with an empty list' },
  { batch: [{ envelope, hops: 0 }], reason: 'that is only a list' },
])('a batch is refused as a whole $reason', async ({ batch }) => {
  const { api, other, sendBatch } = await createNode()

  const logs = sendBatch(batch)

  for (const peer of [api, other]) expect(peer.take()).toEqual([])
  expect(logs).toContain('Failed to parse message')
  expect(logs).not.toContain('Processed message batch')
})
