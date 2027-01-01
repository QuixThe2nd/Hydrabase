import { afterEach, expect, it } from 'bun:test'

import { Trace } from '../../../utils/trace'
import { Account, generatePrivateKey } from '../../crypto/Account'
import { closeTestNodes, createTestNode } from '../../testing/peerManager'
import { startServer } from '../http'
import { BrokerLogin, clientLogin } from './login'

afterEach(closeTestNodes)

it('a broker accepts a fresh signed response once and never saves an inbound hostname', async () => {
  const { account, peerManager, repos } = createTestNode({ rtc: { broker: true } })
  const user = new Account(generatePrivateKey())
  const server = startServer(account, peerManager, { ...peerManager.nodeConfig, port: 0 }, '')
  const disconnected = Promise.withResolvers<undefined>()
  peerManager.onPeerDisconnected(() => disconnected.resolve(undefined))
  const url = `ws://127.0.0.1:${server.port}/rtc/1/${user.address}/${crypto.randomUUID()}`
  let proof = ''
  const connect = async () => {
    const socket = new WebSocket(url)
    const result = Promise.withResolvers<boolean>()
    socket.onclose = () => result.resolve(false)
    socket.onmessage = ({ data }) => {
      if (data === '{"accepted":true}') {
        socket.send('{"confirmed":true}')
        return
      }
      const { challenge } = JSON.parse(String(data)) as { challenge?: string }
      if (!challenge) {
        result.resolve(data === '{"ready":true}')
        return
      }
      const profile = { address: user.address, plugins: [], userAgent: 'Hydrabase/test', username: 'User' }
      const text = JSON.stringify(['Hydrabase RTC login', account.address, url.split('/').pop(), challenge, profile])
      proof ||= JSON.stringify({ profile, signature: user.sign(text, Trace.start('Test', true, true)).toString() })
      socket.send(proof)
    }
    const accepted = await result.promise
    socket.close()
    return accepted
  }
  try {
    expect(await connect()).toBe(true)
    await disconnected.promise
    expect(repos.wsServer.getAll()).toEqual([])
    expect(await connect()).toBe(false)
    expect(peerManager.has(user.address)).toBe(false)
  } finally {
    await server.stop(true)
  }
}, 5000)

it('a client that only knows the URL of a broker learns its account from the challenge, but only from the one that signed it', () => {
  const user = new Account(generatePrivateKey())
  const broker = new Account(generatePrivateKey())
  const other = new Account(generatePrivateKey())
  const profile = { address: user.address, plugins: [], userAgent: 'Hydrabase/test', username: 'User' }
  const learn = (change: (challenge: { challenge: string; signature: string }) => unknown) => {
    const login = clientLogin(user, undefined, profile)
    const server = new BrokerLogin(broker, user.address, login.nonce)
    const answer = login.respond(JSON.stringify(change(JSON.parse(server.request()))))
    const accepted = typeof answer === 'string' && server.respond(answer)
    const confirmed = typeof accepted === 'string' && login.respond(accepted)
    const identity = typeof confirmed === 'string' ? server.respond(confirmed) : undefined
    return { address: login.broker, isAccepted: typeof identity === 'object' && identity.address === user.address }
  }

  expect(learn(challenge => challenge)).toEqual({ address: broker.address, isAccepted: true })
  expect(learn(challenge => ({ ...challenge, challenge: crypto.randomUUID() }))).toEqual({ address: undefined, isAccepted: false })
  expect(learn(({ challenge, signature }) => ({ challenge, signature: signature.replaceAll(broker.address, other.address) }))).toEqual({ address: undefined, isAccepted: false })
})
