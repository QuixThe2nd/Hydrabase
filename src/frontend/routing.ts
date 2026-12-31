/* global window */

import type { Tab } from './components/Sidebar'
import type { SearchType } from './types'

export interface LocationState {
  messageAddress?: `0x${string}`
  peerAddress?: string
  searchType: SearchType
  tab: Tab
}

const TAB_PATHS: Record<Tab, string> = {
  dht: '/dht',
  messages: '/messages',
  'next-steps': '/next-steps',
  overview: '/',
  peers: '/peers',
  search: '/search',
  settings: '/settings',
  votes: '/votes',
}

const SEARCH_TYPE_PATHS: Record<SearchType, string> = {
  'album.tracks': 'album-tracks',
  albums: 'albums',
  'artist.albums': 'artist-albums',
  'artist.tracks': 'artist-tracks',
  artists: 'artists',
  movies: 'movies',
  shows: 'shows',
  tracks: 'tracks',
}

const invert = <Key extends string>(paths: Record<Key, string>) => Object.fromEntries(Object.entries(paths).map(([key, path]) => [path, key])) as Record<string, Key>

const PATH_SEARCH_TYPES = invert(SEARCH_TYPE_PATHS)
const PATH_TABS: Record<string, Tab> = { ...invert(TAB_PATHS), '/overview': 'overview' }

const isTab = (value: null | string): value is Tab => value !== null && Object.hasOwn(TAB_PATHS, value)
const isSearchType = (value: null | string): value is SearchType => value !== null && Object.hasOwn(SEARCH_TYPE_PATHS, value)

const getPath = (): string => window.location.pathname.replace(/\/+$/u, '') || '/'

/** The tab the URL names, by precedence: search path, `?searchType`, `?tab`, hash, path. */
const getNamedTab = (): LocationState | undefined => {
  const path = getPath()
  const slug = path.match(/^\/search\/(?<slug>[a-z-]+)$/u)?.groups?.['slug']
  const pathSearchType = slug && Object.hasOwn(PATH_SEARCH_TYPES, slug) && PATH_SEARCH_TYPES[slug]
  if (pathSearchType) return { searchType: pathSearchType, tab: 'search' }

  const params = new URLSearchParams(window.location.search)
  const searchType = params.get('searchType')
  if (isSearchType(searchType)) return { searchType, tab: 'search' }

  const tab = [params.get('tab'), window.location.hash.replace(/^#\/?/u, '')].find(isTab) ?? PATH_TABS[path]
  return tab && { searchType: 'artists', tab }
}

export const getLocationState = (): LocationState => {
  const { address, page } = getPath().match(/^\/(?<page>messages?|peers)\/(?<address>0x[0-9a-fA-F]+)$/u)?.groups ?? {}
  if (address && page === 'peers') return { peerAddress: address, searchType: 'artists', tab: 'peers' }
  if (address) return { messageAddress: address as `0x${string}`, searchType: 'artists', tab: 'messages' }
  return getNamedTab() ?? { searchType: 'artists', tab: 'overview' }
}

/** Whether the URL may be rewritten to its canonical form. Peer pages and unknown deep links are left as they are. */
export const shouldCanonicalizeTabUrl = (): boolean => getLocationState().peerAddress === undefined && (/^\/messages\/0x[0-9a-fA-F]+$/u.test(getPath()) || getNamedTab() !== undefined)

export const updateUrlForState = (tab: Tab, searchType: SearchType, mode: 'push' | 'replace' = 'push', messageAddress?: `0x${string}`): void => {
  const url = new URL(window.location.href)
  if (tab === 'search') url.pathname = `/search/${SEARCH_TYPE_PATHS[searchType]}`
  else if (tab === 'messages' && messageAddress) url.pathname = `/message/${messageAddress}`
  else url.pathname = TAB_PATHS[tab]
  // These win over the path when the page loads, so only the link they came with may keep them.
  if (mode === 'push') {
    url.searchParams.delete('searchType')
    url.hash = ''
  }
  if (url.searchParams.has('tab')) url.searchParams.set('tab', tab)

  const next = `${url.pathname}${url.search}${url.hash}`
  if (next === `${window.location.pathname}${window.location.search}${window.location.hash}`) return
  if (mode === 'replace') window.history.replaceState(null, '', next)
  else window.history.pushState(null, '', next)
}
