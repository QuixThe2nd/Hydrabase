import type { RtcConnection } from '../backend/networking/rtc/connection'

import { CHANNEL } from '../backend/networking/rtc/connection'

/** A STUN server that does not answer would otherwise hold up addresses that are known already. */
const GATHERING_TIMEOUT_MS = 4_000

const toFingerprint = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(':')

/** Hashes the certificate itself where the browser shows it. Elsewhere, browsers only open the channel for the fingerprint in the description. */
const readRemoteFingerprint = async (pc: RTCPeerConnection): Promise<string | undefined> => {
  const transport: Partial<Pick<RTCDtlsTransport, 'getRemoteCertificates'>> | undefined = pc.sctp?.transport
  const certificate = transport?.getRemoteCertificates?.()[0]
  if (certificate) return toFingerprint(new Uint8Array(await crypto.subtle.digest('SHA-256', certificate)))
  return /^a=fingerprint:sha-256 (?<value>\S+)/mu.exec(pc.currentRemoteDescription?.sdp ?? '')?.groups?.['value']
}

const gatherCandidates = async (pc: RTCPeerConnection) => {
  const { promise, resolve } = Promise.withResolvers<undefined>()
  const check = () => { if (pc.iceGatheringState === 'complete') resolve(undefined) }
  const timer = setTimeout(() => resolve(undefined), GATHERING_TIMEOUT_MS)
  pc.addEventListener('icegatheringstatechange', check)
  check()
  await promise
  clearTimeout(timer)
}

/** The WebRTC of the browser. */
export const openPageConnection = (iceServers: RTCIceServer[]): RtcConnection => {
  const pc = new RTCPeerConnection({ iceServers })
  const channel = pc.createDataChannel(CHANNEL.label, { id: CHANNEL.id, negotiated: true, ordered: true })
  const messageHandlers: ((message: unknown) => void)[] = []
  const openHandlers: ((remoteFingerprint: string | undefined) => void)[] = []
  /** What arrives before the handlers of `onOpen` have run. */
  let early: undefined | unknown[] = []
  const deliver = (message: unknown) => { for (const handler of messageHandlers) handler(message) }

  channel.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
    if (early) early.push(data)
    else deliver(data)
  })
  const open = (fingerprint: string | undefined) => {
    for (const handler of openHandlers) handler(fingerprint)
    const held = early ?? []
    early = undefined
    held.forEach(deliver)
  }
  channel.addEventListener('open', () => { readRemoteFingerprint(pc).then(open, () => open(undefined)) })

  return {
    accept: answer => pc.setRemoteDescription({ sdp: answer, type: 'answer' }),
    buffered: () => channel.bufferedAmount,
    close: () => {
      channel.close()
      pc.close()
    },
    describe: async offer => {
      if (offer !== undefined) await pc.setRemoteDescription({ sdp: offer, type: 'offer' })
      await pc.setLocalDescription()
      await gatherCandidates(pc)
      return pc.localDescription?.sdp ?? ''
    },
    isOpen: () => channel.readyState === 'open',
    onClose: handler => {
      channel.addEventListener('close', handler)
      channel.addEventListener('error', handler)
      pc.addEventListener('datachannel', handler)
      pc.addEventListener('connectionstatechange', () => { if (['closed', 'disconnected', 'failed'].includes(pc.connectionState)) handler() })
    },
    onMessage: handler => { messageHandlers.push(handler) },
    onOpen: handler => { openHandlers.push(handler) },
    send: text => { channel.send(text) },
  }
}
