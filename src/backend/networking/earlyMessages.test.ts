import type { UTPConnection, UTPSocket } from 'utp-socket'

import { afterEach, describe, expect, it } from 'bun:test'
import { EventEmitter } from 'node:events'

import type { Socket } from '../../types/hydrabase'

import { Trace } from '../../utils/trace'
import { signLoginProof } from '../protocol/HIP1_Identity/loginProof'
import { Inbox } from '../testing/inbox'
import { createAuthor } from '../testing/messages'
import { closeRawConnections, dial } from '../testing/rawConnections'
import { startPeer, stopAll } from '../testing/runNode'
import { authenticatedPeers } from './authenticatedPeers'
import { UTPClient } from './utp/client'

/** More than a node keeps of a peer that it has not added. */
const TOO_MUCH = [
  { early: Array.from({ length: 5_000 }, () => 'x'), name: 'too many messages' },
  { early: ['x'.repeat(5 * 1024 * 1024)], name: 'too much data' },
]

afterEach(async () => {
  closeRawConnections()
  await stopAll()
  authenticatedPeers.clear()
})

/** What a handler gets that is only registered now. */
const handleNow = (client: Socket) => {
  const inbox = new Inbox()
  client.onMessage(inbox.receive)
  return inbox
}

const isLater = (message: string) => message === 'later'

/** Greets a node over a connection without a network. A real one is too slow to reach the limit before the login times out. */
const greet = () => {
  const { address } = createAuthor()
  const peer = startPeer({ isHeld: true })
  const emitter = new EventEmitter()
  let isClosed = false
  const connection = Object.assign(emitter, {
    _closing: () => {
      isClosed = true
      emitter.emit('close')
    },
    _sendId: 1,
    // Only offers the peer to end the connection, so more can arrive.
    destroy: () => undefined,
    remoteAddress: '127.0.0.1',
    remotePort: 1,
    setTimeout: () => undefined,
  }) as unknown as UTPConnection
  const login = UTPClient.authenticateConnectedPeer(connection, { _connections: {}, send: () => undefined } as unknown as UTPSocket, address, () => undefined)
  const send = (message: string) => emitter.emit('data', Buffer.from(`${message}\n`))
  send(JSON.stringify({ hello: peer.hostname, proof: signLoginProof(peer.account, peer.hostname, address, Trace.start('Test greeting', true, true)) }))
  /** Lets the node finish the login, which must succeed. */
  const finishLogin = async () => {
    peer.answer()
    const client = await login
    if (!client) throw new Error('The login was refused')
    return client
  }
  return { answer: peer.answer, finishLogin, isClosed: () => isClosed, login, send }
}

describe('messages that arrive over an incoming UTP connection before anything handles them', () => {
  it('are handled once and in order, before later ones', async () => {
    const { finishLogin, send } = greet()
    send('1')
    send('2')
    const client = await finishLogin()
    send('3')
    const inbox = handleNow(client)
    send('later')

    expect(await inbox.until(isLater)).toEqual(['1', '2', '3', 'later'])
  })

  it.each(TOO_MUCH)('end the login if there are $name', async ({ early }) => {
    const { answer, isClosed, login, send } = greet()
    for (const message of early) send(message)

    expect(isClosed()).toBe(true)
    answer()
    expect(await login).toBe(false)
  })

  it.each(TOO_MUCH)('end the connection if there are $name after the login', async ({ early }) => {
    const { finishLogin, isClosed, send } = greet()
    await finishLogin()
    expect(isClosed()).toBe(false)
    for (const message of early) send(message)

    expect(isClosed()).toBe(true)
  })

  it('are dropped once the node closes the connection', async () => {
    const { finishLogin, send } = greet()
    const client = await finishLogin()
    send('1')
    client.close()
    send('2')

    const received: string[] = []
    client.onMessage(message => { received.push(message) })
    expect(received).toEqual([])
  })
})

describe('messages that arrive over an outgoing WebSocket before anything handles them', () => {
  const connect = async (early: string[]) => {
    const peer = startPeer({ early })
    return { client: await dial(startPeer(), peer.hostname), peer }
  }

  it('are handled once and in order, before later ones', async () => {
    const { client, peer } = await connect(['1', '2', '3'])
    await peer.arrived
    const inbox = handleNow(client)
    peer.send('later')

    expect(await inbox.until(isLater)).toEqual(['1', '2', '3', 'later'])
  })

  it.each<{ close: (connection: { client: { close: () => void }; peer: { disconnect: () => void } }) => void; name: string }>([
    { close: ({ client }) => client.close(), name: 'the node' },
    { close: ({ peer }) => peer.disconnect(), name: 'the peer' },
  ])('are dropped once $name closes the connection', async ({ close }) => {
    const { client, peer } = await connect(['1', '2', '3'])
    await peer.arrived
    const closed = Promise.withResolvers<undefined>()
    client.onClose(() => closed.resolve(undefined))
    close({ client, peer })
    await closed.promise

    const received: string[] = []
    client.onMessage(message => { received.push(message) })
    expect(received).toEqual([])
  })

  it.each(TOO_MUCH)('make the node hang up if there are $name', async ({ early }) => {
    const { client, peer } = await connect(early)

    expect(await Promise.race([peer.disconnected.then(() => 'closed'), peer.arrived.then(() => 'open')])).toBe('closed')
    const received: string[] = []
    client.onMessage(message => { received.push(message) })
    expect(received).toEqual([])
  })
})
