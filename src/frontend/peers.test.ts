/// <reference types="bun" />
import { describe, expect, it } from 'bun:test'

import type { Connection, PeerAuthInfo, PeerWithCountry } from '../types/hydrabase'

import { filterPeers } from './peers'

const peer = (address: `0x${string}`, connection?: Partial<Connection>, auth?: Partial<PeerAuthInfo>): PeerWithCountry => ({
  activity: [],
  address,
  connection: connection && {
    address, announcedHostnames: [], confidence: 0, connectionCount: 0, connections: [], hostname: '1.1.1.1:1', latency: 0, lifetimeDL: 0, lifetimeUL: 0,
    lookupTime: 0, plugins: [], totalDL: 0, totalUL: 0, type: 'CLIENT', uptime: 0, userAgent: '', username: '', votes: { albums: 0, artists: 0, tracks: 0 }, ...connection,
  },
  country: 'N/A',
  ...(auth ? { auth: { hostname: '' as PeerAuthInfo['hostname'], userAgent: '', username: '', ...auth } } : {}),
})
const addresses = (peers: PeerWithCountry[]) => peers.map(({ address }) => address)

describe('filterPeers', () => {
  const mixed = [peer('0x1'), peer('0x2', {}), peer('0x3', undefined, { username: 'known' }), peer('0x4', { latency: 1 })]

  it.each([
    ['all', ['0x4', '0x3', '0x2', '0x1']],
    ['connected', ['0x4', '0x2']],
    ['disconnected', ['0x3', '0x1']],
  ] as const)('%s: peers with details first, then connected ones', (filter, expected) => {
    expect(addresses(filterPeers(mixed, filter))).toEqual([...expected])
  })

  it.each<[name: string, details: PeerWithCountry]>([
    ['confidence', peer('0x9', { confidence: 0.1 })],
    ['latency', peer('0x9', { latency: 1 })],
    ['lookup time', peer('0x9', { lookupTime: 1 })],
    ['plugins', peer('0x9', { plugins: ['p'] })],
    ['downloads', peer('0x9', { totalDL: 1 })],
    ['uploads', peer('0x9', { totalUL: 1 })],
    ['uptime', peer('0x9', { uptime: 1 })],
    ['a username', peer('0x9', {}, { username: 'u' })],
    ['a hostname', peer('0x9', {}, { hostname: 'h:1' })],
    ['a bio', peer('0x9', undefined, { bio: 'b' })],
  ])('counts %s as details', (_name, details) => {
    expect(addresses(filterPeers([peer('0x1', {}), details], 'all'))).toEqual(['0x9', '0x1'])
  })

  it('keeps the given order for equal peers and leaves the input alone', () => {
    const peers = [peer('0x1'), peer('0x2'), peer('0x3', {})]
    expect(addresses(filterPeers(peers, 'all'))).toEqual(['0x3', '0x1', '0x2'])
    expect(addresses(peers)).toEqual(['0x1', '0x2', '0x3'])
  })
})
