import type { Config, Identity, Socket } from '../../../types/hydrabase'
import type { Account } from '../../crypto/Account'

import { warn } from '../../../utils/log'
import { Trace } from '../../../utils/trace'
import { proveClient } from '../../protocol/HIP1_Identity'
import { signLoginProof } from '../../protocol/HIP1_Identity/loginProof'
import { EarlyMessages } from '../EarlyMessages'
import { fetchPeer } from '../peerFetch'
import { type Broker, clientLogin } from '../rtc/login'

export default class WebSocketClient implements Socket {
  private static readonly OPEN_TIMEOUT_MS = 30_000

  get rtcRole() { return this.broker ? 'broker' as const : undefined }
  private closeHandlers: (() => void)[] = []
  private readonly early: EarlyMessages
  private isOpened = false
  private messageHandlers: ((message: string) => void)[] = []
  private retryQueue: (() => void)[] = []
  private socket!: WebSocket

  private trace: Trace

  private constructor(
    public readonly identity: Identity,
    private readonly account: Account,
    private readonly node: Config['node'],
    private readonly localPlugins: string[],
    trace: Trace,
    private readonly onOpen: () => void,
    private readonly onFail: (error: Error) => void,
    private readonly broker?: Broker,
  ) {
    this.trace = trace
    this.early = new EarlyMessages(this.close)
    this._connect()
  }

  static init = (identity: Identity, account: Account, node: Config['node'], localPlugins: string[], trace: Trace, broker?: Broker): Promise<WebSocketClient> => new Promise<WebSocketClient>((res, rej) => {
    let settled = false
    const socket = new WebSocketClient(identity, account, node, localPlugins, trace, () => {
      if (settled) return
      settled = true
      res(socket)
    }, (error) => {
      if (settled) return
      settled = true
      rej(error)
    }, broker)
  })

  public readonly close = () => {
    this.early.drop()
    this.retryQueue = []
    this.socket.close()
  }

  public onClose(handler: () => void) {
    this.closeHandlers?.push(() => handler())
  }

  public onMessage(handler: (message: string) => void) {
    this.messageHandlers.push(handler)
    for (const message of this.early.take()) handler(message)
  }

  send(data: string) {
    if (this.isOpened) this.socket.send(data)
    else {
      warn('DEVWARN:', `[CLIENT] Cannot send to ${this.identity.username} ${this.identity.address} ws://${this.identity.hostname} - connection not open (readyState: ${this.socket.readyState}), queuing message`)
      this.retryQueue.push(() => this.socket.send(data))
    }
  }

  // eslint-disable-next-line max-lines-per-function
  private _connect() {
    this.trace.step('Connecting')
    const login = this.broker && clientLogin(this.account, this.identity.address, this.broker.profile)
    const path = login ? `/rtc/1/${this.account.address}/${login.nonce}` : ''
    const authHeaders = login ? {} : this.createLoginHeaders()
    const BunWebSocket = WebSocket as unknown as new (url: string, options: { headers: Record<string, string> }) => WebSocket
    this.socket = new BunWebSocket(`ws://${this.broker?.hostname ?? this.identity.hostname}${path}`, {
      headers: authHeaders,
    })
    const timeout = login ? 5000 : WebSocketClient.OPEN_TIMEOUT_MS
    const openTimeout = setTimeout(() => {
      if (!this.isOpened) {
        this.trace.step(`Connection timed out after ${timeout / 1000}s`)
        this.trace.softFail('Connection timed out')
        this.socket.close()
        this.onFail(new Error(`WebSocket connection timeout after ${timeout}ms`))
      }
    }, timeout)
    const ready = () => {
      clearTimeout(openTimeout)
      this.trace.step('Connected')
      this.trace.success()
      this.isOpened = true
      this._flushQueue()
      this.onOpen()
    }
    if (!login) this.socket.addEventListener('open', ready)
    this.socket.addEventListener('close', ev => {
      clearTimeout(openTimeout)
      const reason = ev.reason ?? 'Connection closed'
      const codeInfo = ev.code === 1000 ? '' : ` (code: ${ev.code})`
      this.trace.step(`Connection closed: ${reason}${codeInfo}`)
      this.trace.softFail(`${reason}${codeInfo}`)
      this.isOpened = false
      this.early.drop()
      if (ev.code !== 1000 || login) this.onFail(new Error(`${reason}${codeInfo}`))
      for (const handler of this.closeHandlers) handler()
    })
    this.socket.addEventListener('error', err => {
      clearTimeout(openTimeout)
      const errorMsg = (err as unknown as { message: string }).message
      this.trace.step(`Connection failed: ${errorMsg}`)
      this.trace.softFail(errorMsg)
      
      if (!login && (errorMsg.includes('Expected 101 status code') || errorMsg.includes('status code'))) {
        this._fetchRejectionReason()
      }
      
      this.isOpened = false
      this.onFail(new Error(errorMsg || 'WebSocket connection failed'))
    })
    this.socket.addEventListener('message', message => {
      if (login && !this.isOpened) {
        try {
          const answer = typeof message.data === 'string' && login.respond(message.data)
          if (answer === true) ready()
          else if (answer) {
            this.socket.send(answer)
            openTimeout.refresh()
          }
          else this.close()
        } catch { this.close() }
        return
      }
      if (this.messageHandlers.length === 0) this.early.hold(message.data)
      this.messageHandlers.forEach(handler => {
        handler(message.data)
      })
    })
  }
  
  private async _fetchRejectionReason() {
    try {
      const httpUrl = `http://${this.identity.hostname}`
      const authHeaders = this.createLoginHeaders()
      const response = await fetchPeer(httpUrl, {
        'Connection': 'upgrade',
        'Upgrade': 'websocket',
        ...authHeaders
      }).catch(() => null)
      
      if (response && response.ok === false) {
        const body = await response.text().catch(() => '')
        const rejectionMsg = `HTTP ${response.status} ${response.statusText}${body ? ` - ${body}` : ''}`
        this.trace.step(`Server rejected: ${rejectionMsg}`)
      }
    } catch {
      // Silently ignore fetch errors - this is just for debugging info
    }
  }
  
  private _flushQueue() {
    const queue = this.retryQueue.splice(0)
    for (const fn of queue) fn()
  }

  /** The proof names the address of the peer, because the peer may not know the hostname that it was dialled by. */
  private createLoginHeaders(): Record<string, string> {
    const headers = proveClient(this.account, this.node, this.identity.hostname, this.trace, this.localPlugins, true)
    return { ...headers, 'x-proof': signLoginProof(this.account, `${this.node.hostname}:${this.node.port}`, this.identity.address, this.trace) }
  }
}