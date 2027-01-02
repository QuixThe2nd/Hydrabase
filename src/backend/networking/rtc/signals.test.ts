import { expect, it } from 'bun:test'
import { createCipheriv, createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'

import { Account, generatePrivateKey } from '../../crypto/Account'
import { sign, verify } from './login'
import { channelText, handshake, openIce, sealIce } from './signals'

const alice = new Account(generatePrivateKey())
const bob = new Account(generatePrivateKey())
const broker = new Account(generatePrivateKey())
const route = { broker: broker.address, from: alice.address, id: crypto.randomUUID(), to: bob.address }

it('only the intended recipients can open candidate material for this session', async () => {
  const a = await handshake(alice, route)
  const b = await handshake(bob, { ...route, from: bob.address, to: alice.address }, a.hello.key)
  const key = await a.finish(b.hello)
  const body = await sealIce(key, route, { password: 'secret' })
  expect(body).not.toContain('secret')
  expect(await openIce(await b.finish(a.hello), route, body)).toEqual({ password: 'secret' })
  await expect(openIce(key, { ...route, id: crypto.randomUUID() }, body)).rejects.toThrow()
  await expect(a.finish({ ...b.hello, from: broker.address })).rejects.toThrow('Invalid RTC exchange')
  await expect(a.finish({ ...b.hello, broker: alice.address })).rejects.toThrow('Invalid RTC exchange')
  await expect(a.finish({ ...b.hello, id: crypto.randomUUID() })).rejects.toThrow('Invalid RTC exchange')
  await expect(a.finish({ ...b.hello, key: a.hello.key })).rejects.toThrow('Invalid RTC exchange')
})

it('exchanges candidate material with a node that uses node:crypto', async () => {
  const a = await handshake(alice, route)
  const ephemeral = createECDH('prime256v1')
  const fields = { ...route, at: Date.now(), from: bob.address, key: ephemeral.generateKeys('hex'), kind: 'hello' as const, reply: a.hello.key, to: alice.address }
  const text = JSON.stringify(['Hydrabase RTC key', route.broker, route.id, bob.address, alice.address, fields.at, fields.key, fields.reply])
  const key = await a.finish({ ...fields, signature: sign(bob, text) })
  const nodeKey = Buffer.from(hkdfSync('sha256', ephemeral.computeSecret(a.hello.key, 'hex'), route.id, 'Hydrabase RTC signalling', 32))
  const aad = Buffer.from(JSON.stringify([route.broker, route.id, route.from, route.to]))

  const sealed = Buffer.from(await sealIce(key, route, { from: 'alice' }), 'base64')
  const decipher = createDecipheriv('aes-256-gcm', nodeKey, sealed.subarray(0, 12)).setAAD(aad).setAuthTag(sealed.subarray(12, 28))
  expect(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString()).toBe('{"from":"alice"}')

  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', nodeKey, nonce).setAAD(aad)
  const body = Buffer.concat([cipher.update('{"from":"bob"}'), cipher.final()])
  expect(await openIce(key, route, Buffer.concat([nonce, cipher.getAuthTag(), body]).toString('base64'))).toEqual({ from: 'bob' })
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
