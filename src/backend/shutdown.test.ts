import { describe, expect, it } from 'bun:test'
import path from 'path'

import type { Scenario } from './fixtures/shutdownPreload'

const ENTRYPOINT = path.join(import.meta.dir, 'index.ts')
const PRELOAD = path.join(import.meta.dir, 'fixtures', 'shutdownPreload.ts')
const EVENT_PREFIX = 'EVENT '
const TEST_TIMEOUT_MS = 30_000
const CHILD_TIMEOUT_MS = 20_000
// `docker stop` sends SIGKILL this long after SIGTERM.
const DOCKER_STOP_GRACE_MS = 10_000

/** Runs the real entrypoint in a child process and signals it once it reports `ready`. */
const stopNode = async (scenario: Scenario, signal: NodeJS.Signals) => {
  const child = Bun.spawn([process.execPath, '--preload', PRELOAD, ENTRYPOINT, scenario], {
    env: { ...process.env, HYDRABASE_NODE_PORT: '4871', HYDRABASE_TELEMETRY: 'false' },
    killSignal: 'SIGKILL',
    stderr: 'pipe',
    stdout: 'pipe',
    timeout: CHILD_TIMEOUT_MS,
  })
  const stderr = new Response(child.stderr).text()

  let stdout = ''
  let signalledAt = 0
  const decoder = new TextDecoder()
  for await (const chunk of child.stdout) {
    stdout += decoder.decode(chunk, { stream: true })
    if (!signalledAt && stdout.includes(`${EVENT_PREFIX}ready\n`)) {
      signalledAt = performance.now()
      child.kill(signal)
    }
  }
  await child.exited

  return {
    elapsedMs: performance.now() - signalledAt,
    events: stdout.split('\n').filter(line => line.startsWith(EVENT_PREFIX)).map(line => line.slice(EVENT_PREFIX.length)),
    exit: { code: child.exitCode, signal: child.signalCode },
    stderr: await stderr,
  }
}

describe('stopping the node', () => {
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    it(`exits cleanly on ${signal} when no port was mapped`, async () => {
      const { events, exit, stderr } = await stopNode('unmapped', signal)

      expect(exit).toEqual({ code: 0, signal: null })
      expect(stderr).not.toContain('panic')
      expect(events.slice(events.indexOf('ready'))).toEqual(['ready', 'cleanup start', 'cleanup done'])
    }, TEST_TIMEOUT_MS)

    it(`releases active mappings before exiting on ${signal}`, async () => {
      const { events, exit, stderr } = await stopNode('mapped', signal)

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

  it('exits within the docker stop grace period when the router never answers', async () => {
    const { elapsedMs, events, exit } = await stopNode('silent router', 'SIGTERM')

    expect(exit).toEqual({ code: 0, signal: null })
    expect(elapsedMs).toBeLessThan(DOCKER_STOP_GRACE_MS)
    expect(events.slice(events.indexOf('ready'))).toEqual(['ready', 'destroy TCP', 'destroy UDP', 'cleanup start'])
  }, TEST_TIMEOUT_MS)
})
