/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it } from 'bun:test'

import { joinNetwork } from './joinNetwork'
import { getUnusedHostname, runNode, startPeer, stopAll } from './testing/runNode'

const NO_OPEN_PORTS = '[ROUTER] open ports: none'
const lastRouterReport = (output: string) => output.match(/\[ROUTER\] open ports: .*/gu)?.at(-1)

afterEach(stopAll)

describe('startup', () => {
  it('serves HTTP and finishes while the router has not answered', async () => {
    const node = await runNode({ router: 'silent' })
    await node.answersHttp()
    await node.finishesStartup()
    expect(node.output()).not.toContain('[UPnP] Requesting port')
  })

  it('finishes while a bootstrap peer has not answered, and adds the peer when it does', async () => {
    const peer = startPeer({ isHeld: true })
    const node = await runNode({ bootstrapPeers: [peer.hostname] })
    await node.finishesStartup()
    expect(node.output()).not.toContain('Connecting to bootstrap peer')
    await peer.dialed
    peer.answer()
    await peer.connected
  })

  it('logs a refused port mapping and still connects to bootstrap peers', async () => {
    const peer = startPeer()
    const node = await runNode({ bootstrapPeers: [peer.hostname], router: 'refuse:0' })
    await peer.connected
    await node.finishesStartup()
    expect(node.output()).toContain('[UPnP][FAIL] TCP: Port mapping failed')
    expect(node.output()).toContain('[UPnP][FAIL] UDP: Port mapping failed')
    expect(node.output()).not.toContain('Unhandled rejection')
  })

  it('logs an unreachable bootstrap peer and still connects to the others', async () => {
    const [peer, unreachable] = [startPeer(), await getUnusedHostname()]
    const node = await runNode({ bootstrapPeers: [unreachable, peer.hostname] })
    await peer.connected
    await node.prints(`Connecting to bootstrap peer ${unreachable}`)
    expect(node.output()).toContain('[ROUTER] open ports: TCP,UDP')
    expect(node.output()).not.toContain('Unhandled rejection')
  })

  it('waits for the port request before joining, then announces even if connecting fails', async () => {
    const port = Promise.withResolvers<undefined>()
    const steps: string[] = []
    const joined = joinNetwork({
      announce: () => Promise.resolve(steps.push('announce')),
      connectToPeers: () => {
        steps.push('connect')
        return Promise.reject(new Error('database is locked'))
      },
      portRequest: port.promise.then(() => steps.push('port')),
    })
    port.resolve(undefined)
    await joined
    expect(steps).toEqual(['port', 'connect', 'announce'])
  })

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
