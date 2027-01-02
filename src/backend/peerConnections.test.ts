/* eslint-disable max-lines, max-lines-per-function */
import { afterEach, describe, expect, it, jest, spyOn } from 'bun:test'

import type PeerManager from './PeerManager'

import { Trace } from '../utils/trace'
import { authenticatedPeers } from './networking/authenticatedPeers'
import { breakSaving, type CapturedLog, captureLogs, closeTestNodes, createApiClient, createRemotePeer, createTestNode, recordLogs, type RemotePeer, type TestNode } from './testing/peerManager'
import { getUnusedHostname, startPeer, stopAll } from './testing/runNode'

type Hostname = `${string}:${number}`

const SECOND = 1_000
const HOUR = 3_600 * SECOND
const FAILURE_PREFIX = 'system:connection_attempt_failed|'

/** Port 1 is outside the range nodes may dial, so connecting to it fails without touching the network. */
const createUndialablePeer = (name: string) => createRemotePeer(name, undefined, { hostname: `${name}.test:1` })

const quietTrace = (label = 'Test') => Trace.start(label, true, true)

/** The failed-connect notices this node sent, as the web UI reads them. */
const getFailureNotices = ({ messageHistory }: PeerManager) => messageHistory
  .filter(({ payload }) => payload.startsWith(FAILURE_PREFIX))
  .map(({ payload, to }) => ({ fields: [...new URLSearchParams(payload.slice(FAILURE_PREFIX.length).replaceAll('|', '&'))], to }))

const requestConnection = async (peerManager: PeerManager, hostname: Hostname) => {
  const { apiPeer } = peerManager
  if (!apiPeer) throw new Error('The API client is not connected')
  await peerManager.handleConnectPeerRequest(hostname, apiPeer, 7, quietTrace(`Connecting to ${hostname}`))
}

const advance = async (ms: number) => {
  jest.advanceTimersByTime(ms)
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

const getExceptions = (logs: CapturedLog[]) => logs.filter(({ sink }) => sink === 'exception').map(({ text }) => text)

afterEach(async () => {
  await closeTestNodes()
  authenticatedPeers.clear()
  jest.useRealTimers()
  await stopAll()
})

describe('dialling a peer', () => {
  it.each([
    { hostname: 'no-port', reason: 'an address without a port' },
    { hostname: 'peer.test:0', reason: 'an invalid port' },
    { hostname: 'peer.test:3999', reason: 'a port outside the allowed range' },
    { hostname: '127.0.0.1:14545', reason: 'its own address' },
    { hostname: 'connected.test:4100', reason: 'a peer that is already connected' },
  ])('refuses $reason', async ({ hostname }) => {
    const { connect, peerManager } = createTestNode()
    await connect(createRemotePeer('connected'))
    const fetch = spyOn(globalThis, 'fetch')
    try {
      expect(await peerManager.add(hostname as Hostname, quietTrace())).toBe(false)
      expect(fetch).not.toHaveBeenCalled()
    } finally { fetch.mockRestore() }
  })

  it('dials an address once at a time', async () => {
    const { peerManager } = createTestNode()
    const peer = startPeer({ isHeld: true })
    const first = peerManager.add(peer.hostname, quietTrace())
    await peer.dialed

    expect(peerManager.ownsConnection(peer.hostname)).toBe(true)
    expect(await peerManager.add(peer.hostname, quietTrace())).toBe(false)

    peer.answer()
    expect(await first).toBe(true)
  })

  it('falls back to TCP when UTP is unavailable', async () => {
    const { peerManager } = createTestNode()
    const trace = quietTrace()

    expect(await peerManager.add(startPeer().hostname, trace, 'UTP')).toBe(true)

    expect(trace.getFullTrace()).toContain('Primary transport (UTP) failed: UTP unavailable in current runtime')
    expect(trace.getFullTrace()).toContain('Connected using fallback transport: TCP')
  })
})

describe('connecting on request of the API client', () => {
  it('reports success', async () => {
    const { connect, peerManager } = createTestNode()
    const api = createApiClient()
    await connect(api)

    await requestConnection(peerManager, startPeer().hostname)

    expect(api.received.at(-1)).toEqual({ nonce: 7, payload: { refresh_ui: 'peer_connected' } })
  })

  it('reports a peer that cannot be reached', async () => {
    const { connect, peerManager } = createTestNode()
    const api = createApiClient()
    await connect(api)

    await requestConnection(peerManager, 'lost.test:1')

    expect(api.received).toEqual([{ nonce: 7, payload: { connection_error: { hostname: 'lost.test:1', message: 'Failed to connect to peer', stack: expect.stringContaining('Connecting to lost.test:1'), status: 500 } } }])
  })

  it('reports an unexpected error and tells the peer at once if its address is known', async () => {
    const { connect, peerManager, sqlite } = createTestNode()
    const [api, peer] = [createApiClient(), startPeer()]
    await connect(api)
    sqlite.run("CREATE TRIGGER reject_peer BEFORE INSERT ON ws_servers BEGIN SELECT RAISE(ABORT, 'disk is full'); END")

    await requestConnection(peerManager, peer.hostname)

    expect(api.received.at(-1)).toEqual({ nonce: 7, payload: { connection_error: { hostname: peer.hostname, message: 'disk is full', stack: expect.stringContaining(`Connecting to ${peer.hostname}`), status: 500 } } })
    expect(getFailureNotices(peerManager)).toEqual([{
      fields: [['hostname', peer.hostname], ['transport', 'TCP'], ['at', expect.any(String)], ['reason', 'disk is full'], ['stack', expect.stringContaining('disk is full')]],
      to: peer.address,
    }])
  })
})

describe('telling a peer that connecting to it failed', () => {
  it('happens once, when the peer connects', async () => {
    const { connect, peerManager } = createTestNode()
    await connect(createApiClient())
    await requestConnection(peerManager, 'lost.test:1')
    expect(getFailureNotices(peerManager)).toEqual([])
    const lost = createUndialablePeer('lost')

    await connect(lost)
    lost.socket.close()
    await connect(lost)

    const [notice, ...others] = getFailureNotices(peerManager)
    expect(others).toEqual([])
    expect(notice).toEqual({
      fields: [['hostname', 'lost.test:1'], ['transport', 'TCP'], ['at', expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/u)], ['reason', 'Failed to connect to peer'], ['stack', expect.stringContaining('Connecting to lost.test:1')]],
      to: lost.socket.identity.address,
    })
  })

  it('keeps the reason on one line of 240 characters and the stack within 4000', async () => {
    const { connect, peerManager } = createTestNode()
    await connect(createApiClient())
    const add = spyOn(peerManager, 'add').mockRejectedValueOnce(Object.assign(new Error(` disk  is\nfull ${'x'.repeat(300)}`), { stack: `Error\r\n    at ${'y'.repeat(5_000)}` }))
    await requestConnection(peerManager, 'lost.test:1')
    add.mockRestore()

    await connect(createUndialablePeer('lost'))

    const fields = new Map(getFailureNotices(peerManager)[0]?.fields)
    expect(fields.get('reason')).toBe(`disk is full ${'x'.repeat(227)}`)
    expect(fields.get('stack')).toBe(`Error\n    at ${'y'.repeat(3_987)}`)
  })

  it('does not happen an hour later', async () => {
    const { connect, peerManager } = createTestNode()
    await connect(createApiClient())
    await requestConnection(peerManager, 'lost.test:1')
    jest.useFakeTimers({ now: Date.now() + HOUR })

    await connect(createUndialablePeer('lost'))

    expect(getFailureNotices(peerManager)).toEqual([])
  })

  it('is limited to the 512 latest failures', async () => {
    const { connect, peerManager } = createTestNode()
    await connect(createApiClient())
    for (let index = 0; index <= 512; index++) await requestConnection(peerManager, `peer${index}.test:1`)

    await connect(createUndialablePeer('peer0'))
    expect(getFailureNotices(peerManager)).toEqual([])
    const peer = createUndialablePeer('peer1')
    await connect(peer)
    expect(getFailureNotices(peerManager).map(({ to }) => to)).toEqual([peer.socket.identity.address])
  })
})

describe('reconnecting', () => {
  it('waits 5 seconds, doubles up to 5 minutes, and gives up after 10 attempts', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const lost = createUndialablePeer('lost')
    await connect(lost)
    const logs = recordLogs()
    const add = spyOn(peerManager, 'add')

    lost.socket.close()

    for (const [attempt, seconds] of [5, 10, 20, 40, 80, 160, 300, 300, 300, 300].entries()) {
      await advance(seconds * SECOND - 1)
      expect(add).toHaveBeenCalledTimes(attempt)
      expect(peerManager.ownsConnection('lost.test:1')).toBe(true)
      await advance(1)
      expect(add).toHaveBeenCalledTimes(attempt + 1)
    }
    expect(peerManager.ownsConnection('lost.test:1')).toBe(false)
    expect(logs.at(-1)).toEqual({ lv: 'WARN', m: expect.stringContaining('Giving up reconnection to lost.test:1 after 10 attempts') })
    const notices = getFailureNotices(peerManager)
    expect(notices).toHaveLength(10)
    expect(notices[0]).toEqual({ fields: expect.arrayContaining([['reason', 'Reconnection failed']]), to: lost.socket.identity.address })
  })

  it('stops once the peer connects by itself, and starts over when it is lost again', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const lost = createUndialablePeer('lost')
    await connect(lost)
    lost.socket.close()
    await advance(5 * SECOND)
    await connect(lost)
    const add = spyOn(peerManager, 'add')

    await advance(50 * SECOND)
    expect(add).not.toHaveBeenCalled()

    lost.socket.close()
    await advance(5 * SECOND)
    expect(add).toHaveBeenCalledTimes(1)
  })

  it('goes on if an attempt was due during another dial to the peer, which then fails', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const lost = createRemotePeer('lost')
    await connect(lost)
    const answer = Promise.withResolvers<Response>()
    const fetch = spyOn(globalThis, 'fetch').mockReturnValue(answer.promise)
    try {
      lost.socket.close()
      const dial = peerManager.add(lost.socket.identity.hostname, quietTrace())
      await advance(5 * SECOND)
      answer.reject(new Error('unreachable'))
      expect(await dial).toBe(false)
      expect(fetch).toHaveBeenCalledTimes(1)

      await advance(10 * SECOND)
      expect(fetch).toHaveBeenCalledTimes(2)
    } finally { fetch.mockRestore() }
  })

  it('stops after an attempt that succeeds', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const lost = createUndialablePeer('lost')
    await connect(lost)
    const add = spyOn(peerManager, 'add').mockResolvedValueOnce(false).mockResolvedValueOnce(true)

    lost.socket.close()
    await advance(5 * SECOND)
    expect(peerManager.ownsConnection('lost.test:1')).toBe(true)
    await advance(10 * SECOND)
    expect(peerManager.ownsConnection('lost.test:1')).toBe(false)
    await advance(HOUR)

    expect(add).toHaveBeenCalledTimes(2)
    expect(getFailureNotices(peerManager)).toHaveLength(1)
  })

  it('keeps the same delays and limit when attempts throw, and logs each error', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const lost = createUndialablePeer('lost')
    await connect(lost)
    const logs = recordLogs()
    const add = spyOn(peerManager, 'add').mockRejectedValue(new Error('disk is full'))

    lost.socket.close()

    for (const [attempt, seconds] of [5, 10, 20, 40, 80, 160, 300, 300, 300, 300].entries()) {
      await advance(seconds * SECOND - 1)
      expect(add).toHaveBeenCalledTimes(attempt)
      await advance(1)
      expect(add).toHaveBeenCalledTimes(attempt + 1)
    }
    expect(peerManager.ownsConnection('lost.test:1')).toBe(false)
    expect(logs.filter(log => JSON.stringify(log).includes('disk is full'))).toHaveLength(10)
    expect(logs.at(-1)).toEqual({ lv: 'WARN', m: expect.stringContaining('Giving up reconnection to lost.test:1 after 10 attempts') })
  })

  it.each<{ breakNode: (testNode: TestNode) => void; cause: string; error: string; send: (message: string) => void }>([
    { breakNode: breakSaving, cause: 'it cannot be saved', error: 'disk is full', send: () => undefined },
    { breakNode: () => undefined, cause: 'it cannot be sent its messages', error: 'connection is broken', send: message => { if (message.includes('message_batch')) throw new Error('connection is broken') } },
  ])('waits longer after each attempt that throws after the peer was connected, because $cause', async ({ breakNode, error, send }) => {
    jest.useFakeTimers()
    const testNode = createTestNode()
    const { connect, peerManager } = testNode
    const lost = createUndialablePeer('lost')
    await connect(lost)
    breakNode(testNode)
    const logs = recordLogs()
    const addSocket = peerManager.add.bind(peerManager)
    const add = spyOn(peerManager, 'add').mockImplementation((_hostname, trace) => addSocket({ ...createUndialablePeer('lost').socket, send }, trace))

    lost.socket.close()

    for (const [attempt, seconds] of [5, 10, 20].entries()) {
      await advance(seconds * SECOND - 1)
      expect(add).toHaveBeenCalledTimes(attempt)
      await advance(1)
      expect(add).toHaveBeenCalledTimes(attempt + 1)
      expect(peerManager.connectedPeers).toHaveLength(0)
    }
    expect(logs.filter(({ m }) => m.includes(error))).toHaveLength(3)
  })

  it.each<{ how: string; stop: (testNode: TestNode, lost: RemotePeer) => unknown }>([
    { how: 'the peer connects by itself', stop: ({ connect }, lost) => connect(lost) },
    { how: 'the peer cache is purged', stop: ({ peerManager }) => peerManager.purgePeerCache() },
  ])('does not report an attempt that was cancelled as stuck, when $how', async ({ stop }) => {
    jest.useFakeTimers()
    const testNode = createTestNode()
    const lost = createUndialablePeer('lost')
    await testNode.connect(lost)
    const logs = recordLogs()
    lost.socket.close()

    await stop(testNode, lost)
    await advance(120 * SECOND)

    expect(logs.filter(({ m }) => m.includes('Trace exceeded'))).toEqual([])
  })

  it('does not report an attempt as stuck while it waits for its turn', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const lost = createUndialablePeer('lost')
    await connect(lost)
    const logs = recordLogs()
    const add = spyOn(peerManager, 'add')

    lost.socket.close()
    for (const seconds of [5, 10, 20, 40, 80, 160]) await advance(seconds * SECOND)

    expect(add).toHaveBeenCalledTimes(6)
    expect(logs.filter(({ m }) => m.includes('Trace exceeded'))).toEqual([])
  })

  it.each<{ end: (attempt: PromiseWithResolvers<boolean>) => void; how: string }>([
    { end: ({ resolve }) => resolve(false), how: 'fails' },
    { end: ({ reject }) => reject(new Error('disk is full')), how: 'throws' },
  ])('stops when the peer cache is purged during an attempt that then $how', async ({ end }) => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const lost = createUndialablePeer('lost')
    await connect(lost)
    const attempt = Promise.withResolvers<boolean>()
    const add = spyOn(peerManager, 'add').mockReturnValueOnce(attempt.promise)
    lost.socket.close()
    await advance(5 * SECOND)

    peerManager.purgePeerCache()
    end(attempt)
    await advance(0)
    await advance(5 * SECOND)

    expect(add).toHaveBeenCalledTimes(1)
    expect(peerManager.ownsConnection('lost.test:1')).toBe(false)
  })

  it('is not put off by an attempt from before the peer cache was purged', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const lost = createUndialablePeer('lost')
    await connect(lost)
    const attempt = Promise.withResolvers<boolean>()
    const add = spyOn(peerManager, 'add').mockReturnValueOnce(attempt.promise)
    lost.socket.close()
    await advance(5 * SECOND)
    peerManager.purgePeerCache()
    add.mockRestore()
    await connect(lost)
    lost.socket.close()
    const addAgain = spyOn(peerManager, 'add')

    attempt.resolve(false)
    await advance(0)
    await advance(5 * SECOND)

    expect(addAgain).toHaveBeenCalledTimes(1)
  })

  it('does not happen for the API client', async () => {
    jest.useFakeTimers()
    const { connect, peerManager } = createTestNode()
    const api = createApiClient()
    await connect(api)
    const add = spyOn(peerManager, 'add')

    api.socket.close()
    await advance(10 * SECOND)

    expect(add).not.toHaveBeenCalled()
  })
})

describe('a new connection', () => {
  it('is introduced to the others before it gets its greeting, its failure notice, its messages and those of others', async () => {
    const { connect, peerManager } = createTestNode()
    const [existing, newcomer, offline] = [createRemotePeer('existing'), createUndialablePeer('newcomer'), createRemotePeer('offline')]
    await connect(createApiClient())
    await connect(existing)
    for (const { socket } of [newcomer, offline]) peerManager.createAndSendMessage(socket.identity.address, `for ${socket.identity.username}`, quietTrace())
    await requestConnection(peerManager, 'newcomer.test:1')
    let sentBeforeHandlers: unknown[] = []
    peerManager.onPeerConnected(() => { sentBeforeHandlers = newcomer.take() })
    existing.take()

    await connect(newcomer)

    expect(sentBeforeHandlers).toEqual([{ announce: { hostname: 'existing.test:4100' } }])
    expect(newcomer.take().map(({ message, message_batch }) => (message ? [message] : message_batch?.packets)?.map(({ envelope }) => envelope.payload.split('|')[0]))).toEqual([
      ['Hello!'],
      ['system:connection_attempt_failed'],
      ['for newcomer'],
      ['for offline'],
    ])
    expect(existing.take()[0]).toEqual({ announce: { hostname: 'newcomer.test:1' } })
  })

  it('is reported as lost while it is still listed', async () => {
    const { connect, peerManager } = createTestNode()
    const peer = createRemotePeer('peer')
    await connect(peer)
    const listed: boolean[] = []
    peerManager.onPeerDisconnected(({ address }) => { listed.push(peerManager.has(address)) })

    peer.socket.close()

    expect(listed).toEqual([true])
    expect(peerManager.connectedPeers).toEqual([])
  })

  it('is removed and dialled again when a disconnect handler throws, and the other handlers still run', async () => {
    const { connect, peerManager } = createTestNode()
    const peer = createRemotePeer('peer')
    await connect(peer)
    const logs = recordLogs()
    const told: string[] = []
    peerManager.onPeerDisconnected(() => { throw new Error('handler is broken') })
    peerManager.onPeerDisconnected(({ hostname }) => { told.push(hostname) })

    peer.socket.close()

    expect(told).toEqual(['peer.test:4100'])
    expect(peerManager.connectedPeers).toEqual([])
    expect(peerManager.ownsConnection('peer.test:4100')).toBe(true)
    expect(JSON.stringify(logs)).toContain('handler is broken')
  })
})

describe('a connect handler that fails', () => {
  it.each<{ handler: () => Promise<void>; how: string }>([
    { handler: () => { throw new Error('handler is broken') }, how: 'at once' },
    { handler: () => Promise.reject(new Error('handler is broken')), how: 'later' },
  ])('is logged once, and the peer is still added and the other handlers still run: $how', async ({ handler }) => {
    const { connect, peerManager } = createTestNode()
    const peer = createRemotePeer('peer')
    const told: string[] = []
    peerManager.onPeerConnected(handler)
    peerManager.onPeerConnected(({ hostname }) => { told.push(hostname) })
    const logs = recordLogs()

    expect(await connect(peer)).toBe(true)
    // An unhandled rejection is reported before the next turn of the event loop, and fails this test.
    const { promise, resolve } = Promise.withResolvers<undefined>()
    setImmediate(() => resolve(undefined))
    await promise

    expect(told).toEqual(['peer.test:4100'])
    expect(peer.take()[0]?.message?.envelope.payload).toBe('Hello!')
    expect(peerManager.connectedPeers).toHaveLength(1)
    expect(logs.filter(({ m }) => m.includes('handler is broken'))).toHaveLength(1)
  })

  it('is logged once, and the API client is still added and the other handlers still run', async () => {
    const { connect, peerManager } = createTestNode()
    const api = createApiClient()
    let calls = 0
    peerManager.onApiConnected(() => { throw new Error('handler is broken') })
    peerManager.onApiConnected(() => { calls++ })
    const logs = recordLogs()

    expect(await connect(api)).toBe(true)

    expect(calls).toBe(1)
    expect(peerManager.apiPeer?.socket).toBe(api.socket)
    expect(logs.filter(({ m }) => m.includes('handler is broken'))).toHaveLength(1)
  })
})

describe('a peer that connects but cannot be added', () => {
  it('is disconnected and forgotten, and can be added once the fault is gone', async () => {
    const testNode = createTestNode()
    const { connect, peerManager } = testNode
    const peer = createRemotePeer('peer')
    const told: string[] = []
    let closes = 0
    peer.socket.onClose(() => { closes++ })
    peerManager.onPeerConnected(({ hostname }) => { told.push(`connected ${hostname}`) })
    peerManager.onPeerDisconnected(({ hostname }) => { told.push(`disconnected ${hostname}`) })
    const repair = breakSaving(testNode)

    await expect(connect(peer)).rejects.toThrow('disk is full')

    expect(peerManager.connectedPeers).toHaveLength(0)
    expect(peerManager.ownsConnection('peer.test:4100')).toBe(false)
    expect(told).toEqual(['connected peer.test:4100', 'disconnected peer.test:4100'])
    expect(closes).toBe(1)
    repair()
    expect(await connect(createRemotePeer('peer'))).toBe(true)
  })

  it('is disconnected and forgotten when this node dialled it, and can be dialled once the fault is gone', async () => {
    const testNode = createTestNode()
    const { peerManager } = testNode
    const peer = startPeer()
    const repair = breakSaving(testNode)

    await expect(peerManager.add(peer.hostname, quietTrace())).rejects.toThrow('disk is full')

    expect(peerManager.connectedPeers).toHaveLength(0)
    expect(peerManager.ownsConnection(peer.hostname)).toBe(false)
    await peer.disconnected
    repair()
    expect(await peerManager.add(peer.hostname, quietTrace())).toBe(true)
  })
})

it('logs an announced peer that cannot be added, without an unhandled rejection', async () => {
  const { connect, peerManager } = createTestNode()
  const announcer = createRemotePeer('announcer')
  await connect(announcer)
  const logs = recordLogs()
  spyOn(peerManager, 'add').mockRejectedValueOnce(new Error('disk is full'))

  announcer.send({ announce: { hostname: 'announced.test:4100' } })
  // An unhandled rejection is reported before the next turn of the event loop, and fails this test.
  const { promise, resolve } = Promise.withResolvers<undefined>()
  setImmediate(() => resolve(undefined))
  await promise

  expect(JSON.stringify(logs)).toContain('disk is full')
  expect(peerManager.connectedPeers).toHaveLength(1)
})

it.each<{ how: string; prepare: (hostname: Hostname) => void }>([
  { how: 'nothing answers there', prepare: () => undefined },
  { how: 'it answered a moment ago', prepare: hostname => { authenticatedPeers.set(hostname, createRemotePeer('announced', undefined, { hostname }).socket.identity) } },
])('logs an announced peer that cannot be reached, but sends only unexpected errors to Sentry: $how', async ({ prepare }) => {
  const { connect, peerManager } = createTestNode()
  const announcer = createRemotePeer('announcer')
  const { address } = announcer.socket.identity
  await connect(announcer)
  const hostname = await getUnusedHostname()
  prepare(hostname)
  const logs = captureLogs()

  await peerManager.handleDiscoveredHostname(address, hostname, Trace.start('Discovered peer'))

  expect(logs).toContainEqual({ sink: 'console', text: expect.stringContaining(`✗ Failed: Failed to connect to discovered hostname ${hostname}`) })
  expect(getExceptions(logs)).toEqual([])

  spyOn(peerManager, 'add').mockRejectedValueOnce(new Error('disk is full'))
  await expect(peerManager.handleDiscoveredHostname(address, hostname, Trace.start('Discovered peer'))).rejects.toThrow('disk is full')
  expect(getExceptions(logs)).toEqual([expect.stringContaining('disk is full')])
})

it('does not send a peer that goes offline to Sentry', async () => {
  const { peerManager } = createTestNode()
  const peer = startPeer()
  await peerManager.add(peer.hostname, quietTrace())
  await peer.connected
  const lost = Promise.withResolvers<undefined>()
  peerManager.onPeerDisconnected(() => lost.resolve(undefined))
  const logs = captureLogs()

  peer.disconnect()
  await lost.promise

  expect(getExceptions(logs)).toEqual([])
})

it('remembers which peers announced which, until the announced peer or the announcer is lost', async () => {
  const { connect, peerManager } = createTestNode()
  const [announced, announcer] = [createRemotePeer('announced'), createRemotePeer('announcer')]
  await connect(announced)
  await connect(announcer)

  announcer.send({ announce: { hostname: 'announced.test:4100' } })

  expect(peerManager.getAnnouncedHostnames(announcer.socket.identity.address)).toEqual(['announced.test:4100'])
  expect(peerManager.getAnnouncementConnections(announced.socket.identity.address)).toEqual([announcer.socket.identity.address])

  announcer.socket.close()
  expect(peerManager.getAnnouncedHostnames(announcer.socket.identity.address)).toEqual([])
  expect(peerManager.getAnnouncementConnections(announced.socket.identity.address)).toEqual([announcer.socket.identity.address])

  announced.socket.close()
  expect(peerManager.getAnnouncementConnections(announced.socket.identity.address)).toEqual([])
})
