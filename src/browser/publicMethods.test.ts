import { expect, it, vi } from 'bun:test'

import type { PublicMethod } from './Meeting'

import { RELAY } from './relay'
import { TRACKER } from './tracker'

const OWN = `0x${'1'.repeat(40)}` as const

const open = (method: PublicMethod) => {
  const line = { fail: vi.fn(), ready: vi.fn(), send: vi.fn<(text: string) => void>() }
  const receive = vi.fn()
  const channel = method.open({ hash: (...parts) => new Bun.CryptoHasher('sha256').update(parts.join()).digest('hex'), line, own: OWN, receive })
  channel.open()
  const sent = () => line.send.mock.calls.map(([text]) => JSON.parse(text) as unknown)
  return { channel, line, receive, sent }
}

it('announces as often as a tracker wants, but lets it neither flood the page nor put it to sleep', () => {
  const { channel, line, sent } = open(TRACKER)
  const [joined] = sent() as { info_hash: string }[]
  const answer = { action: 'announce', info_hash: joined?.info_hash }
  channel.receive({ 'action': 'announce', 'failure reason': 'No' })
  channel.receive({ ...answer, info_hash: 'another swarm', interval: 30 })
  expect(line.ready).not.toHaveBeenCalled()
  const intervals = [20, 0, -1, 1e9].map(interval => {
    channel.receive({ ...answer, interval })
    return channel.intervalMs
  })
  expect(intervals).toEqual([20_000, 15_000, 15_000, 120_000])
  expect(line.ready).toHaveBeenCalled()
})

it('leaves a relay that refuses what it says, but not one that only wants it to slow down', () => {
  const { channel, line } = open(RELAY)
  channel.receive(['EOSE', 'another subscription'])
  expect(line.ready).not.toHaveBeenCalled()
  channel.receive(['EOSE', 'room'])
  expect(line.ready).toHaveBeenCalled()

  channel.receive(['OK', 'id', true, ''])
  channel.receive(['OK', 'id', false, 'rate-limited: slow down'])
  channel.receive(['NOTICE', 'Hello'])
  expect(line.fail).not.toHaveBeenCalled()
  channel.receive(['OK', 'id', false, 'blocked: not here'])
  expect(line.fail).toHaveBeenCalledTimes(1)
  channel.receive(['CLOSED', 'room', 'auth-required: who are you?'])
  expect(line.fail).toHaveBeenCalledTimes(2)
})

it('takes in only what has the right shape', () => {
  for (const method of [RELAY, TRACKER]) {
    const { channel, line, receive } = open(method)
    for (const junk of [null, 1, 'text', [], {}, ['EVENT'], ['EVENT', 'room', {}], ['EVENT', 'room', { content: 1 }], { offer: 1 }, { info_hash: 1, offer: { sdp: 'x' } }, { offer: { sdp: 1 } }]) channel.receive(junk)
    expect(receive).not.toHaveBeenCalled()
    expect(line.ready).not.toHaveBeenCalled()
    expect(line.fail).not.toHaveBeenCalled()
  }
})
