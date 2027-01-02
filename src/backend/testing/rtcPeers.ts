import type { Signal } from '../networking/rtc/signals'

import { createRemotePeer, type RemotePeer } from './peerManager'

/** A peer that is logged in for signalling, and the signals that the node has sent it. */
export interface SignallingPeer extends RemotePeer { signals: Signal[] }

export const wire = (signal: Signal) => `RTC1 ${JSON.stringify(signal)}`

export const remote = (name: string, role: 'broker' | 'client'): SignallingPeer => {
  const peer = createRemotePeer(name)
  const signals: Signal[] = []
  const { send } = peer.socket
  Object.assign(peer.socket, { rtcRole: role, send(text: string) {
    if (text.startsWith('RTC1 ')) signals.push(JSON.parse(text.slice(5)))
    else send(text)
  } })
  return { ...peer, signals }
}
