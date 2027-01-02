import * as z from 'zod'

import type { RtcPeer } from '../backend/networking/rtc/Negotiation'
import type { SearchPeer } from '../backend/peerSearch'
import type { SearchStore } from '../backend/SearchStore'
import type { Socket } from '../types/hydrabase'
import type { MetadataPlugin, Request, Response } from '../types/hydrabase-schemas'
import type { Limit } from './limit'
import type { HydrabasePeer } from './status'

import { SearchExchange } from '../backend/SearchExchange'
import { isFilmSearch, RequestSchema, SearchResultSchemas } from '../types/hydrabase-schemas'
import { Trace } from '../utils/trace'
import { utf8Length } from '../utils/utf8Length'
import { createLimit } from './limit'

/** Visitors wait for this, so it is shorter than between nodes. */
const ANSWER_TIMEOUT_MS = 5_000
const MAX_MESSAGES_PER_MINUTE = 240
const MAX_SEARCHES_PER_MINUTE = 30
const MAX_QUERY_LENGTH = 500
const MAX_ROWS = 200
/** Chrome cannot send more than 256 KiB at once. */
const MAX_ANSWER_BYTES = 190_000

const Nonce = z.int()
const Message = z.union([
  z.object({ nonce: Nonce, request: RequestSchema }),
  z.object({ nonce: Nonce, response: z.array(z.unknown()) }),
  z.object({ nonce: Nonce, ping: z.object({ time: z.number() }) }),
])

const isSafeUrl = (url: unknown) => url === undefined || url === '' || (typeof url === 'string' && /^https?:\/\//iu.test(url))

/** Websites put these into links and images, where another scheme could run code. */
const hasSafeUrls = (row: unknown) => {
  if (typeof row !== 'object' || row === null) return false
  const { external_urls: links, image_url, preview_url } = row as Record<string, unknown>
  return [image_url, preview_url, ...Object.values(links ?? {})].every(isSafeUrl)
}

/** Another page that is connected directly. It is a stranger, so nothing that it sends is trusted. */
export class PagePeer implements RtcPeer, SearchPeer {
  get address() { return this.socket.identity.address }
  get exchangesFilms() { return this.exchange.exchangesFilms }
  get historicConfidence() { return this.exchange.historicConfidence }
  get hostname() { return this.socket.identity.hostname }
  get status(): HydrabasePeer {
    const { address, plugins, userAgent, username } = this.socket.identity
    const { averageLatencyMs } = this.exchange
    return {
      address,
      ...averageLatencyMs > 0 && { answerMs: averageLatencyMs },
      plugins: [...plugins],
      totalDL: this.totalDL,
      totalUL: this.totalUL,
      uptimeMs: Date.now() - this.connectedAt,
      userAgent,
      username,
    }
  }
  get username() { return this.socket.identity.username }
  private readonly connectedAt = Date.now()
  private readonly exchange: SearchExchange
  private lastRequest = 0
  private readonly mayReceive = createLimit(MAX_MESSAGES_PER_MINUTE)
  private readonly maySearch = createLimit(MAX_SEARCHES_PER_MINUTE)
  /** What the page waits for, by nonce. */
  private readonly requested = new Map<number, Request['type']>()
  private totalDL = 0
  private totalUL = 0

  /** `maySearchForAnyone` is the limit that all strangers share. */
  constructor(
    readonly socket: Socket,
    store: SearchStore,
    ownPlugins: MetadataPlugin[],
    searchOwn: <T extends Request['type']>(type: T, query: string) => Promise<Response<T>>,
    private readonly maySearchForAnyone: Limit,
  ) {
    this.exchange = new SearchExchange(socket, store, ownPlugins, searchOwn, payload => this.send(payload), ANSWER_TIMEOUT_MS)
    socket.onClose(() => this.exchange.close())
    socket.onMessage(text => this.receive(text))
  }

  async search<T extends Request['type']>(type: T, query: string, trace: Trace, ownLookup?: Promise<unknown>): Promise<Response<T>> {
    const answer = this.exchange.search(type, query, trace, ownLookup)
    const nonce = this.lastRequest // The request has been sent by now
    try {
      return await answer
    } finally {
      this.requested.delete(nonce)
    }
  }

  private async answer(request: Request, nonce: number) {
    if (request.query.length > MAX_QUERY_LENGTH || !this.maySearch() || !this.maySearchForAnyone()) {
      this.send({ nonce, response: [] })
      return
    }
    const trace = Trace.start('Answering another page')
    try {
      await this.exchange.answer(request, nonce, trace)
      trace.success()
    } catch {
      trace.softFail('Own lookup failed')
      this.send({ nonce, response: [] })
    }
  }

  private receive(text: string) {
    this.totalDL += utf8Length(text)
    if (!this.mayReceive()) {
      this.socket.close()
      return
    }
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch { return }
    const { data: message } = Message.safeParse(input)
    if (!message) return
    if ('request' in message) this.answer(message.request, message.nonce)
    else if ('response' in message) this.receiveAnswer(message.response, message.nonce)
    else this.transmit({ nonce: message.nonce, pong: { peers: [], time: Date.now() } })
  }

  private receiveAnswer(answer: unknown[], nonce: number) {
    const type = this.requested.get(nonce)
    if (!type) return
    this.requested.delete(nonce)
    const rows = answer.slice(0, MAX_ROWS).filter(hasSafeUrls)
    // Films are checked where they are saved, together with the time of their fetch
    const checked = isFilmSearch(type) ? rows : rows.flatMap(row => SearchResultSchemas[type].safeParse(row).data ?? [])
    this.exchange.receive(checked as Response, nonce)
  }

  private send(payload: { nonce: number } & ({ request: Request } | { response: Response })) {
    if ('request' in payload) {
      this.lastRequest = payload.nonce
      this.requested.set(payload.nonce, payload.request.type)
      this.transmit(payload)
      return
    }
    let bytes = 0
    const response = payload.response.slice(0, MAX_ROWS).filter(row => {
      bytes += utf8Length(JSON.stringify(row)) + 1
      return bytes <= MAX_ANSWER_BYTES
    })
    this.transmit({ nonce: payload.nonce, response })
  }

  private transmit(message: object) {
    const text = JSON.stringify(message)
    this.socket.send(text)
    this.totalUL += utf8Length(text)
  }
}
