/**
 * A WebRTC connection with one ordered, reliable data channel, as far as `RtcSocket` needs it.
 * Nodes run node-datachannel and browsers their own RTCPeerConnection.
 */
export interface RtcConnection {
  /** Takes the answer to the own offer. */
  readonly accept: (answer: string) => Promise<void>
  /** How many bytes wait to be sent. */
  readonly buffered: () => number
  readonly close: () => void
  /** The own description with its candidates, except for some that a page would have to wait long for: an answer to `offer`, or an offer without one. */
  readonly describe: (offer?: string) => Promise<string>
  readonly isOpen: () => boolean
  readonly onClose: (handler: () => void) => void
  /** Nothing arrives before the handler of `onOpen` has run. */
  readonly onMessage: (handler: (message: unknown) => void) => void
  /** `remoteFingerprint` is the SHA-256 fingerprint of the certificate that the other side has proved to own. */
  readonly onOpen: (handler: (remoteFingerprint: string | undefined) => void) => void
  /** Runs once the other side has answered on a direct way, which is before the channel opens. May run more than once. */
  readonly onRoute: (handler: () => void) => void
  readonly send: (text: string) => void
}

/** Both sides name the channel like this themselves, so neither accepts a channel that the other one opens. */
export const CHANNEL = { id: 0, label: 'hydrabase' } as const
