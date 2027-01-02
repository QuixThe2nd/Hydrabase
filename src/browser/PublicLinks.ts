import type { BrokerEvents } from './BrokerLink'

import { type History, Meeting, type MeetingOptions, type PublicMethod } from './Meeting'
import { RELAY } from './relay'
import { sealRoom } from './sealedRoom'
import { ServerLink } from './ServerLink'
import { TRACKER } from './tracker'

interface PublicLinksOptions extends Pick<MeetingOptions, 'own' | 'pages'> {
  readonly createEvents: (problem: string) => BrokerEvents
  readonly name: string
  readonly relays: string[]
  readonly trackers: string[]
}

/** Keeps a page connected to all trackers and relays, for as long as it is open. */
export class PublicLinks {
  private isClosed = false
  private links: ServerLink[] = []

  constructor(private readonly options: PublicLinksOptions) {}

  close() {
    this.isClosed = true
    for (const link of this.links) link.close()
  }

  /** Takes a moment, because the key of a room is slow to work out. */
  async open() {
    const { name, relays, trackers } = this.options
    if (relays.length + trackers.length === 0) return
    const room = await sealRoom(name)
    if (this.isClosed) return
    const link = (method: PublicMethod, url: string) => {
      const { createEvents, own, pages } = this.options
      const events = createEvents(`Cannot find other pages through the ${method.name} ${url}`)
      const history: History = new Map()
      return new ServerLink(line => new Meeting(line, { events, history, method, own, pages, room, url }), () => events.onOutage())
    }
    this.links = [...trackers.map(url => link(TRACKER, url)), ...relays.map(url => link(RELAY, url))]
  }
}
