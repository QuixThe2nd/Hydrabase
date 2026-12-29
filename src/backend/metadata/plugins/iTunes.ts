import { z } from 'zod'

import type { Album, Artist, MetadataPlugin, Track } from '../../../types/hydrabase-schemas'

const iTunesTrackSchema = z.object({
  artistName: z.string(),
  artworkUrl100: z.url(),
  collectionName: z.string().optional(),
  previewUrl: z.url().optional(),
  trackId: z.number(),
  trackName: z.string(),
  trackTimeMillis: z.number().optional(),
  trackViewUrl: z.url()
})

const iTunesArtistSchema = z.object({
  artistId: z.number(),
  artistName: z.string(),
  artistViewUrl: z.url().optional(),
  artworkUrl100: z.url().optional(),
  primaryGenreName: z.string().optional(),
})

const iTunesAlbumSchema = z.object({
  artistName: z.string(),
  artworkUrl100: z.url().optional(),
  collectionId: z.number(),
  collectionName: z.string(),
  collectionType: z.string().optional(),
  collectionViewUrl: z.url().optional(),
  releaseDate: z.string().optional(),
  trackCount: z.number().optional(),
})

const responseSchema = <T extends z.ZodType>(result: T) => z.object({
  resultCount: z.number(),
  results: z.array(result),
})

const iTunesTrackResponseSchema = responseSchema(iTunesTrackSchema)
const iTunesArtistResponseSchema = responseSchema(iTunesArtistSchema)
const iTunesAlbumResponseSchema = responseSchema(iTunesAlbumSchema)

const parseResponse = <T extends z.ZodType>(schema: T, data: unknown): z.infer<T> => {
  const parsed = schema.safeParse(data)
  if (!parsed.success) {throw new Error(`Invalid iTunes API response: ${parsed.error}`)}
  return parsed.data
}

const toImageUrl = (artworkUrl100?: string) => artworkUrl100?.replace('100x100', '600x600') ?? ''

export default class ITunes implements MetadataPlugin {
  public readonly id = 'iTunes'
  private baseUrl = 'https://itunes.apple.com/'

  constructor(private country = 'US', private limit = 200) {
    if (limit > 200) {throw new Error('Maximum limit is 200')}
  }

  albumTracks(id: string): Promise<Omit<Track, 'address' | 'soul_id'>[]> {
    return this.lookupTracks(id)
  }

  async artistAlbums(id: string): Promise<Omit<Album, 'address' | 'soul_id'>[]> {
    const { results } = await this.lookup(iTunesAlbumResponseSchema, 'album', 'album', id)
    return results.map(result => this.toAlbum(result))
  }

  artistTracks(id: string): Promise<Omit<Track, 'address' | 'soul_id'>[]> {
    return this.lookupTracks(id)
  }

  async searchAlbums(term: string): Promise<Omit<Album, 'address' | 'soul_id'>[]> {
    const { results } = await this.search(iTunesAlbumResponseSchema, 'album', term)
    return results.map(result => this.toAlbum(result))
  }

  async searchArtists(term: string): Promise<Omit<Artist, 'address' | 'soul_id'>[]> {
    const { results } = await this.search(iTunesArtistResponseSchema, 'musicArtist', term)
    return results.map(result => ({
      confidence: 1,
      external_urls: result.artistViewUrl ? { itunes: result.artistViewUrl } : {},
      followers: 0,
      genres: result.primaryGenreName ? [result.primaryGenreName] : [],
      id: String(result.artistId),
      image_url: toImageUrl(result.artworkUrl100),
      name: result.artistName,
      plugin_id: this.id,
      popularity: 0,
    }))
  }

  async searchTracks(term: string): Promise<Omit<Track, 'address' | 'soul_id'>[]> {
    const { results } = await this.search(iTunesTrackResponseSchema, 'musicTrack', term)
    return results.map(result => this.toTrack(result))
  }

  private async lookup<T extends z.ZodType>(schema: T, entity: string, wrapperType: string, id: string): Promise<z.infer<T>> {
    const data = await this.request('lookup', { entity, id }) as { results: { wrapperType: string }[] }
    data.results = data.results.filter(result => result.wrapperType === wrapperType)
    return parseResponse(schema, data)
  }

  private async lookupTracks(id: string) {
    const { results } = await this.lookup(iTunesTrackResponseSchema, 'song', 'track', id)
    return results.map(result => this.toTrack(result))
  }

  private async request(endpoint: 'lookup' | 'search', query: Record<string, string>): Promise<unknown> {
    const params = new URLSearchParams({ country: this.country, limit: this.limit.toString(), media: 'music', ...query })
    params.sort()
    const response = await fetch(`${this.baseUrl}${endpoint}?${params.toString()}`)
    return response.json()
  }

  private async search<T extends z.ZodType>(schema: T, entity: string, term: string): Promise<z.infer<T>> {
    return parseResponse(schema, await this.request('search', { entity, term: term.replace(/\s+/gu, '+') }))
  }

  private toAlbum(result: z.infer<typeof iTunesAlbumSchema>) {
    const trackCount = result.trackCount ?? 0
    const albumType = trackCount <= 3 ? 'single' : trackCount <= 6 ? 'ep' : 'album'
    return {
      address: '0x0',
      album_type: albumType,
      artists: [result.artistName],
      confidence: 1,
      external_urls: result.collectionViewUrl ? { itunes: result.collectionViewUrl } : {},
      id: String(result.collectionId),
      image_url: toImageUrl(result.artworkUrl100),
      name: result.collectionName,
      plugin_id: this.id,
      release_date: result.releaseDate ?? '',
      total_tracks: trackCount,
    }
  }

  private toTrack(result: z.infer<typeof iTunesTrackSchema>) {
    return {
      album: result.collectionName ?? '',
      artists: [result.artistName],
      confidence: 1,
      duration_ms: result.trackTimeMillis ?? 0,
      external_urls: { itunes: result.trackViewUrl },
      id: String(result.trackId),
      image_url: toImageUrl(result.artworkUrl100),
      name: result.trackName,
      plugin_id: this.id,
      popularity: 0,
      preview_url: result.previewUrl ?? '',
    }
  }
}
