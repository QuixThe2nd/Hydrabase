import { keccak256 } from 'js-sha3'
import secp256k1 from 'secp256k1'

import type { Trace } from '../../utils/trace'

import { hashMessage } from './hash'
import { Signature } from './Signature'

export const generatePrivateKey = (): Uint8Array => {
  const key = crypto.getRandomValues(new Uint8Array(32))
  return secp256k1.privateKeyVerify(key) ? key : generatePrivateKey()
}

export class Account {
  static readonly hash = hashMessage

  public readonly address: `0x${string}`

  constructor(private readonly privKey: Uint8Array) {
    this.address = `0x${keccak256(secp256k1.publicKeyCreate(this.privKey, false).slice(1)).slice(-40)}`
  }

  /** `subject` says in the logs what is signed. */
  public readonly sign = (message: string, trace: Trace, subject?: string) => Signature.sign(message, this.privKey, trace, subject)
}
