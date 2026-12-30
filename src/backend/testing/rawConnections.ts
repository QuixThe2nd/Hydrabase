import net from 'node:net'
import utp from 'utp-socket'
import { z } from 'zod'

import type { Config } from '../../types/hydrabase'
import type { Account } from '../crypto/Account'

import { Trace } from '../../utils/trace'
import { authenticatePeer } from '../networking/http'
import WebSocketClient from '../networking/ws/client'
import { MessagePacketSchema } from '../protocol/HIP2_Messaging'

type Hostname = `${string}:${number}`

const MessageFrameSchema = z.object({ message: MessagePacketSchema })

const cleanups: (() => void)[] = []

/** Closes every connection opened since the last call. */
export const closeRawConnections = () => {
  for (const cleanup of cleanups.splice(0)) cleanup()
}

/** Who a frame from a node is a message to, if it is one. */
const getRecipient = (frame: string) => MessageFrameSchema.safeParse(JSON.parse(frame)).data?.message.envelope.to

/**
 * Opens a UTP connection to a node and sends it `greeting`. A node greets every peer it adds with a message to that peer,
 * so this returns the address it takes the connection for, or `refused` if it hangs up first.
 */
export const greetByUtp = (node: Hostname, greeting: Record<string, unknown>): Promise<string> => {
  const { promise, reject, resolve } = Promise.withResolvers<string>()
  const [host, port] = node.split(':') as [string, string]
  const socket = utp()
  const connection = socket.connect(Number(port), host)
  let text = ''
  connection.on('connect', () => connection.write(`${JSON.stringify(greeting)}\n`))
  connection.on('data', data => {
    text += data.toString()
    const frames = text.split('\n')
    text = frames.pop() ?? ''
    const recipient = frames.map(getRecipient).find(Boolean)
    if (recipient) resolve(recipient)
  })
  for (const event of ['close', 'end'] as const) connection.on(event, () => resolve('refused'))
  connection.on('error', reject)
  cleanups.push(() => {
    connection.destroy()
    socket.unref()
  })
  return promise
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

/** Accepts UTP connections on this port of 127.0.0.1. Returns the first line that a node sends. */
export const acceptByUtp = (port: number): Promise<string> => {
  const { promise, reject, resolve } = Promise.withResolvers<string>()
  const socket = utp()
  socket.on('error', reject)
  socket.on('connection', connection => {
    let text = ''
    connection.on('data', data => {
      text += data.toString()
      const [line, ...rest] = text.split('\n')
      if (line !== undefined && rest.length > 0) resolve(line)
    })
  })
  socket.listen(port, '127.0.0.1')
  cleanups.push(() => socket.unref())
  return promise
}

/** Logs a peer in to the node at this address with the code that this version dials with. */
export const dial = async ({ account, node }: { account: Account; node: Config['node'] }, hostname: Hostname) => {
  const trace = Trace.start('Test dial', true, true)
  const identity = await authenticatePeer(hostname, 'TCP', trace)
  if (Array.isArray(identity)) throw new Error(identity[1])
  const client = await WebSocketClient.init({ ...identity, bio: identity.bio }, account, node, [], trace)
  cleanups.push(() => client.close())
  return client
}

/** Passes every byte on to a node, like a port that Docker or a router maps. Returns the address it is mapped to. */
export const mapPort = (node: Hostname): Promise<Hostname> => {
  const { promise, reject, resolve } = Promise.withResolvers<Hostname>()
  const [host, port] = node.split(':') as [string, string]
  const sockets = new Set<net.Socket>()
  const server = net.createServer(incoming => {
    const outgoing = net.connect(Number(port), host)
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
