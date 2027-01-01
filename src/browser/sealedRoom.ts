import { keccak256 } from 'js-sha3'

import { encode, fromHex, seal, toHex, unseal } from '../backend/crypto/seal'

/** What OWASP recommends. Servers see hashes of the name, and this makes it slow to try out names until one fits. */
const ITERATIONS = 600_000

/** What pages need to talk about a room in public. Whoever knows its name has the same. */
export interface SealedRoom {
  /** 64 hexadecimal digits that stand for `parts`, and mean nothing to a server. */
  readonly hash: (...parts: string[]) => string
  /** Throws if this was not sealed in the same room for the same `context`. */
  readonly open: (context: string, text: string) => Promise<unknown>
  readonly seal: (context: string, message: unknown) => Promise<string>
}

export const sealRoom = async (name: string): Promise<SealedRoom> => {
  const password = await crypto.subtle.importKey('raw', encode(name), 'PBKDF2', false, ['deriveBits'])
  const derivation = { hash: 'SHA-256', iterations: ITERATIONS, name: 'PBKDF2', salt: encode('Hydrabase room') }
  const secret = toHex(new Uint8Array(await crypto.subtle.deriveBits(derivation, password, 256)))
  const hash = (...parts: string[]) => keccak256(JSON.stringify([secret, ...parts]))
  const key = await crypto.subtle.importKey('raw', fromHex(hash('key')), 'AES-GCM', false, ['decrypt', 'encrypt'])
  return { hash: (...parts) => hash('public', ...parts), open: (context, text) => unseal(key, context, text), seal: (context, message) => seal(key, context, message) }
}
