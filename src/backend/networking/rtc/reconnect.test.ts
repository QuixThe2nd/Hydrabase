import { afterEach, expect, it, vi } from 'bun:test'

import { Trace } from '../../../utils/trace'
import { Account, generatePrivateKey } from '../../crypto/Account'
import { closeTestNodes, createTestNode, type TestNode } from '../../testing/peerManager'
import { startServer } from '../http'

const servers: { stop: (closeConnections: boolean) => Promise<void> }[] = []
const ANNOUNCER = `0x${'1'.repeat(40)}` as const

afterEach(async () => {
  vi.useRealTimers()
  await closeTestNodes()
  await Promise.all(servers.splice(0).map(server => server.stop(true)))
})

const listen = ({ account, peerManager }: TestNode) => {
  const config = { ...peerManager.nodeConfig, port: 0 }
  const server = startServer(account, peerManager, config, '')
  servers.push(server)
  config.port = Number(server.port)
  return config
}

const setup = (alias = true) => {
  const broker = createTestNode({ rtc: { broker: true } })
  const config = listen(broker)
  const via = `${alias ? 'localhost' : '127.0.0.1'}:${config.port}` as const
  const advertised = `127.0.0.1:${config.port}` as const
  const peers = [new Account(generatePrivateKey()).address]
  const { address, peerManager, repos } = createTestNode({ rtc: { peers, via } })
  const nextLogin = (to = broker) => {
    const login = Promise.withResolvers<{ first: string; hostname: string }>()
    to.peerManager.onPeerConnected(peer => {
      peer.socket.onMessage(first => login.resolve({ first, hostname: peer.hostname }))
    })
    return login.promise
  }
  const disconnect = (from = broker) => {
    const closed = Promise.withResolvers<undefined>()
    peerManager.onPeerDisconnected(() => closed.resolve(undefined))
    from.peerManager.peers.get(address)?.socket.close()
    return closed.promise
  }
  const announce = (hostname: `${string}:${number}`) => peerManager.handleDiscoveredHostname(ANNOUNCER, hostname, Trace.start('Announcement', true, true))
  const subscription = { first: `RTC1 ${JSON.stringify({ kind: 'watch', peers })}`, hostname: `${address}:0` }
  return { advertised, announce, disconnect, nextLogin, peerManager, repos, subscription, via }
}

it('logs back in through the configured alias and renews broker subscriptions after disconnect', async () => {
  const { advertised, disconnect, nextLogin, peerManager, subscription } = setup()
  const first = nextLogin()
  await peerManager.loadCache([], [advertised])
  expect(peerManager.connectedPeers[0]?.hostname).toBe(advertised)
  expect(await first).toEqual(subscription)

  vi.useFakeTimers()
  await disconnect()
  const retry = nextLogin()
  vi.advanceTimersByTime(5000)
  expect(await retry).toEqual(subscription)
}, 5000)

it('saves and owns the configured alias and cancels its pending retry on an early login', async () => {
  const { advertised, disconnect, nextLogin, peerManager, repos, subscription, via } = setup()
  const first = nextLogin()
  repos.wsServer.replaceAll([advertised])
  await peerManager.loadCache([], repos.wsServer.getAll())
  await first
  expect(repos.wsServer.getAll()).toEqual([via])
  expect(peerManager.ownsConnection(via)).toBe(true)
  expect(peerManager.ownsConnection(advertised)).toBe(true)

  vi.useFakeTimers()
  await disconnect()
  expect(peerManager.ownsConnection(via)).toBe(true)
  expect(peerManager.ownsConnection(advertised)).toBe(true)
  expect(await peerManager.add(via, Trace.start('Early login', true, true))).toBe(true)
  await disconnect()
  const retry = nextLogin()
  vi.advanceTimersByTime(5000)
  expect(await retry).toEqual(subscription)
}, 5000)

it('logs in once on restart from the saved alias and keeps other saved addresses', async () => {
  const { advertised, disconnect, nextLogin, peerManager, repos, via } = setup()
  const offline = 'offline.test:1'
  repos.wsServer.replaceAll([advertised, offline])
  await peerManager.loadCache([], repos.wsServer.getAll())
  const saved = repos.wsServer.getAll()
  await disconnect()
  peerManager.purgePeerCache()

  const restarted = createTestNode({ rtc: peerManager.rtcOptions })
  restarted.repos.wsServer.replaceAll(saved)
  const login = nextLogin()
  await restarted.peerManager.loadCache([], restarted.repos.wsServer.getAll())
  expect((await login).hostname).toBe(`${restarted.address}:0`)
  expect(restarted.repos.wsServer.getAll()).toEqual([offline, via])
}, 5000)

it.each([true, false])('does not promote a stranger callback or its retry to broker login (alias: %s)', async alias => {
  const { advertised, disconnect, nextLogin, peerManager, repos, via } = setup(alias)
  const first = nextLogin()
  peerManager.connectBack(via, '127.0.0.1')
  const ordinary = `${peerManager.nodeConfig.hostname}:${peerManager.nodeConfig.port}`
  expect((await first).hostname).toBe(ordinary)
  expect(repos.wsServer.getAll()).toEqual([advertised])
  vi.useFakeTimers()
  await disconnect()
  const retry = nextLogin()
  vi.advanceTimersByTime(5000)
  expect((await retry).hostname).toBe(ordinary)
}, 5000)

it.each([
  { alias: true, isRetryDue: true },
  { alias: true, isRetryDue: false },
  { alias: false, isRetryDue: false },
])('returns to broker login once an ordinary connection to the broker is lost too (alias: $alias, broker retry came due meanwhile: $isRetryDue)', async ({ alias, isRetryDue }) => {
  const { disconnect, nextLogin, peerManager, subscription, via } = setup(alias)
  const first = nextLogin()
  await peerManager.loadCache([], [])
  expect(await first).toEqual(subscription)
  vi.useFakeTimers()
  await disconnect()
  const callback = nextLogin()
  peerManager.connectBack(via, '127.0.0.1')
  expect((await callback).hostname).toBe(`${peerManager.nodeConfig.hostname}:${peerManager.nodeConfig.port}`)
  if (isRetryDue) {
    // That login takes the place of the ordinary connection. It has to finish before the clock runs on, or it times out.
    const due = nextLogin()
    vi.advanceTimersByTime(5000)
    expect(await due).toEqual(subscription)
  }

  await disconnect()
  const retry = nextLogin()
  vi.advanceTimersByTime(5000)
  expect(await retry).toEqual(subscription)
}, 5000)

it('leaves a waiting broker retry in place when a peer announces the advertised address', async () => {
  const { advertised, announce, disconnect, nextLogin, peerManager, subscription } = setup()
  const first = nextLogin()
  await peerManager.loadCache([], [])
  await first
  vi.useFakeTimers()
  await disconnect()

  const retry = nextLogin()
  await announce(advertised)
  expect(peerManager.getAnnouncedHostnames(ANNOUNCER)).toEqual([advertised])
  vi.advanceTimersByTime(5000)
  expect(await retry).toEqual(subscription)
}, 5000)

it('logs in to the broker at once when a peer announces the configured address during the wait', async () => {
  const { announce, disconnect, nextLogin, peerManager, subscription, via } = setup(false)
  const first = nextLogin()
  await peerManager.loadCache([], [])
  await first
  vi.useFakeTimers()
  await disconnect()

  const login = nextLogin()
  await announce(via)
  expect(await login).toEqual(subscription)
}, 5000)

it('retries an ordinary peer at its own address while logged in to the broker', async () => {
  const { disconnect, nextLogin, peerManager } = setup()
  const other = createTestNode()
  await peerManager.loadCache([`127.0.0.1:${listen(other).port}`], [])
  expect(peerManager.connectedPeers).toHaveLength(2)
  vi.useFakeTimers()
  await disconnect(other)
  const retry = nextLogin(other)
  vi.advanceTimersByTime(5000)
  expect((await retry).hostname).toBe(`${peerManager.nodeConfig.hostname}:${peerManager.nodeConfig.port}`)
}, 5000)

it('dials an announced ordinary peer at once, even while it and the broker wait to be reconnected', async () => {
  const { announce, disconnect, peerManager } = setup()
  const other = createTestNode()
  const hostname = `127.0.0.1:${listen(other).port}` as const
  await peerManager.loadCache([hostname], [])
  expect(peerManager.connectedPeers).toHaveLength(2)
  vi.useFakeTimers()
  await disconnect()
  await disconnect(other)
  expect(peerManager.connectedPeers).toHaveLength(0)

  await announce(hostname)
  expect(peerManager.connectedPeers.map(peer => peer.hostname)).toEqual([hostname])
  expect(peerManager.getAnnouncedHostnames(ANNOUNCER)).toEqual([hostname])
  expect(peerManager.getAnnouncementConnections(other.address)).toEqual([ANNOUNCER])
}, 5000)

it('keeps an announced broker on ordinary login if it never logged in to it, also when it reconnects', async () => {
  const { advertised, announce, disconnect, nextLogin, peerManager } = setup()
  const ordinary = `${peerManager.nodeConfig.hostname}:${peerManager.nodeConfig.port}`
  const first = nextLogin()
  await announce(advertised)
  expect((await first).hostname).toBe(ordinary)
  vi.useFakeTimers()
  await disconnect()
  const retry = nextLogin()
  vi.advanceTimersByTime(5000)
  expect((await retry).hostname).toBe(ordinary)
}, 5000)
