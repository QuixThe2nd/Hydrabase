import { afterEach, expect, it } from 'bun:test'

import { Trace } from '../../../utils/trace'
import { ALL_ATTEMPTS, ANNOUNCER, closeBrokers, connectionsOf, countLogins, serve, startBroker } from '../../testing/rtcBroker'

afterEach(closeBrokers)

/** What can lead to an ordinary connection before the node has logged in. */
const FIRST = ['announcement', 'dial from the broker']
const CASES = [
  { advertised: 'broker.localhost', via: 'broker.localhost' },
  { advertised: 'broker.localhost', via: 'via.localhost' },
  { advertised: 'broker.localhost', via: '127.0.0.1' },
].flatMap(names => FIRST.map(first => ({ ...names, first })))

// An announcement of the configured address itself already leads to a broker login.
it.each(CASES.filter(({ advertised, first, via }) => first !== 'announcement' || advertised !== via))('logs in at startup although an ordinary connection comes first ($first, via $via, advertised $advertised)', async ({ first, ...names }) => {
  const { broker, connect, counts, nextSubscription, node } = startBroker(names)
  await connect(first)
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'ordinary' }])
  await connect('announcement')
  const subscription = nextSubscription()

  await node.peerManager.loadCache([], [])
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])
  expect(connectionsOf(broker)).toEqual([{ address: node.address, login: 'client' }])
  expect(await subscription).toBe(`RTC1 ${JSON.stringify({ kind: 'watch', peers: node.peerManager.rtcOptions.peers })}`)
  expect(counts).toEqual({ connects: 2, disconnects: 1 })
  expect(node.peerManager.getAnnouncementConnections(broker.address)).toEqual([ANNOUNCER])
}, 5000)

it.each(CASES)('logs in after each of three losses although an ordinary connection comes first ($first, via $via, advertised $advertised)', async ({ first, ...names }) => {
  const { broker, connect, disconnect, nextSubscription, node, pass } = startBroker(names)
  await node.peerManager.loadCache([], [])
  const connections: unknown[] = []
  for (let loss = 0; loss < 3; loss++) {
    await disconnect()
    const subscription = nextSubscription()
    await connect(first)
    await pass(10)
    connections.push(...connectionsOf(node), ...connectionsOf(broker))
    if (broker.peerManager.connectedPeers[0]?.socket.rtcRole) await subscription
  }
  const both = [{ address: broker.address, login: 'broker' }, { address: node.address, login: 'client' }]
  expect(connections).toEqual([...both, ...both, ...both])
}, 20_000)

it.each(CASES)('logs in after the broker came back under another name and an ordinary connection came first ($first, via $via, first advertised $advertised)', async ({ first, ...names }) => {
  const { broker, connect, disconnect, node, pass } = startBroker(names)
  await node.peerManager.loadCache([], [])
  const connections: unknown[] = []
  for (const hostname of ['second.localhost', 'third.localhost']) {
    await disconnect()
    broker.peerManager.nodeConfig.hostname = hostname
    await connect(first)
    await pass(10)
    connections.push(...connectionsOf(node))
  }
  expect(connections).toEqual([{ address: broker.address, login: 'broker' }, { address: broker.address, login: 'broker' }])
}, 20_000)

it('logs in once the broker comes up after the node', async () => {
  const { broker, node, pass, port, server } = startBroker()
  await server.stop(true)
  await node.peerManager.loadCache([], [])
  await pass(20)
  serve(broker, 'broker.localhost', port)
  await pass(30)
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])
}, 20_000)

it('logs in once the broker connects to it after all attempts failed', async () => {
  const { broker, connect, node, pass, port, server } = startBroker()
  await server.stop(true)
  await node.peerManager.loadCache([], [])
  await pass(ALL_ATTEMPTS)
  serve(broker, 'broker.localhost', port)
  await pass(ALL_ATTEMPTS)
  expect(connectionsOf(node)).toEqual([])
  await connect('dial from the broker')
  await pass(10)
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])
}, 60_000)

it('leaves a broker login alone, whoever still wants an ordinary connection', async () => {
  const { logins, rtc } = countLogins(false)
  const { broker, connect, counts, disconnect, node, pass, port } = startBroker({ rtc })
  await connect('dial from the broker')
  await node.peerManager.loadCache([], [])
  await disconnect()
  // Once this one is lost, both sides want to connect again at the same time.
  await connect('dial from the broker')
  await disconnect()
  await pass(10)
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])

  const settled = { ...counts, logins: logins.count }
  await connect('announcement')
  await connect('dial from the broker')
  await pass(ALL_ATTEMPTS)
  expect({ ...counts, logins: logins.count }).toEqual(settled)
  // Another process with the same account would otherwise take turns with this one.
  const { status } = await fetch(`http://127.0.0.1:${port}/rtc/1/${node.address}/${crypto.randomUUID()}`, { headers: { connection: 'upgrade', upgrade: 'websocket' } })
  expect(status).toBe(403)
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])
}, 60_000)

it.each(FIRST)('keeps the ordinary connection to a broker that refuses RTC logins, and asks for one 10 more times at most (%s)', async first => {
  const { logins, rtc } = countLogins(true)
  const { broker, connect, counts, node, pass } = startBroker({ rtc })
  await connect(first)
  await node.peerManager.loadCache([], [])
  await pass(2 * ALL_ATTEMPTS)
  expect({ ...counts, logins: logins.count }).toEqual({ connects: 1, disconnects: 0, logins: 11 })
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'ordinary' }])
}, 60_000)

it('gets an ordinary connection to a broker that refuses RTC logins after each loss, and a broker login once it is allowed', async () => {
  const { logins, rtc } = countLogins(true)
  const { broker, disconnect, node, pass } = startBroker({ rtc })
  await node.peerManager.loadCache([], [])
  const connections: unknown[] = []
  for (const isRefused of [true, true, false]) {
    logins.isRefused = isRefused
    await pass(10)
    connections.push(...connectionsOf(node))
    if (connectionsOf(node).length > 0) await disconnect()
  }
  expect(connections).toEqual(['ordinary', 'ordinary', 'broker'].map(login => ({ address: broker.address, login })))
}, 20_000)

it('goes back to an ordinary connection to the broker while nothing answers at the configured address', async () => {
  const { broker, disconnect, node, pass, port, server } = startBroker()
  await node.peerManager.loadCache([], [])
  const { port: otherPort } = serve(broker)
  await server.stop(true)
  expect(otherPort).not.toBe(port)
  await node.peerManager.add(`127.0.0.1:${Number(otherPort)}`, Trace.start('Dial', true, true))
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'ordinary' }])
  await disconnect()
  // The broker would dial back at the same time, and either side could then close the connection that the other one keeps.
  broker.peerManager.purgePeerCache()
  await pass(10)
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'ordinary' }])
}, 20_000)
