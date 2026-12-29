import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'

import { createAuthor, signMessage } from './testing/messages'
import { closeTestNodes, createApiClient, createRemotePeer, createTestNode, type RemotePeer } from './testing/peerManager'

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const NOW = Date.UTC(2026, 0, 1)

const author = createAuthor()
const OFFLINE = createAuthor().address

const createNode = async () => {
  const [api, other, sender] = [createApiClient(), createRemotePeer('other'), createRemotePeer('sender')]
  const testNode = createTestNode()
  for (const peer of [api, other, sender]) await testNode.connect(peer)
  for (const peer of [api, other, sender]) peer.take()
  return { ...testNode, api, other, sender }
}

const takePayloads = (peer: RemotePeer) => peer.take().flatMap(({ message_batch }) => message_batch?.packets ?? []).map(({ envelope }) => envelope.payload)

beforeEach(() => { jest.useFakeTimers({ now: NOW }) })
afterEach(async () => {
  jest.useRealTimers()
  await closeTestNodes()
})

describe('the lifetime of a message', () => {
  it.each([
    { description: 'one millisecond short of 6 hours old', timestamp: NOW - 6 * HOUR + 1 },
    { description: 'exactly 10 minutes ahead of this clock', timestamp: NOW + 10 * MINUTE },
  ])('lets a message in that is $description, and relays it unchanged', async ({ timestamp }) => {
    const { api, other, peerManager, sender } = await createNode()
    const envelope = signMessage(author, OFFLINE, 'hi', { timestamp, ttl: DAY })

    sender.send({ message: { envelope, hops: 0 } })

    expect(api.take()).toEqual([{ message: { envelope, hops: 0 } }])
    expect(other.take()).toEqual([{ message: { envelope, hops: 1 } }])
    expect(peerManager.messageHistory.at(-1)).toEqual(envelope)
  })

  it.each([
    { description: '6 hours old', timestamp: NOW - 6 * HOUR },
    { description: 'one millisecond more than 10 minutes ahead of this clock', timestamp: NOW + 10 * MINUTE + 1 },
    { description: 'a year ahead of this clock', timestamp: NOW + 365 * DAY },
  ])('keeps a message out that is $description', async ({ timestamp }) => {
    const { api, connect, other, peerManager, sender } = await createNode()
    const newcomer = createRemotePeer('newcomer')
    const envelope = signMessage(author, OFFLINE, 'hi', { timestamp, ttl: DAY })

    sender.send({ message: { envelope, hops: 0 } })

    for (const peer of [api, other]) expect(peer.take()).toEqual([])
    expect(peerManager.messageHistory).not.toContainEqual(envelope)
    await connect(newcomer)
    expect(takePayloads(newcomer)).not.toContain('hi')
  })

  it('ends 6 hours after its timestamp, however long the sender asked for', async () => {
    const { connect, peerManager, sender } = await createNode()
    const [before, after] = [createRemotePeer('before'), createRemotePeer('after')]
    const envelope = signMessage(author, OFFLINE, 'hi', { ttl: Number.MAX_SAFE_INTEGER })
    sender.send({ message: { envelope, hops: 0 } })

    jest.setSystemTime(NOW + 6 * HOUR - 1)
    await connect(before)
    expect(takePayloads(before)).toContain('hi')

    jest.setSystemTime(NOW + 6 * HOUR)
    await connect(after)
    expect(takePayloads(after)).not.toContain('hi')
    jest.advanceTimersByTime(10 * SECOND)
    expect(peerManager.messageHistory).not.toContainEqual(envelope)
  })
})
