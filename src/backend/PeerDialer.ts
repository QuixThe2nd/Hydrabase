import type { UTPSocket } from 'utp-socket'

import type { Config, Identity as SharedIdentity, Socket } from '../types/hydrabase'
import type { Trace } from '../utils/trace'
import type { Account } from './crypto/Account'
import type MetadataManager from './metadata'
import type { Broker } from './networking/rtc/login'
import type { PeerMap } from './PeerMap'
import type { Identity } from './protocol/HIP1_Identity'
import type { Stranger } from './StrangerDials'

import { authenticatedPeers, normalizeHostname } from './networking/authenticatedPeers'
import { askHost, authenticatePeer } from './networking/http'
import { UTPClient } from './networking/utp/client'
import WebSocketClient from './networking/ws/client'
import { verifyServer } from './protocol/HIP1_Identity'
import { signLoginProof } from './protocol/HIP1_Identity/loginProof'
import { RecentDials } from './RecentDials'

/** Opens connections to peers: checks that a peer should be dialled, authenticates it, and tries both transports. */
export class PeerDialer {
  /** The account that the configured broker address proved to be when it last answered: `null` if it was asked but never did, `undefined` if it was not asked yet. */
  public brokerAddress: `0x${string}` | null | undefined

  /** Any number of hosts can repeat the signed answer of the broker, but together they must not cause more than one login at a time and one a minute. */
  private readonly aliasLogins = new RecentDials(1)
  private isLoggingIn = false

  constructor(
    private readonly account: Account,
    private readonly knownPeers: ReadonlySet<`${string}:${number}`>,
    private readonly metadataManager: MetadataManager,
    private readonly nodeConfig: Config['node'],
    private readonly peers: PeerMap,
    private readonly utpSocket: null | UTPSocket,
    private readonly broker?: Broker,
  ) {}

  /** `configured` and `retry` log in to the broker at its configured address, also beside an ordinary connection. If that fails, only `retry` opens an ordinary one there, so that announcements do not cause more requests. `configured` also logs in if another address leads to the broker. */
  public async dial(hostname: `${string}:${number}`, preferTransport: 'TCP' | 'UTP', trace: Trace, login: 'configured' | 'ordinary' | 'retry' | Stranger): Promise<false | Socket> {
    trace.step(`[PEERS][CONNECT] Creating socket to ${hostname} (prefer ${preferTransport})`)
    const normalizedHostname = normalizeHostname(hostname)
    const isBroker = (login === 'configured' || login === 'retry') && hostname === this.broker?.hostname && !this.peers.broker
    const refusal = isBroker ? undefined : this.refuseHostname(normalizedHostname)
    if (refusal) {
      trace.step(`[PEERS][CONNECT] ${refusal}`)
      return trace.softFail(refusal)
    }

    trace.step(`[PEERS][CONNECT] Authenticating ${normalizedHostname} using ${preferTransport}`)
    const stranger = typeof login === 'object' ? login : undefined
    const identity = isBroker ? await this.askBroker(hostname, preferTransport, trace) : await authenticatePeer(hostname, preferTransport, trace, stranger?.ask)
    if (Array.isArray(identity)) {
      trace.step(`[PEERS][CONNECT] Authentication failed for ${normalizedHostname} (${preferTransport}): ${identity[1]}`)
      return trace.softFail(identity[1])
    }

    if (isBroker || (login === 'configured' && identity.address === this.brokerAddress && !this.peers.has(identity.address))) {
      if (this.isLoggingIn || (!isBroker && !this.aliasLogins.take(normalizedHostname))) return trace.softFail('[PEERS] Already logging in to the RTC broker, or did so for another address within the last minute')
      const socket = await this.logInToBroker(identity, trace)
      if (socket || (isBroker && login !== 'retry')) return socket ?? trace.softFail('RTC broker handshake failed')
    }
    const identityRefusal = this.refuseIdentity(normalizedHostname, identity, stranger)
    if (identityRefusal) {
      trace.step(`[PEERS][CONNECT] ${identityRefusal}`)
      return trace.softFail(identityRefusal)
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

  /**
   * Asks the configured address which account the broker is. Nothing else decides that, and no earlier answer is used, because another account can take the address over.
   * The broker goes by the hostname that it advertises only if that leads to the same account, because it could advertise the one of another peer.
   */
  private async askBroker(via: `${string}:${number}`, preferTransport: 'TCP' | 'UTP', trace: Trace): Promise<[number, string] | Identity> {
    this.brokerAddress ??= null
    const answer = await askHost(via, trace)
    if (Array.isArray(answer)) return answer
    try {
      const proof = verifyServer(answer, answer.hostname, trace)
      if (proof !== true) return proof
    } catch { return [500, 'Malformed signature'] }
    if (answer.address === this.account.address) return [500, 'Not connecting to self']
    this.brokerAddress = answer.address
    authenticatedPeers.delete(via)
    const identity = await authenticatePeer(via, preferTransport, trace, async (host, hostTrace) => host === via ? answer : await askHost(host, hostTrace))
    return Array.isArray(identity) || identity.address !== answer.address ? { ...answer, hostname: via } : identity
  }

  private isOwnHostname(hostname: `${string}:${number}`): boolean {
    const { hostname: ownHostname, ip, port } = this.nodeConfig
    return hostname === `${ownHostname}:${port}` || hostname === `${ip}:${port}`
  }

  /** Logs in at the configured address, whatever address led to the broker. The login fails if another account answers there. */
  private async logInToBroker(identity: Identity, trace: Trace): Promise<Socket | undefined> {
    if (!this.broker) return undefined
    const loginTrace = trace.child(`[PEERS] RTC broker login to ${identity.address} at ${this.broker.hostname}`)
    this.isLoggingIn = true
    try {
      const socket = await WebSocketClient.init({ ...identity, bio: identity.bio }, this.account, this.nodeConfig, this.broker.profile.plugins, loginTrace, this.broker)
      trace.success()
      return socket
    } catch {
      loginTrace.softFail('RTC broker handshake failed')
      return undefined
    } finally {
      this.isLoggingIn = false
    }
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
