import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import z from 'zod'

import type { Account } from '../../crypto/Account'

import { Address, type Profile, sign, verify } from './login'

const Route = z.strictObject({ broker: Address, from: Address, id: z.uuid(), to: Address })
export type Route = z.infer<typeof Route>
const Key = z.string().regex(/^04[0-9a-f]{128}$/u)
const Hello = Route.extend({ at: z.int(), key: Key, kind: z.literal('hello'), reply: Key.optional(), signature: z.string().max(2048) })
export type Hello = z.infer<typeof Hello>
export const Signal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('watch'), peers: z.array(Address).min(1).max(4) }),
  z.strictObject({ address: Address, kind: z.literal('available') }),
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
  finish: (other: Hello) => Buffer
  hello: Hello
}

/** C sees addresses and public keys but not ICE credentials or candidates. Bind the reply to the initiating key. */
export const handshake = (account: Account, route: Route, reply?: string): Exchange => {
  const ephemeral = createECDH('prime256v1')
  const key = ephemeral.generateKeys('hex')
  const fields = { ...route, at: Date.now(), key, kind: 'hello' as const, reply }
  const hello = { ...fields, signature: sign(account, helloText(fields)) }
  return {
    finish(other) {
      if (other.from !== route.to || other.to !== route.from || other.id !== route.id || other.broker !== route.broker ||
        (reply ? other.reply || other.key !== reply : other.reply !== key) || !checkHello(other)) throw new Error('Invalid RTC exchange')
      const secret = ephemeral.computeSecret(other.key, 'hex')
      return Buffer.from(hkdfSync('sha256', secret, route.id, 'Hydrabase RTC signalling', 32))
    },
    hello,
  }
}

export const sealIce = (key: Buffer, route: Route, input: unknown) => {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  cipher.setAAD(Buffer.from(JSON.stringify(context(route))))
  const body = Buffer.concat([cipher.update(JSON.stringify(input)), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64')
}

export const openIce = (key: Buffer, route: Route, body: string): unknown => {
  const bytes = Buffer.from(body, 'base64')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from(JSON.stringify(context(route))))
  cipher.setAuthTag(bytes.subarray(12, 28))
  return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString())
}
