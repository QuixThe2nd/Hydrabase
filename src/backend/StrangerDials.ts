import type { Auth } from './protocol/HIP1_Identity'

import { type Ask, askHost } from './networking/http'
import { canonicalizeHostname, getNetwork } from './networking/utils'
import { RecentDials } from './RecentDials'

/** Hosts that all strangers together can make this node contact within a minute. */
const MAX_HOSTS = 64
/** One stranger gets a small part of that, so that it cannot keep peers at other addresses out. */
const MAX_HOSTS_PER_STRANGER = 8
/** Ports of one machine. More than one stranger gets, so that it cannot keep the other peers behind an IP out. */
const MAX_PORTS_PER_MACHINE = 16

/** What this node may do because of somebody that has not proven who it is. */
export interface Stranger {
  /** Asks a host who it is, or returns what it answered to anybody within the last minute. */
  ask: Ask
  /** Whether this node may connect to a host now. If so, it may not again until a minute has passed. */
  mayConnectTo: (hostname: `${string}:${number}`) => boolean
}

interface Contact {
  answer?: Promise<[number, string] | Auth>
  isConnectedTo?: true
}

/**
 * Limits what strangers can make this node send to others, because anybody can claim to be any host.
 * A host is asked once a minute and connected to once a minute at most, whoever names it and however they write it.
 * Its answer is kept that long, so nobody can keep a peer out by naming it first.
 */
export class StrangerDials extends RecentDials {
  private readonly contacts = new Map<`${string}:${number}`, Contact>()

  constructor() {
    super(MAX_HOSTS)
  }

  /** Forgets the answer of a host along with when it was dialled. */
  public override delete(hostname: `${string}:${number}`): boolean {
    this.contacts.delete(hostname)
    return super.delete(hostname)
  }

  /** The stranger that connected from this IP address. */
  public from(address: string): Stranger {
    const network = getNetwork(address)
    return {
      ask: async (hostname, trace) => {
        const canonicalHostname = canonicalizeHostname(hostname)
        const contact = this.getContact(canonicalHostname, network)
        if (!contact) return [429, `Not asking ${hostname}, because of too many unproven connections`]
        if (contact.answer) trace.step(`[HTTP] Using the recent answer of ${canonicalHostname}`)
        contact.answer ??= askHost(canonicalHostname, trace)
        return await contact.answer
      },
      mayConnectTo: hostname => {
        const contact = this.getContact(canonicalizeHostname(hostname), network)
        if (!contact || contact.isConnectedTo) return false
        contact.isConnectedTo = true
        return true
      },
    }
  }

  /** Returns `undefined` if the host has not been contacted within the last minute, and may not be now. */
  private getContact(hostname: `${string}:${number}`, network: string): Contact | undefined {
    const machine = hostname.slice(0, hostname.lastIndexOf(':'))
    if (this.take(hostname, { [`from ${network}`]: MAX_HOSTS_PER_STRANGER, [`to ${machine}`]: MAX_PORTS_PER_MACHINE })) this.contacts.set(hostname, {})
    return this.contacts.get(hostname)
  }
}
