import { useEffect, useEffectEvent, useRef, useState } from 'react'

import type { SearchType } from '../../frontend/types'
import type { Request } from '../../types/hydrabase-schemas'
import type { HydrabaseSource } from './source'

import { type SendSearch, useSearch } from '../../frontend/hooks/useSearch'
import { SEARCH_TYPES } from '../../frontend/searchTypes'

/** Searches `db`. If that changes before it has answered, the new one is asked instead. Returns the props of the Search screen. */
export const usePageSearch = (db: HydrabaseSource, offered: readonly SearchType[]) => {
  const [chosenType, setChosenType] = useState<SearchType>('tracks')
  const searchType = offered.includes(chosenType) ? chosenType : SEARCH_TYPES.find(type => offered.includes(type)) ?? chosenType
  const [asked, setAsked] = useState<Request & { nonce: number }>()
  const nonceRef = useRef(0)

  const send: SendSearch = (payload, beforeSend) => {
    // A page keeps no history of its searches
    if (!('request' in payload)) return false
    nonceRef.current += 1
    const nonce = nonceRef.current
    beforeSend?.(nonce)
    setAsked({ ...payload.request, nonce })
    return true
  }
  const { receiveError, receiveResults, tabProps } = useSearch(send, searchType, setChosenType)
  const showResults = useEffectEvent(receiveResults)
  const showError = useEffectEvent(receiveError)

  const { searchLoading } = tabProps
  useEffect(() => {
    if (!asked || !searchLoading) return undefined
    const { nonce, query, type } = asked
    let isCurrent = true
    db.search(type, query).then(
      results => { if (isCurrent) showResults(nonce, results) },
      (error: unknown) => { if (isCurrent) showError(nonce, error instanceof Error ? error.message : String(error)) },
    )
    return () => { isCurrent = false }
  }, [asked, db, searchLoading])

  return tabProps
}
