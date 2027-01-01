import z from 'zod'

import type { Identity } from '../../../types/hydrabase'
import type { Account } from '../../crypto/Account'

import { Trace } from '../../../utils/trace'
import { Signature } from '../../crypto/Signature'
import { IdentitySchema } from '../../protocol/HIP1_Identity'

export const Address = z.string().regex(/^0x[0-9a-f]{40}$/u).transform(address => address as Account['address'])
export const Profile = z.lazy(() => IdentitySchema.omit({ hostname: true }).extend({ address: Address, userAgent: z.string().max(128) }).strict())
export type Profile = z.infer<typeof Profile>
export const accountIdentity = (profile: Profile): Identity => ({ ...profile, bio: profile.bio, hostname: `${profile.address}:0` })
/** Where to log in to the RTC broker, and as whom. */
export interface Broker { hostname: `${string}:${number}`; profile: Profile }

export const sign = (account: Account, text: string) => {
  const trace = Trace.start('RTC proof', true, true)
  const proof = account.sign(text, trace).toString()
  trace.success()
  return proof
}

export const verify = (address: string, text: string, proof: string) => {
  const parsed = Signature.fromString(proof)
  return parsed.message === text && parsed.recoverSigner(text) === address
}

export const READY = JSON.stringify({ ready: true })
const Challenge = z.strictObject({ challenge: z.uuid(), signature: z.string().max(2048) })
const Login = z.strictObject({ profile: Profile, signature: z.string().max(8192) })
const challengeText = (broker: string, user: string, nonce: string, challenge: string) => JSON.stringify(['Hydrabase RTC broker', broker, user, nonce, challenge])
const loginText = (broker: string, nonce: string, challenge: string, profile: Profile) => JSON.stringify(['Hydrabase RTC login', broker, nonce, challenge, profile])

export const clientLogin = (account: Account, broker: string, own: Profile) => {
  const nonce = crypto.randomUUID()
  let sent = false
  const respond = (message: string) => {
    if (sent && message === READY) return true
    if (sent || Buffer.byteLength(message) > 4096) return false
    const { challenge, signature } = Challenge.parse(JSON.parse(message))
    if (!verify(broker, challengeText(broker, account.address, nonce, challenge), signature)) return false
    sent = true
    const profile = Profile.parse(own)
    return JSON.stringify({ profile, signature: sign(account, loginText(broker, nonce, challenge, profile)) })
  }
  return { nonce, respond }
}

export class BrokerLogin {
  private readonly challenge = crypto.randomUUID()
  constructor(private readonly account: Account, readonly address: Account['address'], private readonly nonce: string) {}

  accept(message: string) {
    if (Buffer.byteLength(message) > 16384) return undefined
    const { profile, signature } = Login.parse(JSON.parse(message))
    if (profile.address !== this.address || !verify(this.address, loginText(this.account.address, this.nonce, this.challenge, profile), signature)) return undefined
    return accountIdentity(profile)
  }

  request() {
    const signature = sign(this.account, challengeText(this.account.address, this.address, this.nonce, this.challenge))
    return JSON.stringify({ challenge: this.challenge, signature })
  }
}
