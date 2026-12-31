import { describe, expect, it } from 'bun:test'

import type { Album, Artist, Track } from '../types/hydrabase-schemas'

import { getResultKey } from './resultKey'
import { movie, show } from './testing/films'

const common = { address: '0x0' as const, confidence: 1 }

/** Nodes have to agree on what counts as the same result. These keys were computed by commit 4c2e355, before films were exchanged. */
const MUSIC: { key: bigint; result: Album | Artist | Track; type: string }[] = [
  {
    key: 18_371_368_321_180_460_363n,
    result: { ...common, album: 'Fight Club (Original Motion Picture Score)', artists: ['The Dust Brothers', 'Tyler Durden'], duration_ms: 302_000, external_urls: { itunes: 'https://music.apple.com/1', spotify: 'https://open.spotify.com/track/1' }, id: '1', image_url: 'https://image.test/1', name: 'This Is Your Life', plugin_id: 'iTunes', popularity: 5, preview_url: '', soul_id: 'soul_1' },
    type: 'track',
  },
  {
    key: 16_981_577_461_670_077_504n,
    result: { ...common, external_urls: { itunes: 'https://music.apple.com/2' }, followers: 3, genres: ['Electronic'], id: '2', image_url: '', name: 'The Dust Brothers', plugin_id: 'iTunes', popularity: 5, soul_id: 'soul_2' },
    type: 'artist',
  },
  {
    key: 9_240_852_676_919_267_231n,
    result: { ...common, album_type: 'album', artists: ['The Dust Brothers'], external_urls: {}, id: '3', image_url: 'https://image.test/3', name: 'Fight Club', plugin_id: 'Spotify', release_date: '1999-07-27', soul_id: 'soul_3', total_tracks: 16 },
    type: 'album',
  },
]

describe('the key of a music result', () => {
  it.each(MUSIC)('is what it was before films were exchanged, for an example $type', ({ key, result }) => {
    expect(getResultKey(result)).toBe(key)
  })
})

describe.each([{ create: movie, type: 'film' }, { create: show, type: 'TV show' }])('the key of a $type', ({ create }) => {
  const result = { ...create('550'), ...common, soul_id: 'soul_550' }

  it.each(['vote_average', 'vote_count', 'popularity', 'fetched_at'])('ignores %s, which changes over time', field => {
    expect(getResultKey({ ...result, [field]: 99 })).toBe(getResultKey(result))
  })

  it.each(['id', 'name', 'overview', 'soul_id'])('depends on %s', field => {
    expect(getResultKey({ ...result, [field]: 'Other' })).not.toBe(getResultKey(result))
  })
})
