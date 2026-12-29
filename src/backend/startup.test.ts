import { afterEach, describe, expect, it } from 'bun:test'

import { runNode, startPeer, stopAll } from './testing/runNode'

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
