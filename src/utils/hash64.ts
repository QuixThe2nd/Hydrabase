/* eslint-disable no-bitwise */
const SECRET = [0xa0761d6478bd642fn, 0xe7037ed1a0b428dbn, 0x8ebc6af09c88c6e3n, 0x589965cc75374cc3n] as const
const MASK = (1n << 64n) - 1n

const mix = (a: bigint, b: bigint): bigint => {
  const product = a * b
  return ((product >> 64n) ^ product) & MASK
}

/** What `Bun.hash` computes, wyhash with seed 0, for runtimes that lack it. */
export const wyhash = (text: string): bigint => {
  const bytes = new TextEncoder().encode(text)
  const { length } = bytes
  const view = new DataView(bytes.buffer, bytes.byteOffset, length)
  const read4 = (at: number) => BigInt(view.getUint32(at, true))
  const read8 = (at: number) => view.getBigUint64(at, true)
  let state = mix(SECRET[0], SECRET[1])
  let a = 0n
  let b = 0n
  if (length > 16) {
    let at = 0
    if (length >= 48) {
      let second = state
      let third = state
      for (; at + 48 < length; at += 48) {
        state = mix(read8(at) ^ SECRET[1], read8(at + 8) ^ state)
        second = mix(read8(at + 16) ^ SECRET[2], read8(at + 24) ^ second)
        third = mix(read8(at + 32) ^ SECRET[3], read8(at + 40) ^ third)
      }
      state ^= second ^ third
    }
    for (; at + 16 < length; at += 16) state = mix(read8(at) ^ SECRET[1], read8(at + 8) ^ state)
    a = read8(length - 16)
    b = read8(length - 8)
  } else if (length >= 4) {
    const quarter = (length >> 3) << 2
    a = (read4(0) << 32n) | read4(quarter)
    b = (read4(length - 4) << 32n) | read4(length - 4 - quarter)
  } else if (length > 0) {
    a = BigInt(((bytes[0] ?? 0) << 16) | ((bytes[length >> 1] ?? 0) << 8) | (bytes[length - 1] ?? 0))
  }
  const product = (a ^ SECRET[1]) * (b ^ state)
  return mix((product & MASK) ^ SECRET[0] ^ BigInt(length), (product >> 64n) ^ SECRET[1])
}

/** Soul IDs and result keys are made of this, so it must be the same on every peer, whatever it runs on. */
export const hash64 = (text: string): bigint => typeof Bun === 'undefined' ? wyhash(text) : BigInt(Bun.hash(text))
