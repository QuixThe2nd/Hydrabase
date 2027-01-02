import type { Dispatch, MouseEvent, SetStateAction } from 'react'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import type { SearchHistoryEntry } from '../../types/hydrabase-schemas'
import type { SearchType } from '../types'

import { NOT_CONNECTED, type Send } from './useNodeSocket'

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

const useSearchHistory = (send: Send) => {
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
  receive: (results: unknown[]) => true
}

/** Sends searches and holds the state of the newest one. */
// eslint-disable-next-line max-lines-per-function
const useSearchRequest = (send: Send, searchType: SearchType) => {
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

  const track = (nonce: number) => {
    // The answer to an earlier search must not replace this one's.
    abandon()
    setSearchLoading(true)
    const startedAt = performance.now()
    const timeout = setTimeout(() => {
      if (pendingRef.current?.nonce !== nonce) return
      pendingRef.current = null
      setSearchLoading(false)
      setSearchError('Search timed out after 30s')
    }, SEARCH_TIMEOUT_MS)
    pendingRef.current = {
      cancel: () => clearTimeout(timeout),
      nonce,
      receive: (results) => {
        cancelPending()
        setSearchElapsed(performance.now() - startedAt)
        setSearchResults(results)
        setSearchLoading(false)
        send({ search_history: 'get' })
        return true
      },
    }
  }

  return {
    abandon,
    /** Shows the results of the pending search with this nonce. Returns false if there is none. */
    receiveResults: (nonce: unknown, results: unknown[]): boolean => {
      const pending = pendingRef.current
      return pending !== null && pending.nonce === nonce && pending.receive(results)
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

export const useSearch = (send: Send, searchType: SearchType, setSearchType: Dispatch<SetStateAction<SearchType>>) => {
  const [searchQuery, setSearchQuery] = useState('')
  const playerProps = usePreviewPlayer()
  const { historyProps, receiveHistory } = useSearchHistory(send)
  const { abandon, receiveResults, requestProps, search } = useSearchRequest(send, searchType)

  return {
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
