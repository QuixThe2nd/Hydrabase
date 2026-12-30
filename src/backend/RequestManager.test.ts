import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'

import type { HydrabaseGlobal } from '../utils/log'

import { Trace } from '../utils/trace'
import { RequestManager } from './RequestManager'
import { closeTestNodes, createRemotePeer, createTestNode } from './testing/peerManager'

const hydrabaseGlobal = globalThis as HydrabaseGlobal

beforeEach(() => { jest.useFakeTimers() })
afterEach(async () => {
  delete hydrabaseGlobal.__hydrabaseLogEvent__
  jest.useRealTimers()
  await closeTestNodes()
})

/** What a promise resolves to without any time passing, or 'waiting' if it needs time. */
const getResultNow = async (promise: Promise<unknown>) => {
  let result: unknown = 'waiting'
  promise.then(value => { result = value }).catch((err: unknown) => { result = err })
  for (let i = 0; i < 100; i++) await Promise.resolve()
  return result
}

describe('a request on a closed connection', () => {
  it('fails at once and leaves no timer behind', async () => {
    const requests = new RequestManager()
    requests.close()

    expect(await getResultNow(requests.register().promise)).toBe(false)
    expect(jest.getTimerCount()).toBe(0)
  })

  it.each([
    { close: (requests: RequestManager) => requests.close(), description: 'the default reason', reason: 'Connection closed' },
    { close: (requests: RequestManager) => requests.close('Kicked'), description: 'a given reason', reason: 'Kicked' },
  ])('is logged like a request that was waiting when the connection closed for $description', ({ close, reason }) => {
    const events: unknown[] = []
    hydrabaseGlobal.__hydrabaseLogEvent__ = event => { events.push(event) }
    const requests = new RequestManager()
    const waiting = requests.register()
    close(requests)

    const late = requests.register()

    expect(events).toEqual([waiting, late].map(({ nonce }) => ({
      category: 'trace', context: { nonce, reason }, level: 'warning', message: `[REQUEST] Request ${nonce} failed: ${reason}`,
    })))
    expect(late.nonce).not.toBe(waiting.nonce)
  })

  it('finds nothing at once when it searches a peer that has disconnected', async () => {
    const remotePeer = createRemotePeer('remote', () => undefined)
    const { connect, peerManager } = createTestNode()
    await connect(remotePeer)
    const peer = peerManager.peers.get(remotePeer.socket.identity.address)
    remotePeer.socket.close()
    const trace = Trace.start('Searching a disconnected peer', true, true)
    const timers = jest.getTimerCount()

    expect(await getResultNow(peer?.search('tracks', 'song', trace) ?? Promise.reject(new Error('Not connected')))).toEqual([])
    expect(jest.getTimerCount()).toBe(timers)
    trace.success()
  })
})
