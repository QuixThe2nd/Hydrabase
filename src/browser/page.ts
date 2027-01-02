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
import { checkPlugin } from './plugins'
import { joinRoom } from './room'

/** How often all other pages together can make this one search. Each search may cost requests to the services of the plugins. */
const MAX_SEARCHES_FOR_OTHERS_PER_MINUTE = 60

export interface Hydrabase {
  /** Leaves the room and ends all connections. */
  readonly close: () => Promise<void>
  /** How many other pages this one is connected to right now. */
  readonly peerCount: number
  /** Returns what the plugins of this page find, merged with the answers of connected pages. */
  readonly search: <T extends Request['type']>(type: T, query: string) => Promise<Response<T>>
}

export interface HydrabaseOptions {
  /** WebSocket URLs of Hydrabase nodes that introduce pages to each other. Without any, only this page is searched. */
  brokers?: string[]
  /** STUN and TURN servers. Without any, pages can rarely connect to each other. */
  iceServers?: RTCIceServer[]
  /** Gets everything that goes wrong without failing a search. Goes to the console by default. */
  onWarning?: (message: string) => void
  plugins: MetadataPlugin[]
  /** Pages that name the same room at the same broker find each other. Required with `brokers`. */
  room?: string
}

const BROKER_URL = /^wss?:\/\/[^\s/?#]+(?:\/[^\s?#]*)?$/iu
const Plugin = z.custom<MetadataPlugin>(plugin => z.looseObject({ id: z.string().min(1).max(64) }).safeParse(plugin).success, { message: 'A plugin needs an id of 1-64 characters' })
const Options = z.object({
  brokers: z.array(z.string().regex(BROKER_URL, { message: 'A broker needs a ws:// or wss:// URL without a query' })).default([]),
  plugins: z.array(Plugin).max(64).refine(plugins => new Set(plugins.map(({ id }) => id)).size === plugins.length, { message: 'Two plugins have the same id' }),
  room: RoomName.optional(),
})

const parse = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const { data, error } = schema.safeParse(input)
  if (error) throw new TypeError(z.prettifyError(error))
  return data
}

const warnInConsole = (message: string) => { globalThis.console.warn(`[Hydrabase] ${message}`) }

/** A plain object instead of a class, because a website may print it, and the account holds a private key. */
export const createPage = (options: HydrabaseOptions, openConnection: (iceServers: RTCIceServer[]) => RtcConnection): Hydrabase => {
  const { brokers, plugins, room } = parse(Options, options)
  if (brokers.length > 0 && room === undefined) throw new TypeError('Brokers only introduce pages that name a room')
  const { iceServers = [], onWarning = warnInConsole } = options
  // Later, so that a handler that throws is reported like any other error of the website, and breaks nothing here
  const warn = (message: string) => queueMicrotask(() => onWarning(message))

  const store = createMemoryStore(DEFAULT_FORMULAS.pluginConfidence)
  const metadata = new MetadataManager(plugins.map(plugin => checkPlugin(plugin, warn)), store, DEFAULT_SOUL_ID_CUTOFF)
  const node = new Node(metadata, DEFAULT_FORMULAS)
  const expiry = startFilmExpiry(store)
  const maySearchForAnyone = createLimit(MAX_SEARCHES_FOR_OTHERS_PER_MINUTE)

  const joined = brokers.length === 0 || room === undefined ? undefined : joinRoom({
    account: new Account(generatePrivateKey()),
    brokers: [...new Set(brokers.map(url => url.replace(/\/+$/u, '')))],
    name: room,
    openConnection: () => openConnection(iceServers),
    plugins: plugins.map(({ id }) => id),
    toPeer: socket => new PagePeer(socket, store, metadata.installedPlugins, (type, query) => node.search(type, query, false), maySearchForAnyone),
    warn,
  })
  if (joined) {
    const { pages } = joined
    node.setPeerContext({
      canAsk: type => canAskPeers([...pages.values()], type),
      requestAll: (...search) => searchPeers({ addresses: [...pages.keys()], get: address => pages.get(address) }, ...search),
    }, address => pages.get(address)?.historicConfidence ?? 0)
  }

  let isClosed = false
  return {
    close: () => {
      isClosed = true
      clearInterval(expiry)
      joined?.close()
      return Promise.resolve()
    },
    get peerCount() { return joined?.pages.size ?? 0 },
    search: async (type, query) => {
      if (isClosed) throw new Error('This Hydrabase is closed')
      parse(RequestSchema, { query, type })
      return await node.search(type, query)
    },
  }
}
