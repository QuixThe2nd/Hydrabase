import type { Trace } from '../../../utils/trace'
import type { Account } from '../../crypto/Account'

import { Signature } from '../../crypto/Signature'

/** Names the node that the login is for, so that this node cannot use it to log in to another one. */
const getProofText = (hostname: string, recipient: string) => `Hydrabase login from ${hostname} to ${recipient}`

/** Proves to the node with the address `recipient`, and to no other, that a login comes from this account at this hostname. */
export const signLoginProof = (account: Account, hostname: `${string}:${number}`, recipient: `0x${string}`, trace: Trace): string =>
  account.sign(getProofText(hostname, recipient), trace, `login proof for ${recipient}`).toString()

/** The address of the account that made this proof for a login from `hostname` to `recipient`, or `undefined` if it is malformed. Anybody can send anything, and the reason is not logged, because a proof is a credential. */
export const recoverProofSigner = (proof: unknown, hostname: `${string}:${number}`, recipient: `0x${string}`): string | undefined => {
  if (typeof proof !== 'string') return undefined
  try {
    return Signature.fromString(proof).recoverSigner(getProofText(hostname, recipient))
  } catch { return undefined }
}

const CLIENT_TEXT = 'I am connecting to '

/** Whether a peer signed this login for some hostname. If the node does not know that one, either the peer reached the node by it, or somebody passes on a login to another node. */
export const isSignedForAnyHostname = ({ address, signature }: { address: string; signature: string }): boolean => {
  try {
    const parsed = Signature.fromString(signature)
    return parsed.message.startsWith(CLIENT_TEXT) && parsed.recoverSigner(parsed.message) === address
  } catch { return false }
}
