import z from 'zod'

import type { Identity, Socket } from '../../../types/hydrabase'
import type { Account } from '../../crypto/Account'
import type { RtcConnection } from './connection'

import { utf8Length } from '../../../utils/utf8Length'
import { describeIce, type Ice, MAX_MESSAGE, remoteSdp } from './ice'
import { accountIdentity, Profile, sign, verify } from './login'
import { channelText, reverse, type Route } from './signals'

const Proof = z.strictObject({ profile: Profile, signature: z.string().max(8192) })

/** One negotiated SCTP stream. Until the first frame authenticates the DTLS channel it is not a peer. */
export class RtcSocket implements Socket {
  readonly accountOnly = true
  readonly rtcRole = 'direct'
  get identity() {
    if (!this.verified) throw new Error('Unauthenticated RTC socket')
    return this.verified
  }
  private closed = false
  private readonly closes: (() => void)[] = []
  private localFingerprint = ''
  private readonly messages: ((text: string) => void)[] = []
  private remoteFingerprint = ''
  private verified?: Identity

  constructor(private readonly connection: RtcConnection, private readonly route: Route, private readonly local: boolean) {
    connection.onClose(() => this.close())
  }

  async accept(answer: unknown): Promise<void> {
    await this.connection.accept(this.readRemote(answer, 'answer'))
  }

  readonly close = () => {
    if (this.closed) return
    this.closed = true
    this.connection.close()
    for (const handler of this.closes.splice(0)) handler()
    this.messages.length = 0
  }

  /** What the other side needs to connect. Closes instead if this side has nothing that it could reach. */
  async describe(offer?: unknown): Promise<Ice | undefined> {
    const sdp = await this.connection.describe(offer === undefined ? undefined : this.readRemote(offer, 'offer'))
    if (this.closed) return undefined
    try {
      const ice = describeIce(sdp, this.local)
      this.localFingerprint = ice.fingerprint
      return ice
    } catch {
      this.close()
      return undefined
    }
  }

  onClose(handler: () => void) { this.closes.push(handler) }
  onMessage(handler: (text: string) => void) { this.messages.push(handler) }

  send(text: string) {
    if (this.closed) return
    try {
      const bytes = utf8Length(text)
      if (!this.connection.isOpen() || bytes > MAX_MESSAGE || bytes + this.connection.buffered() > MAX_MESSAGE * 2) this.close()
      else this.connection.send(text)
    } catch { this.close() }
  }

  /**
   * Call this before `describe`. `accept` runs once the other side has proved its account on this very channel.
   * `progress` runs whenever this gets closer to that.
   */
  start(account: Account, own: Profile, accept: () => void, progress: (step: 'channel' | 'route') => void) {
    this.connection.onRoute(() => progress('route'))
    this.connection.onOpen(remoteFingerprint => {
      if (this.closed) return
      try {
        if (!remoteFingerprint || remoteFingerprint !== this.remoteFingerprint || !this.localFingerprint) {
          this.close()
          return
        }
        progress('channel')
        const profile = Profile.parse(own)
        const text = channelText(this.route, this.localFingerprint, remoteFingerprint, profile)
        this.send(JSON.stringify({ profile, signature: sign(account, text) }))
      } catch { this.close() }
    })
    this.connection.onMessage(message => {
      if (this.closed) return
      if (typeof message !== 'string' || utf8Length(message) > (this.verified ? MAX_MESSAGE : 16384)) {
        this.close()
        return
      }
      if (this.verified) {
        for (const handler of this.messages) handler(message)
        return
      }
      try {
        const { profile, signature } = Proof.parse(JSON.parse(message))
        const text = channelText(reverse(this.route), this.remoteFingerprint, this.localFingerprint, profile)
        if (profile.address !== this.route.to || !verify(profile.address, text, signature)) this.close()
        else {
          this.verified = accountIdentity(profile)
          accept()
        }
      } catch { this.close() }
    })
  }

  private readRemote(input: unknown, type: 'answer' | 'offer'): string {
    if (this.remoteFingerprint) throw new Error('Duplicate RTC description')
    const sdp = remoteSdp(input, type, this.local)
    this.remoteFingerprint = describeIce(sdp, this.local).fingerprint
    return sdp
  }
}
