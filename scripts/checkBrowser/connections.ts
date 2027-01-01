import * as z from 'zod'

import type { openPage } from './page'

const Connections = z.array(z.object({
  connectedAt: z.number().optional(),
  /** Whether the router of this page shows each STUN server another port. Then the port that the other side gets to know is of no use to it. */
  hasPortPerServer: z.boolean(),
  hasPublicAddress: z.boolean(),
  /** When this page got to know how to reach the other one. */
  introducedAt: z.number().optional(),
  isSameNetwork: z.boolean(),
  /** The types of both selected ICE candidates, while it is connected. */
  route: z.object({ other: z.string(), own: z.string() }).optional(),
}))

interface Connection {
  connectedAt?: number
  introducedAt?: number
  other: string[]
  own: RTCIceCandidate[]
}

/** Runs in the page, so it can use nothing from outside. Addresses stay in there: it only tells what follows from them. */
const watch = () => {
  const connections = new Map<RTCPeerConnection, Connection>()

  globalThis.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(configuration?: RTCConfiguration) {
      super(configuration)
      const connection: Connection = { other: [], own: [] }
      // The library also opens one that it never uses, to see whether it can
      this.addEventListener('signalingstatechange', () => {
        connections.set(this, connection)
        if (!this.remoteDescription) return
        connection.introducedAt ??= Date.now()
        connection.other = Array.from(this.remoteDescription.sdp.matchAll(/^a=candidate:(?:\S+ ){4}(?<address>\S+)/gmu), ({ groups }) => groups?.['address'] ?? '')
      })
      this.addEventListener('icecandidate', ({ candidate }) => {
        if (candidate?.type === 'srflx' && candidate.address?.includes('.')) connection.own.push(candidate)
      })
      this.addEventListener('connectionstatechange', () => {
        if (this.connectionState === 'connected') connection.connectedAt ??= Date.now()
      })
    }
  }

  const readRoute = async (pc: RTCPeerConnection) => {
    if (pc.connectionState !== 'connected') return undefined
    const stats = new Map<unknown, Record<string, unknown>>()
    ;(await pc.getStats()).forEach((entry: Record<string, unknown>) => { stats.set(entry['id'], entry) })
    const transport = [...stats.values()].find(({ type }) => type === 'transport')
    const pair = stats.get(transport?.['selectedCandidatePairId'])
    const typeOf = (id: unknown) => String(stats.get(id)?.['candidateType'])
    return pair && { other: typeOf(pair['remoteCandidateId']), own: typeOf(pair['localCandidateId']) }
  }

  Object.assign(globalThis, {
    readConnections: () => Promise.all(Array.from(connections, async ([pc, { other, own, ...times }]) => {
      const addresses = new Set(own.map(({ address }) => address))
      return {
        ...times,
        hasPortPerServer: new Set(own.map(({ port }) => port)).size > addresses.size,
        hasPublicAddress: addresses.size > 0,
        isSameNetwork: other.some(address => addresses.has(address)),
        route: await readRoute(pc),
      }
    })),
  })
}

/** Call this before the page joins a room. Returns how to read what became of each connection to a page that was found. */
export const watchConnections = async ({ evaluate }: Awaited<ReturnType<typeof openPage>>) => {
  await evaluate(`(${watch.toString()})()`)
  return async () => Connections.parse(await evaluate('readConnections()'))
}
