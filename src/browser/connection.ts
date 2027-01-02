import type { RtcConnection } from '../backend/networking/rtc/connection'

import { CHANNEL } from '../backend/networking/rtc/connection'
import { findCandidates } from '../backend/networking/rtc/ice'

/** A server that does not answer would otherwise hold up addresses that are known already. */
const GATHERING_TIMEOUT_MS = 4_000
/** How long more may follow once there is an address of each kind, such as one for IPv6 or of a second network. */
const GRACE_PERIOD_MS = 150

const toFingerprint = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(':')

/** Hashes the certificate itself where the browser shows it. Elsewhere, browsers only open the channel for the fingerprint in the description. */
const readRemoteFingerprint = async (pc: RTCPeerConnection): Promise<string | undefined> => {
  const transport: Partial<Pick<RTCDtlsTransport, 'getRemoteCertificates'>> | undefined = pc.sctp?.transport
  const certificate = transport?.getRemoteCertificates?.()[0]
  if (certificate) return toFingerprint(new Uint8Array(await crypto.subtle.digest('SHA-256', certificate)))
  return /^a=fingerprint:sha-256 (?<value>\S+)/mu.exec(pc.currentRemoteDescription?.sdp ?? '')?.groups?.['value']
}

/**
 * Waits for the addresses that the servers give out: a public one for STUN and a relayed one for TURN. Browsers can go on looking long after those.
 * Only counts what the other side may get, because an IPv6 address that comes first is of no use without one for IPv4.
 */
const gatherCandidates = async (pc: RTCPeerConnection, iceServers: RTCIceServer[], closing: AbortSignal) => {
  const expected = iceServers.flatMap(({ urls }) => urls).map(url => /^turns?:/iu.test(url) ? 'relay' : 'srflx')
  const { promise, resolve } = Promise.withResolvers<undefined>()
  const end = () => resolve(undefined)
  const limit = setTimeout(end, GATHERING_TIMEOUT_MS)
  let grace: NodeJS.Timeout | undefined
  const check = () => {
    if (closing.aborted || pc.iceGatheringState === 'complete') end()
    else if (!grace && expected.length > 0) {
      const found = findCandidates(pc.localDescription?.sdp ?? '', false).map(({ type }) => type)
      if (expected.every(type => found.includes(type))) grace = setTimeout(end, GRACE_PERIOD_MS)
    }
  }
  const ended = new AbortController()
  for (const type of ['icecandidate', 'icegatheringstatechange']) pc.addEventListener(type, check, { signal: ended.signal })
  closing.addEventListener('abort', check, { signal: ended.signal })
  check()
  await promise
  ended.abort()
  clearTimeout(limit)
  clearTimeout(grace)
}

/** The WebRTC of the browser. */
export const openPageConnection = (iceServers: RTCIceServer[]): RtcConnection => {
  const pc = new RTCPeerConnection({ iceServers })
  const channel = pc.createDataChannel(CHANNEL.label, { id: CHANNEL.id, negotiated: true, ordered: true })
  const closing = new AbortController()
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
      closing.abort()
      channel.close()
      pc.close()
    },
    describe: async offer => {
      if (offer !== undefined) await pc.setRemoteDescription({ sdp: offer, type: 'offer' })
      await pc.setLocalDescription()
      await gatherCandidates(pc, iceServers, closing.signal)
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
    onRoute: handler => { pc.addEventListener('iceconnectionstatechange', () => { if (['completed', 'connected'].includes(pc.iceConnectionState)) handler() }) },
    send: text => { channel.send(text) },
  }
}
