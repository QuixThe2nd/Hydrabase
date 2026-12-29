/* eslint-disable max-lines-per-function */
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'

import type { MessageEnvelope } from '../types/hydrabase-schemas'

import { Trace } from '../utils/trace'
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

/** Writes a signature, which is JSON, in another way without changing what it says. */
const reserialise = (sig: string) => {
  const { json, meta } = JSON.parse(sig) as { json: Record<string, unknown>; meta: unknown }
  return JSON.stringify({ json: Object.fromEntries(Object.entries(json).toReversed()), meta }, null, 2)
}

describe('a message that is already known', () => {
  it.each<{ change: (envelope: MessageEnvelope) => MessageEnvelope; difference: string }>([
    { change: envelope => ({ ...envelope, ttl: envelope.ttl + 1 }), difference: 'another ttl' },
    { change: envelope => ({ ...envelope, sig: reserialise(envelope.sig) }), difference: 'its signature written differently' },
  ])('is not shown, stored, held or relayed again with $difference', async ({ change }) => {
    const { api, connect, other, peerManager, sender } = await createNode()
    const newcomer = createRemotePeer('newcomer')
    const envelope = signMessage(author, OFFLINE)
    sender.send({ message: { envelope, hops: 0 } })
    for (const peer of [api, other]) peer.take()

    sender.send({ message: { envelope: change(envelope), hops: 0 } })

    for (const peer of [api, other]) expect(peer.take()).toEqual([])
    expect(peerManager.messageHistory.filter(({ payload }) => payload === 'hi')).toEqual([envelope])
    await connect(newcomer)
    expect(takePayloads(newcomer).filter(payload => payload === 'hi')).toEqual(['hi'])
  })

  it('is not taken for a new one when this node wrote it', async () => {
    const { api, peerManager, sender } = await createNode()
    peerManager.createAndSendMessage(OFFLINE, 'mine', Trace.start('Sending test message', true, true))
    const envelope = peerManager.messageHistory.at(-1)
    api.take()

    sender.send({ message: { envelope: { ...envelope, ttl: HOUR }, hops: 1 } })

    expect(api.take()).toEqual([])
    expect(peerManager.messageHistory.at(-1)).toBe(envelope)
  })

  it('stays known after its own ttl, because a copy can have a longer one', async () => {
    const { api, other, sender } = await createNode()
    const envelope = signMessage(author, OFFLINE, 'hi', { ttl: MINUTE })
    sender.send({ message: { envelope, hops: 0 } })
    jest.setSystemTime(NOW + MINUTE)
    jest.advanceTimersByTime(10 * SECOND)
    for (const peer of [api, other]) peer.take()

    sender.send({ message: { envelope: { ...envelope, ttl: DAY }, hops: 0 } })
    sender.send({ message: { envelope: signMessage(author, OFFLINE, 'next'), hops: 0 } })

    for (const peer of [api, other]) expect(peer.take().flatMap(({ message }) => message?.envelope.payload ?? [])).toEqual(['next'])
  })

  it('takes no memory once no copy of it can be accepted', async () => {
    const { peerManager, sender } = await createNode()
    const { messages } = peerManager as unknown as { messages: object }
    const countRemembered = () => Object.entries(messages)
      .map(([name, value]) => name === 'peers' ? 0 : Array.isArray(value) ? value.length : value instanceof Map ? value.size : 0)
      .reduce((total, size) => total + size, 0)
    for (const timestamp of [NOW, NOW + 10 * MINUTE]) sender.send({ message: { envelope: signMessage(author, OFFLINE, 'hi', { timestamp }), hops: 0 } })
    expect(countRemembered()).toBeGreaterThan(0)

    jest.advanceTimersByTime(6 * HOUR + 10 * MINUTE)

    expect(countRemembered()).toBe(0)
  })
})

describe('a message that is not known yet', () => {
  it.each<{ change: (envelope: MessageEnvelope) => MessageEnvelope; description: string }>([
    { change: envelope => ({ ...envelope, sig: 'signature' }), description: 'with a malformed signature' },
    { change: envelope => ({ ...envelope, sig: signMessage(createAuthor(), OFFLINE).sig }), description: 'signed by someone else' },
    { change: envelope => ({ ...envelope, ttl: 1 }), description: 'that says it has expired' },
  ])('is accepted after a copy $description', async ({ change }) => {
    const { api, other, sender } = await createNode()
    const envelope = signMessage(author, OFFLINE, 'hi', { timestamp: NOW - 1 })

    sender.send({ message: { envelope: change(envelope), hops: 0 } })
    sender.send({ message: { envelope, hops: 0 } })

    expect(api.take()).toEqual([{ message: { envelope, hops: 0 } }])
    expect(other.take()).toEqual([{ message: { envelope, hops: 1 } }])
  })

  it.each<{ description: string; next: MessageEnvelope }>([
    { description: 'a millisecond later', next: signMessage(author, OFFLINE, 'hi', { timestamp: NOW + 1 }) },
    { description: 'to someone else', next: signMessage(author, '0x0', 'hi', { timestamp: NOW }) },
    { description: 'by someone else', next: signMessage(createAuthor(), OFFLINE, 'hi', { timestamp: NOW }) },
  ])('is accepted when it says the same as another one, sent $description', async ({ next }) => {
    const { other, sender } = await createNode()

    for (const envelope of [signMessage(author, OFFLINE, 'hi', { timestamp: NOW }), next]) sender.send({ message: { envelope, hops: 0 } })

    expect(other.take()).toHaveLength(2)
  })
})
