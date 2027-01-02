import type { RtcConnection } from '../networking/rtc/connection'
import type { RtcSocket } from '../networking/rtc/RtcSocket'

import { Account, generatePrivateKey } from '../crypto/Account'
import { Negotiation, type RtcPeer, SIGNAL_PREFIX } from '../networking/rtc/Negotiation'
import { Signal } from '../networking/rtc/signals'
import { createFakeRtc } from './fakeRtc'
import { wire } from './rtcPeers'

type Address = Account['address']

const read = (text: string) => Signal.parse(JSON.parse(text.slice(SIGNAL_PREFIX.length)))
const createProfile = (address: Address) => ({ address, plugins: [], userAgent: 'Hydrabase/test', username: 'Visitor' })

/** The side of a page that does not depend on a broker. */
const createMember = (room: string, own: Account, open: () => RtcConnection) => {
  const connections: RtcConnection[] = []
  const peers = new Map<Address, RtcPeer>()
  const direct = new Map<Address, RtcSocket>()
  const problems: string[] = []
  const openConnection = () => {
    const connection = open()
    connections.push(connection)
    return connection
  }
  const negotiation: Negotiation = new Negotiation(own, createProfile(own.address), { room: { name: room, onProblem: problem => { problems.push(problem) } } }, peers, openConnection, socket => {
    const peer = { address: socket.identity.address as Address, socket }
    peers.set(peer.address, peer)
    direct.set(peer.address, socket)
    socket.onClose(() => {
      peers.delete(peer.address)
      direct.delete(peer.address)
      negotiation.disconnected(peer)
    })
  })
  return { connections, direct, negotiation, peers, problems }
}

/** A broker and the pages that are connected to it, with the real handshake between them. */
export const createRoomNetwork = ({ knowsRooms = true } = {}) => {
  const rtc = createFakeRtc()
  const account = new Account(generatePrivateKey())
  const clients = new Map<Address, RtcPeer>()
  const broker = new Negotiation(account, createProfile(account.address), { broker: knowsRooms }, clients, rtc.open, () => undefined)
  /** What pages say to each other through the broker, and how many ms that takes. */
  const signals = { delayMs: 0, sent: [] as Signal[] }

  const sendToBroker = (from: Address, text: string) => {
    const arrive = () => {
      const client = clients.get(from)
      if (client) broker.receive(client, text)
    }
    const signal = read(text)
    const isBetweenPages = signal.kind === 'hello' || signal.kind === 'ice'
    if (isBetweenPages) signals.sent.push(signal)
    if (isBetweenPages && signals.delayMs > 0) setTimeout(arrive, signals.delayMs)
    else arrive()
  }

  const createPage = (room: string, own = new Account(generatePrivateKey())) => {
    const { connections, direct, negotiation, peers, problems } = createMember(room, own, rtc.open)
    const brokerPeer: RtcPeer = { address: account.address, socket: { close: () => undefined, rtcRole: 'broker', send: text => { sendToBroker(own.address, text) } } }
    const client: RtcPeer = { address: own.address, socket: { close: () => undefined, rtcRole: 'client', send: text => { negotiation.receive(brokerPeer, text) } } }
    const enter = () => {
      peers.set(account.address, brokerPeer)
      clients.set(own.address, client)
      negotiation.connected(brokerPeer)
    }
    const leaveBroker = () => {
      clients.delete(own.address)
      peers.delete(account.address)
      broker.disconnected(client)
      negotiation.disconnected(brokerPeer)
    }
    return { account: own, brokerPeer, connections, direct, enter, leaveBroker, negotiation, problems }
  }

  /** Enters a room as somebody who does nothing but what the test does in its name. */
  const createStranger = (room: string, own: Account) => {
    const received: Signal[] = []
    const client: RtcPeer = { address: own.address, socket: { close: () => undefined, rtcRole: 'client', send: text => { received.push(read(text)) } } }
    clients.set(own.address, client)
    const send = (signal: Signal) => broker.receive(client, wire(signal))
    send({ kind: 'join', room })
    return { received, send }
  }

  return { account, createPage, createStranger, rtc, signals }
}
