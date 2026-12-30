/// <reference types="bun" />
import { describe, expect, it } from 'bun:test'

import type { MessageEnvelope } from '../types/hydrabase-schemas'

import { countUnreadMessages, mergeMessages } from './messages'

const OWN = '0xaa'
const ALICE = '0xa11ce'
const GLOBAL = '0x0'

const message = (sig: string, timestamp: number, overrides: Partial<MessageEnvelope> = {}): MessageEnvelope => ({ from: ALICE, payload: sig, sig, timestamp, to: OWN, ttl: 60, ...overrides })
const sigs = (messages: MessageEnvelope[]) => messages.map(({ sig }) => sig)

describe('mergeMessages', () => {
  it('sorts by time and keeps arrival order for equal timestamps', () => {
    const merged = mergeMessages([message('b', 20), message('d', 40)], [message('c', 40), message('a', 10), message('e', 20)])
    expect(sigs(merged)).toEqual(['a', 'b', 'e', 'd', 'c'])
  })

  it('identifies messages by signature and keeps the copy it already has', () => {
    const merged = mergeMessages([message('a', 10)], [message('a', 99), message('b', 20), message('b', 5)])
    expect(merged).toEqual([message('a', 10), message('b', 20)])
  })

  it('returns the same array when nothing is new, so React skips the update', () => {
    const current = [message('b', 20), message('a', 10)]
    expect(mergeMessages(current, [])).toBe(current)
    expect(mergeMessages(current, [message('a', 10)])).toBe(current)
  })

  it('does not modify its input', () => {
    const current = [message('b', 20)]
    mergeMessages(current, [message('a', 10)])
    expect(sigs(current)).toEqual(['b'])
  })
})

describe('countUnreadMessages', () => {
  it.each<[name: string, messages: MessageEnvelope[], readState: Record<string, number>, expected: number]>([
    ['every message when nothing was read', [message('a', 1), message('b', 2)], {}, 2],
    ['only messages after the last read one', [message('a', 1), message('b', 2), message('c', 3)], { [ALICE]: 2 }, 1],
    ['not messages this node sent', [message('a', 1, { from: OWN, to: ALICE }), message('b', 1, { from: OWN, to: GLOBAL })], {}, 0],
    ['global messages against the global chat, not their sender', [message('a', 5, { to: GLOBAL })], { [ALICE]: 9 }, 1],
    ['direct messages against their sender, not the global chat', [message('a', 5)], { [GLOBAL]: 9 }, 1],
  ])('counts %s', (_name, messages, readState, expected) => {
    expect(countUnreadMessages(messages, OWN, readState)).toBe(expected)
  })

  it('is zero until this node knows its own address', () => {
    expect(countUnreadMessages([message('a', 1)], undefined, {})).toBe(0)
  })
})
