import type { UTPSocket } from 'utp-socket'

import type { Config, Identity as SharedIdentity, Socket } from '../types/hydrabase'
import type { Trace } from '../utils/trace'
import type { Account } from './crypto/Account'
import type MetadataManager from './metadata'
import type { Profile } from './networking/rtc/login'
import type { PeerMap } from './PeerMap'
import type { Identity } from './protocol/HIP1_Identity'
import type { Stranger } from './StrangerDials'

import { normalizeHostname } from './networking/authenticatedPeers'
import { authenticatePeer } from './networking/http'
import { UTPClient } from './networking/utp/client'
import WebSocketClient from './networking/ws/client'
import { signLoginProof } from './protocol/HIP1_Identity/loginProof'

/** Opens connections to peers: checks that a peer should be dialled, authenticates it, and tries both transports. */
export class PeerDialer {
  constructor(
    private readonly account: Account,
    private readonly knownPeers: ReadonlySet<`${string}:${number}`>,
    private readonly metadataManager: MetadataManager,
    private readonly nodeConfig: Config['node'],
    private readonly peers: PeerMap,
    private readonly utpSocket: null | UTPSocket,
    private readonly broker?: { hostname: string; profile: Profile },
  ) {}

  public async dial(hostname: `${string}:${number}`, preferTransport: 'TCP' | 'UTP', trace: Trace, login: 'configured' | 'ordinary' | Stranger): Promise<false | Socket> {
    trace.step(`[PEERS][CONNECT] Creating socket to ${hostname} (prefer ${preferTransport})`)
    const normalizedHostname = normalizeHostname(hostname)
    const refusal = this.refuseHostname(normalizedHostname)
    if (refusal) {
      trace.step(`[PEERS][CONNECT] ${refusal}`)
      return trace.softFail(refusal)
    }

    trace.step(`[PEERS][CONNECT] Authenticating ${normalizedHostname} using ${preferTransport}`)
    const stranger = typeof login === 'object' ? login : undefined
    const identity = await authenticatePeer(hostname, preferTransport, trace, stranger?.ask)
    if (Array.isArray(identity)) {
      trace.step(`[PEERS][CONNECT] Authentication failed for ${normalizedHostname} (${preferTransport}): ${identity[1]}`)
      return trace.softFail(identity[1])
    }
    const identityRefusal = this.refuseIdentity(normalizedHostname, identity, stranger)
    if (identityRefusal) {
      trace.step(`[PEERS][CONNECT] ${identityRefusal}`)
      return trace.softFail(identityRefusal)
    }

    if (login === 'configured' && this.broker?.hostname === hostname) {
      try {
        const socket = await WebSocketClient.init({ ...identity, bio: identity.bio }, this.account, this.nodeConfig, this.broker.profile.plugins, trace, this.broker.profile)
        trace.success()
        return socket
      } catch { return trace.softFail('RTC broker handshake failed') }
    }

    trace.step(`[PEERS][CONNECT] Attempting primary transport: ${preferTransport}`)
    const socket = await this.tryTransport(hostname, normalizedHostname, preferTransport, identity, trace, 'Primary')
    if (typeof socket === 'object') {
      trace.step(`[PEERS][CONNECT] Connected using ${preferTransport}`)
      trace.success()
      return socket
    }
    trace.step(`[PEERS][CONNECT] Primary transport (${preferTransport}) failed: ${socket}`)

    const fallbackTransport = preferTransport === 'TCP' ? 'UTP' : 'TCP'
    trace.step(`[PEERS][CONNECT] Retrying ${normalizedHostname} via fallback transport: ${fallbackTransport}`)
    const fallbackSocket = await this.tryTransport(hostname, normalizedHostname, fallbackTransport, identity, trace, 'Fallback')
    if (typeof fallbackSocket === 'object') {
      trace.step(`[PEERS][CONNECT] Connected using fallback transport: ${fallbackTransport}`)
      trace.success()
      return fallbackSocket
    }
    trace.step(`[PEERS][CONNECT] Fallback transport (${fallbackTransport}) failed: ${fallbackSocket}`)
    return trace.softFail(fallbackSocket)
  }

  private isOwnHostname(hostname: `${string}:${number}`): boolean {
    const { hostname: ownHostname, ip, port } = this.nodeConfig
    return hostname === `${ownHostname}:${port}` || hostname === `${ip}:${port}`
  }

  /** Returns why this address should not be dialled, if so. */
  private refuseHostname(hostname: `${string}:${number}`): string | undefined {
    if (this.isOwnHostname(hostname)) return `[PEERS] Not connecting to self ${hostname}`
    if (this.knownPeers.has(hostname)) return `[PEERS] Already connected to peer ${hostname}`
    return undefined
  }

  /** Returns why the peer found at this address should not be connected to, if so. */
  private refuseIdentity(hostname: `${string}:${number}`, identity: Identity, stranger?: Stranger): string | undefined {
    if (this.peers.has(identity.address)) return `[PEERS] Already connected/connecting to peer ${identity.username} ${identity.address} ${identity.hostname}`
    if (identity.address === this.account.address) return `[PEERS] Not connecting to self ${identity.address}`
    if (this.isOwnHostname(identity.hostname) || (identity.hostname !== hostname && this.knownPeers.has(identity.hostname))) return `[PEERS] Not connecting to self ${hostname}`
    // Last, because it uses up the only connection that strangers can cause to this host within a minute.
    if (stranger && !stranger.mayConnectTo(identity.hostname)) return `[PEERS] Not connecting to ${identity.hostname} for a stranger again`
    return undefined
  }

  /** Returns the connection, or why it could not be opened. */
  private async toSocket(hostname: `${string}:${number}`, transport: 'TCP' | 'UTP', identity: Identity, trace: Trace): Promise<Socket | string> {
    trace.step(`[PEERS] Opening ${transport} socket to ${hostname}`)
    if (this.isOwnHostname(hostname)) {
      trace.step('[PEERS] Socket attempt rejected: attempted to connect to self')
      return 'Attempted to connect to self'
    }
    const socketIdentity: SharedIdentity = { ...identity, bio: identity.bio }
    if (transport === 'TCP') return await WebSocketClient.init(socketIdentity, this.account, this.nodeConfig, this.metadataManager.installedPlugins.map(plugin => plugin.id), trace)
    if (!this.utpSocket) return 'UTP unavailable in current runtime'
    const ownHostname = `${this.nodeConfig.hostname}:${this.nodeConfig.port}` as const
    const greeting = { hello: ownHostname, proof: signLoginProof(this.account, ownHostname, identity.address, trace) }
    return await UTPClient.connectToAuthenticatedPeer(socketIdentity, this.utpSocket, greeting, trace)
  }

  private async tryTransport(hostname: `${string}:${number}`, normalizedHostname: `${string}:${number}`, transport: 'TCP' | 'UTP', identity: Identity, trace: Trace, phase: 'Fallback' | 'Primary'): Promise<Socket | string> {
    const transportTrace = trace.child(`[PEERS] Transport attempt ${transport} -> ${normalizedHostname}`)
    try {
      const socket = await this.toSocket(hostname, transport, identity, transportTrace)
      if (typeof socket === 'object') {
        transportTrace.success()
        return socket
      }
      transportTrace.step(`[PEERS] ${phase} transport failed: ${socket}`)
      transportTrace.softFail(socket)
      return socket
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      transportTrace.step(`[PEERS] ${phase} transport threw: ${message}`)
      transportTrace.softFail(message)
      return message
    }
  }
}
