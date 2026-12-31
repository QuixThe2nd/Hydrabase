import z from 'zod'

export const TrackSearchResultSchema = z.object({
  address: z.string().startsWith('0x').transform(v => v as `0x${string}`),
  album: z.string(),
  artists: z.array(z.string()),
  confidence: z.number().min(-1).max(1),
  duration_ms: z.number(),
  external_urls: z.record(z.string(), z.url()),
  id: z.string(),
  image_url: z.url(),
  name: z.string(),
  plugin_id: z.string(),
  popularity: z.number(),
  preview_url: z.string(),
  soul_id: z.string()
})

export const ArtistSearchResultSchema = z.object({
  address: z.string().startsWith('0x').transform(v => v as `0x${string}`),
  confidence: z.number().min(-1).max(1),
  external_urls: z.object({
    itunes: z.url(),
    spotify: z.url()
  }).partial(),
  followers: z.number(),
  genres: z.array(z.string()),
  id: z.string(),
  image_url: z.string(),
  name: z.string(),
  plugin_id: z.string(),
  popularity: z.number(),
  soul_id: z.string()
})

export const AlbumSearchResultSchema = z.object({
  address: z.string().startsWith('0x').transform(v => v as `0x${string}`),
  album_type: z.string(),
  artists: z.array(z.string()),
  confidence: z.number().min(-1).max(1),
  external_urls: z.object({
    itunes: z.url(),
    spotify: z.url()
  }).partial(),
  id: z.string(),
  image_url: z.url(),
  name: z.string(),
  plugin_id: z.string(),
  release_date: z.string(),
  soul_id: z.string(),
  total_tracks: z.number()
})

/** TMDB often lacks a poster, date or overview. Those are empty then. */
const filmFields = {
  address: z.string().startsWith('0x').transform(v => v as `0x${string}`),
  confidence: z.number().min(-1).max(1),
  external_urls: z.object({ tmdb: z.url() }).partial(),
  genres: z.array(z.string()),
  id: z.string(),
  image_url: z.string(),
  name: z.string(),
  original_language: z.string(),
  original_name: z.string(),
  overview: z.string(),
  plugin_id: z.string(),
  popularity: z.number(),
  soul_id: z.string(),
  vote_average: z.number(),
  vote_count: z.number()
}

export const MovieSearchResultSchema = z.object({ ...filmFields, release_date: z.string() })

export const ShowSearchResultSchema = z.object({ ...filmFields, first_air_date: z.string() })

/** A plugin has only the methods for what its service offers. */
export interface MetadataPlugin {
  albumTracks?: (id: string) => Promise<Omit<Track, 'address' | 'soul_id'>[]>
  artistAlbums?: (id: string) => Promise<Omit<Album, 'address' | 'soul_id'>[]>
  artistTracks?: (id: string) => Promise<Omit<Track, 'address' | 'soul_id'>[]>
  id: string
  searchAlbums?: (query: string) => Promise<Omit<Album, 'address' | 'soul_id'>[]>
  searchArtists?: (query: string) => Promise<Omit<Artist, 'address' | 'soul_id'>[]>
  searchMovies?: (query: string) => Promise<Omit<Movie, 'address' | 'soul_id'>[]>
  searchShows?: (query: string) => Promise<Omit<Show, 'address' | 'soul_id'>[]>
  searchTracks?: (query: string) => Promise<Omit<Track, 'address' | 'soul_id'>[]>
}


export const RequestSchema = z.object({
  query: z.string(),
  type: z.union([z.literal('tracks'), z.literal('artists'), z.literal('albums'), z.literal('artist.albums'), z.literal('artist.tracks'), z.literal('album.tracks'), z.literal('movies'), z.literal('shows')])
})

/** Only nodes that both run TMDB exchange films and TV shows, because versions up to 0.1.11 never answer a type they do not know. */
export const isFilmSearch = (type: Request['type']): type is 'movies' | 'shows' => type === 'movies' || type === 'shows'

/** When the sender fetched a film. Checked per film later, so that a bad time does not cost the whole answer. */
const uncheckedTime = { fetched_at: z.unknown().optional() }

export const ResponseSchema = z.union([
  z.array(TrackSearchResultSchema),
  z.array(ArtistSearchResultSchema),
  z.array(AlbumSearchResultSchema),
  z.array(MovieSearchResultSchema.extend(uncheckedTime)),
  z.array(ShowSearchResultSchema.extend(uncheckedTime)),
])

/** What peers require of each row, by the type of search. They reject a whole response over one invalid row. */
export const SearchResultSchemas: { [T in Request['type']]: z.ZodType<SearchResult[T]> } = {
  'album.tracks': TrackSearchResultSchema,
  albums: AlbumSearchResultSchema,
  'artist.albums': AlbumSearchResultSchema,
  'artist.tracks': TrackSearchResultSchema,
  artists: ArtistSearchResultSchema,
  movies: MovieSearchResultSchema,
  shows: ShowSearchResultSchema,
  tracks: TrackSearchResultSchema,
}

export const MessageEnvelopeSchema = z.object({
  from: z.string().startsWith('0x').transform(v => v as `0x${string}`),
  payload: z.string(),
  sig: z.string(),
  timestamp: z.number().int().nonnegative(),
  to: z.string().startsWith('0x').transform(v => v as `0x${string}`),
  ttl: z.number().int().positive()
})

export type Album = z.infer<typeof AlbumSearchResultSchema>
export type Artist = z.infer<typeof ArtistSearchResultSchema>
export type MessageEnvelope = z.infer<typeof MessageEnvelopeSchema>
export type Movie = z.infer<typeof MovieSearchResultSchema>
export interface PendingRequest<T extends Request['type']> {
  resolve: (value: false | Response<T>) => void
  startedAt: number
  timeout: ReturnType<typeof setTimeout>
}

export type Props = SearchResultsProps & {
  onClearHistory: () => void
  onHistorySelect: (entry: SearchHistoryEntry) => void
  onRemoveHistory: (entry: SearchHistoryEntry, e: React.MouseEvent) => void
  onSearch: () => void
  searchError: null | string
  searchHistory: SearchHistoryEntry[]
  searchQuery: string
  setSearchQuery: (q: string) => void
  setSearchResults: (searchResults: null | unknown[]) => void
  setSearchType: (t: Request['type']) => void
  setShowHistory: (show: boolean) => void
  showHistory: boolean
}
export type Request = z.infer<typeof RequestSchema>
export type Response<T extends keyof SearchResult = keyof SearchResult> = SearchResult[T][]

export interface SearchHistoryEntry {
  id: number
  query: string
  resultCount: number
  timestamp: number
  type: Request['type']
}

export interface SearchResult {
  'album.tracks': Track
  albums: Album
  'artist.albums': Album
  'artist.tracks': Track
  artists: Artist
  movies: Movie
  shows: Show
  tracks: Track
}

export interface SearchResultsProps {
  onTogglePlay: (id: string, previewUrl: string) => void
  playingId: null | string
  searchElapsed: null | number
  searchLoading: boolean
  searchResults: null | unknown[]
  searchType: Request['type']
}
export type Show = z.infer<typeof ShowSearchResultSchema>
export type Track = z.infer<typeof TrackSearchResultSchema>
