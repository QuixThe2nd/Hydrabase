import ipLookup from '@iplookup/country'

import { normalizeHostname, parseEndpoint } from './utils'

interface DnsAnswer {
  data?: string
  type?: number
}

interface DnsResponse {
  Answer?: DnsAnswer[]
}

const ipMap = new Map<string, string>()
const resolvedHostMap = new Map<string, Promise<null | string>>()

const IPV4_PART = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const IPV4_REGEX = new RegExp(`^(?:${IPV4_PART}\\.){3}${IPV4_PART}$`, 'u')
const IPV6_REGEX = /^[\da-f:]+$/iu

const isIpAddress = (hostname: string): boolean => IPV4_REGEX.test(hostname) || (hostname.includes(':') && IPV6_REGEX.test(hostname))

const lookupDnsRecord = async (hostname: string, recordType: 'A' | 'AAAA'): Promise<null | string> => {
  try {
    const response = await fetch(`https://dns.google/resolve?name=${encodeURIComponent(hostname)}&type=${recordType}`, {
      headers: { accept: 'application/dns-json' },
    })
    if (!response.ok) return null

    const payload = await response.json() as DnsResponse
    const answer = payload.Answer?.find(({ data, type }) => Boolean(data) && (recordType === 'A' ? type === 1 : type === 28))
    return answer?.data ?? null
  } catch {
    return null
  }
}

const resolveHostnameToIp = (hostname: string): Promise<null | string> => {
  const normalizedHostname = normalizeHostname(hostname)
  if (!normalizedHostname || isIpAddress(normalizedHostname)) return Promise.resolve(normalizedHostname || null)

  const pendingResolution = resolvedHostMap.get(normalizedHostname)
  if (pendingResolution) return pendingResolution

  const resolution = (async () => {
    const ip = await lookupDnsRecord(normalizedHostname, 'A') ?? await lookupDnsRecord(normalizedHostname, 'AAAA')
    // Lookups share a pending answer, but the next one has to try again after a failure.
    if (!ip) resolvedHostMap.delete(normalizedHostname)
    return ip
  })()

  resolvedHostMap.set(normalizedHostname, resolution)
  return resolution
}

const getCountry = async (ip: string): Promise<string> => {
  const known = ipMap.get(ip)
  if (known) return known
  const result = await ipLookup(ip)
  if (!result || !('country' in result) || !result.country) return 'N/A'
  const { country } = result
  ipMap.set(ip, country)
  return country
}

/** The country `endpoint` is in, or `'N/A'` if that cannot be looked up. Asks outside services, so only the dashboard of a node may use this. */
export const getCountryForHost = async (endpoint: string): Promise<string> => {
  try {
    const { hostname } = parseEndpoint(endpoint)
    const resolvedIp = await resolveHostnameToIp(hostname)
    return resolvedIp ? await getCountry(resolvedIp) : 'N/A'
  } catch {
    return 'N/A'
  }
}
