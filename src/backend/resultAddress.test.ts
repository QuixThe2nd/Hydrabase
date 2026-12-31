import { afterEach, describe, expect, it } from 'bun:test'

import { type MetadataPlugin, SearchResultSchemas } from '../types/hydrabase-schemas'
import { ask, createFilmPlugin, movie, show } from './testing/films'
import { closeTestNodes, createApiClient, createRemotePeer, createTestNode } from './testing/peerManager'

const music = { confidence: 1, external_urls: {}, id: '1', image_url: 'https://image.test/1', name: 'Fight 1', plugin_id: 'iTunes' }
const album = { ...music, album_type: 'album', artists: ['Tyler, The Creator'], release_date: '2020-01-01', total_tracks: 9 }
const artist = { ...music, followers: 3, genres: ['Pop'], popularity: 5 }
const track = { ...music, album: 'Album', artists: ['Artist'], duration_ms: 1_000, popularity: 5, preview_url: '' }
const musicPlugin: MetadataPlugin = {
  id: 'iTunes',
  searchAlbums: () => Promise.resolve([album]),
  searchArtists: () => Promise.resolve([artist]),
  searchTracks: () => Promise.resolve([track]),
}

/** What each search finds, the text its soul ID is made of, and details in which copies of one result can differ. */
const searches = [
  { details: [{ artists: ['Tyler, The Creator'] }, { artists: ['Tyler', ' The Creator'] }], found: album, soul: 'iTunes:', type: 'albums' },
  { details: [{ followers: 1 }, { followers: 2 }], found: artist, soul: 'iTunes:', type: 'artists' },
  { details: [{ vote_count: 1 }, { vote_count: 2 }], found: movie('1'), soul: 'TMDB:movies:', type: 'movies' },
  { details: [{ vote_count: 1 }, { vote_count: 2 }], found: show('1'), soul: 'TMDB:shows:', type: 'shows' },
  { details: [{ popularity: 1 }, { popularity: 2 }], found: track, soul: 'iTunes:', type: 'tracks' },
] as const

const connectPeers = async (answers: unknown[][], ownIds: string[] = []) => {
  const testNode = createTestNode({ plugins: [createFilmPlugin(ownIds).plugin, ownIds.length > 0 ? musicPlugin : { id: 'iTunes' }] })
  const peers = answers.map((answer, i) => createRemotePeer(`peer${i}`, () => answer, { plugins: ['iTunes', 'TMDB'] }))
  for (const peer of peers) await testNode.connect(peer)
  return { ...testNode, addresses: peers.map(({ socket }) => socket.identity.address) }
}

afterEach(closeTestNodes)

describe.each([...searches])('the address of $type from peers', ({ details, found, soul, type }) => {
  const copy = (changes: Record<string, unknown> = {}, id = '1') => ({ ...found, address: '0x0', fetched_at: Date.now(), id, soul_id: `soul_${Bun.hash(`${soul}${id}`)}`, ...changes })

  it.each(['0x0', `0x${'b'.repeat(40)}`])('is that of the connection when the answer claims %s', async claimed => {
    const { addresses, node } = await connectPeers([[copy({ address: claimed })]])

    expect((await node.search(type, 'fight')).map(({ address }) => address)).toEqual(addresses)
  })

  it.each([
    { confidences: [0.8, 0.2], kept: 0, title: 'the first is surer' },
    { confidences: [0.2, 0.8], kept: 1, title: 'the last is surer' },
    { confidences: [0.5, 0.5], kept: 0, title: 'both are as sure' },
  ])('is that of the peer whose copy is kept when $title', async ({ confidences, kept }) => {
    const { addresses, node } = await connectPeers(confidences.map((confidence, i) => [copy({ ...details[i], confidence })]))

    expect(await node.search(type, 'fight')).toMatchObject([{ ...details[kept], address: addresses[kept], confidence: 0.5 }])
  })

  it('stays 0x0 for what the node also found itself', async () => {
    const { addresses, node } = await connectPeers([[copy(details[1]), copy({}, '2')]], ['1'])

    expect(await node.search(type, 'fight')).toMatchObject([{ address: '0x0', id: '1' }, { address: addresses[0], id: '2' }])
  })

  it('reaches API clients', async () => {
    const { addresses, connect } = await connectPeers([[copy()]])
    const client = createApiClient()
    await connect(client)

    const [answer] = await ask(client, { query: 'fight', type })

    expect(answer?.response?.map(result => SearchResultSchemas[type].safeParse(result))).toMatchObject([{ data: { address: addresses[0] }, success: true }])
  })
})

describe.each([...searches])('fresh results for $type', ({ found, soul, type }) => {
  const sent = { ...found, address: '0x0', soul_id: `soul_${Bun.hash(`${soul}1`)}` }

  it.each([
    { confidences: [0.5], senders: 'one peer' },
    { confidences: [0.25, 0.75], senders: 'two peers that send equal results' },
  ])('reach API clients with only the fields of the schema from $senders', async ({ confidences }) => {
    const { addresses, connect } = await connectPeers(confidences.map(confidence => [{ ...sent, confidence, fetched_at: Date.now() }]))
    const client = createApiClient()
    await connect(client)

    const [answer] = await ask(client, { query: 'fight', type })

    expect(answer?.response).toStrictEqual([{ ...sent, address: addresses.at(-1), confidence: 0.5 }])
  })
})
