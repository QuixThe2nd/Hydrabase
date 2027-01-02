import { schnorr } from '@noble/secp256k1'
import * as z from 'zod'

import { encode, fromHex, toHex } from '../crypto/seal'

type Client = Bun.ServerWebSocket<undefined>
interface Place { hostname?: string; port?: number }

/** Public servers hang up on whoever breaks their protocol, and so do these. `received` is all that they get to see. */
const startPublicServer = ({ hostname = '127.0.0.1', port = 0 }: Place, receive: (client: Client, message: string) => Promise<void> | void, leave: (client: Client) => void) => {
  const received: string[] = []
  const server = Bun.serve({
    fetch: (request, self) => self.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    hostname,
    port,
    websocket: {
      close: leave,
      maxPayloadLength: 65_536,
      message: async (client, message) => {
        received.push(String(message))
        try {
          await receive(client, String(message))
        } catch { client.close() }
      },
    },
  })
  return { received, stop: () => server.stop(true), url: `ws://${hostname}:${server.port}` }
}

const Id = z.string().regex(/^[\x20-\x7E]{20}$/u)
const Announce = z.strictObject({
  action: z.literal('announce'),
  answer: z.strictObject({ sdp: z.string(), type: z.literal('answer') }).optional(),
  event: z.enum(['started', 'stopped']).optional(),
  info_hash: Id,
  numwant: z.int().optional(),
  offer_id: Id.optional(),
  offers: z.array(z.strictObject({ offer: z.strictObject({ sdp: z.string(), type: z.literal('offer') }), offer_id: Id })).max(10).optional(),
  peer_id: Id,
  to_peer_id: Id.optional(),
})

/** A WebTorrent tracker. Gives each offer to another peer in the swarm, and takes one answer to each from that peer only. */
export const startTracker = (place: Place = {}) => {
  const swarms = new Map<string, Map<string, Client>>()
  const unanswered = new Set<string>()
  return startPublicServer(place, (client, text) => {
    const { answer, event, info_hash, offer_id, offers = [], peer_id, to_peer_id } = Announce.parse(JSON.parse(text))
    const swarm = swarms.get(info_hash) ?? new Map<string, Client>()
    swarms.set(info_hash, swarm)
    const send = (target: Client, message: object) => target.send(JSON.stringify({ action: 'announce', info_hash, ...message }))
    if (answer) {
      const target = swarm.get(to_peer_id ?? '')
      if (target && unanswered.delete([info_hash, to_peer_id, offer_id, peer_id].join('/'))) send(target, { answer, offer_id, peer_id })
      return
    }
    if (event === 'stopped') swarm.delete(peer_id)
    else swarm.set(peer_id, client)
    send(client, { complete: 0, incomplete: swarm.size, interval: 120 })
    const others = [...swarm].filter(([id]) => id !== peer_id)
    for (const { offer, offer_id: id } of offers) {
      const [other] = others.splice(Math.floor(Math.random() * others.length), 1)
      if (!other) return
      unanswered.add([info_hash, peer_id, id, other[0]].join('/'))
      send(other[1], { offer, offer_id: id, peer_id })
    }
  }, client => {
    for (const swarm of swarms.values()) for (const [id, member] of swarm) if (member === client) swarm.delete(id)
  })
}

const hex = (length: number) => z.string().regex(new RegExp(`^[0-9a-f]{${length}}$`, 'u'))
const Event = z.strictObject({ content: z.string(), created_at: z.int(), id: hex(64), kind: z.int().min(20_000).max(29_999), pubkey: hex(64), sig: hex(128), tags: z.array(z.array(z.string())) })
const Filter = z.strictObject({ '#x': z.array(hex(64)).min(1), kinds: z.array(z.int()).length(1), since: z.int() })
const FromClient = z.union([z.tuple([z.literal('EVENT'), Event]), z.tuple([z.literal('REQ'), z.string().min(1).max(64), Filter])])

const isGenuine = async ({ content, created_at, id, kind, pubkey, sig, tags }: z.infer<typeof Event>) => {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', encode(JSON.stringify([0, pubkey, created_at, kind, tags, content]))))
  return toHex(hash) === id && Math.abs(Date.now() / 1000 - created_at) < 60 && schnorr.verifyAsync(fromHex(sig), hash, fromHex(pubkey))
}

interface RelayOptions extends Place {
  refusal?: string
  tamper?: (url: string, content: string) => Promise<string>
}

/** A Nostr relay that stores nothing. With a `refusal` it takes no events, and `tamper` changes the content of those that it passes on. */
export const startRelay = ({ refusal, tamper, ...place }: RelayOptions = {}) => {
  const subscriptions = new Map<Client, Map<string, z.infer<typeof Filter>>>()
  const server = startPublicServer(place, async (client, text) => {
    const [kind, subject, filter] = FromClient.parse(JSON.parse(text))
    if (kind === 'REQ') {
      subscriptions.set(client, (subscriptions.get(client) ?? new Map<string, z.infer<typeof Filter>>()).set(subject, filter))
      client.send(JSON.stringify(['EOSE', subject]))
      return
    }
    const reason = await isGenuine(subject) ? refusal : 'invalid: This event is not genuine'
    client.send(JSON.stringify(['OK', subject.id, reason === undefined, reason ?? '']))
    if (reason !== undefined) return
    const event = tamper ? { ...subject, content: await tamper(server.url, subject.content) } : subject
    const topics = new Set(subject.tags.filter(([name]) => name === 'x').map(([, value]) => value))
    for (const [subscriber, filters] of subscriptions) for (const [name, { '#x': wanted, kinds, since }] of filters) {
      if (kinds.includes(subject.kind) && subject.created_at >= since && wanted.some(topic => topics.has(topic))) subscriber.send(JSON.stringify(['EVENT', name, event]))
    }
  }, client => { subscriptions.delete(client) })
  return server
}
