import { keccak256 } from 'js-sha3'
import secp256k1 from 'secp256k1'
import SuperJSON from 'superjson'
import z from 'zod'

import type { Trace } from '../../utils/trace'

import { hashMessage } from './hash'

const SignatureSchema = z.object({
  message: z.string().default(''),
  recid: z.number(),
  signature: z.custom<Uint8Array<ArrayBufferLike>>(v => v instanceof Uint8Array)
})
type SignatureObj = z.infer<typeof SignatureSchema>

export class Signature implements SignatureObj {
  public readonly message: string
  public readonly recid: number
  public readonly signature: Uint8Array

  constructor({ message, recid, signature }: SignatureObj) {
    this.signature = signature
    this.recid = recid
    this.message = message
  }
  /** The error leaves out its cause, because a parser quotes the signature and errors are sent to Sentry. */
  static readonly fromString = (serialisedSignature: string): Signature => {
    try {
      return new Signature(SignatureSchema.parse(SuperJSON.parse(serialisedSignature)))
    } catch { throw new Error('Malformed signature') }
  }

  /** Only `subject` is logged, because the text can be somebody's private message. */
  static sign(message: string, privKey: Uint8Array, trace: Trace, subject = 'message') {
    trace.step(`[SIGN] Signing ${subject}`)
    const { recid, signature } = secp256k1.ecdsaSign(hashMessage(message), privKey)
    return new Signature({ message, recid, signature })
  }
  /** The address that signed this message. Throws if the signature is malformed. */
  public readonly recoverSigner = (message: string): string => `0x${keccak256(secp256k1.ecdsaRecover(this.signature, this.recid, hashMessage(message), false).slice(1)).slice(-40)}`

  public readonly toString = (): string => SuperJSON.stringify({ message: this.message, recid: this.recid, signature: this.signature } satisfies SignatureObj)

  /** Logs neither text, because anyone can send the signature of a private message here. */
  public readonly verify = (message: string, address: string, trace: Trace) => {
    trace.step(`[SIGN] Verifying signature from ${address}`)
    if (message !== this.message) return trace.fail(`[SIGN] Signature from ${address} is for another text`)
    const signer = this.recoverSigner(message)
    if (signer !== address) return trace.fail(`[SIGN] Expected ${address} - Signed by ${signer}`)
    return true
  }
}
