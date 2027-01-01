import { afterEach, expect, it, spyOn } from 'bun:test'

import { Trace } from '../../../utils/trace'
import { createRemotePeer } from '../../testing/peerManager'
import { ALL_ATTEMPTS, closeBrokers, connectionsOf, countLogins, startBroker, startHost } from '../../testing/rtcBroker'
import WebSocketClient from '../ws/client'

afterEach(closeBrokers)

/** A host at which nobody answers. */
const closedHostname = async () => {
  const host = startHost(() => new Response())
  const hostname = `127.0.0.1:${Number(host.port)}` as const
  await host.stop(true)
  return hostname
}

it('does not connect again from either side after a login replaced an ordinary connection', async () => {
  const { broker, connect, node, pass } = startBroker()
  await connect('dial from the broker')
  await node.peerManager.loadCache([], [])
  const dials = [node, broker].map(({ peerManager }) => spyOn(peerManager, 'add'))
  await pass(ALL_ATTEMPTS)
  expect(dials.map(add => add.mock.calls.length)).toEqual([0, 0])
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])
  expect(connectionsOf(broker)).toEqual([{ address: node.address, login: 'client' }])
}, 60_000)

it('logs in to a broker that advertises an address at which nobody answers, also after it was lost', async () => {
  const { broker, disconnect, node, pass, via } = startBroker()
  const [hostname, port] = (await closedHostname()).split(':') as [string, string]
  Object.assign(broker.peerManager.nodeConfig, { hostname, port: Number(port) })
  await node.peerManager.loadCache([], [])
  const first = node.peerManager.connectedPeers.map(peer => peer.hostname)
  await disconnect()
  await pass(10)
  expect({ connections: connectionsOf(node), first }).toEqual({ connections: [{ address: broker.address, login: 'broker' }], first: [via] })
}, 20_000)

it('does not ask a broker that refuses RTC logins more often when others keep announcing it or calling back', async () => {
  const { logins, rtc } = countLogins(true)
  const { announce, broker, connect, counts, node, pass, port, via } = startBroker({ rtc })
  await node.peerManager.loadCache([], [])
  for (let minute = 0; minute < ALL_ATTEMPTS / 60; minute++) {
    await connect('announcement')
    await announce(via)
    await announce(`127.0.0.1:${port}`)
    node.peerManager.connectBack(via, '127.0.0.1')
    await pass(60)
  }
  // At startup, for the first announcement because it is not connected yet, and for the ten retries.
  expect({ ...counts, logins: logins.count }).toEqual({ connects: 1, disconnects: 0, logins: 12 })
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'ordinary' }])
}, 60_000)

it('does not ask an unreachable broker more often when others keep connecting', async () => {
  const { node, pass, server, via } = startBroker()
  await server.stop(true)
  const hostname = await closedHostname()
  const add = spyOn(node.peerManager, 'add')
  await node.peerManager.loadCache([], [])
  for (let minute = 0; minute < 25; minute++) {
    const { socket } = createRemotePeer(`stranger ${minute}`, undefined, { hostname })
    await node.peerManager.add(socket, Trace.start('Stranger', true, true))
    await pass(30)
    socket.close()
    await pass(30)
  }
  // The first time, and the nine attempts that come due within 25 minutes.
  expect(add.mock.calls.filter(([target]) => target === via)).toHaveLength(10)
}, 60_000)

/** Loses the broker, which then still proves its account but refuses connections, and returns how often the node tries each login during the announcements. */
const countAttempts = async (getHostname: (names: { port: number; via: `${string}:${number}` }) => `${string}:${number}`) => {
  const { announce, disconnect, node, port, via } = startBroker()
  await node.peerManager.loadCache([], [])
  await disconnect()
  const init = spyOn(WebSocketClient, 'init').mockRejectedValue(new Error('Refused'))
  for (let count = 0; count < 10; count++) await announce(getHostname({ port: Number(port), via }))
  const logins = init.mock.calls.map(([, , , , , broker]) => broker ? 'broker' : 'ordinary')
  init.mockRestore()
  return { broker: logins.filter(login => login === 'broker').length, ordinary: logins.filter(login => login === 'ordinary').length }
}

it('logs in once a minute at most when hosts that repeat the signed answer of the broker are announced', async () => {
  const { broker } = await countAttempts(({ port }) => `127.0.0.1:${Number(startHost(async () => await fetch(`http://127.0.0.1:${port}/auth`)).port)}`)
  expect(broker).toBe(1)
}, 20_000)

it('does not also try an ordinary connection each time that the configured address is announced', async () => {
  expect(await countAttempts(({ via }) => via)).toEqual({ broker: 10, ordinary: 0 })
}, 20_000)

it('logs in once when several hosts repeat the signed answer of the broker at the same time', async () => {
  const { logins, rtc } = countLogins(false)
  const { announce, broker, disconnect, node, port } = startBroker({ rtc })
  await node.peerManager.loadCache([], [])
  await disconnect()
  logins.count = 0
  const hosts = Array.from({ length: 5 }, () => startHost(async req => new URL(req.url).pathname === '/auth' ? await fetch(`http://127.0.0.1:${port}/auth`) : new Response(null, { status: 400 })))
  await Promise.all(hosts.map(host => announce(`127.0.0.1:${Number(host.port)}`)))
  expect(logins.count).toBe(1)
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])
}, 5000)
