import utp from 'utp-socket'
import { z } from 'zod'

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
