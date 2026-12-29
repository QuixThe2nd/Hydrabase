/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it } from 'bun:test'

import { closeTestNodes, createApiClient, createRemotePeer, createTestNode, recordLogs } from './testing/peerManager'
import { startPeer, stopAll } from './testing/runNode'

afterEach(async () => {
  await closeTestNodes()
  await stopAll()
})

describe('saved peers', () => {
  it('survive the API client connecting while no peer is connected', async () => {
    const { connect, repos } = createTestNode()
    repos.wsServer.replaceAll(['first.test:4100', 'second.test:4100'])

    expect(await connect(createApiClient())).toBe(true)

    expect(repos.wsServer.getAll()).toEqual(['first.test:4100', 'second.test:4100'])
  })

  it('leave out an API client that connected before the first peer', async () => {
    const { connect, repos } = createTestNode()

    await connect(createApiClient())
    await connect(createRemotePeer('first'))

    expect(repos.wsServer.getAll()).toEqual(['first.test:4100'])
  })

  it('are not rewritten when the API client connects after them', async () => {
    const { connect, repos } = createTestNode()
    const second = createRemotePeer('second')
    await connect(createRemotePeer('first'))
    await connect(second)
    second.socket.close()

    await connect(createApiClient())

    // A peer that disconnected stays saved until another peer connects.
    expect(repos.wsServer.getAll()).toEqual(['first.test:4100', 'second.test:4100'])
  })

  it('stay saved when another peer connects', async () => {
    const { connect, repos } = createTestNode()
    repos.wsServer.replaceAll(['first.test:4100', 'second.test:4100'])

    await connect(createRemotePeer('third'))

    expect(repos.wsServer.getAll()).toEqual(['first.test:4100', 'second.test:4100', 'third.test:4100'])
  })

  it('are listed once, in the order in which they last connected', async () => {
    const { connect, repos } = createTestNode()
    repos.wsServer.replaceAll(['first.test:4100', 'second.test:4100', 'third.test:4100'])

    await connect(createRemotePeer('second'))
    await connect(createRemotePeer('first'))

    expect(repos.wsServer.getAll()).toEqual(['third.test:4100', 'second.test:4100', 'first.test:4100'])
  })

  it('are limited to 50, dropping the offline ones that connected longest ago', async () => {
    const { connect, repos } = createTestNode()
    await connect(createRemotePeer('connected'))
    const offline = Array.from({ length: 60 }, (_, index) => `offline-${index}.test:4100` as const)
    repos.wsServer.replaceAll(['connected.test:4100', ...offline])

    await connect(createRemotePeer('newcomer'))

    expect(repos.wsServer.getAll()).toEqual([...offline.slice(-48), 'connected.test:4100', 'newcomer.test:4100'])
  })

  it('are all forgotten when the cache is purged', async () => {
    const { connect, peerManager, repos } = createTestNode()
    repos.wsServer.replaceAll(['offline.test:4100'])
    await connect(createRemotePeer('connected'))

    peerManager.purgePeerCache()

    expect(repos.wsServer.getAll()).toEqual([])
  })

  it('are loaded without dialling an API client that an older version saved', async () => {
    const { peerManager, repos } = createTestNode()
    const peer = startPeer()
    repos.wsServer.replaceAll(['API:0', peer.hostname])
    const logs = recordLogs()

    await peerManager.loadCache([], repos.wsServer.getAll())

    expect(peerManager.connectedPeers.map(({ hostname }) => hostname)).toEqual([peer.hostname])
    expect(logs.map(({ m }) => m)).not.toContain('Invalid peer port')
    expect(repos.wsServer.getAll()).toEqual([peer.hostname])
  })
})
