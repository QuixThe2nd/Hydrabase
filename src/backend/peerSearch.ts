import { Parser } from 'expr-eval'

import type { Config } from '../types/hydrabase'
import type { Request, SearchResult } from '../types/hydrabase-schemas'
import type { Trace } from '../utils/trace'
import type { Peer } from './Peer'
import type { PeerMap } from './PeerMap'

import { isFilmSearch } from '../types/hydrabase-schemas'
import { warn } from '../utils/log'
import { getResultKey } from './resultKey'
import { avg, scorePlugins } from './scoring'

const parser = new Parser()
parser.functions.avg = (...args: number[]) => avg(args)

/** What the node found itself, which decides how far a peer is right. */
export interface OwnAnswers { confirmedHashes: Set<bigint>; installedPlugins: Set<string> }

const searchPeer = async <T extends Request['type']>(formulas: Config['formulas'], request: Request & { type: T }, peer: Peer, ownAnswers: Promise<OwnAnswers>, trace: Trace) => {
  const response = await peer.search(request.type, request.query, trace, ownAnswers)
  if (response.length === 0) return []
  const { confirmedHashes, installedPlugins } = await ownAnswers
  const peerResults = response.map(result => ({ hash: getResultKey(result), result }))
  const accuracies = peerResults.map(({ hash, result: { plugin_id } }) => confirmedHashes.has(hash) ? { match: 1, mismatch: 0, plugin_id } : { match: 0, mismatch: 1, plugin_id })
  const peerConfidence = scorePlugins(formulas.pluginConfidence, accuracies, installedPlugins)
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
  const merged = new Map<bigint, { confidences: number[]; result: SearchResult[T] }>()
  for (const { answer, peer } of searches) {
    try {
      // Merge only once the whole answer is scored, so a peer that fails halfway adds nothing.
      for (const { confidence, hash, result } of await answer) {
        const previous = merged.get(hash)
        const isBest = !previous || confidence > Math.max(...previous.confidences)
        // The address in the answer is only a claim, so the result gets the one that the connection proved.
        merged.set(hash, { confidences: [...previous?.confidences ?? [], confidence], result: isBest ? { ...result, address: peer.address } : previous.result })
      }
    } catch (err) {
      warn('WARN:', `[PEERS] Skipping ${peer.username} ${peer.address} ${peer.hostname} in search: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  trace.step(`[PEERS] Received ${merged.size} results`)
  return new Map([...merged].map(([hash, { confidences, result }]) => [hash, { ...result, confidence: avg(confidences) }]))
}
