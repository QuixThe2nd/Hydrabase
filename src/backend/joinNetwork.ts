import { error } from '../utils/log'

/**
 * Connects to known peers and announces this node, once the port request has finished. Peers verify a node by dialing it
 * back, so doing either sooner could get it rejected. A refused port does not stop it: the port may be forwarded
 * manually. Failures are logged and do not affect each other, so this is safe to leave running in the background.
 */
export const joinNetwork = async ({ announce, connectToPeers, portRequest }: {
  announce: () => Promise<unknown>
  connectToPeers: () => Promise<unknown>
  /** Must not reject. */
  portRequest: Promise<unknown>
}): Promise<void> => {
  await portRequest
  await Promise.all([
    connectToPeers().catch((err: unknown) => error('ERROR:', '[PEERS] Failed to connect to known peers', { err })),
    announce().catch((err: unknown) => error('ERROR:', '[DHT] Failed to announce node', { err })),
  ])
}
