import type { Account } from '../backend/crypto/Account'
import type { RtcConnection } from '../backend/networking/rtc/connection'
import type { RoomProblem } from '../backend/networking/rtc/Introductions'
import type { RtcSocket } from '../backend/networking/rtc/RtcSocket'
import type { PagePeer } from './PagePeer'

import { Negotiation, type RtcPeer } from '../backend/networking/rtc/Negotiation'
import { type BrokerEvents, BrokerLink } from './BrokerLink'
import { PublicLinks } from './PublicLinks'

type Address = Account['address']

interface RoomOptions {
  readonly account: Account
  readonly brokers: string[]
  readonly name: string
  readonly openConnection: () => RtcConnection
  /** The IDs of the plugins, which directly connected pages get to know. */
  readonly plugins: string[]
  readonly relays: string[]
  readonly toPeer: (socket: RtcSocket) => PagePeer
  readonly trackers: string[]
  readonly warn: (message: string) => void
}

const PROBLEMS: Record<RoomProblem, string> = {
  full: 'The room is full at a broker, so it introduces no other pages.',
  unreachable: 'No direct connection to another page came about. Most networks need a STUN server in iceServers, and some need TURN.',
  unsupported: 'A broker does not answer a request for a room. Versions up to 0.1.11 know no rooms.',
}

/** Why this page cannot connect to others, if it cannot. Tries to open a connection, which contacts nobody yet. */
const findObstacle = (openConnection: () => RtcConnection): string | undefined => {
  if (!('subtle' in crypto)) return 'Browsers only allow that over HTTPS and on localhost'
  try {
    openConnection().close()
    return undefined
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

const warnOnce = (warn: RoomOptions['warn']) => {
  const reported = new Set<RoomProblem>()
  return (problem: RoomProblem) => {
    if (!reported.has(problem)) warn(PROBLEMS[problem])
    reported.add(problem)
  }
}

const connect = ({ account, brokers, name, openConnection, plugins, relays, toPeer, trackers, warn }: RoomOptions) => {
  const profile = { address: account.address, plugins, userAgent: 'Hydrabase/browser', username: 'Website' }
  const loggedIn = new Map<Address, RtcPeer>()
  const pages = new Map<Address, PagePeer>()
  const find = (address: Address) => pages.get(address) ?? loggedIn.get(address)

  const peers = { get: find, has: (address: Address) => find(address) !== undefined, values: () => [...pages.values(), ...loggedIn.values()] }
  const negotiation: Negotiation = new Negotiation(account, profile, { room: { name, onProblem: warnOnce(warn) } }, peers, openConnection, socket => {
    const page = toPeer(socket)
    if (find(page.address)) {
      socket.close()
      return
    }
    pages.set(page.address, page)
    socket.onClose(() => {
      pages.delete(page.address)
      negotiation.disconnected(page)
    })
    negotiation.connected(page)
  })

  const createEvents = (problem: string): BrokerEvents => ({
    onLogin: broker => {
      if (find(broker.address)) return false
      loggedIn.set(broker.address, broker)
      negotiation.connected(broker)
      return true
    },
    onLogout: broker => {
      loggedIn.delete(broker.address)
      negotiation.disconnected(broker)
    },
    onOutage: () => warn(`${problem}. Results come from this page and the pages it is connected to. It keeps trying.`),
    onSignal: (broker, message) => negotiation.receive(broker, message),
  })
  // Brokers learn no plugins, so that they never ask a page for films
  const brokerLinks = brokers.map(url => new BrokerLink(url, account, { ...profile, plugins: [] }, createEvents(`Cannot log in to the broker ${url}`)))

  const publicLinks = new PublicLinks({ createEvents, name, own: account.address, pages, relays, trackers })
  publicLinks.open().catch((e: unknown) => warn(`This page uses no trackers and relays: ${e instanceof Error ? e.message : String(e)}`))

  const close = () => {
    negotiation.shutdown()
    for (const link of [...brokerLinks, publicLinks]) link.close()
  }
  return { close, pages }
}

/** Connects the page directly to others in the same room, which it finds through the servers. Warns and returns nothing if the browser cannot do that. */
export const joinRoom = (options: RoomOptions) => {
  const obstacle = findObstacle(options.openConnection)
  if (!obstacle) return connect(options)
  options.warn(`This page cannot connect to others: ${obstacle}`)
  return undefined
}
