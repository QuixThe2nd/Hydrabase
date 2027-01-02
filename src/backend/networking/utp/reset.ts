import type { UTPConnection, UTPSocket } from 'utp-socket'

// A packet of version 1 and type 3 (reset), as in BEP 29. Only the first byte and the connection id matter.
const RESET_HEADER = 0x31
const PACKET_SIZE = 20
const COPIES = 3
/** A connection sends again every 500 ms, so a peer that is still there has had about ten chances to confirm something. */
const CONFIRM_TIMEOUT_MS = 5_000

/**
 * Ends a connection at once on both sides. `destroy` only offers to end it: a peer that does not answer stays connected
 * in its own view, and refuses to be connected to. utp-socket understands resets, but has no function that sends one.
 */
export const resetConnection = (conn: UTPConnection, utpSocket: UTPSocket): void => {
  // The peer uses the same id for its next connection, which a second reset would end.
  if (conn._closed) return
  const packet = Buffer.alloc(PACKET_SIZE)
  packet.writeUInt8(RESET_HEADER, 0)
  packet.writeUInt16BE(conn._sendId, 2)
  // Nobody confirms a reset, and a peer up to version 0.1.10 that misses it stays cut off, so allow for lost packets.
  // All copies leave at once, before the peer can have dialled again.
  for (let i = 0; i < COPIES; i++) utpSocket.send(packet, 0, packet.length, conn.remotePort, conn.remoteAddress)
  // utp-socket knows a connection by its host and `_recvId`, which every dial from this socket shares. So a later dial to
  // another port of the same host takes the place of this connection, and would be forgotten together with it.
  const key = `${conn.remoteAddress}:${conn._recvId}`
  const newer = utpSocket._connections[key]
  if (newer && newer !== conn) conn.once('close', () => { if (!newer._closed) utpSocket._connections[key] = newer })
  conn._closing()
}

/**
 * Ends a connection once the peer has confirmed everything that is queued, however long that takes. `destroy` alone sends
 * the same packets again forever if the peer is gone, so this resets the connection when the peer stops confirming them.
 */
export const endConnection = (conn: UTPConnection, utpSocket: UTPSocket): void => {
  if (conn.writableEnded) return
  const getOldestUnconfirmed = () => conn._seq - conn._inflightPackets
  let oldest = getOldestUnconfirmed()
  conn.destroy()
  const watch = setInterval(() => {
    const isWaiting = !conn._closed && conn._inflightPackets > 0
    const hasProgress = getOldestUnconfirmed() !== oldest
    oldest = getOldestUnconfirmed()
    if (isWaiting && hasProgress) return
    clearInterval(watch)
    if (isWaiting) resetConnection(conn, utpSocket)
  }, CONFIRM_TIMEOUT_MS)
}
