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
