import { afterAll, beforeAll, describe, expect, it } from 'bun:test'

type IpLookup = (ip: string) => Promise<null | { country?: string }>

const CDN_PACKAGE = 'https://cdn.jsdelivr.net/npm/@iplookup/country'
const CDN_URL = `${CDN_PACKAGE}/`
const CDN_VERSION = '1.0.20260331'
const VERSIONED_URL = `${CDN_URL.slice(0, -1)}@${CDN_VERSION}/`
const PACKAGE_DIR = new URL('../../node_modules/@iplookup/country/', import.meta.url)

// The package ships the real CDN index files and data shards next to its
// entrypoint; read them via the real fetch (bun supports file: URLs) before
// the stub below replaces global fetch.
const realFetch = globalThis.fetch
const ipv4Index = new Uint32Array(await (await realFetch(new URL('4.idx', PACKAGE_DIR))).arrayBuffer())
const ipv6Index = new BigUint64Array(await (await realFetch(new URL('6.idx', PACKAGE_DIR))).arrayBuffer())

// Serve every CDN request from the shipped package files so lookups run fully
// offline against the real dataset: strip the CDN prefix and an optional
// version segment, then read the matching file.
const requestedUrls: string[] = []
let versioned = true

const stubbedFetch = (input: Parameters<typeof fetch>[0]): Promise<Response> => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (!url.startsWith(CDN_PACKAGE)) return realFetch(input)
  requestedUrls.push(url)
  const file = url.slice(CDN_PACKAGE.length).replace(/^\/?(?:@[^/]+\/)?/u, '')
  return (async () => {
    const bytes = await (await realFetch(new URL(file, PACKAGE_DIR))).arrayBuffer()
    if (versioned && file.endsWith('.idx')) {
      return new Response(bytes, { headers: { 'x-jsd-version': CDN_VERSION } })
    }
    return new Response(bytes)
  })()
}

let ipLookup: IpLookup

beforeAll(async () => {
  globalThis.fetch = stubbedFetch as typeof fetch
  // The module starts its CDN preloads while evaluating, so fetch and the
  // __CDN_URL__ build-time define must be in place first; a static import
  // is hoisted above both and cannot work here.
  Reflect.set(globalThis, '__CDN_URL__', CDN_URL)
  Reflect.deleteProperty(require.cache, Bun.resolveSync('@iplookup/country', import.meta.dir))
  ;({ default: ipLookup } = await import('@iplookup/country'))
})

afterAll(() => {
  globalThis.fetch = realFetch
  Reflect.deleteProperty(require.cache, Bun.resolveSync('@iplookup/country', import.meta.dir))
})

describe('@iplookup/country resolves real countries from its shipped files', () => {
  it('downloads 6.idx for the IPv6 preload, not the IPv4 index', () => {
    expect(requestedUrls).toContain(`${CDN_URL}6.idx`)
    expect(requestedUrls).toContain(`${CDN_URL}4.idx`)
  })

  it('resolves IPv6 peers to real countries from the shipped shards', async () => {
    await expect(ipLookup('2001:4860:4860::8888')).resolves.toEqual({ country: 'US' })
    await expect(ipLookup('2a01:4f8::1')).resolves.toEqual({ country: 'DE' })
    await expect(ipLookup('2406:da18::1')).resolves.toEqual({ country: 'SG' })
  })

  it('builds the IPv6 index from all 8192 index bytes', async () => {
    // The final index boundary must resolve through the last index entry; a
    // half-sized index (first 4096 bytes) would land in an earlier shard.
    const lastIp = `${(ipv6Index[ipv6Index.length - 1] ?? 0n).toString(16).padStart(16, '0').replace(/.{4}/gu, '$&:').replace(/:$/u, '')}::`
    await expect(ipLookup(lastIp)).resolves.toEqual({ country: 'PL' })
    expect(requestedUrls).toContain(`${VERSIONED_URL}6/${(ipv6Index.length - 1).toString(36).padStart(2, '_')}`)
  })

  it('resolves IPv4 peers to real countries from the shipped shards', async () => {
    await expect(ipLookup('8.8.8.8')).resolves.toEqual({ country: 'US' })
    await expect(ipLookup('1.1.1.1')).resolves.toEqual({ country: 'AU' })
  })

  it('builds the IPv4 index from all 4096 index bytes', async () => {
    const last = ipv4Index[ipv4Index.length - 1] ?? 0
    const lastIp = [2 ** 24, 2 ** 16, 2 ** 8, 1].map((scale) => Math.floor(last / scale) % 256).join('.')
    await expect(ipLookup(lastIp)).resolves.toEqual({ country: 'BD' })
    expect(requestedUrls).toContain(`${VERSIONED_URL}4/${(ipv4Index.length - 1).toString(36).padStart(2, '_')}`)
  })
})

describe('@iplookup/country without x-jsd-version', () => {
  let lookup: IpLookup

  beforeAll(async () => {
    versioned = false
    // A fresh module preloads the indexes from the headerless responses instead of using cached ones.
    Reflect.deleteProperty(require.cache, Bun.resolveSync('@iplookup/country', import.meta.dir))
    ;({ default: lookup } = await import('@iplookup/country'))
  })

  it.each(['8.8.8.8', '2001:4860:4860::8888'])('resolves %s using the unversioned index and shards', async (ip) => {
    await expect(lookup(ip)).resolves.toEqual({ country: 'US' })
  })
})
