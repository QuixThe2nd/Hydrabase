import { afterEach, expect, it } from 'bun:test'

import type { TestNode } from '../../testing/peerManager'

import { Trace } from '../../../utils/trace'
import { ALL_ATTEMPTS, closeBrokers, connectionsOf, countLogins, type Fate, startBroker } from '../../testing/rtcBroker'
import { clientLogin } from './login'

afterEach(closeBrokers)

/** How each message of a login starts, in order. */
const STEPS = ['challenge', 'profile', 'accepted', 'confirmed', 'ready']
/** Only the broker can miss that a login has ended, which matters once it has registered that login. */
const FAULTS = [...STEPS.flatMap(step => [{ fate: 'late', step }, { fate: 'lost', step }] as const), { fate: 'stalled', step: 'ready' } as const]
const isStep = (message: string, step: string) => message.startsWith(`{"${step}":`)

/** A node with or without an ordinary connection to the broker, which has tried to log in once. */
const startStalled = async (getFate: (message: string) => Fate, hasConnection = true) => {
  const { logins, rtc } = countLogins(false)
  const started = startBroker({ getFate, rtc })
  if (hasConnection) await started.connect('announcement')
  const firstAttempt = started.node.peerManager.loadCache([], [])
  await started.pass(10)
  await firstAttempt
  const { broker, node } = started
  return { ...started, logins, ordinary: [[{ address: broker.address, login: 'ordinary' }], [{ address: node.address, login: 'ordinary' }]] }
}

const send = (from: TestNode, to: TestNode, text: string) => from.peerManager.createAndSendMessage(to.address, text, Trace.start('Message', true, true))
const received = ({ peerManager }: TestNode, text: string) => peerManager.messageHistory.filter(({ payload }) => payload === text).length

it.each(FAULTS)('keeps the ordinary connection on both sides and tries 10 more times at most if "$step" is $fate in every login', async ({ fate, step }) => {
  const { broker, counts, logins, node, ordinary, pass } = await startStalled(message => isStep(message, step) ? fate : undefined)
  await pass(ALL_ATTEMPTS)
  expect({ ...counts, logins: logins.count }).toEqual({ connects: 1, disconnects: 0, logins: 11 })
  expect([connectionsOf(node), connectionsOf(broker)]).toEqual(ordinary)
  send(node, broker, 'to the broker')
  send(broker, node, 'to the node')
  await pass(1)
  expect([received(broker, 'to the broker'), received(node, 'to the node')]).toEqual([1, 1])
}, 60_000)

it.each(['late', 'lost', 'stalled'] as const)('opens one ordinary connection and keeps it if there was none and "ready" is %s in every login', async fate => {
  const { broker, counts, logins, node, ordinary, pass } = await startStalled(message => isStep(message, 'ready') ? fate : undefined, false)
  await pass(20)
  const early = connectionsOf(node)
  await pass(ALL_ATTEMPTS)
  expect({ ...counts, logins: logins.count }).toEqual({ connects: 1, disconnects: 0, logins: 11 })
  expect([early, connectionsOf(broker)]).toEqual(ordinary)
  expect([connectionsOf(node), connectionsOf(broker)]).toEqual(ordinary)
}, 60_000)

it('delivers what the broker sent over a login that the node had given up on', async () => {
  const { broker, connect, node, pass } = startBroker({ getFate: message => isStep(message, 'ready') ? 'lost' : undefined })
  await connect('announcement')
  const sentOver: unknown[] = []
  broker.peerManager.onPeerConnected(({ socket }) => {
    sentOver.push(socket.rtcRole)
    if (socket.rtcRole) send(broker, node, 'meanwhile')
  })
  const firstAttempt = node.peerManager.loadCache([], [])
  await pass(4)
  send(node, broker, 'over the ordinary connection')
  await pass(6)
  await firstAttempt
  expect(sentOver).toEqual(['client', undefined])
  expect([received(broker, 'over the ordinary connection'), received(node, 'meanwhile')]).toEqual([1, 1])
}, 20_000)

it('does not start over with the retries when the ordinary connection closes during every login attempt', async () => {
  const during = { login: (): unknown => undefined }
  const { broker, counts, disconnect, logins, node, ordinary, pass } = await startStalled(message => {
    if (!isStep(message, 'profile')) return undefined
    during.login()
    return 'lost'
  })
  // Otherwise the broker dials back at the same time, and either side could then close the connection that the other one keeps.
  broker.peerManager.onPeerDisconnected(() => queueMicrotask(() => broker.peerManager.purgePeerCache()))
  during.login = disconnect
  await pass(2 * ALL_ATTEMPTS)
  expect({ ...counts, logins: logins.count }).toEqual({ connects: 11, disconnects: 10, logins: 11 })
  expect([connectionsOf(node), connectionsOf(broker)]).toEqual(ordinary)
}, 60_000)

it('tries 10 more times each time that it loses a broker connection that has worked', async () => {
  let isWorking = false
  const { broker, disconnect, logins, node, ordinary, pass } = await startStalled(message => !isWorking && isStep(message, 'ready') ? 'lost' : undefined)
  const attempts: number[] = []
  const countAttempts = async () => {
    await pass(ALL_ATTEMPTS)
    attempts.push(logins.count)
    logins.count = 0
  }
  await countAttempts()
  await disconnect()
  await countAttempts()
  expect([connectionsOf(node), connectionsOf(broker)]).toEqual(ordinary)

  isWorking = true
  await disconnect()
  await pass(10)
  expect(connectionsOf(node)).toEqual([{ address: broker.address, login: 'broker' }])
  isWorking = false
  logins.count = 0
  await disconnect()
  await countAttempts()
  expect(attempts).toEqual([11, 10, 10])
  expect([connectionsOf(node), connectionsOf(broker)]).toEqual(ordinary)
}, 60_000)

/** Logs in to the broker as the node without its peer manager, up to the answer to the signed proof. */
const logInAsNode = async ({ broker, node, port }: { broker: TestNode; node: TestNode; port: number | undefined }) => {
  const { nonce, respond } = clientLogin(node.account, broker.address, { address: node.address, plugins: [], userAgent: 'Hydrabase/test', username: 'User' })
  const socket = new WebSocket(`ws://127.0.0.1:${port}/rtc/1/${node.address}/${nonce}`)
  const answered = Promise.withResolvers<undefined>()
  let isClosed = false
  socket.addEventListener('close', () => {
    isClosed = true
    answered.resolve(undefined)
  })
  socket.addEventListener('message', ({ data }) => {
    if (isStep(String(data), 'challenge')) socket.send(String(respond(String(data))))
    else answered.resolve(undefined)
  })
  await answered.promise
  return { isClosed: () => isClosed, send: (text: string) => socket.send(text) }
}

it.each(['', '{"ready":true}', '{"confirmed":false}', '{"nonce":0,"ping":{"peers":[],"time":0}}'])('does not replace an ordinary connection for a client that never confirms its login, and closes that within 5 seconds (it sends "%s")', async message => {
  const { broker, connect, node, pass, port } = startBroker()
  await connect('announcement')
  const login = await logInAsNode({ broker, node, port })
  if (message) login.send(message)
  const connections: unknown[] = []
  broker.peerManager.onPeerConnected(({ socket }) => { connections.push(socket.rtcRole) })
  await pass(4)
  connections.push(...connectionsOf(broker))
  await pass(1)
  connections.push(...connectionsOf(broker))
  const ordinary = { address: node.address, login: 'ordinary' }
  expect({ connections, isClosed: login.isClosed() }).toEqual({ connections: [ordinary, ordinary], isClosed: true })
}, 20_000)

it('delivers what both sides send as soon as a login replaces the ordinary connection', async () => {
  const { broker, connect, node, pass } = startBroker({ getFate: () => undefined })
  await connect('dial from the broker')
  for (const [from, to] of [[node, broker], [broker, node]] as const) {
    from.peerManager.onPeerDisconnected(() => send(from, to, 'during'))
    from.peerManager.onPeerConnected(() => send(from, to, 'after'))
  }
  await node.peerManager.loadCache([], [])
  await pass(1)
  const loggedIn = [[{ address: broker.address, login: 'broker' }], [{ address: node.address, login: 'client' }]]
  expect([connectionsOf(node), connectionsOf(broker)]).toEqual(loggedIn)
  expect([node, broker].map(to => ['during', 'after'].map(text => received(to, text)))).toEqual([[2, 2], [2, 2]])
  await pass(30)
  expect([connectionsOf(node), connectionsOf(broker)]).toEqual(loggedIn)
}, 20_000)
