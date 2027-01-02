/* eslint-disable max-lines-per-function */
import type { UTPConnection, UTPSocket } from 'utp-socket'

import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { once } from 'node:events'
import utp from 'utp-socket'

import { Trace } from '../../../utils/trace'
import { Account, generatePrivateKey } from '../../crypto/Account'
import { signLoginProof } from '../../protocol/HIP1_Identity/loginProof'
import { startPeer, stopAll } from '../../testing/runNode'
import { authenticatedPeers } from '../authenticatedPeers'
import { UTPClient } from './client'
import { resetConnection } from './reset'

const sockets: UTPSocket[] = []

const createSocket = async () => {
  const socket = utp()
  sockets.push(socket)
  const listening = once(socket, 'listening')
  socket.listen(0, '127.0.0.1')
  await listening
  return socket
}

/** Opens a connection from one socket to the other. Returns both ends of it. */
const connect = async (from: UTPSocket, to: UTPSocket) => {
  const accepted = once(to, 'connection') as Promise<[UTPConnection]>
  const dialled = from.connect(to.address().port, '127.0.0.1')
  await once(dialled, 'connect')
  const [inbound] = await accepted
  return { dialled, inbound }
}

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.unref()
  await stopAll()
  authenticatedPeers.clear()
})

describe('resetting a UTP connection', () => {
  it('frees the connection on both sides', async () => {
    const [node, peer] = [await createSocket(), await createSocket()]
    const { dialled, inbound } = await connect(peer, node)

    const closed = Promise.all([once(dialled, 'close'), once(inbound, 'close')])
    resetConnection(inbound, node)
    await closed

    // A socket only closes once none of its connections is open.
    const socketsClosed = Promise.all([once(node, 'close'), once(peer, 'close')])
    node.close()
    peer.close()
    await socketsClosed
  })

  it('ends the connection on the side of the peer even if two packets are lost', async () => {
    const [node, peer] = [await createSocket(), await createSocket()]
    const { dialled, inbound } = await connect(peer, node)
    spyOn(node, 'send').mockImplementationOnce(() => undefined).mockImplementationOnce(() => undefined)

    const closed = once(dialled, 'close')
    resetConnection(inbound, node)
    await closed
  })

  it('leaves a newer connection to another port of the same host alone', async () => {
    const [node, lost, peer] = [await createSocket(), await createSocket(), await createSocket()]
    const { dialled: older } = await connect(node, lost)
    const { dialled: newer, inbound } = await connect(node, peer)

    const closed = once(older, 'close')
    resetConnection(older, node)
    await closed

    const received = once(newer, 'data').then(String)
    inbound.write('still connected')
    expect(await received).toBe('still connected')
  })

  it('leaves the next connection of the same peer alone if the first one ended before it was refused', async () => {
    const [node, peer] = [await createSocket(), await createSocket()]
    const host = startPeer({ isHeld: true })
    const first = await connect(peer, node)
    const refused = UTPClient.authenticateConnectedPeer(first.inbound, node, '0x1', () => undefined)
    const proof = signLoginProof(new Account(generatePrivateKey()), host.hostname, '0x1', Trace.start('Test proof', true, true))
    first.dialled.write(`${JSON.stringify({ hello: host.hostname, proof })}\n`)
    await host.dialed
    const ended = once(first.inbound, 'close')
    resetConnection(first.dialled, peer)
    await ended
    const second = await connect(peer, node)
    expect(second.inbound._sendId).toBe(first.inbound._sendId)

    host.answer()
    expect(await refused).toBe(false)

    // Packets stay in order here, so a reset would arrive before this.
    const received = Promise.race([once(second.dialled, 'data').then(String), once(second.dialled, 'close').then(() => 'closed')])
    second.inbound.write('still connected')
    expect(await received).toBe('still connected')
  })
})
