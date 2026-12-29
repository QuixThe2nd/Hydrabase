import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, it } from 'bun:test'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'

import type { Config, Socket } from '../types/hydrabase'
import type { Album, Artist, MetadataPlugin, Request, Track } from '../types/hydrabase-schemas'
import type { Repositories } from './db'
import type { RuntimeSettingsManager } from './RuntimeSettingsManager'

import { Account, generatePrivateKey } from './crypto/Account'
import { AlbumRepository } from './db/repositories/AlbumRepository'
import { ArtistRepository } from './db/repositories/ArtistRepository'
import { PeerRepository } from './db/repositories/PeerRepository'
import { TrackRepository } from './db/repositories/TrackRepository'
import { schema } from './db/schema'
import MetadataManager from './metadata'
import { Node } from './Node'
import { Peer } from './Peer'
import PeerManager from './PeerManager'

interface Catalog {
  albums: PluginResult<Album>[]
  artists: PluginResult<Artist>[]
  tracks: PluginResult<Track>[]
}
type PluginResult<T> = Omit<T, 'address' | 'soul_id'>
interface TestNode {
  metadataManager: MetadataManager
  node: Node
  peerManager: PeerManager
  repos: Repositories
}

const QUERY = 'song'
const PEER_ADDRESS = `0x${'1'.repeat(40)}` as const

const defaultFormulas: Config['formulas'] = { finalConfidence: 'x', pluginConfidence: 'x' }

const external_urls = { itunes: 'https://itunes.test/1', spotify: 'https://spotify.test/1' }
const catalog: Catalog = {
  albums: [{ album_type: 'album', artists: ['Artist'], confidence: 1, external_urls, id: '1', image_url: 'https://image.test/1', name: 'Song Album', plugin_id: 'iTunes', release_date: '2020-01-01', total_tracks: 9 }],
  artists: [{ confidence: 1, external_urls, followers: 3, genres: ['Pop'], id: '1', image_url: 'https://image.test/1', name: 'Song Artist', plugin_id: 'iTunes', popularity: 5 }],
  tracks: [{ album: 'Album', artists: ['Artist'], confidence: 1, duration_ms: 1000, external_urls, id: '1', image_url: 'https://image.test/1', name: 'Song', plugin_id: 'iTunes', popularity: 5, preview_url: '' }],
}
const emptyCatalog: Catalog = { albums: [], artists: [], tracks: [] }

const createPlugin = (results: Catalog, id = 'iTunes'): MetadataPlugin => ({
  albumTracks: () => Promise.resolve([]),
  artistAlbums: () => Promise.resolve([]),
  artistTracks: () => Promise.resolve([]),
  id,
  searchAlbums: () => Promise.resolve(results.albums),
  searchArtists: () => Promise.resolve(results.artists),
  searchTracks: () => Promise.resolve(results.tracks),
})

const createNode = (plugins: MetadataPlugin[], formulas = defaultFormulas): TestNode => {
  const db = drizzle(new Database(':memory:'), { schema })
  migrate(db, { migrationsFolder: './drizzle' })
  const repos = {
    album: new AlbumRepository(db),
    artist: new ArtistRepository(db),
    peer: new PeerRepository(db, formulas.pluginConfidence),
    track: new TrackRepository(db),
  } as unknown as Repositories
  const metadataManager = new MetadataManager(plugins, repos, 32)
  const node = new Node(metadataManager, formulas)
  const config: Config['node'] = { connectMessage: 'Hello!', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port: 14545, preferTransport: 'TCP', username: 'TestNode' }
  const peerManager = new PeerManager(new Account(generatePrivateKey()), metadataManager, repos, {} as RuntimeSettingsManager, node.search, config, null)
  node.setPeerContext(peerManager, address => peerManager.getConfidence(address))
  return { metadataManager, node, peerManager, repos }
}

const openSockets: Socket[] = []

/** Connects two nodes through a real Peer, so answers cross the wire as JSON and are parsed and cached as in production. */
const connect = (local: TestNode, remote: TestNode) => {
  const closeHandlers: (() => void)[] = []
  let receive: (message: string) => void = () => undefined
  const socket: Socket = {
    close: () => closeHandlers.forEach(handler => handler()),
    identity: { address: PEER_ADDRESS, bio: undefined, hostname: 'mock-peer:14546', plugins: [], userAgent: 'Hydrabase/test', username: 'MockPeer' },
    onClose: handler => { closeHandlers.push(handler) },
    onMessage: handler => { receive = handler },
    send: async message => {
      const { nonce, request } = JSON.parse(message) as { nonce: number, request?: Request }
      if (request) receive(JSON.stringify({ nonce, response: await remote.node.search(request.type, request.query, false) }))
    },
  }
  openSockets.push(socket)
  local.peerManager.peers.set(PEER_ADDRESS, new Peer(socket, local.peerManager, local.repos, local.metadataManager.installedPlugins, local.node.search))
}

const connectedPair = (localPlugins: MetadataPlugin[], remotePlugins: MetadataPlugin[], formulas = defaultFormulas) => {
  const local = createNode(localPlugins, formulas)
  const remote = createNode(remotePlugins)
  connect(local, remote)
  return { local, remote }
}

afterEach(() => {
  for (const socket of openSockets.splice(0)) socket.close()
})

describe('merging local results into peer results', () => {
  const twoArtists: Catalog = { ...emptyCatalog, artists: catalog.artists.flatMap(artist => [artist, { ...artist, id: '2', name: 'Song Artist 2' }]) }

  it('returns every distinct artist when a search is repeated', async () => {
    const { local } = connectedPair([createPlugin(catalog)], [createPlugin(twoArtists)])

    const first = await local.node.search('artists', QUERY)
    const second = await local.node.search('artists', QUERY)

    expect(first.map(({ name }) => name).sort()).toEqual(['Song Artist', 'Song Artist 2'])
    expect(second.map(({ name }) => name).sort()).toEqual(['Song Artist', 'Song Artist 2'])
  })

  it('does not replace the score of a peer answer with the confidence the peer claimed earlier', async () => {
    const { local } = connectedPair([createPlugin(catalog)], [createPlugin(twoArtists)], { finalConfidence: '0.25', pluginConfidence: 'x' })

    await local.node.search('artists', QUERY)
    const repeated = await local.node.search('artists', QUERY)

    expect(repeated.find(({ id }) => id === '1')?.confidence).toBe(1)
    expect(repeated.find(({ id }) => id === '2')?.confidence).toBe(0.25)
  })
})

describe('peer answer scoring', () => {
  const spotifyCatalog: Catalog = { ...emptyCatalog, tracks: catalog.tracks.map(track => ({ ...track, plugin_id: 'Spotify' })) }

  it('gives a finite confidence when no answer can be checked locally', async () => {
    const { local } = connectedPair([createPlugin(catalog)], [createPlugin(spotifyCatalog, 'Spotify')], { finalConfidence: 'avg(x, y, z)', pluginConfidence: 'x / (x + y)' })
    const results = await local.node.search('tracks', QUERY)
    expect(results.find(({ plugin_id }) => plugin_id === 'Spotify')?.confidence).toBeCloseTo(1 / 3)
  })
})
