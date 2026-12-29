import { z } from 'zod'

import type { Album, Artist, MetadataPlugin, Track } from '../../../types/hydrabase-schemas'

const spotifyImagesSchema = z.array(z.object({ height: z.number().optional(), url: z.url(), width: z.number().optional() }))
const spotifyArtistNamesSchema = z.array(z.object({ name: z.string() }))
const spotifyExternalUrlsSchema = z.object({ spotify: z.url() })

const spotifyTrackSchema = z.object({
  album: z.object({
    images: spotifyImagesSchema,
    name: z.string(),
  }),
  artists: spotifyArtistNamesSchema,
  duration_ms: z.number(),
  external_urls: spotifyExternalUrlsSchema,
  id: z.string(),
  name: z.string(),
  popularity: z.number(),
  preview_url: z.url().nullable().optional(),
})

const spotifyArtistSchema = z.object({
  external_urls: spotifyExternalUrlsSchema,
  followers: z.object({ total: z.number() }),
  genres: z.array(z.string()),
  id: z.string(),
  images: spotifyImagesSchema,
  name: z.string(),
  popularity: z.number(),
})

const spotifyAlbumSchema = z.object({
  album_type: z.string(),
  artists: spotifyArtistNamesSchema,
  external_urls: spotifyExternalUrlsSchema,
  id: z.string(),
  images: spotifyImagesSchema,
  name: z.string(),
  release_date: z.string(),
  release_date_precision: z.enum(['year', 'month', 'day']).optional(),
  total_tracks: z.number(),
})

const pageSchema = <T extends z.ZodType>(item: T) => z.object({
  items: z.array(item),
  total: z.number(),
})

const spotifySearchResponseSchema = z.object({ tracks: pageSchema(spotifyTrackSchema) })
const spotifyArtistSearchResponseSchema = z.object({ artists: pageSchema(spotifyArtistSchema) })
const spotifyAlbumSearchResponseSchema = z.object({ albums: pageSchema(spotifyAlbumSchema) })

const spotifyTokenResponseSchema = z.object({
  access_token: z.string(),
  expires_in: z.number(),
  token_type: z.literal('Bearer'),
})

const parseResponse = async <T extends z.ZodType>(schema: T, response: Response, source: 'API' | 'token'): Promise<z.infer<T>> => {
  const parsed = schema.safeParse(await response.json())
  if (!parsed.success) {throw new Error(`Invalid Spotify ${source} response: ${parsed.error}`)}
  return parsed.data
}

const toImageUrl = (images: z.infer<typeof spotifyImagesSchema>) => images[0]?.url ?? ''

export default class Spotify implements MetadataPlugin {
  public readonly id = 'Spotify'
  private accessToken: null | string = null
  private baseUrl = 'https://api.spotify.com/v1/'
  private tokenExpiry = 0
  private tokenUrl = 'https://accounts.spotify.com/api/token'

  constructor(
    private keys: { clientId: string, clientSecret: string },
    private market = 'US',
    private limit = 50
  ) {
    if (limit > 50) {throw new Error('Maximum limit is 50')}
  }

  async albumTracks(id: string): Promise<Omit<Track, 'address' | 'soul_id'>[]> {
    const { tracks } = await this.request(spotifySearchResponseSchema, `albums/${id}/tracks`)
    return tracks.items.map(track => this.toTrack(track))
  }

  async artistAlbums(id: string): Promise<Omit<Album, 'address' | 'soul_id'>[]> {
    const { albums } = await this.request(spotifyAlbumSearchResponseSchema, `artists/${id}/albums`)
    return albums.items.map(album => this.toAlbum(album))
  }

  async artistTracks(id: string): Promise<Omit<Track, 'address' | 'soul_id'>[]> {
    const { tracks } = await this.request(spotifySearchResponseSchema, `artists/${id}/tracks`)
    return tracks.items.map(track => this.toTrack(track))
  }

  async searchAlbums(term: string): Promise<Omit<Album, 'address' | 'soul_id'>[]> {
    const { albums } = await this.request(spotifyAlbumSearchResponseSchema, 'search', { q: term, type: 'album' })
    return albums.items.map(album => this.toAlbum(album))
  }

  async searchArtists(term: string): Promise<Omit<Artist, 'address' | 'soul_id'>[]> {
    const { artists } = await this.request(spotifyArtistSearchResponseSchema, 'search', { q: term, type: 'artist' })
    return artists.items.map(artist => ({
      confidence: 1,
      external_urls: artist.external_urls,
      followers: artist.followers.total,
      genres: artist.genres,
      id: artist.id,
      image_url: toImageUrl(artist.images),
      name: artist.name,
      plugin_id: this.id,
      popularity: artist.popularity,
    }))
  }

  async searchTracks(term: string): Promise<Omit<Track, 'address' | 'soul_id'>[]> {
    const { tracks } = await this.request(spotifySearchResponseSchema, 'search', { q: term, type: 'track' })
    return tracks.items.map(track => this.toTrack(track))
  }

  private async authenticate(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiry) return this.accessToken
    const response = await fetch(this.tokenUrl, {
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
      headers: {
        Authorization: `Basic ${btoa(`${this.keys.clientId}:${this.keys.clientSecret}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      method: 'POST',
    })
    const token = await parseResponse(spotifyTokenResponseSchema, response, 'token')
    this.accessToken = token.access_token
    this.tokenExpiry = Date.now() + token.expires_in * 1000 - 60_000 // Refresh 1min early
    return this.accessToken
  }

  private async request<T extends z.ZodType>(schema: T, path: string, query: Record<string, string> = {}): Promise<z.infer<T>> {
    const token = await this.authenticate()
    const params = new URLSearchParams({ limit: this.limit.toString(), market: this.market, ...query })
    const response = await fetch(`${this.baseUrl}${path}?${params.toString()}`, { headers: { Authorization: `Bearer ${token}` } })
    return parseResponse(schema, response, 'API')
  }

  private toAlbum(album: z.infer<typeof spotifyAlbumSchema>) {
    return {
      album_type: album.album_type,
      artists: album.artists.map(a => a.name),
      confidence: 1,
      external_urls: album.external_urls,
      id: album.id,
      image_url: toImageUrl(album.images),
      name: album.name,
      plugin_id: this.id,
      release_date: album.release_date,
      total_tracks: album.total_tracks,
    }
  }

  private toTrack(track: z.infer<typeof spotifyTrackSchema>) {
    return {
      album: track.album.name,
      artists: track.artists.map(a => a.name),
      confidence: 1,
      duration_ms: track.duration_ms,
      external_urls: track.external_urls,
      id: track.id,
      image_url: toImageUrl(track.album.images),
      name: track.name,
      plugin_id: this.id,
      popularity: track.popularity,
      preview_url: track.preview_url ?? '',
    }
  }
}
