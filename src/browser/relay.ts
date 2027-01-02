import { schnorr, utils } from '@noble/secp256k1'
import * as z from 'zod'

import type { PublicMethod } from './Meeting'

import { encode, toHex } from '../backend/crypto/seal'

const SUBSCRIPTION = 'room'
/** Relays pass on events of the kinds from 20000 to 29999 without storing them. */
const KIND = 29_417
/** Clocks differ, and a relay leaves out what seems older than this. */
const MAX_AGE_S = 30
const INTERVAL_MS = 60_000

const Message = z.union([
  z.tuple([z.literal('EVENT'), z.literal(SUBSCRIPTION), z.object({ content: z.string() })]),
  z.tuple([z.enum(['CLOSED', 'EOSE']), z.literal(SUBSCRIPTION)]).rest(z.unknown()),
  z.tuple([z.literal('OK'), z.string(), z.boolean(), z.string()]),
])

const now = () => Math.floor(Date.now() / 1000)

/** Nostr relays pass signed events to whoever asks for their topic. The key is new for every connection, and shows nothing but that the event is well-formed. */
export const RELAY: PublicMethod = {
  name: 'relay',
  open: ({ hash, line, own, receive }) => {
    const key = utils.randomSecretKey()
    const author = toHex(schnorr.getPublicKey(key))
    const room = hash('room')
    const inbox = (address: string) => hash('inbox', address)
    const subscribe = () => line.send(JSON.stringify(['REQ', SUBSCRIPTION, { '#x': [room, inbox(own)], 'kinds': [KIND], 'since': now() - MAX_AGE_S }]))
    const publish = async (topic: string, content: string) => {
      const event = { content, created_at: now(), kind: KIND, pubkey: author, tags: [['x', topic]] }
      const id = new Uint8Array(await crypto.subtle.digest('SHA-256', encode(JSON.stringify([0, author, event.created_at, KIND, event.tags, content]))))
      line.send(JSON.stringify(['EVENT', { ...event, id: toHex(id), sig: toHex(await schnorr.signAsync(id, key)) }]))
    }

    return {
      announce: text => {
        subscribe() // Relays always answer this, so that one that no longer works stands out
        if (text !== undefined) publish(room, text)
      },
      intervalMs: INTERVAL_MS,
      meet: () => undefined,
      open: subscribe,
      part: () => undefined,
      receive: message => {
        const { data } = Message.safeParse(message)
        if (!data) return
        if (data[0] === 'EVENT') receive(data[2].content)
        else if (data[0] === 'EOSE') line.ready()
        else if (data[0] === 'CLOSED' || data[0] === 'OK' && !data[2] && !data[3].startsWith('rate-limited:')) line.fail()
      },
      send: (address, text) => { publish(inbox(address), text) },
    }
  },
}
