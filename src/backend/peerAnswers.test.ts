import { afterEach, describe, expect, it } from 'bun:test'

import type { Socket } from '../types/hydrabase'
import type { Album, Artist, MetadataPlugin, Request, Track } from '../types/hydrabase-schemas'

import { closeTestNodes, createApiClient, createRemotePeer, createTestNode, recordLogs, type TestNode } from './testing/peerManager'

type PluginResult<T> = Omit<T, 'address' | 'soul_id'>
interface Rows {
  albums: PluginResult<Album>[]
  artists: PluginResult<Artist>[]
  tracks: PluginResult<Track>[]
}

const QUERY = 'song'
const TYPES: (keyof Rows)[] = ['tracks', 'albums', 'artists']

const common = (id: string) => ({ confidence: 1, external_urls: {}, id, image_url: 'https://image.test/1', name: `Song ${id}`, plugin_id: 'iTunes' })
const album = (id: string): PluginResult<Album> => ({ ...common(id), album_type: 'album', artists: ['Artist'], release_date: '2020-01-01', total_tracks: 9 })
const artist = (id: string): PluginResult<Artist> => ({ ...common(id), followers: 3, genres: ['Pop'], popularity: 5 })
const track = (id: string): PluginResult<Track> => ({ ...common(id), album: 'Album', artists: ['Artist'], duration_ms: 1_000, popularity: 5, preview_url: '' })

/** The row with ID "bad" is one a peer rejects. Artists may lack artwork, so theirs has an unusable link instead. */
const createRows = (ids: string[]): Rows => ({
  albums: ids.map(id => ({ ...album(id), ...id === 'bad' && { image_url: '' } })),
  artists: ids.map(id => ({ ...artist(id), ...id === 'bad' && { external_urls: { itunes: '' } } })),
  tracks: ids.map(id => ({ ...track(id), ...id === 'bad' && { image_url: '' } })),
})

const createPlugin = ({ albums, artists, tracks }: Rows): MetadataPlugin => ({
  albumTracks: () => Promise.resolve(tracks),
  artistAlbums: () => Promise.resolve(albums),
  artistTracks: () => Promise.resolve(tracks),
  id: 'iTunes',
  searchAlbums: () => Promise.resolve(albums),
  searchArtists: () => Promise.resolve(artists),
  searchTracks: () => Promise.resolve(tracks),
})

/** Both ends of one connection. Closing either end closes both. */
const createConnection = () => {
  const closeHandlers: (() => void)[] = []
  type Receivers = ((message: string) => void)[]
  const createEnd = (name: string, own: Receivers, other: Receivers): Socket => ({
    ...createRemotePeer(name).socket,
    close: () => closeHandlers.splice(0).forEach(handler => handler()),
    onClose: handler => { closeHandlers.push(handler) },
    onMessage: handler => { own.push(handler) },
    send: message => other.forEach(receive => receive(message)),
  })
  const nearReceivers: Receivers = []
  const farReceivers: Receivers = []
  return { far: createEnd('far', farReceivers, nearReceivers), near: createEnd('near', nearReceivers, farReceivers) }
}

/** Searches from one real node through another, so the answer passes the validation every peer applies. */
const searchThroughPeer = async (type: Request['type'], query: string, answering: TestNode) => {
  const asking = createTestNode()
  const { far, near } = createConnection()
  const answers: unknown[] = []
  await answering.connect({ socket: near })
  await asking.connect({
    socket: {
      ...far,
      onMessage: handler => far.onMessage(message => {
        handler(message)
        const { response } = JSON.parse(message) as { response?: unknown }
        if (!response) return
        answers.push(response)
        far.close() // Ends a request whose answer was rejected now instead of after its 15-second timeout
      }),
    },
  })
  const logs = recordLogs()
  const results = await asking.node.search(type, query)
  return { answers, ids: results.map(({ id }) => id), rejections: logs.filter(({ m }) => m === 'Failed to parse message') }
}

const searchAsApiClient = async (type: Request['type'], { connect }: TestNode) => {
  const { far, near } = createConnection()
  const { promise, resolve } = Promise.withResolvers<{ id: string }[]>()
  far.onMessage(message => {
    const { response } = JSON.parse(message) as { response?: { id: string }[] }
    if (response) resolve(response)
  })
  await connect({ socket: { ...near, identity: createApiClient().socket.identity } })
  far.send(JSON.stringify({ nonce: 1, request: { query: QUERY, type } satisfies Request }))
  return await promise
}

afterEach(closeTestNodes)

const cases = [
  { ids: ['bad', '1', '2'], rows: 'the first row is invalid' },
  { ids: ['1', 'bad', '2'], rows: 'a middle row is invalid' },
  { ids: ['1', '2', 'bad'], rows: 'the last row is invalid' },
  { ids: ['bad'], rows: 'the only row is invalid' },
  { ids: ['1', '2'], rows: 'all rows are valid' },
]

describe.each(TYPES)('answering a search for %s', type => {
  it.each(cases)('sends a peer every valid row when $rows', async ({ ids }) => {
    const answering = createTestNode({ plugins: [createPlugin(createRows(ids))] })

    const { answers, ids: received, rejections } = await searchThroughPeer(type, QUERY, answering)

    const validIds = ids.filter(id => id !== 'bad')
    expect(rejections).toEqual([])
    expect(received).toEqual(validIds)
    expect(answers).toEqual([validIds.map(id => expect.objectContaining({ id }))])
  })

  it.each(cases)('sends the API client every row when $rows', async ({ ids }) => {
    const rows = createRows(ids)
    const answering = createTestNode({ plugins: [createPlugin(rows)] })

    const response = await searchAsApiClient(type, answering)

    expect(response).toEqual(rows[type].map(row => expect.objectContaining(row)))
  })
})

describe('choosing the rows a peer is sent', () => {
  it('keeps artists without artwork, which peers accept', async () => {
    const answering = createTestNode({ plugins: [createPlugin({ ...createRows([]), artists: [{ ...artist('1'), image_url: '' }] })] })

    const { ids, rejections } = await searchThroughPeer('artists', QUERY, answering)

    expect(rejections).toEqual([])
    expect(ids).toEqual(['1'])
  })

  it('leaves out rows that are invalid for another reason than their artwork', async () => {
    const tracks = [{ ...track('link'), external_urls: { itunes: '' } }, track('1'), { ...track('confidence'), confidence: 2 }]
    const answering = createTestNode({ plugins: [createPlugin({ ...createRows([]), tracks })] })

    const { ids, rejections } = await searchThroughPeer('tracks', QUERY, answering)

    expect(rejections).toEqual([])
    expect(ids).toEqual(['1'])
  })

  it.each([
    { source: 'artists', type: 'artist.tracks' },
    { source: 'artists', type: 'artist.albums' },
    { source: 'albums', type: 'album.tracks' },
  ] as const)('leaves out invalid rows when asked for $type', async ({ source, type }) => {
    const answering = createTestNode({ plugins: [createPlugin(createRows(['1', 'bad', '2']))] })
    const [saved] = await answering.node.search(source, QUERY, false)
    if (!saved) throw new Error(`No ${source} to look up`)

    const { ids, rejections } = await searchThroughPeer(type, saved.soul_id, answering)

    expect(rejections).toEqual([])
    expect(ids).toEqual(['1', '2'])
  })
})
