import { Parser } from 'expr-eval'

import type { Config } from '../types/hydrabase'
import type { Request, SearchResult } from '../types/hydrabase-schemas'
import type { Trace } from '../utils/trace'
import type { Peer } from './Peer'
import type { PeerMap } from './PeerMap'

import { isFilmSearch } from '../types/hydrabase-schemas'
import { warn } from '../utils/log'
import { getResultKey } from './resultKey'

const avg = (numbers: number[]) => numbers.reduce((accumulator, currentValue) => accumulator + currentValue, 0) / numbers.length

const parser = new Parser()
parser.functions.avg = (...args: number[]) => avg(args)

const checkPluginMatches = (peerResults: { hash: bigint; result: { plugin_id: string } }[], confirmedHashes: Set<bigint>) => {
  const pluginMatches: Record<string, { match: number, mismatch: number }> = {}
  for (const { hash, result } of peerResults) {
    const entry = pluginMatches[result.plugin_id] ?? { match: 0, mismatch: 0 }
    if (confirmedHashes.has(hash)) entry.match++
    else entry.mismatch++
    pluginMatches[result.plugin_id] = entry
  }
  return pluginMatches
}

const calculatePeerConfidence = (formulas: Config['formulas'], pluginMatches: Record<string, { match: number, mismatch: number }>, installedPlugins: Set<string>) => {
  const scores = Object.entries(pluginMatches)
    .filter(([pluginId]) => installedPlugins.has(pluginId))
    .map(([, { match, mismatch }]) => Parser.evaluate(formulas.pluginConfidence, { x: match, y: mismatch }))
  return scores.length > 0 ? avg(scores) : 0
}

/** What the node found itself, which decides how far a peer is right. */
export interface OwnAnswers { confirmedHashes: Set<bigint>; installedPlugins: Set<string> }

const searchPeer = async <T extends Request['type']>(formulas: Config['formulas'], request: Request & { type: T }, peer: Peer, ownAnswers: Promise<OwnAnswers>, trace: Trace) => {
  const response = await peer.search(request.type, request.query, trace, ownAnswers)
  if (response.length === 0) return []
  const { confirmedHashes, installedPlugins } = await ownAnswers
  const peerResults = response.map(result => ({ hash: getResultKey(result), result }))
  const peerConfidence = calculatePeerConfidence(formulas, checkPluginMatches(peerResults, confirmedHashes), installedPlugins)
  const { historicConfidence } = peer // Every read checks all saved answers of the peer
  return peerResults.map(({ hash, result }) => ({
    confidence: parser.evaluate(formulas.finalConfidence, { x: peerConfidence, y: result.confidence, z: historicConfidence }),
    hash,
    result,
  }))
}

/** Asks all peers that can answer at the same time and scores their answers once the own lookup has finished. Of equal answers, the one with the highest confidence is kept. A peer that fails is skipped. */
export const searchPeers = async <T extends Request['type']>(peers: PeerMap, formulas: Config['formulas'], request: Request & { type: T }, ownAnswers: Promise<OwnAnswers>, trace: Trace): Promise<Map<bigint, SearchResult[T]>> => {
  const addresses = peers.addresses.filter(address => !isFilmSearch(request.type) || peers.get(address)?.exchangesFilms)
  trace.step(`[PEERS] Searching ${addresses.length} peer${addresses.length === 1 ? '' : 's'} for ${request.type}`)
  const searches = addresses.flatMap(address => {
    const peer = peers.get(address)
    if (!peer) {
      warn('DEVWARN:', `[PEERS] Peer not found ${address}`)
      return []
    }
    return [{ answer: searchPeer(formulas, request, peer, ownAnswers, trace), peer }]
  })
  await Promise.allSettled([ownAnswers, ...searches.map(({ answer }) => answer)])
  await ownAnswers // If the own lookup failed, no peer is to blame

  // Merge in the order in which the peers connected, so the results do not depend on which one answers first.
  const results = new Map<bigint, SearchResult[T] & { confidences: number[] }>()
  for (const { answer, peer } of searches) {
    try {
      // Merge only once the whole answer is scored, so a peer that fails halfway adds nothing.
      for (const { confidence, hash, result } of await answer) {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { address: _address, confidence: _confidence, ...content } = result
        const previous = results.get(hash)
        const isBest = !previous || confidence > Math.max(...previous.confidences)
        results.set(hash, { ...isBest ? content as Exclude<SearchResult[T], 'confidence'> : previous, confidences: [...previous?.confidences ?? [], confidence] })
      }
    } catch (err) {
      warn('WARN:', `[PEERS] Skipping ${peer.username} ${peer.address} ${peer.hostname} in search: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  trace.step(`[PEERS] Received ${results.size} results`)
  return new Map([...results].map(([hash, result]) => [hash, { ...result, confidence: avg(result.confidences) }]))
}
