import z from 'zod'

import type { Peer } from '../../Peer'
import type PeerManager from '../../PeerManager'

import { warn } from '../../../utils/log'
import { Trace } from '../../../utils/trace'
import { isPeerHostname, PeerHostnameSchema } from '../../networking/utils'

export const AnnounceSchema = z.object({ hostname: PeerHostnameSchema })
export type Announce = z.infer<typeof AnnounceSchema>

/** Leaves out invalid hostnames, because refusing the whole list would lose the valid ones too. */
export const AnnouncedHostnamesSchema = z.array(z.unknown()).transform(hostnames => {
  const invalid = hostnames.filter(hostname => !isPeerHostname(hostname))
  if (invalid.length > 0) warn('DEVWARN:', `[HIP3] Ignoring ${invalid.length} invalid hostnames: ${JSON.stringify(invalid).slice(0, 300)}`)
  return hostnames.filter(isPeerHostname)
})

export class HIP3_AnnouncePeers {
  constructor(private readonly peer: Peer, private readonly peers: PeerManager) {}

  async handleAnnounce(announce: Announce): Promise<void> {
    if (this.isSelfHostname(announce.hostname) || announce.hostname === this.peer.hostname) return
    const trace = Trace.start(`[HIP3] Discovered server through ${this.peer.address}: ${announce.hostname}`)
    try {
      await this.peers.handleDiscoveredHostname(this.peer.address, announce.hostname, trace)
    } catch { /* Already logged with the trace, and nothing waits for this. */ }
  }

  sendAnnounce(announce: Announce, trace: Trace): void {
    if (this.peer.hostname === announce.hostname || this.isSelfHostname(announce.hostname)) return
    trace.step(`[HIP3] Announcing peer ${announce.hostname} ${this.peer.address}`)
    this.peer.send({ announce: { hostname: announce.hostname }, nonce: this.peer.nonce++ }, trace)
  }

  private isSelfHostname(hostname: `${string}:${number}`): boolean {
    return hostname === `${this.peers.nodeConfig.hostname}:${this.peers.nodeConfig.port}` || hostname === `${this.peers.nodeConfig.ip}:${this.peers.nodeConfig.port}`
  }
}
