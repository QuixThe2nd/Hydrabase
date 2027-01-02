import type { PeerConnection } from 'node-datachannel'

import type { RtcConnection } from './connection'
import type { RtcOptions } from './options'

import { CHANNEL } from './connection'
import { MAX_MESSAGE } from './ice'

const connect = (pc: PeerConnection): RtcConnection => {
  const channel = pc.createDataChannel(CHANNEL.label, { id: CHANNEL.id, negotiated: true, unordered: false })
  return {
    accept: async answer => { await Promise.resolve(pc.setRemoteDescription(answer, 'answer')) },
    buffered: () => channel.bufferedAmount(),
    close: () => {
      channel.close()
      pc.close()
    },
    describe: async offer => {
      const { promise, resolve } = Promise.withResolvers<string>()
      pc.onGatheringStateChange(state => { if (state === 'complete') resolve(pc.localDescription()?.sdp ?? '') })
      if (offer !== undefined) pc.setRemoteDescription(offer, 'offer')
      pc.setLocalDescription(offer === undefined ? 'offer' : 'answer')
      return await promise
    },
    isOpen: () => channel.isOpen(),
    onClose: handler => {
      channel.onClosed(handler)
      channel.onError(handler)
      pc.onDataChannel(handler)
      pc.onStateChange(state => { if (['closed', 'disconnected', 'failed'].includes(state)) handler() })
    },
    onMessage: handler => channel.onMessage(handler),
    onOpen: handler => channel.onOpen(() => {
      const { algorithm, value } = pc.remoteFingerprint()
      handler(algorithm === 'sha-256' ? value : undefined)
    }),
    onRoute: handler => pc.onIceStateChange(state => { if (['completed', 'connected'].includes(state)) handler() }),
    send: text => { channel.sendMessage(text) },
  }
}

export const openNodeConnection = async ({ iceServers = [], loopbackOnly }: RtcOptions): Promise<RtcConnection> => {
  // Platform-specific native prebuild: unsupported hosts must still run WS and uTP.
  const rtc = await import('node-datachannel')
  const pc = new rtc.PeerConnection('hydrabase', {
    ...(loopbackOnly ? { bindAddress: '127.0.0.1' } : {}),
    disableAutoNegotiation: true, disableFingerprintVerification: false,
    enableIceTcp: false, iceServers, maxMessageSize: MAX_MESSAGE,
  })
  try {
    return connect(pc)
  } catch (error) {
    pc.close()
    throw error
  }
}
