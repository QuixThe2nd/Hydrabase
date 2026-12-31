import { afterEach, describe, expect, it } from 'bun:test'

import { authenticatedPeers } from './networking/authenticatedPeers'
import { closeRawConnections, dial, greetByUtp } from './testing/rawConnections'
import { runNode, settle, startBystander, startPeer, stopAll } from './testing/runNode'

const startNode = async () => {
  const node = await runNode({})
  await node.finishesStartup()
  return node
}

afterEach(async () => {
  closeRawConnections()
  await stopAll()
  authenticatedPeers.clear()
})

describe('UTP connections without a proof', () => {
  it('make the node ask a host only once if they all name that host', async () => {
    const node = await startNode()
    const bystander = startBystander()

    for (let i = 0; i < 20; i++) expect(await greetByUtp(node.hostname, { hello: `127.0.0.1:${bystander.port}` })).toBe('refused')
    await settle(node)

    expect(bystander.countRequests()).toBe(1)
  })

  it('make the node ask at most 64 hosts a minute if each names another one', async () => {
    const node = await startNode()
    const hosts = Array.from({ length: 100 }, (_, i) => `127.0.1.${i + 1}`)
    const bystanders = hosts.map(startBystander)

    // From many addresses, because the node asks fewer hosts for a single one.
    for (const [i, { port }] of bystanders.entries()) expect(await greetByUtp(node.hostname, { hello: `${hosts[i]}:${port}` }, `127.0.2.${i + 1}`)).toBe('refused')
    await settle(node)

    expect(bystanders.map(({ countRequests }) => countRequests()).filter(Boolean)).toEqual(Array.from({ length: 64 }, () => 1))
  })

  it('make the node ask a host only once if they name it in 100 spellings', async () => {
    const node = await startNode()
    const bystander = startBystander()

    for (let i = 0; i < 100; i++) expect(await greetByUtp(node.hostname, { hello: `0x${'0'.repeat(i)}7f000001:${bystander.port}` })).toBe('refused')
    await settle(node)

    expect(bystander.countRequests()).toBe(1)
  })

  it('leave the connection of the peer that they name alone', async () => {
    const node = await startNode()
    const peer = startPeer()
    const client = await dial(peer, node.hostname)
    let isClosed = false
    client.onClose(() => { isClosed = true })
    expect(await node.connectsTo(peer.hostname)).toBe('SERVER')

    for (let i = 0; i < 5; i++) expect(await greetByUtp(node.hostname, { hello: peer.hostname })).toBe('refused')
    await settle(node)

    expect(await node.connectsTo(peer.hostname)).toBe('SERVER')
    expect(isClosed).toBe(false)
    expect(Bun.peek.status(peer.login)).toBe('pending')
  })
})
