import type { UTPConnection, UTPSocket } from 'utp-socket'

// A packet of version 1 and type 3 (reset), as in BEP 29. Only the first byte and the connection id matter.
const RESET_HEADER = 0x31
const PACKET_SIZE = 20
const COPIES = 3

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
  conn._closing()
}
