import z from 'zod'

import type { Identity } from '../../../types/hydrabase'
import type { Account } from '../../crypto/Account'

import { Trace } from '../../../utils/trace'
import { utf8Length } from '../../../utils/utf8Length'
import { Signature } from '../../crypto/Signature'
import { profileFields } from '../../protocol/HIP1_Identity/profile'

export const Address = z.string().regex(/^0x[0-9a-f]{40}$/u).transform(address => address as Account['address'])
export const Profile = z.strictObject({ ...profileFields, address: Address, userAgent: z.string().max(128) })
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

/** The broker accepts the proof, the node confirms that it still wants the login, and only then the broker registers it and says so. */
const ACCEPTED = JSON.stringify({ accepted: true })
const CONFIRMED = JSON.stringify({ confirmed: true })
export const READY = JSON.stringify({ ready: true })
const Challenge = z.strictObject({ challenge: z.uuid(), signature: z.string().max(2048) })
const Login = z.strictObject({ profile: Profile, signature: z.string().max(8192) })
const challengeText = (broker: string, user: string, nonce: string, challenge: string) => JSON.stringify(['Hydrabase RTC broker', broker, user, nonce, challenge])
const loginText = (broker: string, nonce: string, challenge: string, profile: Profile) => JSON.stringify(['Hydrabase RTC login', broker, nonce, challenge, profile])

/** The account that signed a proof, whatever the text says. */
const readSigner = (proof: string) => {
  const { message, recoverSigner } = Signature.fromString(proof)
  return Address.parse(recoverSigner(message))
}

/** Without a `known` address, `broker` is whoever signed the challenge. Then only TLS shows that it is the right one. */
export const clientLogin = (account: Account, known: Account['address'] | undefined, own: Profile) => {
  const nonce = crypto.randomUUID()
  let broker: Account['address'] | undefined
  let expected: 'accepted' | 'challenge' | 'ready' = 'challenge'
  /** Returns the answer, whether the login is complete, or `false` if the broker may not say this now. */
  const respond = (message: string) => {
    if (expected === 'ready') return message === READY
    if (expected === 'accepted') {
      expected = 'ready'
      return message === ACCEPTED && CONFIRMED
    }
    if (utf8Length(message) > 4096) return false
    const { challenge, signature } = Challenge.parse(JSON.parse(message))
    const address = known ?? readSigner(signature)
    if (!verify(address, challengeText(address, account.address, nonce, challenge), signature)) return false
    broker = address
    expected = 'accepted'
    const profile = Profile.parse(own)
    return JSON.stringify({ profile, signature: sign(account, loginText(address, nonce, challenge, profile)) })
  }
  return { get broker() { return broker }, nonce, respond }
}

export class BrokerLogin {
  private readonly challenge = crypto.randomUUID()
  private proven?: Identity
  constructor(private readonly account: Account, readonly address: Account['address'], private readonly nonce: string) {}

  request() {
    const signature = sign(this.account, challengeText(this.account.address, this.address, this.nonce, this.challenge))
    return JSON.stringify({ challenge: this.challenge, signature })
  }

  /** Returns the answer to the proof, then who has logged in once the node confirms that, or `undefined` if the node may not say this now. */
  respond(message: string): Identity | string | undefined {
    if (this.proven) return message === CONFIRMED ? this.proven : undefined
    if (utf8Length(message) > 16384) return undefined
    const { profile, signature } = Login.parse(JSON.parse(message))
    if (profile.address !== this.address || !verify(this.address, loginText(this.account.address, this.nonce, this.challenge, profile), signature)) return undefined
    this.proven = accountIdentity(profile)
    return ACCEPTED
  }
}
