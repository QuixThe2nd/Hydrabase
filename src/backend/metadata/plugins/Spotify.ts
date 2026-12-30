import { z } from 'zod'

import type { Album, Artist, MetadataPlugin, Track } from '../../../types/hydrabase-schemas'

// Sizes are left out because they may be null. Spotify lists images widest first, so none are needed to pick one.
const spotifyImagesSchema = z.array(z.object({ url: z.url() }))
const spotifyArtistNamesSchema = z.array(z.object({ name: z.string() }))
const spotifyExternalUrlsSchema = z.object({ spotify: z.url() })

// Personal-tier responses leave out popularity, followers and genres, so those fall back to 0 or nothing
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
  popularity: z.number().default(0),
  preview_url: z.url().nullable().optional(),
})

const spotifyAlbumTrackSchema = spotifyTrackSchema.omit({ album: true, popularity: true })

const spotifyArtistSchema = z.object({
  external_urls: spotifyExternalUrlsSchema,
  followers: z.object({ total: z.number() }).default({ total: 0 }),
  genres: z.array(z.string()).default([]),
  id: z.string(),
  images: spotifyImagesSchema,
  name: z.string(),
  popularity: z.number().default(0),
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
  next: z.string().nullable(),
  total: z.number(),
})

const spotifyAlbumPageSchema = pageSchema(spotifyAlbumSchema)
const spotifyAlbumTrackPageSchema = pageSchema(spotifyAlbumTrackSchema)
const spotifyAlbumWithTracksSchema = z.object({ images: spotifyImagesSchema, name: z.string(), tracks: spotifyAlbumTrackPageSchema })
const spotifyTopTracksSchema = z.object({ tracks: z.array(spotifyTrackSchema) })

const spotifyAlbumSearchSchema = z.object({ albums: spotifyAlbumPageSchema }).transform(({ albums }) => albums)
const spotifyArtistSearchSchema = z.object({ artists: pageSchema(spotifyArtistSchema) }).transform(({ artists }) => artists)
const spotifyTrackSearchSchema = z.object({ tracks: pageSchema(spotifyTrackSchema) }).transform(({ tracks }) => tracks)

// Personal-tier apps may request 10 results at a time where Business apps may request 50, and nothing tells the two apart
const PAGE_SIZE = 10
const ALBUM_TRACKS_PAGE_SIZE = 50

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

/** IDs can come from other nodes, so they must not be able to change the path. */
const toPathSegment = (id: string) => {
  // Escaping cannot protect dot segments, because URL parsing collapses %2e%2e too
  if (['', '.', '..'].includes(id)) {throw new Error(`Invalid Spotify ID: "${id}"`)}
  return encodeURIComponent(id)
}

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

  /** Album tracks name neither their album nor its images, so this requests the album, which includes its first page of tracks. */
  async albumTracks(id: string): Promise<Omit<Track, 'address' | 'soul_id'>[]> {
    const path = `albums/${toPathSegment(id)}`
    const album = await this.request(spotifyAlbumWithTracksSchema, path)
    const { items, next } = album.tracks
    const rest = next && items.length ? await this.requestPages(spotifyAlbumTrackPageSchema, `${path}/tracks`, {}, ALBUM_TRACKS_PAGE_SIZE, items.length) : []
    return [...items, ...rest].slice(0, this.limit).map(track => this.toTrack({ ...track, album, popularity: 0 }))
  }

  async artistAlbums(id: string): Promise<Omit<Album, 'address' | 'soul_id'>[]> {
    const albums = await this.requestPages(spotifyAlbumPageSchema, `artists/${toPathSegment(id)}/albums`)
    return albums.map(album => this.toAlbum(album))
  }

  async artistTracks(id: string): Promise<Omit<Track, 'address' | 'soul_id'>[]> {
    const { tracks } = await this.request(spotifyTopTracksSchema, `artists/${toPathSegment(id)}/top-tracks`)
    return tracks.slice(0, this.limit).map(track => this.toTrack(track))
  }

  async searchAlbums(term: string): Promise<Omit<Album, 'address' | 'soul_id'>[]> {
    const albums = await this.requestPages(spotifyAlbumSearchSchema, 'search', { q: term, type: 'album' })
    return albums.map(album => this.toAlbum(album))
  }

  async searchArtists(term: string): Promise<Omit<Artist, 'address' | 'soul_id'>[]> {
    const artists = await this.requestPages(spotifyArtistSearchSchema, 'search', { q: term, type: 'artist' })
    return artists.map(artist => ({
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
    const tracks = await this.requestPages(spotifyTrackSearchSchema, 'search', { q: term, type: 'track' })
    return tracks.map(track => this.toTrack(track))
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
    const params = new URLSearchParams({ market: this.market, ...query })
    const response = await fetch(`${this.baseUrl}${path}?${params.toString()}`, { headers: { Authorization: `Bearer ${token}` } })
    return parseResponse(schema, response, 'API')
  }

  /** Collects items from `start` on, until `this.limit`, the last page or an empty one. */
  private async requestPages<T>(schema: z.ZodType<{ items: T[], next: null | string }>, path: string, query: Record<string, string> = {}, pageSize = PAGE_SIZE, start = 0): Promise<T[]> {
    const results: T[] = []
    for (let offset = start; offset < this.limit; offset += pageSize) {
      const limit = Math.min(pageSize, this.limit - offset)
      const { items, next } = await this.request(schema, path, { ...query, limit: limit.toString(), offset: offset.toString() })
      results.push(...items)
      if (!next || !items.length) break
    }
    return results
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
