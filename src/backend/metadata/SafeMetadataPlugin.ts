import type { MetadataPlugin } from '../../types/hydrabase-schemas'

import { error } from '../../utils/log'

/** Bun adds the URL of a request that failed to its error, and what was searched for is part of that. */
const redactUrl = (e: unknown): unknown => e instanceof Error && 'path' in e ? Object.assign(e, { path: '[Filtered]' }) : e

/** Has every method. One that the plugin lacks finds nothing. */
export class SafeMetadataPlugin implements MetadataPlugin {
  get id() {
    return this.plugin.id
  }
  
  constructor(private readonly plugin: MetadataPlugin) {}

  public readonly albumTracks = async (id: string) => {
    try {
      return await this.plugin.albumTracks?.(id) ?? []
    } catch (e) {
      error('ERROR:', `[${this.id}] albumTracks() failed`, {e})
      return []
    }
  }
  public readonly artistAlbums = async (id: string) => {
    try {
      return await this.plugin.artistAlbums?.(id) ?? []
    } catch (e) {
      error('ERROR:', `[${this.id}] artistAlbums() failed`, {e})
      return []
    }
  }
  public readonly artistTracks = async (id: string) => {
    try {
      return await this.plugin.artistTracks?.(id) ?? []
    } catch (e) {
      error('ERROR:', `[${this.id}] artistTracks() failed`, {e})
      return []
    }
  }
  public readonly searchAlbums = async (query: string) => {
    try {
      return await this.plugin.searchAlbums?.(query) ?? []
    } catch (e) {
      error('ERROR:', `[${this.id}] searchAlbums() failed`, { e: redactUrl(e) })
      return []
    }
  }
  public readonly searchArtists = async (query: string) => {
    try {
      return await this.plugin.searchArtists?.(query) ?? []
    } catch (e) {
      error('ERROR:', `[${this.id}] searchArtists() failed`, { e: redactUrl(e) })
      return []
    }
  }
  public readonly searchMovies = async (query: string) => {
    try {
      return await this.plugin.searchMovies?.(query) ?? []
    } catch (e) {
      error('ERROR:', `[${this.id}] searchMovies() failed`, { e: redactUrl(e) })
      return []
    }
  }
  public readonly searchShows = async (query: string) => {
    try {
      return await this.plugin.searchShows?.(query) ?? []
    } catch (e) {
      error('ERROR:', `[${this.id}] searchShows() failed`, { e: redactUrl(e) })
      return []
    }
  }
  public readonly searchTracks = async (query: string) => {
    try {
      return await this.plugin.searchTracks?.(query) ?? []
    } catch (e) {
      error('ERROR:', `[${this.id}] searchTracks() failed`, { e: redactUrl(e) })
      return []
    }
  }
}