import { afterEach, expect, it } from 'bun:test'

import { Trace } from '../../../utils/trace'
import { createTestNode } from '../../testing/peerManager'
import { closeBrokers, connectionsOf, countLogins, serve, startBroker, startHost } from '../../testing/rtcBroker'

afterEach(closeBrokers)

it('logs in to the broker although another account is connected under the address that the broker advertises', async () => {
  const { broker, disconnect, node, ownHostname, pass, port, server } = startBroker({ advertised: '127.0.0.1' })
  await server.stop(true)
  // Nobody answers at the claimed address and the claim comes from the same IP, so the node believes it.
  const impostor = createTestNode()
  Object.assign(impostor.peerManager.nodeConfig, { hostname: '127.0.0.1', port })
  await impostor.peerManager.add(ownHostname, Trace.start('Impostor', true, true))
  expect(node.peerManager.connectedPeers.map(peer => peer.hostname)).toEqual([`127.0.0.1:${port}`])

  serve(broker, '127.0.0.1', port)
  await node.peerManager.loadCache([], [])
  const both = [{ address: impostor.address, login: 'ordinary' }, { address: broker.address, login: 'broker' }]
  expect(connectionsOf(node)).toEqual(both)
  await disconnect()
  await pass(10)
  expect(connectionsOf(node)).toEqual(both)
}, 20_000)

it('logs in at the configured address, not at an announced host that repeats the signed answer of the broker', async () => {
  const { announce, broker, disconnect, node, port } = startBroker()
  await node.peerManager.loadCache([], [])
  let logins = 0
  const impostor = startHost(async (req, server) => {
    if (new URL(req.url).pathname === '/auth') return await fetch(`http://127.0.0.1:${port}/auth`)
    logins++
    return server.upgrade(req) ? undefined : new Response(null, { status: 400 })
  })
  await disconnect()
  await announce(`127.0.0.1:${Number(impostor.port)}`)
  expect({ connections: connectionsOf(node), logins }).toEqual({ connections: [{ address: broker.address, login: 'broker' }], logins: 0 })
}, 5000)

it('gives another account that claims the address of the broker only ordinary logins, also when both are lost', async () => {
  const { announce, broker, disconnect, node, pass, port } = startBroker()
  const { logins, rtc } = countLogins(false)
  const impostor = createTestNode({ rtc })
  const { port: impostorPort } = serve(impostor)
  Object.assign(impostor.peerManager.nodeConfig, { hostname: 'broker.localhost', port })
  await node.peerManager.loadCache([], [])
  await announce(`127.0.0.1:${Number(impostorPort)}`)
  const both = [{ address: broker.address, login: 'broker' }, { address: impostor.address, login: 'ordinary' }]
  expect(connectionsOf(node)).toEqual(both)
  await disconnect(impostor)
  await disconnect()
  await pass(10)
  expect(connectionsOf(node).toSorted((a, b) => a.login.localeCompare(b.login))).toEqual(both)
  expect(logins.count).toBe(0)
}, 20_000)

it('logs in to another account once that one answers at the configured address', async () => {
  const { broker, node, pass, port, server } = startBroker({ via: 'broker.localhost' })
  await node.peerManager.loadCache([], [])
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])
  await server.stop(true)
  const successor = createTestNode({ rtc: { broker: true } })
  serve(successor, 'broker.localhost', port)
  await pass(20)
  expect(connectionsOf(node)).toEqual([{ address: successor.address, login: 'broker' }])
}, 20_000)
