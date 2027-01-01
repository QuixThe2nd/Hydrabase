import * as z from 'zod'

import type { PublicMethod } from './Meeting'

import { toHex } from '../backend/crypto/seal'

const ID_LENGTH = 20
/** A tracker gives each to another page, chosen at random. */
const OFFERS_PER_SEARCH = 4
const MIN_INTERVAL_S = 15
const MAX_INTERVAL_S = 120

const Description = z.object({ sdp: z.string() })
const Message = z.object({
  answer: Description.optional(),
  info_hash: z.string(),
  interval: z.number().optional(),
  offer: Description.optional(),
  offer_id: z.string().optional(),
  peer_id: z.string().optional(),
})

const createId = () => toHex(crypto.getRandomValues(new Uint8Array(ID_LENGTH / 2)))

/** WebTorrent trackers pass offers and answers between those who ask for the same torrent. They do not look into them, so these hold sealed texts instead. */
export const TRACKER: PublicMethod = {
  name: 'tracker',
  open: ({ hash, line, own, receive }) => {
    const id = createId()
    const room = hash('room').slice(0, ID_LENGTH)
    // A torrent for each two pages, because within one a tracker picks who gets an offer
    const pair = (address: string) => hash('pair', ...[address, own].sort()).slice(0, ID_LENGTH)
    const announce = (torrent: string, rest: object = {}) => line.send(JSON.stringify({ action: 'announce', info_hash: torrent, peer_id: id, ...rest }))
    const offer = (torrent: string, sdp: string, count: number) =>
      announce(torrent, { numwant: count, offers: Array.from({ length: count }, () => ({ offer: { sdp, type: 'offer' }, offer_id: createId() })) })
    let intervalMs = MAX_INTERVAL_S * 1000

    return {
      announce: text => {
        if (text === undefined) announce(room)
        else offer(room, text, OFFERS_PER_SEARCH)
      },
      get intervalMs() { return intervalMs },
      meet: address => announce(pair(address), { event: 'started' }),
      open: () => announce(room, { event: 'started' }),
      part: address => announce(pair(address), { event: 'stopped' }),
      receive: message => {
        const { data } = Message.safeParse(message)
        if (!data) return
        const { answer, info_hash, interval, offer: received, offer_id, peer_id } = data
        if (answer) receive(answer.sdp)
        else if (received) receive(received.sdp, sdp => announce(info_hash, { answer: { sdp, type: 'answer' }, offer_id, to_peer_id: peer_id }))
        else if (interval !== undefined && info_hash === room) {
          intervalMs = Math.min(Math.max(interval, MIN_INTERVAL_S), MAX_INTERVAL_S) * 1000
          line.ready()
        }
      },
      send: (address, text) => offer(pair(address), text, 1),
    }
  },
}
