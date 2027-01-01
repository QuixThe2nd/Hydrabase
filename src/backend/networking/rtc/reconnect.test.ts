import { afterEach, expect, it, vi } from 'bun:test'

import { Trace } from '../../../utils/trace'
import { Account, generatePrivateKey } from '../../crypto/Account'
import { closeTestNodes, createTestNode } from '../../testing/peerManager'
import { startServer } from '../http'

const servers: { stop: (closeConnections: boolean) => Promise<void> }[] = []

afterEach(async () => {
  vi.useRealTimers()
  await closeTestNodes()
  await Promise.all(servers.splice(0).map(server => server.stop(true)))
})

const setup = (alias = true) => {
  const broker = createTestNode({ rtc: { broker: true } })
  const config = { ...broker.peerManager.nodeConfig, port: 0 }
  const server = startServer(broker.account, broker.peerManager, config, '')
  servers.push(server)
  config.port = Number(server.port)
  const via = `${alias ? 'localhost' : '127.0.0.1'}:${config.port}` as const
  const advertised = `127.0.0.1:${config.port}` as const
  const peers = [new Account(generatePrivateKey()).address]
  const { address, peerManager, repos } = createTestNode({ rtc: { peers, via } })
  const nextLogin = () => {
    const login = Promise.withResolvers<{ first: string; hostname: string }>()
    broker.peerManager.onPeerConnected(peer => {
      peer.socket.onMessage(first => login.resolve({ first, hostname: peer.hostname }))
    })
    return login.promise
  }
  const disconnect = () => {
    const closed = Promise.withResolvers<undefined>()
    peerManager.onPeerDisconnected(() => closed.resolve(undefined))
    broker.peerManager.peers.get(address)?.socket.close()
    return closed.promise
  }
  const subscription = { first: `RTC1 ${JSON.stringify({ kind: 'watch', peers })}`, hostname: `${address}:0` }
  return { advertised, disconnect, nextLogin, peerManager, repos, subscription, via }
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
