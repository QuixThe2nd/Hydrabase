import type { UTPConnection } from 'utp-socket'

import { once } from 'node:events'
import net from 'node:net'
import utp from 'utp-socket'
import { z } from 'zod'

import type { Config } from '../../types/hydrabase'
import type { Account } from '../crypto/Account'

import { Trace } from '../../utils/trace'
import { authenticatePeer } from '../networking/http'
import { resetConnection } from '../networking/utp/reset'
import WebSocketClient from '../networking/ws/client'
import { MessagePacketSchema } from '../protocol/HIP2_Messaging'
import { Inbox } from './inbox'

type Hostname = `${string}:${number}`

const MessageFrameSchema = z.object({ message: MessagePacketSchema })

const cleanups: (() => void)[] = []

/** Closes every connection opened since the last call. */
export const closeRawConnections = () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
}

/** Who a frame from a node is a message to, if it is one. */
const getRecipient = (frame: string) => MessageFrameSchema.safeParse(JSON.parse(frame)).data?.message.envelope.to

/** Calls `onFrame` with every line that a node sends over this connection. */
const readFrames = (connection: UTPConnection, onFrame: (frame: string) => void) => {
  let text = ''
  connection.on('data', data => {
    text += data.toString()
    const frames = text.split('\n')
    text = frames.pop() ?? ''
    frames.forEach(onFrame)
  })
}

/** Sends these frames. Resolves once the node has confirmed that it received all of them. */
const sendFrames = (connection: UTPConnection, frames: string[]): Promise<undefined> => {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  frames.forEach((frame, index) => connection.write(`${frame}\n`, () => {
    if (index === frames.length - 1) connection.once('flush', () => resolve(undefined))
  }))
  return promise
}

/**
 * Opens a UTP connection to a node. A node greets every peer it adds with a message to that peer, so `outcome` is the address
 * it takes the connection for, or `refused` if it hangs up first. Every address in 127.0.0.0/8 is this machine, so `source`
 * can stand for another one.
 */
export const connectByUtp = async (node: Hostname, source = '127.0.0.1') => {
  const outcome = Promise.withResolvers<string>()
  const [host, port] = node.split(':') as [string, string]
  const socket = utp()
  const bound = once(socket, 'listening')
  socket.bind(0, source)
  await bound
  const connection = socket.connect(Number(port), host)
  const inbox = new Inbox()
  readFrames(connection, frame => {
    inbox.receive(frame)
    const recipient = getRecipient(frame)
    if (recipient) outcome.resolve(recipient)
  })
  for (const event of ['close', 'end'] as const) connection.on(event, () => outcome.resolve('refused'))
  connection.on('error', outcome.reject)
  // A node does not notice that a UTP peer only stopped sending, which is all that `destroy` tells it.
  const reset = () => resetConnection(connection, socket)
  cleanups.push(() => {
    reset()
    socket.unref()
  })
  return { inbox, outcome: outcome.promise, reset, send: (...messages: string[]) => sendFrames(connection, messages) }
}

/** Sends a node `greeting` over UTP. Returns the address it takes the connection for, or `refused`. */
export const greetByUtp = async (node: Hostname, greeting: Record<string, unknown>, source = '127.0.0.1'): Promise<string> => {
  const { outcome, send } = await connectByUtp(node, source)
  // A node that hangs up at once may never confirm it.
  send(JSON.stringify(greeting))
  return await outcome
}

/** Logs in to a node over WebSocket with these headers. Returns the address it takes the connection for, or `refused`. */
export const logInByWebSocket = (node: Hostname, headers: Record<string, string>): Promise<string> => {
  const { promise, resolve } = Promise.withResolvers<string>()
  // Bun accepts headers here, which the DOM type of WebSocket leaves out.
  const BunWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket
  const socket = new BunWebSocket(`ws://${node}`, { headers })
  socket.addEventListener('message', ({ data }) => {
    const recipient = getRecipient(String(data))
    if (recipient) resolve(recipient)
  })
  for (const event of ['close', 'error'] as const) socket.addEventListener(event, () => resolve('refused'))
  cleanups.push(() => socket.close())
  return promise
}

const listenByUtp = <T>(port: number, onConnection: (connection: UTPConnection, resolve: (value: T) => void) => void): Promise<T> => {
  const { promise, reject, resolve } = Promise.withResolvers<T>()
  const socket = utp()
  socket.on('error', reject)
  socket.on('connection', connection => onConnection(connection, resolve))
  socket.listen(port, '127.0.0.1')
  cleanups.push(() => socket.unref())
  return promise
}

/** Accepts UTP connections on this port of 127.0.0.1. Returns the first line that a node sends. */
export const acceptByUtp = (port: number): Promise<string> => listenByUtp(port, readFrames)

/** Accepts a UTP connection on this port of 127.0.0.1, and sends these frames as soon as it is open. */
export const acceptByUtpAndSend = (port: number, early: string[]) => listenByUtp<{ inbox: Inbox; send: (...messages: string[]) => Promise<undefined> }>(port, (connection, resolve) => {
  const inbox = new Inbox()
  readFrames(connection, inbox.receive)
  sendFrames(connection, early)
  resolve({ inbox, send: (...messages) => sendFrames(connection, messages) })
})

/** Logs a peer in to the node at this address with the code that this version dials with. */
export const dial = async ({ account, node }: { account: Account; node: Config['node'] }, hostname: Hostname) => {
  const trace = Trace.start('Test dial', true, true)
  const identity = await authenticatePeer(hostname, 'TCP', trace)
  if (Array.isArray(identity)) throw new Error(identity[1])
  const client = await WebSocketClient.init({ ...identity, bio: identity.bio }, account, node, [], trace)
  cleanups.push(() => client.close())
  return client
}

/** Passes every byte on to a node, like a port that Docker or a router maps. The node sees `source` as the other side. Returns the address it is mapped to. */
export const mapPort = (node: Hostname, source = '127.0.0.1'): Promise<Hostname> => {
  const { promise, reject, resolve } = Promise.withResolvers<Hostname>()
  const [host, port] = node.split(':') as [string, string]
  const sockets = new Set<net.Socket>()
  const server = net.createServer(incoming => {
    const outgoing = net.connect({ host, localAddress: source, port: Number(port) })
    incoming.pipe(outgoing).pipe(incoming)
    for (const [socket, other] of [[incoming, outgoing], [outgoing, incoming]] as const) {
      sockets.add(socket)
      socket.on('error', () => other.destroy())
    }
  })
  server.on('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    if (address === null || typeof address === 'string') reject(new Error('The mapped port has no number'))
    else resolve(`127.0.0.1:${address.port}`)
  })
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  return promise
}
