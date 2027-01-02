/* eslint-disable max-lines-per-function */
import type { UTPConnection, UTPSocket } from 'utp-socket'

import { afterEach, describe, expect, it, jest } from 'bun:test'
import dgram from 'node:dgram'
import { once } from 'node:events'
import utp from 'utp-socket'

import { Trace } from '../../../utils/trace'
import { Account, generatePrivateKey } from '../../crypto/Account'
import { signLoginProof } from '../../protocol/HIP1_Identity/loginProof'
import { closeTestNodes, createTestNode } from '../../testing/peerManager'
import { settle, until } from '../../testing/settle'
import { UTPClient } from './client'
import { resetConnection } from './reset'

const SECOND = 1_000
/** How often a connection sends again what the other side has not confirmed. */
const RESEND_MS = 500
/** The first ping leaves after 60 seconds and the second after 180. Each waits 90 seconds for its pong. */
const SECOND_MISSED_PONG_MS = 270 * SECOND
/** How the packets start that are sent again until they are confirmed: data, the end of the data, and a new connection. */
const RESENT_HEADERS = [0x01, 0x11, 0x41]

const cleanups: (() => void)[] = []

const createSocket = async () => {
  const socket = utp()
  const listening = once(socket, 'listening')
  socket.listen(0, '127.0.0.1')
  await listening
  cleanups.push(() => socket.unref())
  return socket
}

/** A UDP path to `port`. Each side can send as many packets over it as its allowance says, and the path loses the rest. */
const createPath = async (port: number) => {
  const [front, back] = [dgram.createSocket('udp4'), dgram.createSocket('udp4')]
  const bound = Promise.all([once(front, 'listening'), once(back, 'listening')])
  front.bind(0, '127.0.0.1')
  back.bind(0, '127.0.0.1')
  await bound
  cleanups.push(() => {
    front.close()
    back.close()
  })
  const allowance = { caller: Infinity, target: Infinity }
  const resendable = { caller: 0, target: 0 }
  let callerPort = 0
  const carry = (side: 'caller' | 'target', packet: Buffer, forward: () => void) => {
    if (RESENT_HEADERS.includes(packet.readUInt8(0))) resendable[side]++
    if (allowance[side]-- > 0) forward()
  }
  front.on('message', (packet, { port: source }) => {
    callerPort = source
    carry('caller', packet, () => back.send(packet, port, '127.0.0.1'))
  })
  back.on('message', packet => carry('target', packet, () => front.send(packet, callerPort, '127.0.0.1')))
  return { allowance, port: front.address().port, resendable }
}

/** A peer that accepts every connection, and a path to it. */
const startPeer = async () => {
  const socket = await createSocket()
  const connections: UTPConnection[] = []
  const received: string[] = []
  socket.on('connection', connection => {
    const index = connections.push(connection) - 1
    received.push('')
    connection.on('data', data => { received[index] += data.toString() })
  })
  cleanups.unshift(() => { for (const connection of connections) resetConnection(connection, socket) })
  return { connections, path: await createPath(socket.address().port), received }
}

const dial = async (socket: UTPSocket, port: number) => {
  const client = await UTPClient.connectToAuthenticatedPeer(
    { address: '0x2', bio: undefined, hostname: `127.0.0.1:${port}`, plugins: [], userAgent: 'Hydrabase/test', username: 'peer' },
    socket,
    { hello: '127.0.0.1:4100', proof: '' },
    Trace.start('Test dial', true, true),
  )
  cleanups.push(() => client.close('unresponsive'))
  return client
}

/** Fails if `side` still sends anything that it would send again. */
const expectNoResends = async ({ resendable }: { resendable: Record<'caller' | 'target', number> }, side: 'caller' | 'target') => {
  // What was sent before can still be under way.
  await settle()
  const before = resendable[side]
  // Shorter than the wait before a lost peer is dialled again.
  jest.advanceTimersByTime(8 * RESEND_MS)
  await settle()
  expect(resendable[side] - before).toBe(0)
}

afterEach(async () => {
  jest.useRealTimers()
  for (const cleanup of cleanups.splice(0)) cleanup()
  await closeTestNodes()
})

describe('a UTP connection', () => {
  it('ends at once when the peer misses two pongs, so that the peer can be dialled again', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const { connections, path, received } = await startPeer()
    const socket = await createSocket()
    const client = await dial(socket, path.port)
    const onClose = jest.fn()
    client.onClose(onClose)
    expect(await connect({ socket: client })).toBe(true)
    await until(() => received[0]?.includes('Hello!') === true)

    path.allowance.target = 0
    client.send('unconfirmed')
    jest.advanceTimersByTime(SECOND_MISSED_PONG_MS - 1)
    await settle()
    expect(peerManager.peers.size).toBe(1)
    jest.advanceTimersByTime(1)
    await until(() => peerManager.peers.size === 0)
    await expectNoResends(path, 'caller')
    const sent = path.resendable.caller
    client.send('too late')
    await settle()
    expect(path.resendable.caller).toBe(sent)
    expect(onClose).toHaveBeenCalledTimes(1)

    path.allowance.target = Infinity
    expect(await connect({ socket: await dial(socket, path.port) })).toBe(true)
    await until(() => received[1]?.includes('Hello!') === true)
    expect(connections).toHaveLength(2)
  })

  it('delivers all that is queued when the node closes it, however long a peer that still answers needs', async () => {
    jest.useFakeTimers()
    const { connections, path, received } = await startPeer()
    const client = await dial(await createSocket(), path.port)
    await until(() => received[0]?.endsWith('\n') === true)
    const greetingLength = received[0]?.length ?? 0
    const onEnd = jest.fn()
    connections[0]?.once('end', onEnd)

    const messages = Array.from({ length: 200 }, (_, index) => String(index).padEnd(9_999, 'x'))
    for (const message of messages) client.send(message)
    client.close()
    let rounds = 0
    for (; onEnd.mock.calls.length === 0 && rounds < 100; rounds++) {
      path.allowance.caller = 100
      jest.advanceTimersByTime(RESEND_MS)
      await settle()
    }

    expect(received[0]?.slice(greetingLength) === messages.map(message => `${message}\n`).join('')).toBe(true)
    // Otherwise this does not show that a slow peer gets the time it needs.
    expect(rounds * RESEND_MS).toBeGreaterThan(5 * SECOND)
  }, 30 * SECOND)

  it('ends if the peer stops confirming what was queued when the node closed it', async () => {
    jest.useFakeTimers()
    const { path, received } = await startPeer()
    const client = await dial(await createSocket(), path.port)
    await until(() => received[0]?.endsWith('\n') === true)
    const onClose = jest.fn()
    client.onClose(onClose)

    path.allowance.target = 0
    client.send('x'.repeat(9_999))
    client.close()
    jest.advanceTimersByTime(10 * SECOND)

    await expectNoResends(path, 'caller')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('is given up for good if the peer does not answer the dial', async () => {
    jest.useFakeTimers()
    const { path } = await startPeer()
    path.allowance.target = 0

    const dialled = dial(await createSocket(), path.port).catch(String)
    await until(() => path.resendable.caller > 0)
    jest.advanceTimersByTime(8 * SECOND)

    expect(await dialled).toContain('UTP connection timeout')
    await expectNoResends(path, 'caller')
  })

  const account = new Account(generatePrivateKey())
  /** Nothing listens on this port, so nobody can prove to be there. */
  const unreachable = '127.0.0.1:1'
  it.each([
    ['sends no valid greeting', {}],
    ['cannot be authenticated', { hello: unreachable, proof: signLoginProof(account, unreachable, '0x1', Trace.start('Test proof', true, true)) }],
  ])('ends if a peer that %s is gone before it confirms the refusal', async (_peer, greeting) => {
    jest.useFakeTimers()
    const [node, peer] = [await createSocket(), await createSocket()]
    const path = await createPath(node.address().port)
    const accepted = once(node, 'connection') as Promise<[UTPConnection]>
    const dialled = peer.connect(path.port, '127.0.0.1')
    const [inbound] = await accepted
    cleanups.unshift(() => resetConnection(dialled, peer))
    const refused = UTPClient.authenticateConnectedPeer(inbound, node, '0x1', () => undefined)
    inbound.once('data', () => { path.allowance.caller = 0 })
    dialled.write(`${JSON.stringify(greeting)}\n`)

    expect(await refused).toBe(false)
    await settle()
    jest.advanceTimersByTime(10 * SECOND)

    await expectNoResends(path, 'target')
    expect(inbound._closed).toBe(true)
  })
})
