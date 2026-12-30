 
import { afterEach, describe, expect, it } from 'bun:test'

import { Trace } from '../utils/trace'
import { authenticatedPeers } from './networking/authenticatedPeers'
import { authenticatePeer } from './networking/http'
import WebSocketClient from './networking/ws/client'
import { proveServer } from './protocol/HIP1_Identity'
import { createAuthor } from './testing/messages'
import { closeRawConnections, greetByUtp, logInByWebSocket } from './testing/rawConnections'
import { createPeerConfig, runNode, startPeer, stopAll } from './testing/runNode'

type Hostname = `${string}:${number}`

const cleanups: (() => Promise<void>)[] = []

/** Logs a peer in to whichever node it finds at this address, as if it had dialled it. */
const dial = async ({ account, node }: ReturnType<typeof startPeer>, hostname: Hostname) => {
  const trace = Trace.start('Test dial', true, true)
  const identity = await authenticatePeer(hostname, 'TCP', trace)
  if (Array.isArray(identity)) throw new Error(identity[1])
  const client = await WebSocketClient.init({ ...identity, bio: identity.bio }, account, node, [], trace)
  cleanups.push(() => Promise.resolve(client.close()))
}

/** An attacker's node, with an account of its own. It logs in to `target` with the login of whoever connects to it. */
const startRelay = (host: string, target: Hostname) => {
  const account = createAuthor()
  const { promise: takenFor, resolve } = Promise.withResolvers<string>()
  const server = Bun.serve<Record<string, string>>({
    fetch: async (req, self) => {
      const ownHostname = `${host}:${self.port}`
      if (new URL(req.url).pathname === '/auth') {
        const trace = Trace.start('Relay auth', true, true)
        const auth = await proveServer(account, createPeerConfig(host, Number(self.port)), trace)
        trace.success()
        return Response.json(auth)
      }
      const login: Record<string, string> = { host: ownHostname }
      req.headers.forEach((value, name) => { if (name.startsWith('x-')) login[name] = value })
      return self.upgrade(req, { data: login }) ? undefined : new Response(null, { status: 400 })
    },
    hostname: '127.0.0.1',
    port: 0,
    websocket: { message: () => undefined, open: async ({ data }) => resolve(await logInByWebSocket(target, data)) },
  })
  cleanups.push(() => server.stop(true))
  return { hostname: `${host}:${server.port}` as Hostname, takenFor }
}

afterEach(async () => {
  closeRawConnections()
  for (const cleanup of cleanups.splice(0)) await cleanup()
  await stopAll()
  authenticatedPeers.clear()
})

describe('a UTP connection that greets with the hostname of another peer', () => {
  it('is not taken for that peer', async () => {
    const node = await runNode({})
    await node.finishesStartup()
    const victim = startPeer()

    expect(await greetByUtp(node.hostname, { hello: victim.hostname })).not.toBe(victim.address)
  })

  it('does not lock that peer out', async () => {
    const node = await runNode({})
    await node.finishesStartup()
    const victim = startPeer()
    const takenFor = await greetByUtp(node.hostname, { hello: victim.hostname })

    const login = dial(victim, node.hostname)
    // A node that hung up may connect to the real peer by itself, and then refuses this login because it is connected.
    const connected = takenFor === victim.address ? login : Promise.any([login, victim.connected])

    expect(await connected.then(() => 'connected', String)).toBe('connected')
  })
})

describe('a node that passes on the login of a peer that connected to it', () => {
  it.each([
    // Reaches 127.0.0.1, but the peer treats it like a public hostname.
    { host: '0x7f000001', reachedBy: 'a public hostname' },
    { host: '127.0.0.1', reachedBy: 'a local address' },
  ])('is not taken for that peer when it was reached by $reachedBy', async ({ host }) => {
    const node = await runNode({})
    await node.finishesStartup()
    const victim = startPeer()
    const relay = startRelay(host, node.hostname)

    await dial(victim, relay.hostname)

    expect(await relay.takenFor).not.toBe(victim.address)
  })
})
