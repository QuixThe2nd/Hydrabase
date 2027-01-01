import type { Socket } from '../types/hydrabase'
import type { Album, Artist, MetadataPlugin, Request, Response, Track } from '../types/hydrabase-schemas'
import type { Trace } from '../utils/trace'
import type { SearchStore } from './SearchStore'

import { isFilmSearch, SearchResultSchemas } from '../types/hydrabase-schemas'
import { warn } from '../utils/log'
import { canExchangeFilms, getFilmsToShare, saveFilmsFromPeer } from './filmExchange'
import { RequestManager } from './RequestManager'

type Send = (payload: { nonce: number } & ({ request: Request } | { response: Response }), trace: Trace) => void

/** Searches one peer and answers its searches, whatever connects the two. */
export class SearchExchange {
  get averageLatencyMs(): number { return this.requests.averageLatencyMs }
  /** Whether both sides ask each other for films and TV shows. */
  get exchangesFilms(): boolean { return canExchangeFilms(this.ownPlugins, this.socket.identity.plugins) }
  get historicConfidence(): number { return this.store.peer.getHistoricConfidence(this.socket.identity.address, this.ownPlugins) }
  private readonly requests: RequestManager

  constructor(
    private readonly socket: Pick<Socket, 'identity'>,
    private readonly store: SearchStore,
    private readonly ownPlugins: MetadataPlugin[],
    private readonly searchOwn: <T extends Request['type']>(type: T, query: string) => Promise<Response<T>>,
    private readonly send: Send,
    timeoutMs?: number,
  ) {
    this.requests = new RequestManager(timeoutMs)
  }

  /** Sends only what this node found or saved, and only what the peer would accept. */
  public async answer(request: Request, nonce: number, trace: Trace): Promise<void> {
    let results: Response = []
    if (!isFilmSearch(request.type)) results = await this.searchOwn(request.type, request.query)
    else if (this.exchangesFilms) results = getFilmsToShare(this.store, request.type, await this.searchOwn(request.type, request.query))
    const response = results.filter(result => SearchResultSchemas[request.type].safeParse(result).success)
    if (response.length < results.length) trace.step(`[HIP2] Left out ${results.length - response.length} of ${results.length} results that peers would reject`)
    this.send({ nonce, response }, trace)
  }

  /** Ends all searches of this peer without results, now and from now on. */
  public close(): void {
    this.requests.close()
  }

  public receive(response: Response, nonce: number): void {
    if (!this.requests.resolve(nonce, response)) warn('DEVWARN:', `[HIP2] Unexpected response nonce ${nonce} from ${this.socket.identity.address}`)
  }

  /** Saves the answer only once `ownLookup` has finished, because that may read what peers saved. If it fails, nothing is saved. */
  public async search<T extends Request['type']>(type: T, query: string, trace: Trace, ownLookup?: Promise<unknown>): Promise<Response<T>> {
    const response = await this.request({ query, type }, trace)
    await ownLookup
    const { address } = this.socket.identity
    if (type === 'tracks' || type === 'artist.tracks' || type === 'album.tracks') this.store.track.upsertAllFromPeer(response as Track[], address)
    else if (type === 'albums' || type === 'artist.albums') this.store.album.upsertAllFromPeer(response as Album[], address)
    else if (type === 'artists') this.store.artist.upsertAllFromPeer(response as Artist[], address)
    else if (isFilmSearch(type)) return saveFilmsFromPeer(this.store, type, response, address, trace) as Response<T>
    return response
  }

  private async request<T extends Request['type']>(request: Request & { type: T }, trace: Trace): Promise<Response<T>> {
    const { address, username } = this.socket.identity
    const { nonce, promise } = this.requests.register<T>()
    trace.step(`[HIP2] Sending request ${nonce} to peer ${username} ${address}`)
    this.send({ nonce, request }, trace)
    const results = await promise
    if (!results) return []
    trace.step(`[HIP2] Received ${results.length} results from ${username} ${address}`)
    return results
  }
}
