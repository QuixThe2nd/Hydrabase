import { afterEach, describe, expect, it } from 'bun:test'

import { runNode, startPeer, stopAll } from './testing/runNode'

const NO_OPEN_PORTS = '[ROUTER] open ports: none'
const lastRouterReport = (output: string) => output.match(/\[ROUTER\] open ports: .*/gu)?.at(-1)

afterEach(stopAll)

describe('startup', () => {
  it('reconnects to cached peers after a bootstrap peer connects', async () => {
    const [bootstrap, cached] = [startPeer(), startPeer()]
    const node = await runNode({ bootstrapPeers: [bootstrap.hostname], cachedPeers: [cached.hostname] })
    await bootstrap.connected
    await cached.connected
    expect(node.output()).not.toContain('Unhandled rejection')
  })
})

describe('shutdown', () => {
  it('releases a port the router opens after shutdown began', async () => {
    const node = await runNode({ router: 'grant-after-sigterm:500' })
    await node.prints('[ROUTER] asked to open TCP')
    expect(await node.terminate()).toBe(0)
    expect(lastRouterReport(node.output())).toBe(NO_OPEN_PORTS)
    expect(node.output()).not.toContain('[ROUTER] asked to open UDP')
  })

  it('releases a port the router opened after the request timed out', async () => {
    const node = await runNode({ router: 'grant:5500' })
    await node.prints('[ROUTER] open ports: TCP')
    expect(await node.terminate()).toBe(0)
    expect(lastRouterReport(node.output())).toBe(NO_OPEN_PORTS)
  })

  it('exits while the router has not answered', async () => {
    const node = await runNode({ router: 'silent' })
    await node.prints('[ROUTER] asked to open TCP')
    expect(await node.terminate()).toBe(0)
  })

  it('exits while a bootstrap peer has not answered', async () => {
    const peer = startPeer({ isHeld: true })
    const node = await runNode({ bootstrapPeers: [peer.hostname] })
    await peer.dialed
    expect(await node.terminate()).toBe(0)
  })

  it('exits when the port mapping client never finishes cleaning up', async () => {
    const node = await runNode({ cleanup: 'hang' })
    await node.answersHttp()
    expect(await node.terminate()).toBe(0)
  })
})
