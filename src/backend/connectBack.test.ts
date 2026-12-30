import { afterEach, describe, expect, it } from 'bun:test'

import { authenticatedPeers } from './networking/authenticatedPeers'
import { closeRawConnections, dial, greetByUtp } from './testing/rawConnections'
import { runNode, startPeer, stopAll } from './testing/runNode'

type Hostname = `${string}:${number}`

const cleanups: (() => Promise<void>)[] = []

/** A host that has nothing to do with Hydrabase. Counts how often it is asked who it is. */
const startBystander = () => {
  let requests = 0
  const server = Bun.serve({
    fetch: () => {
      requests++
      return new Response(null, { status: 404 })
    },
    hostname: '127.0.0.1',
    port: 0,
  })
  cleanups.push(() => server.stop(true))
  return { countRequests: () => requests, port: Number(server.port) }
}

const startNode = async () => {
  const node = await runNode({})
  await node.finishesStartup()
  return node
}

/** By the time that a peer has logged in, the node has also sent the requests it decided on before. */
const settle = async (node: Hostname) => {
  const peer = startPeer()
  await dial(peer, node)
}

afterEach(async () => {
  closeRawConnections()
  for (const cleanup of cleanups.splice(0)) await cleanup()
  await stopAll()
  authenticatedPeers.clear()
})

describe('UTP connections without a proof', () => {
  it('make the node ask a host only once if they all name that host', async () => {
    const node = await startNode()
    const bystander = startBystander()

    for (let i = 0; i < 20; i++) expect(await greetByUtp(node.hostname, { hello: `127.0.0.1:${bystander.port}` })).toBe('refused')
    await settle(node.hostname)

    expect(bystander.countRequests()).toBe(1)
  })

  it('make the node ask at most 64 hosts a minute if each names another one', async () => {
    const node = await startNode()
    const bystander = startBystander()

    // All of these are 127.0.0.1 to whoever connects to them, but different hosts to the node.
    for (let i = 0; i < 100; i++) expect(await greetByUtp(node.hostname, { hello: `0x${'0'.repeat(i)}7f000001:${bystander.port}` })).toBe('refused')
    await settle(node.hostname)

    expect(bystander.countRequests()).toBe(64)
  })

  it('leave the connection of the peer that they name alone', async () => {
    const node = await startNode()
    const peer = startPeer()
    const client = await dial(peer, node.hostname)
    let isClosed = false
    client.onClose(() => { isClosed = true })
    expect(await node.connectsTo(peer.hostname)).toBe('SERVER')

    for (let i = 0; i < 5; i++) expect(await greetByUtp(node.hostname, { hello: peer.hostname })).toBe('refused')
    await settle(node.hostname)

    expect(await node.connectsTo(peer.hostname)).toBe('SERVER')
    expect(isClosed).toBe(false)
    expect(Bun.peek.status(peer.login)).toBe('pending')
  })
})
