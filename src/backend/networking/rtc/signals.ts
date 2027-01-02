import z from 'zod'

import type { Account } from '../../crypto/Account'

import { Address, type Profile, sign, verify } from './login'

const Route = z.strictObject({ broker: Address, from: Address, id: z.uuid(), to: Address })
export type Route = z.infer<typeof Route>
const Key = z.string().regex(/^04[0-9a-f]{128}$/u)
const Hello = Route.extend({ at: z.int(), key: Key, kind: z.literal('hello'), reply: Key.optional(), signature: z.string().max(2048) })
export type Hello = z.infer<typeof Hello>
/** Anybody who knows the name can join. */
export const RoomName = z.string().regex(/^[\x21-\x7E]{1,64}$/u, { message: 'A room name must be 1-64 printable ASCII characters without spaces' })
export const Signal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('watch'), peers: z.array(Address).min(1).max(4) }),
  z.strictObject({ kind: z.literal('join'), room: RoomName }),
  z.strictObject({ kind: z.literal('joined'), room: RoomName }),
  z.strictObject({ kind: z.literal('full'), room: RoomName }),
  z.strictObject({ address: Address, kind: z.literal('available') }),
  z.strictObject({ address: Address, kind: z.literal('left') }),
  Hello,
  Route.extend({ body: z.string().min(40).max(4096).regex(/^[a-zA-Z0-9+/]+=*$/u), kind: z.literal('ice') }),
])
export type Signal = z.infer<typeof Signal>

const context = ({ broker, from, id, to }: Route) => [broker, id, from, to]
export const reverse = ({ broker, from, id, to }: Route): Route => ({ broker, from: to, id, to: from })
const helloText = (h: Omit<Hello, 'signature'>) => JSON.stringify(['Hydrabase RTC key', ...context(h), h.at, h.key, h.reply])
export const channelText = (route: Route, local: string, remote: string, profile: Profile) => JSON.stringify(['Hydrabase RTC channel', ...context(route), local, remote, profile])

export const checkHello = (hello: Hello) => Math.abs(Date.now() - hello.at) <= 30000 && verify(hello.from, helloText(hello), hello.signature)

export interface Exchange {
  finish: (other: Hello) => Promise<CryptoKey>
  hello: Hello
}

const CURVE = { name: 'ECDH', namedCurve: 'P-256' }
const encode = (text: string) => new TextEncoder().encode(text)
const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
const fromHex = (hex: string) => Uint8Array.from(hex.match(/../gu) ?? [], byte => parseInt(byte, 16))

/** C sees addresses and public keys but not ICE credentials or candidates. Bind the reply to the initiating key. */
export const handshake = async (account: Account, route: Route, reply?: string): Promise<Exchange> => {
  const ephemeral = await crypto.subtle.generateKey(CURVE, false, ['deriveBits']) as CryptoKeyPair
  const key = toHex(new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey)))
  const fields = { ...route, at: Date.now(), key, kind: 'hello' as const, reply }
  const hello = { ...fields, signature: sign(account, helloText(fields)) }
  return {
    async finish(other) {
      if (other.from !== route.to || other.to !== route.from || other.id !== route.id || other.broker !== route.broker ||
        (reply ? other.reply || other.key !== reply : other.reply !== key) || !checkHello(other)) throw new Error('Invalid RTC exchange')
      const theirs = await crypto.subtle.importKey('raw', fromHex(other.key), CURVE, false, [])
      const secret = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, ephemeral.privateKey, 256), 'HKDF', false, ['deriveKey'])
      const derivation = { hash: 'SHA-256', info: encode('Hydrabase RTC signalling'), name: 'HKDF', salt: encode(route.id) }
      return crypto.subtle.deriveKey(derivation, secret, { length: 256, name: 'AES-GCM' }, false, ['decrypt', 'encrypt'])
    },
    hello,
  }
}

// The frame is the nonce, the tag and then the ciphertext. WebCrypto puts the tag last.
const NONCE_BYTES = 12
const TAG_BYTES = 16

export const sealIce = async (key: CryptoKey, route: Route, input: unknown): Promise<string> => {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ additionalData: encode(JSON.stringify(context(route))), iv: nonce, name: 'AES-GCM' }, key, encode(JSON.stringify(input))))
  const tagStart = sealed.length - TAG_BYTES
  return btoa(String.fromCharCode(...nonce, ...sealed.subarray(tagStart), ...sealed.subarray(0, tagStart)))
}

export const openIce = async (key: CryptoKey, route: Route, body: string): Promise<unknown> => {
  const bytes = Uint8Array.from(atob(body), char => char.charCodeAt(0))
  const tagEnd = NONCE_BYTES + TAG_BYTES
  const sealed = new Uint8Array(bytes.length - NONCE_BYTES)
  sealed.set(bytes.subarray(tagEnd))
  sealed.set(bytes.subarray(NONCE_BYTES, tagEnd), bytes.length - tagEnd)
  const opened = await crypto.subtle.decrypt({ additionalData: encode(JSON.stringify(context(route))), iv: bytes.subarray(0, NONCE_BYTES), name: 'AES-GCM' }, key, sealed)
  return JSON.parse(new TextDecoder().decode(opened))
}
