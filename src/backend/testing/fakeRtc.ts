import { randomBytes } from 'node:crypto'

import type { RtcConnection } from '../networking/rtc/connection'

/** WebRTC without a network. The two sides find each other by the fingerprints in their descriptions. */
export interface FakeRtc {
  readonly delays: Delays
  /** What the other side is said to have proved. Change it to play a broker that swaps certificates. */
  describeCertificate: (fingerprint: string) => string
  readonly find: (sdp: string) => FakeConnection | undefined
  isBlocked: boolean
  /** Whether no side learns an address of its own, as in a browser without a STUN server. */
  isHidden: boolean
  readonly open: () => RtcConnection
  readonly openedCount: number
}

/** How many ms each step takes once the one before it is done. One that takes `Infinity` never comes about. */
interface Delays { channel: number; message: number; route: number }

const readFingerprint = (sdp: string) => /a=fingerprint:sha-256 (?<value>\S+)/u.exec(sdp)?.groups?.['value'] ?? ''
const nothingBuffered = () => 0
const runAfter = (ms: number, step: () => void) => {
  if (ms === 0) queueMicrotask(step)
  else if (ms < Infinity) setTimeout(step, ms)
}

class FakeConnection implements RtcConnection {
  readonly buffered = nothingBuffered
  readonly fingerprint = randomBytes(32).toString('hex').toUpperCase().match(/../gu)?.join(':') ?? ''
  private closed = false
  private readonly closes: (() => void)[] = []
  private hasRoute = false
  private readonly messages: ((message: unknown) => void)[] = []
  private opened = false
  private readonly opens: ((remoteFingerprint: string | undefined) => void)[] = []
  private other: FakeConnection | undefined
  private readonly routes: (() => void)[] = []

  constructor(private readonly network: FakeRtc) {}

  readonly accept = (answer: string) => {
    this.other = this.network.find(answer)
    const { other } = this
    if (this.network.isBlocked || other?.other !== this) return Promise.resolve()
    const sides = [this, other]
    const next = (ms: number, step: () => void) => runAfter(ms, () => { if (!sides.some(({ closed }) => closed)) step() })
    const { channel, route } = this.network.delays
    next(route, () => {
      for (const side of sides) side.hasRoute = true
      for (const side of sides) for (const handler of side.routes) handler()
      next(channel, () => {
        for (const side of sides) side.opened = true
        for (const side of sides) for (const handler of side.opens) handler(side.other && this.network.describeCertificate(side.other.fingerprint))
      })
    })
    return Promise.resolve()
  }

  /** The other side only notices if there is a route to it. */
  readonly close = () => {
    if (this.closed) return
    this.closed = true
    for (const handler of this.closes) handler()
    if (this.hasRoute) this.other?.close()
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
  readonly onRoute = (handler: () => void) => { this.routes.push(handler) }

  readonly send = (text: string) => {
    runAfter(this.network.delays.message, () => { if (this.other?.isOpen()) for (const handler of this.other.messages) handler(text) })
  }
}

export const createFakeRtc = (): FakeRtc => {
  const connections = new Map<string, FakeConnection>()
  const rtc: FakeRtc = {
    delays: { channel: 0, message: 0, route: 0 },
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
