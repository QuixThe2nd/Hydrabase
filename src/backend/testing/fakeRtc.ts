import { randomBytes } from 'node:crypto'

import type { RtcConnection } from '../networking/rtc/connection'

/** WebRTC without a network. The two sides find each other by the fingerprints in their descriptions. */
interface FakeRtc {
  /** What the other side is said to have proved. Change it to play a broker that swaps certificates. */
  describeCertificate: (fingerprint: string) => string
  readonly find: (sdp: string) => FakeConnection | undefined
  isBlocked: boolean
  /** Whether no side learns an address of its own, as in a browser without a STUN server. */
  isHidden: boolean
  readonly open: () => RtcConnection
  readonly openedCount: number
}

const readFingerprint = (sdp: string) => /a=fingerprint:sha-256 (?<value>\S+)/u.exec(sdp)?.groups?.['value'] ?? ''
const nothingBuffered = () => 0

class FakeConnection implements RtcConnection {
  readonly buffered = nothingBuffered
  readonly fingerprint = randomBytes(32).toString('hex').toUpperCase().match(/../gu)?.join(':') ?? ''
  private closed = false
  private readonly closes: (() => void)[] = []
  private readonly messages: ((message: unknown) => void)[] = []
  private opened = false
  private readonly opens: ((remoteFingerprint: string | undefined) => void)[] = []

  private other: FakeConnection | undefined

  constructor(private readonly network: FakeRtc) {}

  readonly accept = (answer: string) => {
    this.other = this.network.find(answer)
    const { other } = this
    if (!this.network.isBlocked && other?.other === this) queueMicrotask(() => {
      for (const side of [this, other]) side.opened = true
      for (const side of [this, other]) for (const handler of side.opens) handler(side.other && this.network.describeCertificate(side.other.fingerprint))
    })
    return Promise.resolve()
  }

  readonly close = () => {
    if (this.closed) return
    this.closed = true
    for (const handler of this.closes) handler()
    this.other?.close()
  }

  readonly describe = (offer?: string) => {
    if (offer) this.other = this.network.find(offer)
    const candidates = this.network.isHidden ? [] : ['a=candidate:1 1 UDP 1 11.0.0.1 2000 typ host']
    return Promise.resolve([`a=fingerprint:sha-256 ${this.fingerprint}`, 'a=ice-ufrag:abcd', `a=ice-pwd:${'a'.repeat(22)}`, ...candidates].join('\r\n'))
  }

  readonly isOpen = () => this.opened && !this.closed
  readonly onClose = (handler: () => void) => { this.closes.push(handler) }
  readonly onMessage = (handler: (message: unknown) => void) => { this.messages.push(handler) }
  readonly onOpen = (handler: (remoteFingerprint: string | undefined) => void) => { this.opens.push(handler) }

  readonly send = (text: string) => {
    queueMicrotask(() => { if (this.other?.isOpen()) for (const handler of this.other.messages) handler(text) })
  }
}

export const createFakeRtc = (): FakeRtc => {
  const connections = new Map<string, FakeConnection>()
  const rtc: FakeRtc = {
    describeCertificate: fingerprint => fingerprint,
    find: sdp => connections.get(readFingerprint(sdp)),
    isBlocked: false,
    isHidden: false,
    open: () => {
      const connection = new FakeConnection(rtc)
      connections.set(connection.fingerprint, connection)
      return connection
    },
    get openedCount() { return connections.size },
  }
  return rtc
}
