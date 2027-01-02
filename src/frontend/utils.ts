import { countryCodeEmoji } from 'country-code-emoji'

import type { Config, NodeStats, PartialNodeStats, RuntimeConfigEnvVar } from '../types/hydrabase'
import type { SearchType } from './types'

import { toRuntimeConfigEnvVars } from '../types/configEnv'

export const fmtBytes = (bytes: number): string => bytes > 1024 * 1024
  ? `${(bytes / 1024 / 1024).toFixed(2)}MB`
  : bytes > 1024
  ? `${(bytes / 1024).toFixed(2)}KB`
  : `${bytes}B`

export const shortAddr = (a?: null | string): string => a ? `${a.slice(0, 10)}…${a.slice(-6)}` : '—'

/** The normalized `address` if it is one of a web page. Peers can send any other type, such as `javascript:`. */
export const webAddress = (address?: string): string | undefined => {
  if (!address || !/^https?:\/\//iu.test(address)) return undefined
  try {
    return new URL(address).href
  } catch {
    return undefined
  }
}

/** Such as "91.0%" for 0.91. */
export const fmtPercent = (fraction: number): string => `${(fraction * 100).toFixed(1)}%`

/** Such as "1 track" and "2 tracks". */
export const fmtCount = (count: number, singular: string): string => `${count} ${singular}${count === 1 ? '' : 's'}`

/** Such as "1 track found". `artist.tracks` and `album.tracks` find tracks too. */
export const fmtFound = (count: number, type: SearchType): string => `${fmtCount(count, type.slice(type.indexOf('.') + 1, -1))} found`

const fmtDuration = (totalSeconds: number): string => {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor(seconds / 3_600) % 24
  const minutes = Math.floor(seconds / 60) % 60
  const secs = seconds % 60

  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m ${secs}s`
}

export const fmtUptime = (ms: number): string => fmtDuration(ms / 1_000)

export const fmtTimeAgo = (timestamp: null | number | undefined): string => {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '—'

  const diffSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1_000))
  if (diffSeconds < 60) return `${diffSeconds}s ago`

  const diffMinutes = Math.floor(diffSeconds / 60)
  if (diffMinutes < 60) return `${diffMinutes}m ago`

  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours}h ago`

  const diffDays = Math.floor(diffHours / 24)
  return `${diffDays}d ago`
}

export const fmtClock = (totalSeconds: number): string => {
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const hours = Math.floor(seconds / 3_600)
  const minutes = Math.floor(seconds / 60) % 60
  const secs = seconds % 60

  return [hours, minutes, secs].map((value) => String(value).padStart(2, '0')).join(':')
}
/** Nothing if the country is unknowable, as in a web page. */
export const toEmoji = (country?: string): string => country === undefined ? '' : country === 'N/A' || country === '-' ? '🌐' : countryCodeEmoji(country)

export const normalizeHostname = (hostname: string): string => hostname.replace(/^\[(?<host>[^\]]+)\]$/u, '$<host>').replace(/\.$/u, '').toLowerCase()

export const getConfigurableEnvVarsFromConfig = (config: Config): RuntimeConfigEnvVar[] => toRuntimeConfigEnvVars(config)

export const parseEndpoint = (endpoint: string): { hostname: string; port: null | number } => {
  try {
    const url = new URL(endpoint.includes('://') ? endpoint : `ws://${endpoint}`)
    return { hostname: normalizeHostname(url.hostname), port: url.port ? Number(url.port) : null }
  } catch {
    const [hostname = '', port] = endpoint.split(':')
    return { hostname: normalizeHostname(hostname), port: port ? Number(port) || null : null }
  }
}

export const mergePartialStats = (current: NodeStats | null, partial: PartialNodeStats): NodeStats => {
  if (!current) {
    return {
      dhtNodes: partial.dhtNodes ?? [],
      peers: {
        known: partial.peers?.known ?? [],
        plugins: partial.peers?.plugins ?? [],
        pluginVotes: partial.peers?.pluginVotes ?? {},
        votes: partial.peers?.votes ?? { albums: 0, artists: 0, tracks: 0 },
      },
      self: {
        address: partial.self?.address ?? ('0x0' as const),
        hostname: partial.self?.hostname ?? '',
        nodeStartTime: partial.self?.nodeStartTime ?? Date.now(),
        plugins: partial.self?.plugins ?? [],
        pluginVotes: partial.self?.pluginVotes ?? {},
        votes: partial.self?.votes ?? { albums: 0, artists: 0, tracks: 0 },
      },

    }
  }

  return {
    dhtNodes: partial.dhtNodes ?? current.dhtNodes,
    peers: {
      known: partial.peers?.known ?? current.peers.known,
      plugins: partial.peers?.plugins ?? current.peers.plugins,
      pluginVotes: partial.peers?.pluginVotes ?? current.peers.pluginVotes,
      votes: partial.peers?.votes ?? current.peers.votes,
    },
    self: {
      address: partial.self?.address ?? current.self.address,
      hostname: partial.self?.hostname ?? current.self.hostname,
      nodeStartTime: partial.self?.nodeStartTime ?? current.self.nodeStartTime,
      plugins: partial.self?.plugins ?? current.self.plugins,
      pluginVotes: partial.self?.pluginVotes ?? current.self.pluginVotes,
      votes: partial.self?.votes ?? current.self.votes,
    },
  }
}
