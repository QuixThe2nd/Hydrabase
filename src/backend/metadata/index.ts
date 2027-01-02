import type { Album, Artist, MetadataPlugin, Movie, Request, Response, Show, Track } from '../../types/hydrabase-schemas'
import type { SearchStore } from '../SearchStore'

import { hash64 } from '../../utils/hash64'
import { warn } from '../../utils/log'
import { Trace } from '../../utils/trace'
import { SafeMetadataPlugin } from './SafeMetadataPlugin'

type PluginResult = Pick<Album | Artist | Movie | Show | Track, 'confidence' | 'id' | 'plugin_id'>

const computeConfidence = (artistConfidences: number[], peerConfidences: number[], k = 1.0): null | number => {
  if (peerConfidences.length === 0) return null

  let numerator = 0
  let denominator = k

  for (let i = 0; i < peerConfidences.length; i++) {
    const artistConfidence = artistConfidences[i] ?? 0
    numerator += artistConfidence * ((peerConfidences[i] ?? 0) - 0.5) * 2
    denominator += artistConfidence
  }

  return ((numerator / denominator) / 2) + 0.5
}

const matchId = (items: (Album | Artist)[], getPeerConfidence: (address: `0x${string}`) => number): undefined | { confidence: number; id: string } => {
  const votes = new Map<string, { itemConfidences: number[]; peerConfidences: number[], }>()
  for (const item of items) {
    const pastVotes = votes.get(item.id) ?? { itemConfidences: [], peerConfidences: [] }
    votes.set(item.id, {
      itemConfidences: [...pastVotes.itemConfidences, item.confidence],
      peerConfidences: [...pastVotes.peerConfidences, getPeerConfidence(item.address)]
    })
  }
  const confidences = new Map<string, number>()
  for (const entry of votes) {
    const [artistId, votes] = entry
    const confidence = computeConfidence(votes.itemConfidences, votes.peerConfidences)
    if (confidence !== null) confidences.set(artistId, confidence)
  }

  if (!confidences.size) return undefined
  const id = [...confidences.entries()].reduce((a, b) => !a || b[1] > a[1] ? b : a, [...confidences.entries()][0])
  return id ? { confidence: id[1], id: id[0] } : undefined
}

/** The saved artist or album a follow-up search asks one plugin about. */
interface Source<T extends Album | Artist> {
  /** How far peers can be trusted about `item`. Missing when the node saved it itself. */
  confidence?: number
  item: T
  plugin: SafeMetadataPlugin
}

export default class MetadataManager {
  public readonly id = 'Hydrabase'
  public get installedPlugins(): SafeMetadataPlugin[] { return this.plugins }
  private readonly plugins: SafeMetadataPlugin[]

  constructor(plugins: MetadataPlugin[], private readonly db: SearchStore, private readonly soulIdCutoff: number) {
    this.plugins = plugins.map(plugin => new SafeMetadataPlugin(plugin))
  }

  private static merge<T extends { address: `0x${string}`; soul_id: string, }>(primary: T[], secondary: T[]): T[] {
    const seen = new Set(primary.map(r => `${r.soul_id}:${r.address}`))
    return [...primary, ...secondary.filter(r => !seen.has(`${r.soul_id}:${r.address}`))]
  }

  async albumTracks(albumSoulId: string, getPeerConfidence: (address: `0x${string}`) => number): Promise<Response<'album.tracks'>> {
    const sources = this.findSources(this.db.album.lookupBySoulId(albumSoulId), getPeerConfidence)
    const results = await this.askSources(sources, (plugin, id) => plugin.albumTracks(id))
    this.db.track.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, sources.flatMap(({ item }) => this.db.track.lookupByAlbum(item)))
  }

  async artistAlbums(artistSoulId: string, getPeerConfidence: (address: `0x${string}`) => number): Promise<Response<'artist.albums'>> {
    const sources = this.findSources(this.db.artist.lookupBySoulId(artistSoulId), getPeerConfidence)
    const artistIds = new Map(sources.map(({ item, plugin }) => [plugin.id, item.id]))
    const results = await this.askSources(sources, (plugin, id) => plugin.artistAlbums(id))
    this.db.album.upsertAllFromPlugin(results, artistIds)
    return MetadataManager.merge(results, this.db.album.lookupByArtistIds(artistIds))
  }

  async artistTracks(artistSoulId: string, getPeerConfidence: (address: `0x${string}`) => number): Promise<Response<'artist.tracks'>> {
    const sources = this.findSources(this.db.artist.lookupBySoulId(artistSoulId), getPeerConfidence)
    const artistIds = new Map(sources.map(({ item, plugin }) => [plugin.id, item.id]))
    const results = await this.askSources(sources, (plugin, id) => plugin.artistTracks(id))
    this.db.track.upsertAllFromPlugin(results, artistIds)
    return MetadataManager.merge(results, this.db.track.lookupByArtistIds(artistIds))
  }

  public async handleRequest<T extends Request['type']>(request: Request & { type: T }, getPeerConfidence: (address: `0x${string}`) => number): Promise<Response<T>> {
    const trace = Trace.start(`[META] Searching for ${request.type}`)
    const results: Response<T> = []
    if (request.type === 'tracks') results.push(...await this.searchTracks(request.query) as Response<T>)
    else if (request.type === 'artists') results.push(...await this.searchArtists(request.query) as Response<T>)
    else if (request.type === 'albums') results.push(...await this.searchAlbums(request.query) as Response<T>)
    else if (request.type === 'artist.albums') results.push(...await this.artistAlbums(request.query, getPeerConfidence) as Response<T>)
    else if (request.type === 'artist.tracks') results.push(...await this.artistTracks(request.query, getPeerConfidence) as Response<T>)
    else if (request.type === 'album.tracks') results.push(...await this.albumTracks(request.query, getPeerConfidence) as Response<T>)
    else if (request.type === 'movies') results.push(...await this.searchMovies(request.query) as Response<T>)
    else if (request.type === 'shows') results.push(...await this.searchShows(request.query) as Response<T>)
    else warn('DEVWARN:', `[HIP2] Invalid request ${request.type}`)
    trace.step(`[META] Received ${results.length} results`)
    trace.success()
    return results
  }

  async searchAlbums(query: string): Promise<Response<'albums'>> {
    const cached = this.db.album.searchByName(query)
    const results = this.toOwnResults(await Promise.all(this.plugins.map(plugin => plugin.searchAlbums(query))))
    this.db.album.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, cached)
  }

  async searchArtists(query: string): Promise<Response<'artists'>> {
    const cached = this.db.artist.searchByName(query)
    const results = this.toOwnResults(await Promise.all(this.plugins.map(plugin => plugin.searchArtists(query))))
    this.db.artist.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, cached)
  }

  async searchMovies(query: string): Promise<Response<'movies'>> {
    const cached = this.db.movie.searchByName(query)
    const results = this.toOwnResults(await Promise.all(this.plugins.map(plugin => plugin.searchMovies(query))), 'movies:')
    this.db.movie.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, cached)
  }

  async searchShows(query: string): Promise<Response<'shows'>> {
    const cached = this.db.show.searchByName(query)
    const results = this.toOwnResults(await Promise.all(this.plugins.map(plugin => plugin.searchShows(query))), 'shows:')
    this.db.show.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, cached)
  }

  async searchTracks(query: string): Promise<Response<'tracks'>> {
    const cached = this.db.track.searchByName(query)
    const results = this.toOwnResults(await Promise.all(this.plugins.map(plugin => plugin.searchTracks(query))))
    this.db.track.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, cached)
  }

  private async askSources<T extends PluginResult>(sources: Source<Album | Artist>[], lookup: (plugin: SafeMetadataPlugin, id: string) => Promise<T[]>) {
    const batches = await Promise.all(sources.map(async ({ confidence, item, plugin }) => {
      const results = await lookup(plugin, item.id)
      return confidence === undefined ? results : results.map(result => ({ ...result, confidence: (result.confidence + confidence) / 2 }))
    }))
    return this.toOwnResults(batches)
  }

  /** Picks one source per plugin: the copy the node saved itself or, without one, the ID peers agree on most. */
  private findSources<T extends Album | Artist>(saved: T[], getPeerConfidence: (address: `0x${string}`) => number): Source<T>[] {
    const scores = new Map<`0x${string}`, number>()
    // Every read checks all saved answers of the peer, and a peer may have saved many copies
    const getScore = (address: `0x${string}`) => {
      const score = scores.get(address) ?? getPeerConfidence(address)
      scores.set(address, score)
      return score
    }
    return this.plugins.flatMap(plugin => {
      const copies = saved.filter(({ plugin_id }) => plugin_id === plugin.id)
      const own = copies.find(({ address }) => address === '0x0')
      if (own?.id) return [{ item: own, plugin }]

      const best = matchId(copies, getScore)
      // Peers may disagree about the details behind this ID, so use the most trusted peer's copy
      const [item] = copies.filter(({ id }) => id === best?.id).sort((a, b) => getScore(b.address) - getScore(a.address))
      return best && item ? [{ confidence: best.confidence, item, plugin }] : []
    })
  }

  /** TMDB numbers films and TV shows separately, so an ID needs `idPrefix` to give them different soul IDs. */
  private toOwnResults<T extends PluginResult>(batches: T[][], idPrefix: '' | 'movies:' | 'shows:' = '') {
    return batches.flat().map(result => ({
      ...result,
      address: '0x0' as const,
      soul_id: `soul_${hash64(`${result.plugin_id}:${idPrefix}${result.id}`.slice(0, this.soulIdCutoff))}`,
    }))
  }
}