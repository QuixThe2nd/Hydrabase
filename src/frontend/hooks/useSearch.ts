import type { Dispatch, MouseEvent, SetStateAction } from 'react'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { Request, SearchHistoryEntry } from '../../types/hydrabase-schemas'
import type { SearchType } from '../types'

import { NOT_CONNECTED } from './useNodeSocket'

/** What a search asks for. `beforeSend` gets the nonce that the answer has to name. Returns false if it was not sent. */
export type SendSearch = (payload: { request: Request } | { search_history: 'clear' | 'get' | { remove: number } }, beforeSend?: (nonce: number) => void) => boolean

const SEARCH_TIMEOUT_MS = 30_000

const usePreviewPlayer = () => {
  const [playingId, setPlayingId] = useState<null | string>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => audioRef.current?.pause(), [])

  const onTogglePlay = (id: string, previewUrl: string) => {
    audioRef.current?.pause()
    if (playingId === id) { setPlayingId(null); return }
    const audio = new Audio(previewUrl)
    audioRef.current = audio
    setPlayingId(id)
    // An older preview can still fail after this one has started.
    const onStopped = () => { if (audioRef.current === audio) setPlayingId(null) }
    audio.onended = onStopped
    // `play` rejects if the preview does not start, also because it was paused. A later failure only fires the event.
    audio.onerror = onStopped
    audio.play().catch(onStopped)
  }
  return { onTogglePlay, playingId }
}

const useSearchHistory = (send: SendSearch) => {
  const [searchHistory, setSearchHistory] = useState<SearchHistoryEntry[]>([])
  const [showHistory, setShowHistory] = useState(false)

  const onClearHistory = () => {
    send({ search_history: 'clear' })
    setShowHistory(false)
  }
  const onRemoveHistory = (entry: SearchHistoryEntry, event: MouseEvent) => {
    event.stopPropagation()
    send({ search_history: { remove: entry.id } })
  }
  return { historyProps: { onClearHistory, onRemoveHistory, searchHistory, setShowHistory, showHistory }, receiveHistory: setSearchHistory }
}

interface PendingSearch {
  cancel: () => void
  nonce: number
  startedAt: number
}

/** Sends searches and holds the state of the newest one. */
// eslint-disable-next-line max-lines-per-function
const useSearchRequest = (send: SendSearch, searchType: SearchType) => {
  const [requestedType, setRequestedType] = useState(searchType)
  const [searchResults, setSearchResults] = useState<null | unknown[]>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<null | string>(null)
  const [searchElapsed, setSearchElapsed] = useState<null | number>(null)
  const pendingRef = useRef<null | PendingSearch>(null)
  const cancelPending = useCallback(() => {
    pendingRef.current?.cancel()
    pendingRef.current = null
  }, [])

  const abandon = () => {
    cancelPending()
    setSearchLoading(false); setSearchError(null); setSearchResults(null); setSearchElapsed(null)
  }

  // Back/Forward bypasses the type button. Keep completed results for their own type;
  // a history pick already requests the type that its navigation commits.
  if (requestedType !== searchType && searchLoading) {
    setSearchLoading(false)
    setSearchError(null)
  }
  useLayoutEffect(() => {
    if (requestedType !== searchType) cancelPending()
  }, [cancelPending, requestedType, searchType])
  useLayoutEffect(() => cancelPending, [cancelPending])

  /** Ends the pending search with this nonce. Returns undefined if there is none, as for an answer that comes too late. */
  const settle = (nonce: unknown): PendingSearch | undefined => {
    const pending = pendingRef.current
    if (!pending || pending.nonce !== nonce) return undefined
    cancelPending()
    setSearchLoading(false)
    return pending
  }
  /** Shows why the pending search with this nonce failed. Returns false if there is none. */
  const receiveError = (nonce: unknown, message: string): boolean => {
    if (!settle(nonce)) return false
    setSearchError(message)
    return true
  }

  const track = (nonce: number) => {
    // The answer to an earlier search must not replace this one's.
    abandon()
    setSearchLoading(true)
    const timeout = setTimeout(() => receiveError(nonce, 'Search timed out after 30s'), SEARCH_TIMEOUT_MS)
    pendingRef.current = { cancel: () => clearTimeout(timeout), nonce, startedAt: performance.now() }
  }

  return {
    abandon,
    receiveError,
    /** Shows the results of the pending search with this nonce. Returns false if there is none. */
    receiveResults: (nonce: unknown, results: unknown[]): boolean => {
      const pending = settle(nonce)
      if (!pending) return false
      setSearchElapsed(performance.now() - pending.startedAt)
      setSearchResults(results)
      send({ search_history: 'get' })
      return true
    },
    // Back/Forward can change the type without using the type buttons.
    requestProps: requestedType === searchType
      ? { searchElapsed, searchError, searchLoading, searchResults, setSearchResults }
      : { searchElapsed: null, searchError: null, searchLoading: false, searchResults: null, setSearchResults },
    search: (text: string, type: SearchType) => {
      const query = text.trim()
      if (!query) return
      if (type !== requestedType) abandon()
      setRequestedType(type)
      if (!send({ request: { query, type } }, track)) setSearchError(NOT_CONNECTED)
    },
  }
}

export const useSearch = (send: SendSearch, searchType: SearchType, setSearchType: Dispatch<SetStateAction<SearchType>>) => {
  const [searchQuery, setSearchQuery] = useState('')
  const playerProps = usePreviewPlayer()
  const { historyProps, receiveHistory } = useSearchHistory(send)
  const { abandon, receiveError, receiveResults, requestProps, search } = useSearchRequest(send, searchType)

  return {
    receiveError,
    receiveHistory,
    receiveResults,
    tabProps: {
      ...playerProps,
      ...historyProps,
      ...requestProps,
      onHistorySelect: ({ query, type }: SearchHistoryEntry) => {
        setSearchQuery(query)
        setSearchType(type)
        // Results of the previous type cannot be shown as this one, and stay if the socket is closed.
        requestProps.setSearchResults(null)
        historyProps.setShowHistory(false)
        search(query, type)
      },
      onSearch: () => search(searchQuery, searchType),
      searchQuery, searchType, setSearchQuery,
      setSearchType: (type: SearchType) => {
        if (type !== searchType) abandon()
        setSearchType(type)
      },
    },
  }
}
