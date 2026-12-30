import type { Identity } from '.'
import type { Trace } from '../../../utils/trace'
import type { Account } from '../../crypto/Account'

import { Signature } from '../../crypto/Signature'

/** Names the node that the login is for, so that this node cannot use it to log in to another one. */
const getProofText = (hostname: string, recipient: string) => `Hydrabase login from ${hostname} to ${recipient}`

/** Proves to the node with the address `recipient`, and to no other, that a login comes from this account at this hostname. */
export const signLoginProof = (account: Account, hostname: `${string}:${number}`, recipient: `0x${string}`, trace: Trace): string =>
  account.sign(getProofText(hostname, recipient), trace, `login proof for ${recipient}`).toString()

/** Whether the peer made this proof for a login to `recipient`. Anybody can send one, so a malformed proof is only an invalid one. */
export const verifyLoginProof = (proof: string, { address, hostname }: Pick<Identity, 'address' | 'hostname'>, recipient: `0x${string}`, trace: Trace): boolean => {
  try {
    if (Signature.fromString(proof).recoverSigner(getProofText(hostname, recipient)) === address) return true
  } catch { /* Neither the signature nor the reason is logged, because it is a credential. */ }
  trace.step(`[HIP1] Invalid login proof for ${address} at ${hostname}`)
  return false
}

const CLIENT_TEXT = 'I am connecting to '

/** Whether a peer signed this login for some hostname. If the node does not know that one, either the peer reached the node by it, or somebody passes on a login to another node. */
export const isSignedForAnyHostname = ({ address, signature }: { address: string; signature: string }): boolean => {
  try {
    const parsed = Signature.fromString(signature)
    return parsed.message.startsWith(CLIENT_TEXT) && parsed.recoverSigner(parsed.message) === address
  } catch { return false }
}
