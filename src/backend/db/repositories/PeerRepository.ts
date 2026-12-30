import { sql } from 'drizzle-orm'
import { Parser } from 'expr-eval'

import type { DB } from '..'
import type { PeerStats, PluginAccuracy } from '../../../types/hydrabase'
import type { MetadataPlugin } from '../../../types/hydrabase-schemas'

import { isSameList } from '../storedList'

/** Details that stay the same for an ID, unlike popularity, followers, genres and links. Old albums may lack some, which are loaded as empty values. */
const COMPARISONS = {
  albums: {
    lists: sql`local.artists AS localArtists, peer.artists AS peerArtists`,
    sameDetails: sql`COALESCE(local.name, '') = COALESCE(peer.name, '')
      AND COALESCE(local.album_type, '') = COALESCE(peer.album_type, '')
      AND COALESCE(local.release_date, '') = COALESCE(peer.release_date, '')
      AND COALESCE(local.total_tracks, 0) = COALESCE(peer.total_tracks, 0)`,
  },
  artists: {
    lists: sql`NULL AS localArtists, NULL AS peerArtists`,
    sameDetails: sql`local.name = peer.name`,
  },
  tracks: {
    lists: sql`local.artists AS localArtists, peer.artists AS peerArtists`,
    sameDetails: sql`local.name = peer.name AND local.album = peer.album AND local.duration_ms = peer.duration_ms`,
  },
}

const avg = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0) / numbers.length

export class PeerRepository {
  constructor(private readonly db: DB, private pluginConfidenceFormula: string) {}

  accumulateSessionStats(address: `0x${string}`, sessionUL: number, sessionDL: number): void {
    try {
      this.db.run(sql.raw(`
        INSERT INTO peer_stats (address, lifetime_ul, lifetime_dl) 
        VALUES ('${address}', ${sessionUL}, ${sessionDL})
        ON CONFLICT(address) DO UPDATE SET
          lifetime_ul = lifetime_ul + ${sessionUL},
          lifetime_dl = lifetime_dl + ${sessionDL}
      `))
    } catch {
      // Table might not exist on old databases; will be created on next migration
    }
  }

  collectPeerStats(address: `0x${string}`, installedPlugins: MetadataPlugin[], announcedPlugins: string[] = []): PeerStats {
    const installedPluginIds = new Set(installedPlugins.map(p => p.id))
    const peerPlugins = [...new Set(announcedPlugins)]
    let totalMatches = 0
    let totalMismatches = 0

    for (const table of ['tracks', 'artists', 'albums'] as const) {
      for (const { match, mismatch, plugin_id } of this.getMatchStats(table, address)) {
        if (!installedPluginIds.has(plugin_id)) continue
        totalMatches += match
        totalMismatches += mismatch
      }
    }

    return {
      address,
      peerPlugins,
      sharedPlugins: peerPlugins.filter(pl => installedPluginIds.has(pl)),
      totalMatches,
      totalMismatches,
      votes: {
        albums:  this.countByAddress('albums',  address),
        artists: this.countByAddress('artists', address),
        tracks:  this.countByAddress('tracks',  address),
      },
    }
  }

  countByAddress(table: 'albums' | 'artists' | 'tracks', address: `0x${string}`): number {
    return this.db.all<{ n: number }>(
      sql`SELECT COUNT(*) AS n FROM ${sql.raw(table)} WHERE address = ${address}`
    )[0]?.n ?? 0
  }

  getConnectionCount(address: `0x${string}`): number {
    try {
      const result = this.db.all<{ count: number }>(sql.raw(`
        SELECT COUNT(DISTINCT announcer_address) AS count FROM announced_peers 
        WHERE announced_address = '${address}'
      `))
      return result[0]?.count ?? 0
    } catch {
      // Table might not exist on old databases
      return 0
    }
  }

  getConnections(address: `0x${string}`): `0x${string}`[] {
    try {
      const result = this.db.all<{ announcer_address: string }>(sql.raw(`
        SELECT DISTINCT announcer_address FROM announced_peers 
        WHERE announced_address = '${address}'
      `))
      return result.map(r => r.announcer_address as `0x${string}`)
    } catch {
      // Table might not exist on old databases
      return []
    }
  }

  getHistoricConfidence(address: `0x${string}`, installedPlugins: MetadataPlugin[]): number {
    const rows = [
      ...this.getMatchStats('tracks',  address),
      ...this.getMatchStats('artists', address),
      ...this.getMatchStats('albums',  address),
    ]

    const merged: Record<string, { match: number; mismatch: number }> = {}
    for (const { match, mismatch, plugin_id } of rows) {
      if (!merged[plugin_id]) merged[plugin_id] = { match: 0, mismatch: 0 }
      merged[plugin_id].match    += match
      merged[plugin_id].mismatch += mismatch
    }

    const installedPluginIds = new Set(installedPlugins.map(p => p.id))
    const scores = Object.entries(merged)
      .filter(([pluginId]) => installedPluginIds.has(pluginId))
      .map(([, { match, mismatch }]) =>
        Parser.evaluate(this.pluginConfidenceFormula, { x: match, y: mismatch })
      )

    return scores.length > 0 ? avg(scores) : 0
  }

  getLifetimeStats(address: `0x${string}`): { lifetimeDL: number; lifetimeUL: number } {
    try {
      const [result] = this.db.all<{ lifetime_dl: number; lifetime_ul: number }>(sql.raw(`
        SELECT lifetime_dl, lifetime_ul FROM peer_stats WHERE address = '${address}'
      `))
      return result ? { lifetimeDL: result.lifetime_dl, lifetimeUL: result.lifetime_ul } : { lifetimeDL: 0, lifetimeUL: 0 }
    } catch {
      // Table might not exist on old databases; will be created on next migration
      return { lifetimeDL: 0, lifetimeUL: 0 }
    }
  }

  /** Counts only items this node has saved itself, because nothing else shows whether the peer was right. */
  getMatchStats(table: 'albums' | 'artists' | 'tracks', address: `0x${string}`): PluginAccuracy[] {
    const { lists, sameDetails } = COMPARISONS[table]
    const rows = this.db.all<{ localArtists: null | string; peerArtists: null | string; plugin_id: string; sameDetails: 0 | 1 }>(sql`
      SELECT peer.plugin_id, ${sameDetails} AS sameDetails, ${lists}
      FROM ${sql.raw(table)} peer
      JOIN ${sql.raw(table)} local
        ON local.id = peer.id AND local.plugin_id = peer.plugin_id AND local.address = '0x0'
      WHERE peer.address = ${address}
    `)

    const stats = new Map<string, PluginAccuracy>()
    for (const { localArtists, peerArtists, plugin_id, sameDetails } of rows) {
      const entry = stats.get(plugin_id) ?? { match: 0, mismatch: 0, plugin_id }
      if (sameDetails && isSameList(localArtists, peerArtists)) entry.match++
      else entry.mismatch++
      stats.set(plugin_id, entry)
    }
    return [...stats.values()]
  }

  getPlugins(address: `0x${string}`): string[] {
    return this.db.all<{ plugin_id: string }>(sql.raw(`
      SELECT DISTINCT plugin_id FROM tracks WHERE address = '${address}' AND confidence = 1
      UNION SELECT DISTINCT plugin_id FROM artists WHERE address = '${address}' AND confidence = 1
      UNION SELECT DISTINCT plugin_id FROM albums WHERE address = '${address}' AND confidence = 1
    `)).map(r => r.plugin_id)
  }

  recordAnnouncement(announcedAddress: `0x${string}`, announcerAddress: `0x${string}`): void {
    try {
      this.db.run(sql.raw(`
        INSERT INTO announced_peers (announced_address, announcer_address, timestamp) 
        VALUES ('${announcedAddress}', '${announcerAddress}', ${Date.now()})
        ON CONFLICT(announcer_address, announced_address) DO UPDATE SET
          timestamp = ${Date.now()}
      `))
    } catch {
      // Table might not exist on old databases; will be created on next migration
    }
  }

  setPluginConfidenceFormula(formula: string): void {
    this.pluginConfidenceFormula = formula
  }
}
