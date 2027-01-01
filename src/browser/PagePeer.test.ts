import { afterEach, beforeEach, expect, it, vi } from 'bun:test'

import type { Request, Response } from '../types/hydrabase-schemas'

import { DEFAULT_FORMULAS } from '../backend/scoring'
import { createFilmPlugin, movie } from '../backend/testing/films'
import { createRemotePeer } from '../backend/testing/peerManager'
import { settle } from '../backend/testing/settle'
import { Trace } from '../utils/trace'
import { createLimit } from './limit'
import { createMemoryStore } from './memoryStore'
import { PagePeer } from './PagePeer'

const START = Date.parse('2026-01-01T00:00:00Z')
const TRACK = { address: '0x0' as const, album: '', artists: ['Artist'], confidence: 1, duration_ms: 1, external_urls: {}, id: '1', image_url: 'https://image.test/1', name: 'Song', plugin_id: 'music', popularity: 0, preview_url: '', soul_id: 'soul_1' }
const FILM = { ...movie('550'), address: '0x0' as const, fetched_at: START, soul_id: 'soul_550' }
/** The film as a search returns it. */
const FOUND = { ...movie('550'), address: '0x0' as const, soul_id: 'soul_550' }
/** A link that runs code when somebody clicks it. */
const SCRIPT_URL = ['javascript', 'alert(1)'].join(':')

beforeEach(() => { vi.useFakeTimers({ now: START }) })
afterEach(() => { vi.useRealTimers() })

/** A stranger that is connected to a page. `answer` is what the stranger sends back, and `found` what the page finds itself. */
const connect = ({ answer, found = [], pageLimit = 1000 }: { answer?: (request: Request) => undefined | unknown[]; found?: unknown[]; pageLimit?: number } = {}) => {
  const searches: string[] = []
  const store = createMemoryStore(DEFAULT_FORMULAS.pluginConfidence)
  const stranger = createRemotePeer('Stranger', answer, { plugins: ['TMDB'] })
  let isClosed = false
  stranger.socket.onClose(() => { isClosed = true })
  const peer = new PagePeer(stranger.socket, store, [createFilmPlugin([]).plugin], (_type, query) => {
    searches.push(query)
    return Promise.resolve(found as Response<never>)
  }, createLimit(pageLimit))
  const search = async <T extends Request['type']>(type: T) => {
    const trace = Trace.start('Test', true, true)
    const results = await peer.search(type, 'query', trace)
    trace.success()
    return results
  }
  return { get isClosed() { return isClosed }, peer, search, searches, store, stranger }
}

it('returns only the rows of an answer that are of the kind it asked for, with links that are safe to show', async () => {
  const unsafe = [{ image_url: SCRIPT_URL }, { image_url: 'data:text/html,x' }, { external_urls: { tmdb: SCRIPT_URL } }]
  const films = connect({ answer: () => [FILM, TRACK, null, 'text', { ...FILM, fetched_at: undefined }, { ...FILM, confidence: 2 }, ...unsafe.map(change => ({ ...FILM, ...change }))] })
  expect(await films.search('movies')).toEqual([FOUND])
  expect(await films.search('shows')).toEqual([])

  const music = connect({ answer: () => [FILM, { ...TRACK, extra: 'x' }, { ...TRACK, preview_url: SCRIPT_URL }, { ...TRACK, external_urls: { spotify: SCRIPT_URL } }] })
  expect(await music.search('tracks')).toEqual([TRACK])
  expect(await music.search('albums')).toEqual([])
  expect(music.store.album.lookupBySoulId('soul_1')).toEqual([])
  expect(music.isClosed).toBe(false)
})

it('takes few rows from one answer, and ignores answers that are no list or that nobody asked for', async () => {
  const { search, store, stranger } = connect({ answer: () => Array.from({ length: 1000 }, (_, index) => ({ ...TRACK, id: String(index) })) })
  stranger.send({ nonce: 0, response: [TRACK] })
  stranger.send({ nonce: 5, response: [TRACK] })
  expect(store.track.lookupByAlbum({ artists: ['Artist'], name: '', plugin_id: 'music' } as never)).toEqual([])
  expect(await search('tracks')).toHaveLength(200)

  const other = connect({ answer: () => undefined })
  const results = other.search('tracks')
  other.stranger.send({ nonce: 0, response: { length: 1 } })
  vi.advanceTimersByTime(5_000)
  expect(await results).toEqual([])
})

it('waits no more than 5 seconds for an answer, and not at all once the connection is closed', async () => {
  const silent = connect({ answer: () => undefined })
  let isDone = false
  const results = silent.search('movies').finally(() => { isDone = true })
  vi.advanceTimersByTime(4_999)
  await settle()
  expect(isDone).toBe(false)
  vi.advanceTimersByTime(1)
  expect(await results).toEqual([])

  const closing = connect({ answer: () => undefined })
  const pending = closing.search('movies')
  closing.stranger.socket.close()
  expect(await pending).toEqual([])
  expect(await closing.search('movies')).toEqual([])
})

it('answers a search with what the page found itself, and a ping', async () => {
  const { store, stranger } = connect({ found: [FOUND, { ...FOUND, address: `0x${'1'.repeat(40)}`, id: '551' }] })
  store.movie.upsertAllFromPlugin([FOUND])
  stranger.send({ nonce: 7, request: { query: 'fight', type: 'movies' } })
  stranger.send({ nonce: 8, ping: { peers: ['evil.test:4545'], time: 1 } })
  await settle()
  expect(stranger.received).toEqual([
    { nonce: 8, payload: { pong: { peers: [], time: START } } },
    { nonce: 7, payload: { response: [{ ...FOUND, fetched_at: START }] } },
  ] as never)
})

it('keeps its answers small enough for every browser to send', async () => {
  const rows = Array.from({ length: 300 }, (_, index) => ({ ...TRACK, id: String(index), name: 'é'.repeat(1) }))
  const many = connect({ found: rows })
  many.stranger.send({ nonce: 1, request: { query: '', type: 'tracks' } })
  await settle()
  expect(many.stranger.take()[0]?.response).toHaveLength(200)

  const large = connect({ found: rows.map(row => ({ ...row, name: 'é'.repeat(5_000) })) })
  large.stranger.send({ nonce: 1, request: { query: '', type: 'tracks' } })
  await settle()
  const [answer] = large.stranger.take()
  expect(answer?.response?.length).toBeGreaterThan(10)
  expect(new TextEncoder().encode(JSON.stringify(answer)).length).toBeLessThan(200_000)
})

it('searches for a stranger only so often, and never for a query that is too long', async () => {
  const { searches, stranger } = connect()
  const ask = (query: string) => stranger.send({ nonce: 1, request: { query, type: 'tracks' } })
  ask('x'.repeat(501))
  await settle()
  expect([searches, stranger.take()]).toEqual([[], [{ response: [] }]])

  for (let index = 0; index < 40; index++) ask(String(index))
  await settle()
  expect(searches).toHaveLength(30)
  expect(stranger.take()).toHaveLength(40) // An empty answer spares the other side from waiting
  vi.advanceTimersByTime(60_000)
  ask('later')
  await settle()
  expect(searches.at(-1)).toBe('later')
})

it('shares one limit between all strangers, because all of them use the key of the website', async () => {
  const { searches, stranger } = connect({ pageLimit: 2 })
  for (const query of ['a', 'b', 'c']) stranger.send({ nonce: 1, request: { query, type: 'tracks' } })
  await settle()
  expect(searches).toEqual(['a', 'b'])
})

it('ignores whatever it cannot read, and hangs up on a flood', async () => {
  const connection = connect()
  const { searches, stranger } = connection
  for (const text of ['', 'x', 'null', '[]', '{}', '{"nonce":"1","request":{"query":"","type":"tracks"}}', '{"nonce":1,"request":{"query":"","type":"books"}}', '{"nonce":1,"update_config":{}}', '{"nonce":1,"message":{}}']) stranger.sendText(text)
  await settle()
  expect([searches, stranger.take(), connection.isClosed]).toEqual([[], [], false])

  for (let index = 0; index < 240; index++) stranger.sendText('{}')
  expect(connection.isClosed).toBe(true)
})

it('goes on when a search of its own fails', async () => {
  const stranger = createRemotePeer('Stranger')
  const peer = new PagePeer(stranger.socket, createMemoryStore(DEFAULT_FORMULAS.pluginConfidence), [], () => Promise.reject(new Error('Broken')), createLimit(10))
  stranger.send({ nonce: 3, request: { query: '', type: 'tracks' } })
  await settle()
  expect(stranger.received).toEqual([{ nonce: 3, payload: { response: [] } }])
  expect(peer.exchangesFilms).toBe(false)
})

it('counts the bytes of all that it sends and receives, which are more than the characters', async () => {
  const { peer, stranger } = connect()
  const ping = JSON.stringify({ nonce: 1, ping: { note: 'é', time: 1 } })
  stranger.sendText(ping)
  await settle()
  const pong = JSON.stringify({ nonce: 1, pong: { peers: [], time: START } })
  expect(peer.status).toMatchObject({ totalDL: ping.length + 1, totalUL: pong.length, uptimeMs: 0 })
  vi.advanceTimersByTime(3_000)
  expect(peer.status.uptimeMs).toBe(3_000)
})
