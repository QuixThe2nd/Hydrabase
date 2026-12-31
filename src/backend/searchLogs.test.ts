import { afterEach, describe, expect, it } from 'bun:test'

import type { MetadataPlugin, Request } from '../types/hydrabase-schemas'

import { type CapturedLog, captureLogs, closeTestNodes, createApiClient, createRemotePeer, createTestNode } from './testing/peerManager'

const TYPES: Request['type'][] = ['album.tracks', 'albums', 'artist.albums', 'artist.tracks', 'artists', 'tracks']

/** Text that no log contains by chance. */
const createSecret = () => `secret${crypto.randomUUID().replaceAll('-', '')}`

/** Nothing listens on port 1, so this fails like a request to a service that is down. */
const ask = async (query: string) => {
  await fetch(`http://127.0.0.1:1/search?term=${query}`)
  return []
}
const UNREACHABLE: MetadataPlugin = { albumTracks: ask, artistAlbums: ask, artistTracks: ask, id: 'unreachable', searchAlbums: ask, searchArtists: ask, searchTracks: ask }

/** A node with the web UI open and a peer that has no results. */
const createNode = async (plugins: MetadataPlugin[] = []) => {
  const [api, peer] = [createApiClient(), createRemotePeer('peer')]
  const testNode = createTestNode({ plugins })
  for (const client of [api, peer]) await testNode.connect(client)
  return { ...testNode, peer }
}

const getLeaks = (logs: CapturedLog[], secret: string) => logs.filter(({ text }) => text.includes(secret))
const getSinks = (logs: CapturedLog[], text: string) => [...new Set(logs.filter(log => log.text.includes(text)).map(({ sink }) => sink))].sort()

afterEach(closeTestNodes)

describe('what is searched for', () => {
  it.each(TYPES)('stays out of the logs, which still say that no peer had results: %s', async type => {
    const { node, peer } = await createNode()
    const secret = createSecret()
    peer.take()
    const logs = captureLogs()

    await node.search(type, secret)

    expect(peer.take()).toEqual([{ request: { query: secret, type } }])
    expect(getSinks(logs, 'No peer results')).toEqual(['broadcast', 'console', 'event', 'exception', 'sentry'])
    expect(getSinks(logs, type)).toEqual(['broadcast', 'console', 'event', 'sentry'])
    expect(getLeaks(logs, secret)).toEqual([])
  })

  it.each(['albums', 'artists', 'tracks'] as const)('stays out of the logs when a plugin cannot reach its service, which is still reported: %s', async type => {
    const { node } = await createNode([UNREACHABLE])
    const secret = createSecret()
    const logs = captureLogs()

    await node.search(type, secret)

    expect(getSinks(logs, 'ECONNREFUSED')).toEqual(['console', 'event', 'exception', 'sentry'])
    expect(getLeaks(logs, secret)).toEqual([])
  })
})
