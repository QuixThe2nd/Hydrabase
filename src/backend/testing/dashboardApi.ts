import { z } from 'zod'

import type { Request } from '../../types/hydrabase-schemas'

type Hostname = `${string}:${number}`

/** The key that a node under test accepts from API clients. */
export const API_KEY = 'test'

const ConnectionSchema = z.object({ hostname: z.string(), type: z.string() })
const PeerStatsSchema = z.object({ stats_peers: z.array(z.object({ connection: ConnectionSchema.optional() })) })
const SearchAnswerSchema = z.object({ response: z.array(z.unknown()) })

const connectToApi = (port: number) => {
  // Bun accepts headers here, which the DOM type of WebSocket leaves out.
  const BunWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket
  return new BunWebSocket(`ws://127.0.0.1:${port}`, { headers: { 'x-api-key': API_KEY } })
}

/** Asks a node's dashboard API something, if there is a `request` to send, and waits for the first message that `read` finds the answer in. */
const askApi = async <T>(port: number, read: (message: unknown) => T | undefined, request?: Record<string, unknown>) => {
  const { promise, reject, resolve } = Promise.withResolvers<T>()
  const socket = connectToApi(port)
  if (request) socket.addEventListener('open', () => socket.send(JSON.stringify(request)))
  socket.addEventListener('message', ({ data }) => {
    const answer = read(JSON.parse(String(data)))
    if (answer !== undefined) resolve(answer)
  })
  socket.addEventListener('close', () => reject(new Error('The node closed the dashboard connection')))
  try {
    return await promise
  } finally {
    socket.close()
  }
}

/** Asks a node's dashboard API who it is connected to. */
export const getConnections = (port: number) => askApi(port, message => PeerStatsSchema.safeParse(message).data?.stats_peers.flatMap(({ connection }) => connection ? [connection] : []))

/** Asks a node's dashboard API to connect to this peer. The caller closes the returned socket. */
export const requestConnection = (port: number, hostname: Hostname) => {
  const socket = connectToApi(port)
  socket.addEventListener('open', () => socket.send(JSON.stringify({ connect_peer: { hostname }, nonce: 1 })))
  return socket
}

/** Searches as an API client would. */
export const search = (port: number, type: Request['type'], query: string) => askApi(port, message => SearchAnswerSchema.safeParse(message).data?.response, { nonce: 1, request: { query, type } })
