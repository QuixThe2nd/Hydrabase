import { expect, it } from 'bun:test'

import { wyhash } from './hash64'

const ALPHABETS = ['abcXYZ019:{"}', 'äßéñ¿', '日本語映画', '🎬🍿', '\uD800\u0000\u001E']

/** Wyhash reads inputs of up to 3, 16, 48 and more bytes in different ways. */
it('computes what Bun.hash does for every input length, script and malformed text', () => {
  const differing = ALPHABETS.flatMap(alphabet => Array.from({ length: 260 }, (_, length) => {
    const characters = [...alphabet]
    return Array.from({ length }, (_, index) => characters[(index * 7 + length) % characters.length]).join('')
  })).filter(text => wyhash(text) !== Bun.hash(text))
  expect(differing).toEqual([])
})

it('gives a film the soul ID that Bun nodes give it', () => {
  expect(`soul_${wyhash('TMDB:movies:550')}`).toBe(`soul_${Bun.hash('TMDB:movies:550')}`)
})
