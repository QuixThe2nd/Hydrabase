import { afterEach, beforeEach, describe, expect, it, setSystemTime } from 'bun:test'

import type { MetadataPlugin } from '../types/hydrabase-schemas'

import { closeTestNodes, createApiClient, createRemotePeer, createTestNode, type TestNode } from './testing/peerManager'

const PEER_ADDRESS = `0x${'1'.repeat(40)}` as const
const OTHER_ADDRESS = `0x${'2'.repeat(40)}` as const
const THIRD_ADDRESS = `0x${'3'.repeat(40)}` as const
const INSTALLED = 'iTunes'

/** Pasted into a query, each address with a quote either breaks it or makes it touch the rows of another peer. */
const ADDRESSES: { address: `0x${string}`; title: string }[] = [
  { address: PEER_ADDRESS, title: 'a normal address' },
  { address: "0x'", title: 'a lone quote' },
  { address: "0x' OR '1'='1", title: 'a condition that is always true' },
  { address: `${OTHER_ADDRESS}' --`, title: 'the address of another peer and a comment' },
  { address: `${OTHER_ADDRESS}', 0, 0) --`, title: 'the traffic of another peer' },
  { address: `${OTHER_ADDRESS}', '${THIRD_ADDRESS}', 0) --`, title: 'an announcement of another peer' },
]

const installedPlugin: MetadataPlugin = {
  albumTracks: () => Promise.resolve([]),
  artistAlbums: () => Promise.resolve([]),
  artistTracks: () => Promise.resolve([]),
  id: INSTALLED,
  searchAlbums: () => Promise.resolve([]),
  searchArtists: () => Promise.resolve([]),
  searchTracks: () => Promise.resolve([]),
}

let testNode: TestNode

beforeEach(() => { testNode = createTestNode({ plugins: [installedPlugin] }) })
afterEach(async () => {
  setSystemTime()
  await closeTestNodes()
})

// Most of these methods hide a failed query behind an empty answer. The rows are therefore written and read here without them, and no test expects only an empty answer.
const addTraffic = (address: string, uploaded: number, downloaded: number) => testNode.sqlite.run('INSERT INTO peer_stats (address, lifetime_ul, lifetime_dl) VALUES (?, ?, ?)', [address, uploaded, downloaded])
const addAnnouncement = (announced: string, announcer: string, timestamp: number) => testNode.sqlite.run('INSERT INTO announced_peers (announced_address, announcer_address, timestamp) VALUES (?, ?, ?)', [announced, announcer, timestamp])

const createResult = (plugin_id: string, id = '1', confidence = 1) => ({ address: OTHER_ADDRESS, confidence, external_urls: {}, id, image_url: '', name: `Result ${id}`, plugin_id, popularity: 5, soul_id: `soul_${id}` })
const createTrack = (plugin_id: string, id?: string, confidence?: number) => ({ ...createResult(plugin_id, id, confidence), album: 'Album', artists: ['Artist'], duration_ms: 1000, preview_url: '' })
const createArtist = (plugin_id: string) => ({ ...createResult(plugin_id), followers: 3, genres: ['Pop'] })
const createAlbum = (plugin_id: string) => ({ ...createResult(plugin_id), album_type: 'album', artists: ['Artist'], release_date: '2020-01-01', total_tracks: 9 })

describe.each(ADDRESSES)('traffic of a peer whose address is $title', ({ address }) => {
  it('is read from its own row only', () => {
    addTraffic(OTHER_ADDRESS, 1, 2)
    expect(testNode.repos.peer.getLifetimeStats(address)).toEqual({ lifetimeDL: 0, lifetimeUL: 0 })

    addTraffic(address, 30, 40)
    expect(testNode.repos.peer.getLifetimeStats(address)).toEqual({ lifetimeDL: 40, lifetimeUL: 30 })
  })

  it('is added to its own row only', () => {
    addTraffic(OTHER_ADDRESS, 1, 2)

    testNode.repos.peer.accumulateSessionStats(address, 30, 40)
    testNode.repos.peer.accumulateSessionStats(address, 5, 6)

    expect(testNode.sqlite.query('SELECT address, lifetime_ul, lifetime_dl FROM peer_stats ORDER BY lifetime_ul').all()).toEqual([
      { address: OTHER_ADDRESS, lifetime_dl: 2, lifetime_ul: 1 },
      { address, lifetime_dl: 46, lifetime_ul: 35 },
    ])
  })
})

describe.each(ADDRESSES)('announcements of a peer whose address is $title', ({ address }) => {
  it('are counted without those of other peers', () => {
    addAnnouncement(OTHER_ADDRESS, THIRD_ADDRESS, 1)
    expect(testNode.repos.peer.getConnectionCount(address)).toBe(0)

    addAnnouncement(address, OTHER_ADDRESS, 2)
    addAnnouncement(address, THIRD_ADDRESS, 3)
    expect(testNode.repos.peer.getConnectionCount(address)).toBe(2)
  })

  it('are listed without those of other peers', () => {
    addAnnouncement(OTHER_ADDRESS, THIRD_ADDRESS, 1)
    expect(testNode.repos.peer.getConnections(address)).toEqual([])

    addAnnouncement(address, OTHER_ADDRESS, 2)
    expect(testNode.repos.peer.getConnections(address)).toEqual([OTHER_ADDRESS])
  })

  it('are recorded without changing those of other peers', () => {
    addAnnouncement(OTHER_ADDRESS, THIRD_ADDRESS, 1)

    setSystemTime(1_000)
    testNode.repos.peer.recordAnnouncement(address, OTHER_ADDRESS)
    setSystemTime(2_000)
    testNode.repos.peer.recordAnnouncement(OTHER_ADDRESS, address)
    setSystemTime(3_000)
    testNode.repos.peer.recordAnnouncement(address, OTHER_ADDRESS)

    expect(testNode.sqlite.query('SELECT * FROM announced_peers ORDER BY timestamp').all()).toEqual([
      { announced_address: OTHER_ADDRESS, announcer_address: THIRD_ADDRESS, timestamp: 1 },
      { announced_address: OTHER_ADDRESS, announcer_address: address, timestamp: 2_000 },
      { announced_address: address, announcer_address: OTHER_ADDRESS, timestamp: 3_000 },
    ])
  })
})

describe.each(ADDRESSES)('answers of a peer whose address is $title', ({ address }) => {
  it('give the plugins that it is certain of, without those of other peers', () => {
    const { album, artist, peer, track } = testNode.repos
    track.upsertAllFromPeer([createTrack('OtherPlugin')], OTHER_ADDRESS)
    artist.upsertAllFromPeer([createArtist('OtherPlugin')], OTHER_ADDRESS)
    album.upsertAllFromPeer([createAlbum('OtherPlugin')], OTHER_ADDRESS)
    track.upsertAllFromPeer([createTrack('TrackPlugin'), createTrack('UncertainPlugin', '1', 0.5)], address)
    artist.upsertAllFromPeer([createArtist('ArtistPlugin')], address)
    album.upsertAllFromPeer([createAlbum('AlbumPlugin')], address)

    expect(peer.getPlugins(address).sort()).toEqual(['AlbumPlugin', 'ArtistPlugin', 'TrackPlugin'])
  })

  it('are counted for a stats request of the API client, and not for one of a peer', async () => {
    const { connect, repos } = testNode
    const tracks = ['1', '2', '3'].map(id => createTrack(INSTALLED, id))
    repos.track.upsertAllFromPlugin(tracks)
    repos.track.upsertAllFromPeer(tracks, OTHER_ADDRESS)
    repos.track.upsertAllFromPeer(tracks.slice(1), address)
    const [api, peer] = [createApiClient(), createRemotePeer('peer')]
    for (const client of [api, peer]) await connect(client)
    for (const client of [api, peer]) client.take()

    for (const client of [peer, api]) client.send({ peer_stats: { address } })

    expect(peer.take()).toEqual([])
    expect(api.take()).toMatchObject([{ peer_stats: { address, totalMatches: 2, totalMismatches: 0, votes: { albums: 0, artists: 0, tracks: 2 } } }])
  })
})
