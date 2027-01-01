import { keccak256 } from 'js-sha3'

/**
 * Computes the Ethereum personalSign prefix hash of a UTF-8 message.
 * Equivalent to eth_sign / personal_sign hashing used in EIP-191.
 */
export const hashMessage = (message: string): Uint8Array => {
  const encoder = new TextEncoder()
  const msg = encoder.encode(message)
  return Uint8Array.from(keccak256.update(encoder.encode(`\x19Ethereum Signed Message:\n${msg.length}`)).update(msg).digest())
}
