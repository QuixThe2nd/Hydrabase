import * as z from 'zod'

import type { Account } from '../backend/crypto/Account'
import type { RtcPeer } from '../backend/networking/rtc/Negotiation'

import { clientLogin, type Profile } from '../backend/networking/rtc/login'
import { type Line, ServerLink } from './ServerLink'

export interface BrokerEvents {
  /** Returns whether the page wants to stay. */
  readonly onLogin: (broker: RtcPeer) => boolean
  readonly onLogout: (broker: RtcPeer) => void
  /** Runs at the first failure only, until a connection has worked for a while. */
  readonly onOutage: () => void
  readonly onSignal: (broker: RtcPeer, message: string) => void
}

const Question = z.object({ nonce: z.int(), ping: z.unknown(), request: z.unknown() })

/** Brokers ask everybody who is logged in, and wait for an answer. Only directly connected pages get results. */
const answer = (message: string): object | undefined => {
  try {
    const { nonce, ping, request } = Question.parse(JSON.parse(message))
    if (ping) return { nonce, pong: { peers: [], time: Date.now() } }
    return request ? { nonce, response: [] } : undefined
  } catch { return undefined }
}

/** Keeps a page logged in to one broker, for as long as it is open. */
export class BrokerLink {
  private readonly link: ServerLink

  constructor(private readonly url: string, private readonly account: Account, private readonly profile: Profile, private readonly events: BrokerEvents) {
    this.link = new ServerLink((line, waitAgain) => this.converse(line, waitAgain), () => events.onOutage())
  }

  close() { this.link.close() }

  private converse(line: Line, waitAgain: () => void) {
    const login = clientLogin(this.account, undefined, this.profile)
    let peer: RtcPeer | undefined

    const logIn = (message: unknown) => {
      let response: boolean | string = false
      try {
        response = typeof message === 'string' && login.respond(message)
      } catch { /* Whatever this server is, it is no broker */ }
      if (typeof response === 'string') {
        line.send(response)
        waitAgain()
        return
      }
      const broker: RtcPeer | undefined = response && login.broker ? { address: login.broker, socket: { close: line.fail, rtcRole: 'broker', send: line.send } } : undefined
      if (broker && this.events.onLogin(broker)) {
        peer = broker
        line.ready()
      } else line.fail()
    }

    return {
      end: () => { if (peer) this.events.onLogout(peer) },
      receive: (message: unknown) => {
        if (!peer) {
          logIn(message)
          return
        }
        if (typeof message !== 'string') return
        if (message.startsWith('RTC1 ')) {
          this.events.onSignal(peer, message)
          return
        }
        const reply = answer(message)
        if (reply) line.send(JSON.stringify(reply))
      },
      url: `${this.url}/rtc/1/${this.account.address}/${login.nonce}`,
    }
  }
}
