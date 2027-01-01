import { expect, it } from 'bun:test'

import { sealRoom } from './sealedRoom'

it('gives pages that name the same room the same hashes, and lets them read each other', async () => {
  const [a, b] = await Promise.all([sealRoom('films'), sealRoom('films')])
  expect(a.hash('tracker', 'room')).toBe(b.hash('tracker', 'room'))
  expect(a.hash('tracker', 'room')).toMatch(/^[0-9a-f]{64}$/u)
  expect(a.hash('ab', 'c')).not.toBe(a.hash('a', 'bc'))
  expect(await b.open('server', await a.seal('server', { text: 'Grüße' }))).toEqual({ text: 'Grüße' })
})

it('tells a server nothing, not even that the same message came again', async () => {
  const room = await sealRoom('films')
  const [first, second] = await Promise.all([room.seal('server', 'films'), room.seal('server', 'films')])
  expect(first).not.toBe(second)
  for (const text of [room.hash('films'), atob(first)]) expect(text).not.toContain('films')
})

it('opens nothing from another room, from another server, or that somebody changed', async () => {
  const [room, other] = await Promise.all([sealRoom('films'), sealRoom('film')])
  expect(other.hash('room')).not.toBe(room.hash('room'))
  const sealed = await room.seal('server', { at: 1 })
  await expect(other.open('server', sealed)).rejects.toThrow()
  await expect(room.open('another server', sealed)).rejects.toThrow()
  for (const index of [0, 20, sealed.length - 5]) {
    const changed = sealed.slice(0, index) + (sealed[index] === 'A' ? 'B' : 'A') + sealed.slice(index + 1)
    await expect(room.open('server', changed)).rejects.toThrow()
  }
  for (const junk of ['', 'AAAA', 'not base64!', 'A'.repeat(64)]) await expect(room.open('server', junk)).rejects.toThrow()
})
