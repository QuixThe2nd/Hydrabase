/* global window */

import { type SetStateAction, useEffect, useEffectEvent, useRef, useState } from 'react'

import type { PeerWithCountry } from '../../types/hydrabase'
import type { Tab } from '../components/Sidebar'
import type { SearchType } from '../types'

import { getLocationState, type LocationState, shouldCanonicalizeTabUrl, updateUrlForState } from '../routing'

/** Tidies the URL on load, then reports it whenever Back, Forward or a hash link changes it. */
const useUrlChanges = (onChange: (location: LocationState) => void) => {
  const handleChange = useEffectEvent(onChange)
  useEffect(() => {
    const { messageAddress, searchType, tab } = getLocationState()
    if (shouldCanonicalizeTabUrl()) updateUrlForState(tab, searchType, 'replace', messageAddress)

    const report = () => handleChange(getLocationState())
    window.addEventListener('popstate', report)
    window.addEventListener('hashchange', report)
    return () => {
      window.removeEventListener('popstate', report)
      window.removeEventListener('hashchange', report)
    }
  }, [])
}

/** Which page is open, kept in step with the URL. */
// eslint-disable-next-line max-lines-per-function
export const useNavigation = () => {
  const [initial] = useState(getLocationState)
  const [tab, setTabState] = useState<Tab>(initial.tab)
  const [searchType, setSearchTypeState] = useState<SearchType>(() => initial.searchType)
  const [messageAddress, setMessageAddress] = useState<`0x${string}` | null>(initial.messageAddress ?? null)
  const [peer, setPeer] = useState<null | PeerWithCountry>(null)
  /** Peer the URL asks for, until the node reports it or the user leaves. */
  const requestedPeerRef = useRef(initial.peerAddress)
  const knownPeersRef = useRef<PeerWithCountry[]>([])

  /** Opens the peer the URL asks for if it is among `peers`, the peers the node last reported. */
  const openRequestedPeer = (peers: PeerWithCountry[]) => {
    knownPeersRef.current = peers
    const requested = peers.find(({ address }) => address === requestedPeerRef.current)
    if (!requested) return
    setPeer(requested)
    requestedPeerRef.current = undefined
  }

  useUrlChanges((location) => {
    setTabState(location.tab)
    setSearchTypeState(() => location.searchType)
    setMessageAddress(location.messageAddress ?? null)
    setPeer(null)
    requestedPeerRef.current = location.peerAddress
    if (location.peerAddress) openRequestedPeer(knownPeersRef.current)
  })

  const closePeer = () => {
    setPeer(null)
    window.history.pushState(null, '', '/peers')
  }

  const setTab = (next: SetStateAction<Tab>) => setTabState((previous) => {
    const resolved = typeof next === 'function' ? next(previous) : next
    if (resolved === 'peers' && previous === 'peers' && peer !== null) {
      closePeer()
      return previous
    }
    if (resolved !== 'peers' && peer !== null) setPeer(null)
    if (resolved !== previous) {
      requestedPeerRef.current = undefined
      updateUrlForState(resolved, searchType, 'push', messageAddress ?? undefined)
    }
    return resolved
  })

  return {
    closePeer,
    messageAddress,
    openRequestedPeer,
    peer,
    searchType,
    selectMessageAddress: (address: `0x${string}` | null) => {
      setMessageAddress(address)
      updateUrlForState('messages', searchType, 'push', address ?? undefined)
    },
    selectPeer: (selected: null | PeerWithCountry) => {
      setPeer(selected)
      if (!selected) return
      requestedPeerRef.current = undefined
      setTabState('peers')
      window.history.pushState(null, '', `/peers/${selected.address}`)
    },
    setSearchType: (next: SetStateAction<SearchType>) => setSearchTypeState((previous) => {
      const resolved = typeof next === 'function' ? next(previous) : next
      if (resolved !== previous && tab === 'search') updateUrlForState('search', resolved)
      return resolved
    }),
    setTab,
    tab,
  }
}
