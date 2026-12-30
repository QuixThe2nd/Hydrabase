import { Database } from 'bun:sqlite'
import { afterEach, describe, expect, it, spyOn } from 'bun:test'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import { migrate } from 'drizzle-orm/bun-sqlite/migrator'
import path from 'node:path'

import type { Identity } from '../../types/hydrabase'

import { AuthenticatedPeerRepository } from '../db/repositories/AuthenticatedPeerRepository'
import { schema } from '../db/schema'
import { closeTestNodes, createRemotePeer, createTestNode } from '../testing/peerManager'
import { authenticatedPeers, normalizeHostname } from './authenticatedPeers'

const HOSTNAME = 'route.test:4100'

const identity = (hostname: Identity['hostname'], username = 'Peer'): Identity => ({ address: `0x${'1'.repeat(40)}`, bio: undefined, hostname, plugins: [], userAgent: 'Hydrabase/test', username })

/** Makes the store use a database of its own. It stays open, because the store keeps using it after the test. */
const openStore = (saved: Identity[] = []) => {
  const db = drizzle(new Database(':memory:'), { schema })
  migrate(db, { migrationsFolder: path.join(import.meta.dir, '../../../drizzle') })
  const repo = new AuthenticatedPeerRepository(db)
  for (const peer of saved) repo.set(peer.hostname, peer)
  authenticatedPeers.init(repo)
  return spyOn(repo, 'get')
}

afterEach(async () => {
  await closeTestNodes()
  authenticatedPeers.clear()
})

describe('normalizing the same hostname again', () => {
  const hostnames: { saved: Identity[]; state: string }[] = [
    { saved: [identity(HOSTNAME)], state: 'saved by an earlier run' },
    { saved: [], state: 'unknown' },
  ]

  it.each(hostnames)('does not read the database again when the hostname is $state', ({ saved }) => {
    const databaseReads = openStore(saved)

    expect([1, 2, 3].map(() => normalizeHostname(HOSTNAME))).toEqual([HOSTNAME, HOSTNAME, HOSTNAME])

    expect(databaseReads.mock.calls.length).toBeLessThanOrEqual(1)
  })

  // Peers behind NAT are accepted without ever being stored, and every ping lists the peers its sender is connected to.
  it('reads the database at most once per hostname when a peer lists connected peers that are not stored', async () => {
    const databaseReads = openStore()
    const { connect, peerManager } = createTestNode()
    const sender = createRemotePeer('sender')
    const listed = Array.from({ length: 5 }, (_, i) => createRemotePeer(`peer${i}`))
    for (const peer of [sender, ...listed]) await connect(peer)
    databaseReads.mockClear()

    sender.send({ ping: { peers: listed.map(({ socket }) => socket.identity.hostname), time: 0 } })

    expect(listed.map(({ socket }) => peerManager.getAnnouncementConnections(socket.identity.address))).toEqual(listed.map(() => [sender.socket.identity.address]))
    expect(databaseReads.mock.calls.length).toBeLessThanOrEqual(6)
  })
})

describe('looking up a hostname that was normalized before', () => {
  it('finds the identity that was set since, until it is deleted', () => {
    openStore()
    normalizeHostname(HOSTNAME)

    authenticatedPeers.set(HOSTNAME, identity('advertised.test:4100'))
    expect(normalizeHostname(HOSTNAME)).toBe('advertised.test:4100')
    authenticatedPeers.delete(HOSTNAME)

    expect(normalizeHostname(HOSTNAME)).toBe(HOSTNAME)
    expect(authenticatedPeers.get(HOSTNAME)).toBeUndefined()
  })

  it('finds nothing after the store is cleared', () => {
    openStore([identity(HOSTNAME)])
    authenticatedPeers.set('other.test:4100', identity('advertised.test:4100'))
    normalizeHostname(HOSTNAME)
    normalizeHostname('other.test:4100')

    authenticatedPeers.clear()

    expect(normalizeHostname('other.test:4100')).toBe('other.test:4100')
    expect(authenticatedPeers.get(HOSTNAME)).toBeUndefined()
  })

  it('finds what the new database contains after the store is given another one', () => {
    openStore([identity(HOSTNAME, 'Old')])
    normalizeHostname(HOSTNAME)

    openStore([identity(HOSTNAME, 'New')])
    normalizeHostname(HOSTNAME)

    expect(authenticatedPeers.get(HOSTNAME)?.username).toBe('New')
  })

  // Without a time, the node authenticates the peer again instead of trusting an identity from an earlier run.
  it('does not make an identity saved by an earlier run look recently authenticated', () => {
    openStore([identity(HOSTNAME)])

    normalizeHostname(HOSTNAME)

    expect(authenticatedPeers.get(HOSTNAME)?.username).toBe('Peer')
    expect(authenticatedPeers.getCachedAt(HOSTNAME)).toBeUndefined()
  })
})
