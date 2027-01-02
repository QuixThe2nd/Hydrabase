import type { Config } from '../types/hydrabase'
import type { Request, Response, SearchResult } from '../types/hydrabase-schemas'
import type MetadataManager from './metadata'
import type PeerManager from './PeerManager'

import { Trace } from '../utils/trace'
import { getResultKey } from './resultKey'

/** What a search needs from the connected peers. */
type SearchablePeers = Pick<PeerManager, 'canAsk' | 'requestAll'>

/** Adds what the node found itself or saved from peers, without replacing a freshly scored answer by an older cached copy of it. */
const addKnownResults = <T extends SearchResult[Request['type']]>(results: Map<bigint, T>, known: (readonly [bigint, T])[]) => {
  for (const [hash, result] of known) {
    if (result.address === '0x0' || !results.has(hash)) results.set(hash, result)
  }
  return results
}

export class Node {
  private peers?: SearchablePeers
  constructor(
    private readonly metadataManager: MetadataManager,

    private readonly formulas: Config['formulas']
  ) {}

  public readonly search = async <T extends Request['type']>(type: T, query: string, searchPeers = true): Promise<Response<T>> => {
    // Reads the saved results before any peer is asked
    const ownLookup = this.metadataManager.handleRequest({ query, type }, this.getPeerConfidence)
    if (!searchPeers || !this.peers) return ownLookup
    const ownAnswers = ownLookup.then(results => {
      const keyedResults = results.map(result => [getResultKey(result), result] as const)
      // Cached peer answers are included in results, but only first-hand ones may confirm what a peer says
      const firstHandResults = keyedResults.filter(([, { address }]) => address === '0x0')
      return {
        confirmedHashes: new Set(firstHandResults.map(([hash]) => hash)),
        installedPlugins: new Set(firstHandResults.map(([, { plugin_id }]) => plugin_id)),
        keyedResults,
      }
    })

    if (!this.peers.canAsk(type)) return [...addKnownResults(new Map(), (await ownAnswers).keyedResults).values()] as Response<T>

    const trace = Trace.start(`Searching for ${type}`)
    // Fails as soon as the own lookup does, without waiting for the peers
    const [{ keyedResults }, peerResults] = await Promise.all([ownAnswers, this.peers.requestAll(this.formulas, { query, type }, ownAnswers, trace)]).catch((err: unknown) => {
      trace.softFail('Own lookup failed')
      throw err
    })
    const noPeerResults = peerResults.size === 0

    addKnownResults(peerResults, keyedResults)

    if (noPeerResults) trace.fail('No peer results')
    else if (peerResults.size === 0) trace.fail('No results')
    else trace.success()

    return [...peerResults.values()] as Response<T>
  }
  public readonly setPeerContext = (peers: SearchablePeers, getPeerConfidence: (address: `0x${string}`) => number) => {
    this.peers = peers
    this.getPeerConfidence = getPeerConfidence
  }

  // eslint-disable-next-line class-methods-use-this
  private getPeerConfidence: (address: `0x${string}`) => number = () => 0
}

