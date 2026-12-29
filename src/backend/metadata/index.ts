import type { Album, Artist, MetadataPlugin, Request, Response } from '../../types/hydrabase-schemas'
import type { Repositories } from '../db'

import { warn } from '../../utils/log'
import { Trace } from '../../utils/trace'
import { SafeMetadataPlugin } from './SafeMetadataPlugin'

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

export default class MetadataManager {
  public readonly id = 'Hydrabase'
  public get installedPlugins(): SafeMetadataPlugin[] { return this.plugins }
  private readonly plugins: SafeMetadataPlugin[]

  constructor(plugins: MetadataPlugin[], private readonly db: Repositories, private readonly soulIdCutoff: number) {
    this.plugins = plugins.map(plugin => new SafeMetadataPlugin(plugin))
  }

  private static merge<T extends { address: `0x${string}`; soul_id: string, }>(primary: T[], secondary: T[]): T[] {
    const seen = new Set(primary.map(r => `${r.soul_id}:${r.address}`))
    return [...primary, ...secondary.filter(r => !seen.has(`${r.soul_id}:${r.address}`))]
  }

  async albumTracks(albumSoulId: string, getPeerConfidence: (address: `0x${string}`) => number): Promise<Response<'album.tracks'>> {
    const albums = this.db.album.lookupBySoulId(albumSoulId)
    const resolvedAlbums: Album[] = []
    const pluginResults = await Promise.all(this.plugins.map(async p => {
      const pluginAlbums = albums.filter(({plugin_id}) => plugin_id === p.id)
      const ownAlbum = pluginAlbums.find(({address}) => address === '0x0')
      if (ownAlbum?.id) {
        resolvedAlbums.push(ownAlbum)
        return (await p.albumTracks(ownAlbum.id)).map(result => ({ ...result, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` }))
      }

      const bestId = matchId(pluginAlbums, getPeerConfidence)
      if (bestId) {
        // Peers may disagree about the name and artists behind this ID, so match on the most trusted peer's copy
        const [bestAlbum] = pluginAlbums.filter(({id}) => id === bestId.id).sort((a, b) => getPeerConfidence(b.address) - getPeerConfidence(a.address))
        if (bestAlbum) resolvedAlbums.push(bestAlbum)
        return (await p.albumTracks(bestId.id)).map(result => ({ ...result, confidence: (result.confidence+bestId.confidence)/2, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` }))
      }
      return []
    }))
    const results = pluginResults.flat().map(result => ({ ...result, address: '0x0' as const }))
    this.db.track.upsertAllFromPlugin(results)
    const cached = resolvedAlbums.flatMap(album => this.db.track.lookupByAlbum(album))
    return MetadataManager.merge(results, cached)
  }

  async artistAlbums(artistSoulId: string, getPeerConfidence: (address: `0x${string}`) => number): Promise<Response<'artist.albums'>> {
    const artists = this.db.artist.lookupBySoulId(artistSoulId)
    const artistIds = new Map<string, string>()
    const pluginResults = (await Promise.all(this.plugins.map(async p => {
      const pluginArtists = artists.filter(({plugin_id}) => plugin_id === p.id)
      const { id } = pluginArtists.find(({address}) => address === '0x0') ?? {}
      if (id) {
        artistIds.set(p.id, id)
        return (await p.artistAlbums(id)).map(result => ({ ...result, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` }))
      }

      const bestId = matchId(pluginArtists, getPeerConfidence)
      if (bestId) {
        artistIds.set(p.id, bestId.id)
        return (await p.artistAlbums(bestId.id)).map(result => ({ ...result, confidence: (result.confidence+bestId.confidence)/2, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` }))
      }
      return []
    })))
    const results = pluginResults.flat().map(result => ({ ...result, address: '0x0' as const }))
    this.db.album.upsertAllFromPlugin(results, artistIds)
    const cached = this.db.album.lookupByArtistIds(artistIds)
    return MetadataManager.merge(results, cached)
  }

  async artistTracks(artistSoulId: string, getPeerConfidence: (address: `0x${string}`) => number): Promise<Response<'artist.tracks'>> {
    const artists = this.db.artist.lookupBySoulId(artistSoulId)
    const artistIds = new Map<string, string>()
    const pluginResults = (await Promise.all(this.plugins.map(async p => {
      const pluginArtists = artists.filter(({plugin_id}) => plugin_id === p.id)
      const { id } = pluginArtists.find(({address}) => address === '0x0') ?? {}
      if (id) {
        artistIds.set(p.id, id)
        return (await p.artistTracks(id)).map(result => ({ ...result, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` }))
      }

      const bestId = matchId(pluginArtists, getPeerConfidence)
      if (bestId) {
        artistIds.set(p.id, bestId.id)
        return (await p.artistTracks(bestId.id)).map(result => ({ ...result, confidence: (result.confidence+bestId.confidence)/2, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` }))
      }
      return []
    })))
    const results = pluginResults.flat().map(result => ({ ...result, address: '0x0' as const }))
    this.db.track.upsertAllFromPlugin(results, artistIds)
    const cached = this.db.track.lookupByArtistIds(artistIds)
    return MetadataManager.merge(results, cached)
  }

  public async handleRequest<T extends Request['type']>(request: Request & { type: T }, getPeerConfidence: (address: `0x${string}`) => number): Promise<Response<T>> {
    const trace = Trace.start(`[META] Searching for ${request.type}: ${request.query}`)
    const results: Response<T> = []
    if (request.type === 'tracks') results.push(...await this.searchTracks(request.query) as Response<T>)
    else if (request.type === 'artists') results.push(...await this.searchArtists(request.query) as Response<T>)
    else if (request.type === 'albums') results.push(...await this.searchAlbums(request.query) as Response<T>)
    else if (request.type === 'artist.albums') results.push(...await this.artistAlbums(request.query, getPeerConfidence) as Response<T>)
    else if (request.type === 'artist.tracks') results.push(...await this.artistTracks(request.query, getPeerConfidence) as Response<T>)
    else if (request.type === 'album.tracks') results.push(...await this.albumTracks(request.query, getPeerConfidence) as Response<T>)
    else warn('DEVWARN:', `[HIP2] Invalid request ${request.type}`)
    trace.step(`[META] Received ${results.length} results`)
    trace.success()
    return results
  }

  async searchAlbums(query: string): Promise<Response<'albums'>> {
    const [cached, ...pluginResults] = await Promise.all([
      this.db.album.searchByName(query),
      ...this.plugins.map(async p => (await p.searchAlbums(query)).map(result => ({ ...result, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` })))
    ])
    const results = pluginResults.flat().map(result => ({ ...result, address: '0x0' as const }))
    this.db.album.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, cached)
  }

  async searchArtists(query: string): Promise<Response<'artists'>> {
    const [cached, ...pluginResults] = await Promise.all([
      this.db.artist.searchByName(query),
      ...this.plugins.map(async p => (await p.searchArtists(query)).map(result => ({ ...result, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` })))
    ])
    const results = pluginResults.flat().map(result => ({ ...result, address: '0x0' as const }))
    this.db.artist.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, cached)
  }

  async searchTracks(query: string): Promise<Response<'tracks'>> {
    const [cached, ...pluginResults] = await Promise.all([
      this.db.track.searchByName(query),
      ...this.plugins.map(async p => (await p.searchTracks(query)).map(result => ({ ...result, soul_id: `soul_${Bun.hash(`${result.plugin_id}:${result.id}`.slice(0, this.soulIdCutoff))}` })))
    ])
    const results = pluginResults.flat().map(result => ({ ...result, address: '0x0' as const }))
    this.db.track.upsertAllFromPlugin(results)
    return MetadataManager.merge(results, cached)
  }
}