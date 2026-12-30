import { isIPv6 } from 'node:net'
import z from 'zod'

import { error } from '../../utils/log'

const PEER_PORT_MIN = 4000
const PEER_PORT_MAX = 5000

export const isPeerLocalHostname = (hostname: string): boolean =>
  hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]'

const isPrivateIPv4Host = (host: string): boolean => {
  if (!/^\d+\.\d+\.\d+\.\d+$/u.test(host)) return false
  const [aRaw, bRaw] = host.split('.')
  const a = Number(aRaw)
  const b = Number(bRaw)
  if (a === 10) return true
  if (a === 127) return true
  if (a === 192 && b === 168) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  return false
}

/** Whether a host is on this machine or in a private network. Other networks can have another host at the same address. */
export const isLocalHost = (host: string): boolean => isPeerLocalHostname(host) || isPrivateIPv4Host(host)

/** Returns true if the peer is allowed (localhost or port in range 4000-5000), false otherwise. */
export const isAllowedPeer = (hostname: string, port: number): boolean =>
  isPeerLocalHostname(hostname) || (port >= PEER_PORT_MIN && port <= PEER_PORT_MAX)

/** Characters that end the host in a URL or are not allowed in one. Colons and brackets only occur in IPv6 addresses. */
const FORBIDDEN_IN_HOST = /[\s\p{Cc}#%/<>?@\\^|]/u

/** Whether text from another peer is only a host and a port, so that a URL built from it leads to that host and to no other path. */
export const isPeerHostname = (hostname: unknown): hostname is `${string}:${number}` => {
  if (typeof hostname !== 'string') return false
  const separatorIndex = hostname.lastIndexOf(':')
  const [host, port] = [hostname.slice(0, separatorIndex), hostname.slice(separatorIndex + 1)]
  if (separatorIndex < 1 || !/^\d+$/u.test(port) || Number(port) < 1 || Number(port) > 65_535) return false
  if (/[:[\]]/u.test(host)) return isIPv6(host.replace(/^\[(?<address>.*)\]$/u, '$<address>')) && !host.includes('%')
  return !FORBIDDEN_IN_HOST.test(host)
}

export const describeInvalidHostname = (hostname: unknown): string => `Invalid hostname ${JSON.stringify(hostname)}`

export const PeerHostnameSchema = z.custom<`${string}:${number}`>(isPeerHostname, { error: ({ input }) => describeInvalidHostname(input) })

const ipServers = ['https://icanhazip.com', 'https://api.ipify.org']
const IP_FETCH_TIMEOUT_MS = 3_000

const fetchWithTimeout = async (url: string, timeoutMs: number): Promise<Response> => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { signal: controller.signal })
  } finally {
    clearTimeout(timeout)
  }
}

export const getIp = async (): Promise<string> => {
  for (const ipServer of ipServers) {
    try {
      const response = await fetchWithTimeout(ipServer, IP_FETCH_TIMEOUT_MS)
      if (!response.ok) {
        error('ERROR:', `[IP] Failed to fetch external IP from ${ipServer}`, { e: new Error(`Received HTTP ${response.status}`) })
        continue
      }
      const ip = (await response.text()).trim()
      if (!ip) {
        error('ERROR:', `[IP] Failed to fetch external IP from ${ipServer}`, { e: new Error('Received empty response') })
        continue
      }
      return ip
    } catch (e) {
      error('ERROR:', `[IP] Failed to fetch external IP from ${ipServer}`, { e })
    }
  }
  return '127.0.0.1'
}
