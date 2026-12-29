import type { MessageEnvelope } from '../../types/hydrabase-schemas'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'

const HOUR = 3_600_000

/** Someone who signs messages. Its address is the one its signatures belong to. */
export const createAuthor = () => new Account(generatePrivateKey())

/** A message as `author` would send it, with a real signature. */
export const signMessage = (author: Account, to: `0x${string}`, payload = 'hi', { timestamp = Date.now(), ttl = HOUR } = {}): MessageEnvelope => {
  const from = author.address
  const trace = Trace.start('Signing test message', true, true)
  const sig = author.sign(`${from}:${to}:${timestamp}:${payload}`, trace).toString()
  trace.success()
  return { from, payload, sig, timestamp, to, ttl }
}
