import { afterEach, describe, expect, it } from 'bun:test'

import { runNode, startPeer, stopAll } from './testing/runNode'

const TEST_TIMEOUT_MS = 30_000
// `docker stop` sends SIGKILL this long after SIGTERM.
const DOCKER_STOP_GRACE_MS = 10_000
const NO_OPEN_PORTS = '[ROUTER] open ports: none'
const SCENARIOS = {
  'mapped': { router: 'grant:0' },
  'silent router': { cleanup: 'hang' },
  'slow addon': { addon: 'slow' },
  'slow router': { cleanup: 'slow' },
  'unanswered request': { router: 'silent' },
  'unmapped': { router: 'refuse:0' },
} as const

const lastRouterReport = (output: string) => output.match(/\[ROUTER\] open ports: .*/gu)?.at(-1)

/** Runs a node and sends each signal once the node reports its event. */
const stopNode = async (scenario: keyof typeof SCENARIOS, signals: Record<string, NodeJS.Signals>) => {
  const node = await runNode(SCENARIOS[scenario])
  let signalledAt = 0
  await Promise.all(Object.entries(signals).map(async ([event, signal]) => {
    await node.reports(event)
    signalledAt ||= performance.now()
    node.kill(signal)
  }))
  const exit = await node.exits()
  return { elapsedMs: performance.now() - signalledAt, events: node.events(), exit, stderr: node.stderr() }
}

afterEach(stopAll)

describe('stopping the node', () => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    it(`exits cleanly on ${signal} when no port was mapped`, async () => {
      const { events, exit, stderr } = await stopNode('unmapped', { ready: signal })

      expect(exit).toEqual({ code: 0, signal: null })
      expect(stderr).not.toContain('panic')
      expect(events.slice(events.indexOf('ready'))).toEqual(['ready', 'cleanup start', 'cleanup done'])
    }, TEST_TIMEOUT_MS)

    it(`releases active mappings before exiting on ${signal}`, async () => {
      const { events, exit, stderr } = await stopNode('mapped', { ready: signal })

      expect(exit).toEqual({ code: 0, signal: null })
      expect(stderr).not.toContain('panic')
      expect(events).toEqual([
        'create TCP',
        'create UDP',
        'ready',
        'destroy TCP',
        'destroy UDP',
        'cleanup start',
        'cleanup done',
      ])
    }, TEST_TIMEOUT_MS)
  }
})

describe('stopping the node in the middle of router work', () => {
  it('withdraws a mapping request the router has not answered yet', async () => {
    const { events, exit } = await stopNode('unanswered request', { 'create TCP': 'SIGTERM' })

    expect(exit).toEqual({ code: 0, signal: null })
    expect(events).toEqual(['create TCP', 'destroy TCP', 'cleanup start', 'cleanup done'])
  }, TEST_TIMEOUT_MS)

  it('opens no port when the signal arrives while the addon is loading', async () => {
    const { events, exit } = await stopNode('slow addon', { 'load addon': 'SIGTERM' })

    expect(exit).toEqual({ code: 0, signal: null })
    // Startup carries on without the port, so `ready` may still be reported.
    expect(events.filter(event => event !== 'ready')).toEqual(['load addon', 'cleanup start', 'cleanup done'])
  }, TEST_TIMEOUT_MS)

  it('exits within the docker stop grace period when the router never answers', async () => {
    const { elapsedMs, events, exit } = await stopNode('silent router', { ready: 'SIGTERM' })

    expect(exit).toEqual({ code: 0, signal: null })
    expect(elapsedMs).toBeLessThan(DOCKER_STOP_GRACE_MS)
    expect(events.slice(events.indexOf('ready'))).toEqual(['ready', 'destroy TCP', 'destroy UDP', 'cleanup start'])
  }, TEST_TIMEOUT_MS)

  it('finishes releasing mappings when a second signal arrives', async () => {
    const { events, exit } = await stopNode('slow router', { 'cleanup start': 'SIGINT', 'ready': 'SIGINT' })

    expect(exit).toEqual({ code: 0, signal: null })
    expect(events.slice(events.indexOf('ready'))).toEqual(['ready', 'destroy TCP', 'destroy UDP', 'cleanup start', 'cleanup done'])
  }, TEST_TIMEOUT_MS)
})

describe('stopping the node while something has not answered', () => {
  it('releases a port the router opens after shutdown began', async () => {
    const node = await runNode({ router: 'grant-after-sigterm:500' })
    await node.reports('create TCP')
    expect(await node.terminate()).toBe(0)
    expect(lastRouterReport(node.output())).toBe(NO_OPEN_PORTS)
    expect(node.events()).not.toContain('create UDP')
  })

  it('releases a port the router opens after a second signal', async () => {
    const node = await runNode({ router: 'grant-after-sigterm:500' })
    await node.reports('create TCP')
    node.kill('SIGINT')
    expect(await node.terminate()).toBe(0)
    expect(lastRouterReport(node.output())).toBe(NO_OPEN_PORTS)
  })

  it('releases a port the router opened after the request timed out', async () => {
    const node = await runNode({ router: 'grant:5500' })
    await node.prints('[ROUTER] open ports: TCP')
    expect(await node.terminate()).toBe(0)
    expect(lastRouterReport(node.output())).toBe(NO_OPEN_PORTS)
  })

  it('exits while the router has not answered', async () => {
    const node = await runNode({ router: 'silent' })
    await node.reports('create TCP')
    expect(await node.terminate()).toBe(0)
  })

  it('exits when the router answers neither the request nor the removal', async () => {
    const node = await runNode({ cleanup: 'hang', router: 'silent' })
    await node.reports('create TCP')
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
