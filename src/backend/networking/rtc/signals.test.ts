import { expect, it } from 'bun:test'

import { Account, generatePrivateKey } from '../../crypto/Account'
import { sign, verify } from './login'
import { channelText, handshake, openIce, sealIce } from './signals'

const alice = new Account(generatePrivateKey())
const bob = new Account(generatePrivateKey())
const broker = new Account(generatePrivateKey())
const route = { broker: broker.address, from: alice.address, id: crypto.randomUUID(), to: bob.address }

it('only the intended recipients can open candidate material for this session', () => {
  const a = handshake(alice, route)
  const b = handshake(bob, { ...route, from: bob.address, to: alice.address }, a.hello.key)
  const key = a.finish(b.hello)
  const body = sealIce(key, route, { password: 'secret' })
  expect(body).not.toContain('secret')
  expect(openIce(b.finish(a.hello), route, body)).toEqual({ password: 'secret' })
  expect(() => openIce(key, { ...route, id: crypto.randomUUID() }, body)).toThrow()
  expect(() => a.finish({ ...b.hello, from: broker.address })).toThrow()
  expect(() => a.finish({ ...b.hello, broker: alice.address })).toThrow()
  expect(() => a.finish({ ...b.hello, id: crypto.randomUUID() })).toThrow()
  expect(() => a.finish({ ...b.hello, key: a.hello.key })).toThrow()
})

it('rejects a proof on a different DTLS channel, role, account, profile, broker or session', () => {
  const profile = { address: alice.address, plugins: [], userAgent: 'Hydrabase/test', username: 'Alice' }
  const proof = sign(alice, channelText(route, 'aa', 'bb', profile))
  for (const patch of [{ broker: alice.address }, { id: crypto.randomUUID() }, { to: broker.address }, { from: bob.address, to: alice.address }]) {
    expect(verify(alice.address, channelText({ ...route, ...patch }, 'aa', 'bb', profile), proof)).toBe(false)
  }
  for (const [local, remote] of [['aa', 'cc'], ['cc', 'bb'], ['bb', 'aa']] as const) expect(verify(alice.address, channelText(route, local, remote, profile), proof)).toBe(false)
  expect(verify(alice.address, channelText(route, 'aa', 'bb', { ...profile, username: 'Bob' }), proof)).toBe(false)
  expect(verify(bob.address, channelText(route, 'aa', 'bb', profile), proof)).toBe(false)
})
