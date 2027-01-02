import type { RtcPeer } from './Negotiation'
import type { Signal } from './signals'

/** How many others a member is introduced to when it joins, and again when that many are no longer left. */
export const WANTED_LINKS = 4
/** How many others a member can be introduced to, because newer ones need somebody too. */
export const MAX_LINKS = 8
const MAX_MEMBERS = 256
const MAX_TOTAL_MEMBERS = 1024

interface Member { readonly links: Set<RtcPeer>; readonly room: Map<RtcPeer, Member> }

/** What a broker knows about rooms. Everybody can join one, so each member only learns about a few others. */
export class Rooms {
  private readonly members = new Map<RtcPeer, Member>()
  private readonly rooms = new Map<string, Map<RtcPeer, Member>>()

  constructor(private readonly send: (peer: RtcPeer, signal: Signal) => void) {}

  areLinked(a: RtcPeer, b: RtcPeer) { return this.members.get(a)?.links.has(b) ?? false }

  clear() {
    this.members.clear()
    this.rooms.clear()
  }

  has(peer: RtcPeer) { return this.members.has(peer) }

  /** A connection stays in the first room that it joins. */
  join(peer: RtcPeer, name: string) {
    if (this.members.has(peer)) return
    const room = this.rooms.get(name) ?? new Map<RtcPeer, Member>()
    if (room.size >= MAX_MEMBERS || this.members.size >= MAX_TOTAL_MEMBERS) {
      this.send(peer, { kind: 'full', room: name })
      return
    }
    const member: Member = { links: new Set(), room }
    this.rooms.set(name, room)
    this.members.set(peer, member)
    room.set(peer, member)
    this.send(peer, { kind: 'joined', room: name })
    this.introduce(peer, member)
  }

  leave(peer: RtcPeer) {
    const member = this.members.get(peer)
    if (!member) return
    const { links, room } = member
    this.members.delete(peer)
    room.delete(peer)
    if (room.size === 0) for (const [name, { size }] of this.rooms) if (size === 0) this.rooms.delete(name)
    for (const other of links) {
      const neighbour = room.get(other)
      if (!neighbour) continue
      neighbour.links.delete(peer)
      this.send(other, { address: peer.address, kind: 'left' })
      this.introduce(other, neighbour)
    }
  }

  /** Prefers members that know the fewest others, so that no part of the room is cut off. */
  private introduce(peer: RtcPeer, { links, room }: Member) {
    if (links.size >= WANTED_LINKS) return
    const others = [...room].filter(([other, member]) => other !== peer && !links.has(other) && member.links.size < MAX_LINKS)
    others.sort(([, a], [, b]) => a.links.size - b.links.size)
    for (const [other, member] of others.slice(0, WANTED_LINKS - links.size)) {
      links.add(other)
      member.links.add(peer)
      this.send(peer, { address: other.address, kind: 'available' })
      this.send(other, { address: peer.address, kind: 'available' })
    }
  }
}
