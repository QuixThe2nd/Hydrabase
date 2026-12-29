import type { Dispatch, MouseEvent, SetStateAction } from 'react'

import { useRef, useState } from 'react'

import type { SearchHistoryEntry } from '../../types/hydrabase-schemas'
import type { SearchType } from '../types'

import { NOT_CONNECTED, type Send } from './useNodeSocket'

const SEARCH_TIMEOUT_MS = 30_000

const usePreviewPlayer = () => {
  const [playingId, setPlayingId] = useState<null | string>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)

  const onTogglePlay = (id: string, previewUrl: string) => {
    audioRef.current?.pause()
    if (playingId === id) { setPlayingId(null); return }
    const audio = new Audio(previewUrl)
    audioRef.current = audio
    audio.play()
    setPlayingId(id)
    audio.onended = () => setPlayingId(null)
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

export const useSearch = (send: Send, searchType: SearchType, setSearchType: Dispatch<SetStateAction<SearchType>>) => {
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<null | unknown[]>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<null | string>(null)
  const [searchElapsed, setSearchElapsed] = useState<null | number>(null)
  const pendingRef = useRef(new Map<unknown, (results: unknown[]) => true>())
  const playerProps = usePreviewPlayer()
  const { historyProps, receiveHistory } = useSearchHistory(send)

  const track = (nonce: number) => {
    setSearchLoading(true); setSearchError(null); setSearchResults(null); setSearchElapsed(null)
    const startedAt = performance.now()
    const timeout = setTimeout(() => {
      pendingRef.current.delete(nonce)
      setSearchLoading(false)
      setSearchError('Search timed out after 30s')
    }, SEARCH_TIMEOUT_MS)
    pendingRef.current.set(nonce, (results) => {
      clearTimeout(timeout)
      pendingRef.current.delete(nonce)
      setSearchElapsed(performance.now() - startedAt)
      setSearchResults(results)
      setSearchLoading(false)
      send({ search_history: 'get' })
      return true
    })
  }

  const onSearch = () => {
    const query = searchQuery.trim()
    if (query && !send({ request: { query, type: searchType } }, track)) setSearchError(NOT_CONNECTED)
  }

  return {
    receiveHistory,
    /** Shows the results of the pending search with this nonce. Returns false if there is none. */
    receiveResults: (nonce: unknown, results: unknown[]): boolean => pendingRef.current.get(nonce)?.(results) ?? false,
    tabProps: {
      ...playerProps,
      ...historyProps,
      onHistorySelect: (entry: SearchHistoryEntry) => {
        setSearchQuery(entry.query); setSearchType(entry.type)
        historyProps.setShowHistory(false)
        setTimeout(onSearch, 0)
      },
      onSearch, searchElapsed, searchError, searchLoading, searchQuery, searchResults, searchType, setSearchQuery, setSearchResults, setSearchType,
    },
  }
}
