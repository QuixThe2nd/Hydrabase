// The frame is the nonce, the tag and then the ciphertext. WebCrypto puts the tag last.
const NONCE_BYTES = 12
const TAG_BYTES = 16

export const encode = (text: string) => new TextEncoder().encode(text)
export const toHex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
export const fromHex = (hex: string) => Uint8Array.from(hex.match(/../gu) ?? [], byte => parseInt(byte, 16))

/** Encrypts something with AES-GCM. It can only be opened with the same key and `context`. */
export const seal = async (key: CryptoKey, context: unknown, input: unknown): Promise<string> => {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES))
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ additionalData: encode(JSON.stringify(context)), iv: nonce, name: 'AES-GCM' }, key, encode(JSON.stringify(input))))
  const tagStart = sealed.length - TAG_BYTES
  return btoa(String.fromCharCode(...nonce, ...sealed.subarray(tagStart), ...sealed.subarray(0, tagStart)))
}

/** Throws if this was not sealed with the same key and `context`. */
export const unseal = async (key: CryptoKey, context: unknown, body: string): Promise<unknown> => {
  const bytes = Uint8Array.from(atob(body), char => char.charCodeAt(0))
  const tagEnd = NONCE_BYTES + TAG_BYTES
  const sealed = new Uint8Array(bytes.length - NONCE_BYTES)
  sealed.set(bytes.subarray(tagEnd))
  sealed.set(bytes.subarray(NONCE_BYTES, tagEnd), bytes.length - tagEnd)
  const opened = await crypto.subtle.decrypt({ additionalData: encode(JSON.stringify(context)), iv: bytes.subarray(0, NONCE_BYTES), name: 'AES-GCM' }, key, sealed)
  return JSON.parse(new TextDecoder().decode(opened))
}
