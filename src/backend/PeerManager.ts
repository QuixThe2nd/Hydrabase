/* eslint-disable max-lines */
import type { UTPSocket } from 'utp-socket'

import type { Config, MessageReadState, RuntimeConfigUpdate, Socket } from '../types/hydrabase'
import type { MessageEnvelope, Request, Response, SearchResult } from '../types/hydrabase-schemas'
import type { Account } from './crypto/Account'
import type { Repositories } from './db'
import type MetadataManager from './metadata'
import type { Ask } from './networking/http'
import type { RtcOptions } from './networking/rtc/options'
import type { MessageBatch, MessagePacket } from './protocol/HIP2_Messaging'

// @ts-expect-error: This is supported by bun
import VERSION from '../../VERSION' with { type: 'text' }
import { isFilmSearch } from '../types/hydrabase-schemas'
import { formatUptime, logContext, truncateAddress, warn } from '../utils/log'
import { Trace } from '../utils/trace'
import { BRANCH } from './branch'
import { buildFailureNotice, ConnectionFailures } from './ConnectionFailures'
import { authenticatedPeers, normalizeHostname } from './networking/authenticatedPeers'
import { Negotiation } from './networking/rtc/Negotiation'
import { isAllowedPeer, isPeerHostname } from './networking/utils'
import { Peer } from './Peer'
import { PeerDialer } from './PeerDialer'
import { PeerMap } from './PeerMap'
import { PeerMessages } from './PeerMessages'
import { type OwnAnswers, searchPeers } from './peerSearch'
import { USER_AGENT } from './protocol/HIP1_Identity'
import { Reconnects } from './Reconnects'
import { RuntimeSettingsManager } from './RuntimeSettingsManager'
import { type Stranger, StrangerDials } from './StrangerDials'
import { compareVersions, parseHydrabaseUserAgent } from './versioning'

const CURRENT_VERSION = VERSION.trim()
/** Saved peers are dialled one at a time on startup, and an unreachable one can take 10 seconds. */
const MAX_SAVED_PEERS = 50
const SWEEP_MS = 10_000
/** The API client is not a peer, so it has no address that could be saved or dialled. */
const API_HOSTNAME = 'API:0'
const warnIfPeerHasNewerBranchVersion = (peer: Peer): void => {
  const parsed = parseHydrabaseUserAgent(peer.userAgent)
  if (!parsed) return
  if (parsed.branch !== BRANCH) return

  const comparison = compareVersions(parsed.version, CURRENT_VERSION)
  if (comparison === null || comparison <= 0) return

  warn(
    'WARN:',
    `[PEERS] Newer version available on branch ${BRANCH}: local ${CURRENT_VERSION}, peer ${parsed.version} (${peer.username} ${peer.hostname})`,
  )
}

/** Keeps track of the connected peers and the API client, and decides what happens when one connects or is lost. */
export default class PeerManager {
  public readonly peers = new PeerMap()

  readonly rtc: Negotiation
  get apiPeer() {
    return this.peers.get('0x0')
  }
  get connectedPeers() {
    return this.peers.connected
  }

  get messageHistory(): MessageEnvelope[] {
    return this.messages.history
  }
  private readonly announcedByPeer = new Map<`0x${string}`, Set<`0x${string}`>>()
  private readonly announcedHostnamesByPeer = new Map<`0x${string}`, Set<`${string}:${number}`>>()
  private readonly apiConnectedHandlers: (() => void)[] = []
  private brokerHostname: `${string}:${number}` | undefined
  private readonly connectingPeers = new Set<`${string}:${number}`>()
  private readonly dataTransferHandlers: (() => void)[] = []
  private readonly dialer: PeerDialer
  private readonly knownPeers = new Set<`${string}:${number}`>()
  private readonly messages: PeerMessages
  private readonly peerConnectedHandlers: ((peer: Peer) => Promise<void> | void)[] = []
  private readonly peerDisconnectedHandlers: ((peer: Peer) => void)[] = []
  private readonly recentConnectionFailures = new ConnectionFailures()
  private readonly recentPeerAddresses = new Map<`${string}:${number}`, `0x${string}`>()
  private readonly reconnectAttempts = new Reconnects((hostname, trace) => this.reconnect(hostname, trace))
  private readonly strangerDials = new StrangerDials()

  constructor(
    private readonly account: Account, 
    private readonly metadataManager: MetadataManager, 
    private readonly repos: Repositories,
    private readonly runtimeSettings: RuntimeSettingsManager,
    private readonly search: <T extends Request['type']>(type: T, query: string, searchPeers?: boolean) => Promise<Response<T>>,
    public readonly nodeConfig: Config['node'],
    utpSocket: null | UTPSocket,
    readonly rtcOptions: RtcOptions = {},
  ) {
    const profile = { address: account.address, bio: nodeConfig.bio, plugins: metadataManager.installedPlugins.map(plugin => plugin.id), userAgent: USER_AGENT, username: nodeConfig.username }
    const broker = rtcOptions.via ? { hostname: rtcOptions.via, profile } : undefined
    this.dialer = new PeerDialer(account, this.knownPeers, metadataManager, nodeConfig, this.peers, utpSocket, broker)
    this.messages = new PeerMessages(account, this.peers)
    this.rtc = new Negotiation(account, profile, rtcOptions, this.peers, socket => {
      const trace = Trace.start('Authenticated RTC peer')
      if (this.addSocket(socket, trace)) trace.success()
    })
    setInterval(() => {
      this.messages.dropExpired()
      this.recentConnectionFailures.dropExpired()
    }, SWEEP_MS).unref?.()
  }

  public async add(_peer: `${string}:${number}` | Socket, trace: Trace, preferTransport = this.nodeConfig.preferTransport, login: 'configured' | 'ordinary' = 'configured'): Promise<boolean> {
    if (typeof _peer !== 'string') return this.addSocket(_peer, trace)

    const separatorIndex = _peer.lastIndexOf(':')
    if (separatorIndex === -1) return trace.fail('Invalid peer format')

    const hostname = _peer.slice(0, separatorIndex)
    const port = Number(_peer.slice(separatorIndex + 1))
    if (!Number.isInteger(port) || port <= 0 || port > 65535) return trace.fail('Invalid peer port')

    // Keep discovery constrained while allowing local development/test ports.
    if (!isAllowedPeer(hostname, port)) return trace.silentFail('Invalid port range')

    return await this.dialAndAdd(_peer, trace, preferTransport, login)
  }

  /** Asks hosts that an unproven connection from this IP address names, within the limits for all such connections. */
  public askFor(address: string): Ask {
    return this.strangerDials.from(address).ask
  }

  /** Whether a search has to go through the peers. Music searches always do, even without any peer. */
  public canAsk(type: Request['type']): boolean {
    return !isFilmSearch(type) || this.peers.connected.some(({ exchangesFilms }) => exchangesFilms)
  }

  /**
   * Connects to the host that somebody at the IP address `claimedBy` claimed to be, because a peer up to 0.1.10 cannot always prove that itself.
   * Anybody can claim to be any host, so this counts towards the same limits as `askFor`, and a host is not dialled at all while its peer is connected.
   */
  public connectBack(hostname: `${string}:${number}`, claimedBy: string): void {
    if (!isPeerHostname(hostname)) return
    const normalizedHostname = normalizeHostname(hostname)
    if (this.hasSatisfiedConnection(normalizedHostname)) return
    const trace = Trace.start(`[PEERS] Connecting back to ${normalizedHostname}`)
    this.dialAndAdd(normalizedHostname, trace, 'TCP', this.strangerDials.from(claimedBy)).catch((err: unknown) => trace.fail(err instanceof Error ? err.message : String(err)))
  }

  public createAndSendMessage(to: `0x${string}`, payload: string, trace: Trace): void {
    this.messages.createAndSend(to, payload, trace)
  }

  public getAnnouncedHostnames(announcerAddress: `0x${string}`): `${string}:${number}`[] {
    return [...this.announcedHostnamesByPeer.get(announcerAddress) ?? []]
  }

  public getAnnouncementConnections(announcedAddress: `0x${string}`): `0x${string}`[] {
    return [...this.announcedByPeer.get(announcedAddress) ?? []]
  }

  public getConfidence(address: `0x${string}`): number {
    return this.peers.get(address)?.historicConfidence ?? 0
  }

  public getMessageReadState(): MessageReadState {
    return this.repos.messageReadState.getByReader(this.account.address)
  }

  public getRuntimeConfig() {
    return this.runtimeSettings.getSnapshot()
  }

  public async handleConnectPeerRequest(hostname: `${string}:${number}`, apiPeer: Peer, nonce: number, trace: Trace): Promise<void> {
    trace.step(`[PEERS] API requesting connection to ${hostname} (nonce ${nonce})`)
    const fail = (message: string, stack: string, summary = message) => {
      this.recordConnectionFailure(hostname, message, stack)
      trace.fail(summary)
      apiPeer.sendConnectionError({ hostname, message, stack: trace.getFullTrace(), status: 500 }, nonce, trace)
    }
    try {
      if (await this.add(hostname, trace)) {
        trace.success()
        apiPeer.send({ nonce, refresh_ui: 'peer_connected' }, trace)
      } else fail('Failed to connect to peer', trace.getFullTrace(), 'Connection failed')
    } catch (error) {
      if (error instanceof Error) fail(error.message, error.stack ?? trace.getFullTrace())
      else fail(String(error), trace.getFullTrace())
    }
  }

  public async handleDiscoveredHostname(announcerAddress: `0x${string}`, announcedHostname: `${string}:${number}`, trace: Trace): Promise<void> {
    try {
      this.recordPeerAnnouncedHostname(announcerAddress, announcedHostname)

      const existingPeer = this.findConnectedPeer(normalizeHostname(announcedHostname))
      if (existingPeer) {
        this.recordPeerAnnouncement(existingPeer.address, announcerAddress)
        trace.step(`[PEERS] Already connected to discovered hostname ${announcedHostname}; recorded announcement only`)
        trace.success()
        return
      }

      // Any name but the configured one gets an ordinary login, which would take the place of the broker login.
      if (announcedHostname !== this.rtcOptions.via && this.isRetryingBroker(normalizeHostname(announcedHostname))) {
        trace.step(`[PEERS] Waiting to log in to broker ${announcedHostname} again; recorded announcement only`)
        trace.success()
        return
      }

      const success = await this.add(announcedHostname, trace)
      const announcedPeer = this.findConnectedPeer(normalizeHostname(announcedHostname))
      if (announcedPeer) this.recordPeerAnnouncement(announcedPeer.address, announcerAddress)

      if (!success && !announcedPeer) {
        trace.fail(`Failed to connect to discovered hostname ${announcedHostname}`)
        return
      }

      trace.success()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      trace.fail(message)
      throw error
    }
  }

  public handleMessage(packet: MessagePacket, peer: Peer, trace: Trace): void {
    this.messages.handle(packet, peer, trace)
  }

  public handleMessageBatch(batch: MessageBatch, peer: Peer, trace: Trace): void {
    this.messages.handleBatch(batch, peer, trace)
  }

  public readonly has = (address: `0x${string}`) => this.peers.has(address)

  public async loadCache(bootstrapPeers: string[], cachedPeers: `${string}:${number}`[]) {
    const connect = async (hostname: `${string}:${number}`, trace: Trace) => {
      try {
        await this.add(hostname, trace)
      } catch (err) {
        trace.fail(err instanceof Error ? err.message : String(err))
      }
    }
    const initial = new Set(bootstrapPeers)
    if (this.rtcOptions.via) initial.add(this.rtcOptions.via)
    await Promise.all([...initial].map(hostname => connect(hostname as `${string}:${number}`, Trace.start(`[PEERS] Connecting to bootstrap peer ${hostname}`))))
    // Older versions saved the API client as a peer.
    for (const hostname of cachedPeers) if (hostname && hostname !== API_HOSTNAME && !initial.has(hostname)) {
      await connect(hostname, Trace.start(`[PEERS] Connecting to cached peer ${hostname}`))
    }
  }

  public markMessageRead(conversationAddress: `0x${string}`, timestamp: number): void {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return
    this.repos.messageReadState.markRead(this.account.address, conversationAddress, timestamp)
  }

  public notifyDataTransfer(): void {
    this.dataTransferHandlers.forEach(handler => handler())
  }

  public onApiConnected(handler: () => void): void {
    this.apiConnectedHandlers.push(handler)
  }

  public onDataTransfer(handler: () => void): void {
    this.dataTransferHandlers.push(handler)
  }

  public onPeerConnected(handler: (peer: Peer) => Promise<void> | void): void {
    this.peerConnectedHandlers.push(handler)
  }

  public onPeerDisconnected(handler: (peer: Peer) => void): void {
    this.peerDisconnectedHandlers.push(handler)
  }

  /** Whether this address is connected, being connected, or waiting to be reconnected, so nobody else should dial it. */
  public ownsConnection(hostname: `${string}:${number}`): boolean {
    const normalizedHostname = normalizeHostname(hostname)
    return this.isRetryingBroker(normalizedHostname) || this.hasSatisfiedConnection(normalizedHostname) || this.reconnectAttempts.isScheduled(normalizedHostname)
  }

  public purgePeerCache(): void {
    this.repos.wsServer.replaceAll([])
    authenticatedPeers.clear()
    this.recentPeerAddresses.clear()
    this.recentConnectionFailures.clear()
    this.reconnectAttempts.clear()
    this.brokerHostname = undefined
  }

  public requestAll<T extends Request['type']>(formulas: Config['formulas'], request: Request & { type: T }, ownAnswers: Promise<OwnAnswers>, trace: Trace): Promise<Map<bigint, SearchResult[T]>> {
    return searchPeers(this.peers, formulas, request, ownAnswers, trace)
  }

  public sendRefreshUi(trace: Trace): number {
    const peer = this.apiPeer
    if (!peer) return 0
    peer.sendRefreshUi(trace)
    return 1
  }

  public updateRuntimeConfig(update: RuntimeConfigUpdate, updatedBy: string) {
    return this.runtimeSettings.update(update, updatedBy)
  }

  private addSocket(socket: Socket, trace: Trace): boolean {
    const { address, hostname, username } = socket.identity
    const existingPeer = address === '0x0' ? undefined : this.peers.get(address)
    if (existingPeer) {
      trace.step(`[PEERS] Duplicate socket for ${username} (${truncateAddress(address)}) ${hostname}; keeping existing connection`)
      try { socket.close() } catch { /* ignore close errors */ }
      return trace.softFail(`[PEERS] Already connected to peer ${existingPeer.username} ${existingPeer.address} ${existingPeer.hostname}`)
    }

    try {
      this.connectPeer(socket, trace)
      return true
    } catch (error) {
      const peer = this.peers.get(address)
      // Removed before its connection is closed, because losing a listed peer schedules a reconnect. Whoever dialled it decides about that.
      if (peer?.socket === socket) this.removePeer(peer)
      try { socket.close() } catch { /* ignore close errors */ }
      throw error
    }
  }

  /** Only an outbound broker login binds the configured route to the authenticated hostname. */
  private connectionHostnames(peer: Peer): [target: `${string}:${number}`, ...aliases: `${string}:${number}`[]] {
    const hostname = normalizeHostname(peer.hostname)
    const { via } = this.rtcOptions
    return via && via !== hostname && peer.socket.rtcRole === 'broker' ? [via, hostname] : [hostname]
  }

  private connectPeer(socket: Socket, trace: Trace): void {
    const { address, username } = socket.identity
    const peer = new Peer(socket, this, this.repos, this.metadataManager.installedPlugins, this.search)
    warnIfPeerHasNewerBranchVersion(peer)
    socket.onClose(() => logContext('PEERS', () => this.handleClose(peer)))

    const history = this.messages.getHistoryFor(address)
    this.peers.set(address, peer)
    if (address === '0x0') this.notifyApiConnected()
    else {
      this.rtc.connected(peer)
      if (!socket.rtcRole) this.syncPeerAnnouncements(peer, trace)
      this.notifyPeerConnected(peer)
      const connectTrace = Trace.start(`[PEERS] Sending connect message to ${username}`)
      this.createAndSendMessage(address, this.nodeConfig.connectMessage, connectTrace)
      connectTrace.success()
      if (!socket.accountOnly) this.savePeers()
    }
    if (socket.accountOnly) {
      this.messages.deliverTo(peer, history)
      return
    }
    const hostnames = this.connectionHostnames(peer)
    for (const hostname of hostnames) {
      this.knownPeers.add(hostname)
      this.recentPeerAddresses.set(hostname, address)
      if (address !== '0x0') this.notifyPeerOfRecentConnectionFailure(peer, hostname, trace)
    }
    this.messages.deliverTo(peer, history)
    // Last, because an attempt that fails before this must count, or the peer is dialled every 5 seconds forever.
    for (const hostname of hostnames) this.reconnectAttempts.cancel(hostname)
  }

  private async dialAndAdd(hostname: `${string}:${number}`, trace: Trace, preferTransport: 'TCP' | 'UTP', login: 'configured' | 'ordinary' | Stranger): Promise<boolean> {
    const connectionKey = normalizeHostname(hostname)
    if (this.connectingPeers.has(connectionKey)) return trace.softFail(`[PEERS] Already connecting to peer ${connectionKey}`)
    this.connectingPeers.add(connectionKey)
    try {
      const socket = await this.dialer.dial(hostname, preferTransport, trace, login)
      return socket && this.addSocket(socket, trace)
    } finally {
      this.connectingPeers.delete(connectionKey)
    }
  }

  private findConnectedPeer(normalizedHostname: `${string}:${number}`): Peer | undefined {
    return this.connectedPeers.find(peer => this.connectionHostnames(peer).includes(normalizedHostname))
  }

  private handleClose(peer: Peer): void {
    const uptime = formatUptime(peer.uptimeMs)
    const trace = Trace.start(`[PEERS] Peer disconnect: ${peer.username} (${truncateAddress(peer.address)})`)
    if (this.peers.get(peer.address) !== peer) {
      trace.step(`[PEERS] Ignoring stale close event for ${peer.username} (${truncateAddress(peer.address)})`)
      trace.success()
      return
    }
    trace.step(`- ${peer.username} (${truncateAddress(peer.address)}) disconnected after ${uptime}`)
    trace.success()

    this.removePeer(peer)
    if (peer.socket.accountOnly || peer.hostname === API_HOSTNAME) return
    const { via } = this.rtcOptions
    if (peer.socket.rtcRole === 'broker') this.brokerHostname = peer.hostname
    const [hostname] = this.connectionHostnames(peer)
    // Only the configured route leads back to broker login, so it is retried even if this was an ordinary connection to that broker.
    const target = via && hostname === this.brokerHostname ? via : hostname
    // Its earlier attempts no longer count, because the broker has been connected since.
    if (target !== hostname) this.reconnectAttempts.cancel(target)
    this.reconnectAttempts.schedule(target)
  }

  private hasSatisfiedConnection(normalizedHostname: `${string}:${number}`): boolean {
    if (this.connectingPeers.has(normalizedHostname)) return true
    const address = this.resolveKnownPeerAddress(normalizedHostname)
    return address !== undefined && this.has(address)
  }

  /** Whether the broker that advertises this address waits for its next login attempt, or for the result of one. */
  private isRetryingBroker(normalizedHostname: `${string}:${number}`): boolean {
    const { via } = this.rtcOptions
    return via !== undefined && normalizedHostname === this.brokerHostname && this.reconnectAttempts.has(via)
  }

  private notifyApiConnected(): void {
    for (const handler of this.apiConnectedHandlers) {
      try {
        handler()
      } catch (error) {
        warn('DEVWARN:', `[PEERS] onApiConnected handler failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }

  private notifyPeerConnected(peer: Peer): void {
    this.peerConnectedHandlers.forEach(handler => {
      Promise.try(handler, peer).catch(error => {
        warn('DEVWARN:', `[PEERS] onPeerConnected handler failed: ${error instanceof Error ? error.message : String(error)}`)
      })
    })
  }

  private notifyPeerOfRecentConnectionFailure(peer: Peer, normalizedHostname: `${string}:${number}`, trace: Trace): void {
    const failure = this.recentConnectionFailures.take(normalizedHostname)
    if (!failure) return
    this.createAndSendMessage(peer.address, buildFailureNotice(failure), trace)
    trace.step(`[PEERS] Sent reciprocal failed-connect notification to ${peer.username} (${truncateAddress(peer.address)}) for ${failure.hostname}`)
  }

  private async reconnect(hostname: `${string}:${number}`, trace: Trace): Promise<boolean> {
    // That dial can still fail. If it does not, it cancels the next attempt.
    if (this.connectingPeers.has(hostname)) return trace.softFail(`[PEERS] Already connecting to peer ${hostname}`)
    if (this.hasSatisfiedConnection(hostname)) trace.step(`[PEERS] Reconnect already satisfied for ${hostname}; skipping duplicate attempt`)
    else {
      this.knownPeers.delete(hostname)
      // A callback can name the configured host without ever having logged in as a broker.
      const login = hostname === this.rtcOptions.via && this.brokerHostname ? 'configured' : 'ordinary'
      const success = await this.add(hostname, trace, this.nodeConfig.preferTransport, login)
      if (!success && !this.hasSatisfiedConnection(hostname)) {
        this.recordConnectionFailure(hostname, 'Reconnection failed', trace.getFullTrace())
        return trace.fail('Reconnection failed')
      }
      if (!success) trace.step(`[PEERS] Reconnect resolved by existing connection for ${hostname}`)
    }
    trace.success()
    return true
  }

  /** Tells the peer that connecting to it failed: now if its address is known, otherwise once it connects. */
  private recordConnectionFailure(hostname: `${string}:${number}`, reason: string, stack: string): void {
    const normalizedHostname = normalizeHostname(hostname)
    const failure = this.recentConnectionFailures.record({ hostname: normalizedHostname, reason, stack, transport: this.nodeConfig.preferTransport })
    const address = this.resolveKnownPeerAddress(normalizedHostname)
    if (address) {
      const trace = Trace.start(`[PEERS] Emitting immediate failed-connect notification for ${normalizedHostname}`)
      this.createAndSendMessage(address, buildFailureNotice(failure), trace)
      trace.success()
      this.recentConnectionFailures.delete(normalizedHostname)
    }
    this.recentConnectionFailures.dropOldest()
  }

  private recordPeerAnnouncedHostname(announcerAddress: `0x${string}`, announcedHostname: `${string}:${number}`): void {
    if (announcerAddress === '0x0') return
    const hostnames = this.announcedHostnamesByPeer.get(announcerAddress) ?? new Set<`${string}:${number}`>()
    hostnames.add(normalizeHostname(announcedHostname))
    this.announcedHostnamesByPeer.set(announcerAddress, hostnames)
  }

  private recordPeerAnnouncement(announcedAddress: `0x${string}`, announcerAddress: `0x${string}`): void {
    if (announcedAddress === announcerAddress || announcerAddress === '0x0') return
    const announcers = this.announcedByPeer.get(announcedAddress) ?? new Set<`0x${string}`>()
    announcers.add(announcerAddress)
    this.announcedByPeer.set(announcedAddress, announcers)
  }

  private removePeer(peer: Peer): void {
    this.rtc.disconnected(peer)
    for (const handler of this.peerDisconnectedHandlers) {
      try {
        handler(peer)
      } catch (error) {
        warn('DEVWARN:', `[PEERS] onPeerDisconnected handler failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    // It stays an announcer of other peers, so that "Announced" data survives disconnections.
    this.announcedByPeer.delete(peer.address)
    this.announcedHostnamesByPeer.delete(peer.address)
    this.peers.delete(peer.address)
    for (const hostname of this.connectionHostnames(peer)) this.knownPeers.delete(hostname)
  }

  private resolveKnownPeerAddress(normalizedHostname: `${string}:${number}`): `0x${string}` | undefined {
    return this.findConnectedPeer(normalizedHostname)?.address
      ?? this.recentPeerAddresses.get(normalizedHostname)
      ?? authenticatedPeers.get(normalizedHostname)?.address
  }

  /** Moves the connected peers to the end of the saved list, so the offline ones that connected longest ago are dropped first. */
  private savePeers(): void {
    const routes = this.connectedPeers.filter(peer => !peer.socket.accountOnly).map(peer => this.connectionHostnames(peer))
    const connected = routes.map(([target]) => target)
    const active = new Set(routes.flat())
    const offline = this.repos.wsServer.getAll().filter(hostname => hostname !== API_HOSTNAME && !active.has(hostname))
    this.repos.wsServer.replaceAll([...offline, ...connected].slice(-MAX_SAVED_PEERS))
  }

  private syncPeerAnnouncements(peer: Peer, trace: Trace): void {
    const peersToSync = this.connectedPeers.filter(other => !other.socket.rtcRole && other.address !== peer.address)
    if (peersToSync.length === 0) return

    const syncTrace = trace.child(`[HIP3] Syncing ${peersToSync.length} peer announcement${peersToSync.length === 1 ? '' : 's'} for ${peer.username}`)
    for (const existingPeer of peersToSync) {
      existingPeer.sendPeerAnnouncement(peer.hostname, syncTrace)
      peer.sendPeerAnnouncement(existingPeer.hostname, syncTrace)
    }
    syncTrace.success()
  }
}
