import type { DataChannel, PeerConnection } from 'node-datachannel'

import z from 'zod'

import type { Identity, Socket } from '../../../types/hydrabase'
import type { Account } from '../../crypto/Account'
import type { RtcOptions } from './options'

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
  private readonly channel: DataChannel
  private closed = false
  private readonly closes: (() => void)[] = []
  private localFingerprint = ''
  private readonly messages: ((text: string) => void)[] = []
  private remoteFingerprint = ''
  private verified?: Identity

  constructor(private readonly pc: PeerConnection, private readonly route: Route, private readonly local: boolean) {
    this.channel = pc.createDataChannel('hydrabase', { id: 0, negotiated: true, unordered: false })
    this.channel.onClosed(this.close)
    this.channel.onError(this.close)
    pc.onDataChannel(this.close)
    pc.onStateChange(state => {
      if (['closed', 'disconnected', 'failed'].includes(state)) this.close()
    })
  }

  static async create(options: RtcOptions, route: Route) {
    // Platform-specific native prebuild: unsupported hosts must still run WS and uTP.
    const rtc = await import('node-datachannel')
    const pc = new rtc.PeerConnection('hydrabase', {
      ...(options.loopbackOnly ? { bindAddress: '127.0.0.1' } : {}),
      disableAutoNegotiation: true, disableFingerprintVerification: false,
      enableIceTcp: false, iceServers: options.iceServers ?? [], maxMessageSize: MAX_MESSAGE,
    })
    try { return new RtcSocket(pc, route, Boolean(options.loopbackOnly)) }
    catch (error) { pc.close(); throw error }
  }

  readonly close = () => {
    if (this.closed) return
    this.closed = true
    this.channel.close()
    this.pc.close()
    for (const handler of this.closes.splice(0)) handler()
    this.messages.length = 0
  }

  onClose(handler: () => void) { this.closes.push(handler) }
  onMessage(handler: (text: string) => void) { this.messages.push(handler) }

  send(text: string) {
    if (this.closed) return
    try {
      const bytes = Buffer.byteLength(text)
      if (!this.channel.isOpen() || bytes > MAX_MESSAGE || bytes + this.channel.bufferedAmount() > MAX_MESSAGE * 2) this.close()
      else this.channel.sendMessage(text)
    } catch { this.close() }
  }

  setRemote(input: unknown, type: 'answer' | 'offer') {
    if (this.remoteFingerprint) throw new Error('Duplicate RTC description')
    const sdp = remoteSdp(input, type, this.local)
    this.remoteFingerprint = describeIce(sdp, this.local).fingerprint
    this.pc.setRemoteDescription(sdp, type)
  }

  start(account: Account, own: Profile, publish: (ice: Ice) => void, accept: () => void, offer?: unknown) {
    this.pc.onGatheringStateChange(state => {
      if (this.closed || state !== 'complete' || this.localFingerprint) return
      try {
        const ice = describeIce(this.pc.localDescription()?.sdp ?? '', this.local)
        this.localFingerprint = ice.fingerprint
        publish(ice)
      } catch { this.close() }
    })
    this.channel.onOpen(() => {
      if (this.closed) return
      try {
        const actual = this.pc.remoteFingerprint()
        if (actual.algorithm !== 'sha-256' || actual.value !== this.remoteFingerprint || !this.localFingerprint) {
          this.close()
          return
        }
        const profile = Profile.parse(own)
        const text = channelText(this.route, this.localFingerprint, actual.value, profile)
        this.send(JSON.stringify({ profile, signature: sign(account, text) }))
      } catch { this.close() }
    })
    this.channel.onMessage(message => {
      if (this.closed) return
      if (typeof message !== 'string' || Buffer.byteLength(message) > (this.verified ? MAX_MESSAGE : 16384)) {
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
    if (offer !== undefined) this.setRemote(offer, 'offer')
    this.pc.setLocalDescription(offer === undefined ? 'offer' : 'answer')
  }
}
