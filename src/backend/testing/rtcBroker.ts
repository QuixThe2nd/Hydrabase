import { vi } from 'bun:test'

import type { RtcOptions } from '../networking/rtc/options'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import { startServer } from '../networking/http'
import { closeTestNodes, createTestNode, type TestNode } from './peerManager'

type Hostname = `${string}:${number}`

/** Who announces peers to the node under test. */
export const ANNOUNCER = `0x${'1'.repeat(40)}` as const
/** More seconds than all ten attempts take with their growing delays. */
export const ALL_ATTEMPTS = 30 * 60
const ROUND_TRIPS_PER_SECOND = 5

const servers: { stop: (closeConnections: boolean) => Promise<void> }[] = []

export const closeBrokers = async () => {
  vi.useRealTimers()
  await closeTestNodes()
  await Promise.all(servers.splice(0).map(server => server.stop(true)))
}

/** A server at a local address, which is stopped along with the brokers. */
export const startHost = (fetch: (req: Request, server: Bun.Server<undefined>) => Promise<Response | undefined> | Response) => {
  const server = Bun.serve({ fetch, hostname: '127.0.0.1', port: 0, websocket: { message: () => undefined } })
  servers.push(server)
  return server
}

/** Makes a node reachable at the address that it advertises. Peers only connect to a name if the port is in this range. */
export const serve = ({ account, peerManager }: TestNode, hostname = '127.0.0.1', port?: number) => {
  for (let candidate = port ?? 4100; ; candidate++) {
    Object.assign(peerManager.nodeConfig, { hostname, port: candidate })
    try {
      const server = startServer(account, peerManager, peerManager.nodeConfig, '')
      servers.push(server)
      return server
    } catch (error) {
      if (port !== undefined || candidate === 5000) throw error
    }
  }
}

/** Options of a broker that counts the RTC logins it is asked for, and refuses them like one from before there were any. It looks up whether it is a broker once for each. */
export const countLogins = (isRefused: boolean) => {
  const logins = { count: 0, isRefused }
  const rtc: RtcOptions = { get broker() {
    logins.count++
    return !logins.isRefused
  } }
  return { logins, rtc }
}

export const connectionsOf = ({ peerManager }: TestNode) => peerManager.connectedPeers.map(({ address, socket }) => ({ address, login: socket.rtcRole ?? 'ordinary' as string }))

/** What becomes of a message and of everything after it: it takes longer than either side waits, it gets lost, or not even the end of the connection passes any more. If it is held, it arrives, but whatever the node sends from then on over any connection takes longer than the broker waits for it, including that a connection ended. */
export type Fate = 'held' | 'late' | 'lost' | 'stalled' | undefined
const LATE_MS = 6000
const HELD_MS = 35_000

/** Passes everything on at once, except from `start` on: then it waits, and passes on in order what has come up by the end of that. */
const createHold = () => {
  let held: (() => void)[] | undefined
  const pass = (deliver: () => void) => {
    if (held) held.push(deliver)
    else deliver()
  }
  const start = () => {
    const waiting: (() => void)[] = []
    held = waiting
    setTimeout(() => {
      held = undefined
      for (const deliver of waiting) deliver()
    }, HELD_MS)
  }
  return { pass, start }
}

/** Passes everything on to the broker, and the messages of RTC logins one by one. Returns its port. */
const startRelay = (port: number, getFate: (message: string) => Fate): number => {
  interface Link { fate?: Fate; headers: Record<string, string>; opened?: Promise<unknown>; path: string; upstream?: WebSocket }
  const fromNode = createHold()
  const forward = (link: Link, message: string, send: (text: string) => void) => {
    if (link.path.startsWith('/rtc/') && !link.fate) {
      link.fate = getFate(message)
      if (link.fate === 'held') fromNode.start()
    }
    if (link.fate === 'late') setTimeout(() => send(message), LATE_MS)
    else if (!link.fate || link.fate === 'held') send(message)
  }
  const BunWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket
  const relay = Bun.serve<Link>({
    fetch: async (req, server) => {
      const { pathname } = new URL(req.url)
      if (!req.headers.has('upgrade')) return await fetch(`http://127.0.0.1:${port}${pathname}`)
      const headers = Object.fromEntries([...req.headers].filter(([name]) => name.startsWith('x-')))
      return server.upgrade(req, { data: { headers, path: pathname } }) ? undefined : new Response(null, { status: 400 })
    },
    hostname: '127.0.0.1',
    port: 0,
    websocket: {
      close: ({ data }) => { if (data.fate !== 'stalled') fromNode.pass(() => data.upstream?.close()) },
      message: ({ data }, message) => forward(data, String(message), async text => {
        await data.opened
        fromNode.pass(() => data.upstream?.send(text))
      }),
      open: client => {
        const upstream = new BunWebSocket(`ws://127.0.0.1:${port}${client.data.path}`, { headers: client.data.headers })
        client.data.upstream = upstream
        const opened = Promise.withResolvers<unknown>()
        client.data.opened = opened.promise
        upstream.addEventListener('open', opened.resolve)
        upstream.addEventListener('message', ({ data }) => forward(client.data, String(data), text => client.send(text)))
        upstream.addEventListener('close', () => { if (client.data.fate !== 'stalled') client.close() })
      },
    },
  })
  servers.push(relay)
  return Number(relay.port)
}

/** A broker, and a node that is configured to log in to it as `via`, or through a relay that treats each message of a login as `getFate` says. Names below `localhost` stand in for public ones. The clock only runs during `pass`. */
export const startBroker = ({ advertised = 'broker.localhost', getFate, rtc = { broker: true }, via: viaHost = 'via.localhost' }: { advertised?: string; getFate?: (message: string) => Fate; rtc?: RtcOptions; via?: string } = {}) => {
  vi.useFakeTimers()
  const broker = createTestNode({ rtc })
  const server = serve(broker, advertised)
  const { port } = broker.peerManager.nodeConfig
  const via: Hostname = getFate ? `127.0.0.1:${startRelay(port, getFate)}` : `${viaHost}:${port}`
  const node = createTestNode({ rtc: { peers: [new Account(generatePrivateKey()).address], via } })
  serve(node)
  const ownHostname = `127.0.0.1:${node.peerManager.nodeConfig.port}` as const
  const counts = { connects: 0, disconnects: 0 }
  node.peerManager.onPeerConnected(() => { counts.connects++ })
  node.peerManager.onPeerDisconnected(() => { counts.disconnects++ })
  const clock = startHost(() => new Response())

  const announce = (hostname: Hostname) => node.peerManager.handleDiscoveredHostname(ANNOUNCER, hostname, Trace.start('Announcement', true, true))
  /** Lets them connect without the configured address. */
  const connect = async (first: string) => {
    if (first === 'announcement') await announce(`${broker.peerManager.nodeConfig.hostname}:${port}`)
    else await broker.peerManager.add(ownHostname, Trace.start('Dial from the broker', true, true))
  }
  /** Resolves once neither side is connected. The broker goes back to the ordinary connection if it loses a login that was not used yet, so the first loss may not be the last. */
  const disconnect = async (from = broker) => {
    const closed = ([[node, from], [from, node]] as const).map(([{ peerManager }, { address }]) => {
      const { promise, resolve } = Promise.withResolvers<undefined>()
      peerManager.onPeerDisconnected(() => queueMicrotask(() => { if (!peerManager.has(address)) resolve(undefined) }))
      return promise
    })
    from.peerManager.peers.get(node.address)?.socket.close()
    await Promise.all(closed)
  }
  /** Resolves once the broker has got subscriptions from the node. */
  const nextSubscription = () => {
    const subscribed = Promise.withResolvers<string>()
    broker.peerManager.onPeerConnected(peer => peer.socket.onMessage(message => { if (message.startsWith('RTC1 ')) subscribed.resolve(message) }))
    return subscribed.promise
  }
  /** Runs the clock. It waits for other traffic on this machine every second, so that real connections keep up with it. */
  const pass = async (seconds: number) => {
    for (let second = 0; second < seconds; second++) {
      vi.advanceTimersByTime(1000)
      for (let trip = 0; trip < ROUND_TRIPS_PER_SECOND; trip++) await fetch(clock.url)
    }
  }
  return { announce, broker, connect, counts, disconnect, nextSubscription, node, ownHostname, pass, port, server, via }
}
