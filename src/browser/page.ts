import * as z from 'zod'

import type { RtcConnection } from '../backend/networking/rtc/connection'
import type { MetadataPlugin, Request, Response } from '../types/hydrabase-schemas'

import { Account, generatePrivateKey } from '../backend/crypto/Account'
import { startFilmExpiry } from '../backend/filmExpiry'
import MetadataManager from '../backend/metadata'
import { RoomName } from '../backend/networking/rtc/signals'
import { Node } from '../backend/Node'
import { canAskPeers, searchPeers } from '../backend/peerSearch'
import { DEFAULT_FORMULAS, DEFAULT_SOUL_ID_CUTOFF } from '../backend/scoring'
import { RequestSchema } from '../types/hydrabase-schemas'
import { createLimit } from './limit'
import { createMemoryStore } from './memoryStore'
import { PagePeer } from './PagePeer'
import { checkPlugin, findSearchTypes } from './plugins'
import { joinRoom } from './room'
import { createMeter, type HydrabaseStatus } from './status'
import TMDB from './TMDB'

const KEY_ADVICE = "TMDB has no key of this website, so it uses public keys that belong to others. They can be limited or withdrawn at any time. Get your own at https://www.themoviedb.org/settings/api and pass it: new TMDB('your key')"
/** How often all other pages together can make this one search. Each search may cost requests to the services of the plugins. */
const MAX_SEARCHES_FOR_OTHERS_PER_MINUTE = 60

export interface Hydrabase {
  /** Leaves the room and ends all connections. */
  readonly close: () => Promise<void>
  /** How many other pages this one is connected to right now. */
  readonly peerCount: number
  /** Returns what the plugins of this page find, merged with the answers of connected pages. */
  readonly search: <T extends Request['type']>(type: T, query: string) => Promise<Response<T>>
  /** What can be known about this page and its connections right now. */
  readonly status: () => HydrabaseStatus
}

export interface HydrabaseOptions {
  /** WebSocket URLs of Hydrabase nodes that introduce pages to each other. Without any server of any kind, only this page is searched. */
  brokers?: string[]
  /** STUN and TURN servers. Without any, pages can rarely connect to each other. */
  iceServers?: RTCIceServer[]
  /** Gets everything that goes wrong without failing a search, and the advice to set a TMDB key if there is none. Goes to the console by default. */
  onWarning?: (message: string) => void
  plugins: MetadataPlugin[]
  /** WebSocket URLs of Nostr relays. Like `trackers`, and both work together. */
  relays?: string[]
  /** Pages that name the same room and share a server find each other. Required with `brokers`, `relays` and `trackers`. */
  room?: string
  /** WebSocket URLs of public WebTorrent trackers, through which pages find each other without a Hydrabase node. They see the IP address of each visitor and the address of the website, but neither the name of the room nor what is said. */
  trackers?: string[]
}

const SERVER_URL = /^wss?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?$/iu
const Plugin = z.custom<MetadataPlugin>(plugin => z.looseObject({ id: z.string().min(1).max(64) }).safeParse(plugin).success, { message: 'A plugin needs an id of 1-64 characters' })
/** Pages only meet if they spell a tracker or relay the same way. */
const normalize = (url: string) => (URL.canParse(url) ? new URL(url).href : url).replace(/\/+$/u, '')
const serverUrls = (server: string) => z.array(z.string().regex(SERVER_URL, { message: `A ${server} needs a ws:// or wss:// URL without a query` }))
  .default([]).transform(urls => [...new Set(urls.map(normalize))])
const Options = z.object({
  brokers: serverUrls('broker'),
  plugins: z.array(Plugin).max(64).refine(plugins => new Set(plugins.map(({ id }) => id)).size === plugins.length, { message: 'Two plugins have the same id' }),
  relays: serverUrls('relay'),
  room: RoomName.optional(),
  trackers: serverUrls('tracker'),
})

const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const { data, error } = schema.safeParse(input)
  if (error) throw new TypeError(z.prettifyError(error))
  return data
}

const warnInConsole = (message: string) => { globalThis.console.warn(`[Hydrabase] ${message}`) }

const readOptions = (options: HydrabaseOptions) => {
  const { room, ...parsed } = parse(Options, options)
  const hasServers = parsed.brokers.length + parsed.relays.length + parsed.trackers.length > 0
  if (hasServers && room === undefined) throw new TypeError('Pages only find each other if they name a room')
  const { iceServers = [], onWarning = warnInConsole } = options
  // Later, so that a handler that throws is reported like any other error of the website, and breaks nothing here
  const warn = (message: string) => queueMicrotask(() => onWarning(message))
  if (parsed.plugins.some(plugin => plugin instanceof TMDB && plugin.usesSharedKeys)) warn(KEY_ADVICE)
  return { ...parsed, iceServers, room: hasServers ? room : undefined, warn }
}

/** A plain object instead of a class, because a website may print it, and the account holds a private key. */
export const createPage = (options: HydrabaseOptions, openConnection: (iceServers: RTCIceServer[]) => RtcConnection): Hydrabase => {
  const { brokers, iceServers, plugins, relays, room, trackers, warn } = readOptions(options)

  const store = createMemoryStore(DEFAULT_FORMULAS.pluginConfidence)
  const metadata = new MetadataManager(plugins.map(plugin => checkPlugin(plugin, warn)), store, DEFAULT_SOUL_ID_CUTOFF)
  const node = new Node(metadata, DEFAULT_FORMULAS)
  const expiry = startFilmExpiry(store)
  const maySearchForAnyone = createLimit(MAX_SEARCHES_FOR_OTHERS_PER_MINUTE)
  const meter = createMeter(findSearchTypes(plugins))

  const account = new Account(generatePrivateKey())
  const joined = room === undefined ? undefined : joinRoom({
    account,
    brokers,
    name: room,
    openConnection: () => openConnection(iceServers),
    plugins: plugins.map(({ id }) => id),
    relays,
    toPeer: socket => {
      const peer = new PagePeer(socket, store, metadata.installedPlugins, (type, query) => node.search(type, query, false), maySearchForAnyone)
      socket.onClose(() => meter.keep(peer.status))
      return peer
    },
    trackers,
    warn,
  })
  if (joined) {
    const { pages } = joined
    node.setPeerContext({
      canAsk: type => canAskPeers([...pages.values()], type),
      requestAll: (...search) => searchPeers({ addresses: [...pages.keys()], get: address => pages.get(address) }, ...search),
    }, address => pages.get(address)?.historicConfidence ?? 0)
  }

  return {
    close: () => {
      meter.close()
      clearInterval(expiry)
      joined?.close()
      return Promise.resolve()
    },
    get peerCount() { return joined?.pages.size ?? 0 },
    search: async (type, query) => {
      if (meter.isClosed) throw new Error('This Hydrabase is closed')
      parse(RequestSchema, { query, type })
      return await node.search(type, query)
    },
    status: () => ({ ...joined && { address: account.address }, ...meter.read([...joined?.pages.values() ?? []].map(({ status }) => status)) }),
  }
}
