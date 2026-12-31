/* eslint-disable max-lines-per-function */
import { afterEach, describe, expect, it } from 'bun:test'

import { joinNetwork } from './joinNetwork'
import { getUnusedHostname, runNode, startPeer, stopAll } from './testing/runNode'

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

  it('connects to bootstrap peers that are listed on separate lines', async () => {
    const [first, second] = [startPeer(), startPeer()]
    await runNode({ bootstrapPeers: [`${first.hostname}\n`, `${second.hostname}\t`] })
    await first.connected
    await second.connected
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

describe('telemetry', () => {
  it.each<{ env: Record<string, string>; how: string; saved: boolean }>([
    { env: {}, how: 'in the web UI', saved: true },
    { env: { HYDRABASE_TELEMETRY: 'true' }, how: 'by the environment, whatever the web UI saved', saved: false },
  ])('reports a problem during startup if it is switched on $how', async ({ env, saved }) => {
    const node = await runNode({ env, router: 'refuse:0', settings: { telemetry: saved } })
    await node.reports('send to Sentry')
    expect(node.output()).not.toContain('[TELEMETRY] Disabled')
  })

  it.each<{ env: Record<string, string>; how: string; saved: boolean }>([
    { env: {}, how: 'in the web UI', saved: false },
    { env: { HYDRABASE_TELEMETRY: 'false' }, how: 'by the environment, whatever the web UI saved', saved: true },
  ])('sends nothing if it is switched off $how', async ({ env, saved }) => {
    const node = await runNode({ env, router: 'refuse:0', settings: { telemetry: saved } })
    await node.finishesStartup()
    await node.prints('[UPnP][FAIL] TCP: Port mapping failed')
    await node.terminate()
    expect(node.output()).toContain('[TELEMETRY] Disabled')
    expect(node.events()).not.toContain('send to Sentry')
  })
})
