import z from 'zod'

import type { Config } from '../../../types/hydrabase'
import type { Trace } from '../../../utils/trace'
import type { Account } from '../../crypto/Account'
import type { Ask } from '../../networking/http'

// @ts-expect-error: This is supported by bun
import VERSION from '../../../../VERSION' with { type: 'text' }
import { BRANCH, GIT_HASH } from '../../branch'
import { Signature } from '../../crypto/Signature'
import { describeInvalidHostname, getIp, isPeerHostname, isPeerLocalHostname, PeerHostnameSchema } from '../../networking/utils'
import { upgradeHostname } from '../HIP4_HostnameUpgrades'
import { recoverProofSigner } from './loginProof'
import { getOwnHostnames } from './ownHostnames'

const VERSION_WITH_HASH = `${VERSION.trim()}+${GIT_HASH}`
export const USER_AGENT = `Hydrabase/${BRANCH}-${VERSION_WITH_HASH}`

export const IdentitySchema = z.object({
  address: z.string().regex(/^0x/iu, { message: 'Address must start with 0x' }).transform(val => val as `0x${string}`),
  bio: z.string().max(140, { message: 'Bio must be 140 characters or less' }).optional(),
  hostname: PeerHostnameSchema,
  plugins: z.array(z.string().min(1).max(64)).max(64).default([]),
  userAgent: z.string(),
  username: z.string().regex(/^[a-zA-Z0-9]{3,20}$/u, { message: 'Username must be 3-20 alphanumeric characters, no spaces' })
}).strict()

export const AuthSchema = IdentitySchema.extend({
  signature: z.string()
}).strict()

export type Auth = z.infer<typeof AuthSchema>
export type Identity = z.infer<typeof IdentitySchema>

export const proveServer = async (account: Account, node: Config['node'], trace: Trace, plugins: string[] = []): Promise<Auth> => {
  trace.step('[HIP1] Proving server')
  let {hostname} = node
  if (node.hostname === node.ip && !isPeerLocalHostname(node.hostname)) {
    trace.step('[HIP1] Resolving external IP for server proof')
    try {
      hostname = await getIp()
      trace.step(`[HIP1] External IP resolved to ${hostname}`)
    } catch (e) {
      trace.step(`[HIP1] External IP lookup failed, using configured hostname ${node.hostname}`)
      trace.step(`[HIP1] External IP lookup error: ${String(e)}`)
    }
  }
  const bio = node.bio?.slice(0, 140)
  return {
    address: account.address,
    ...(bio ? { bio } : {}),
    hostname: `${hostname}:${node.port}`,
    plugins,
    signature: account.sign(`I am ${hostname}:${node.port}`, trace, `server proof for ${hostname}:${node.port}`).toString(),
    userAgent: USER_AGENT,
    username: node.username
  }
}

export const verifyServer = (auth: Auth, hostname: string, trace: Trace): [number, string] | true => {
  if (auth.hostname !== hostname) return [500, `Expected ${hostname} but got ${auth.hostname}`]
  if (!Signature.fromString(auth.signature).verify(`I am ${hostname}`, auth.address, trace)) return [500, 'Server provided invalid signature']
  return true
}

export function proveClient(account: Account, node: Config['node'], hostname: `${string}:${number}`, trace: Trace, plugins?: string[], x?: false): Auth
export function proveClient(account: Account, node: Config['node'], hostname: `${string}:${number}`, trace: Trace, plugins: string[] | undefined, x: true): Record<string, string>
export function proveClient(account: Account, node: Config['node'], hostname: `${string}:${number}`, trace: Trace, plugins: string[] = [], x = false): Auth | Record<string, string> {
  trace.step(`[HIP1] Proving client to ${hostname}`)
  const bio = node.bio?.slice(0, 140)
  const result: Auth = {
    address: account.address,
    ...(bio ? { bio } : {}),
    hostname: `${node.hostname}:${node.port}` as `${string}:${number}`,
    plugins,
    signature: account.sign(`I am connecting to ${hostname}`, trace, `client proof for ${hostname}`).toString(),
    userAgent: USER_AGENT,
    username: node.username
  }
  if (!x) return result
  return Object.fromEntries(
    Object.entries(result).flatMap(([key, value]) => value === undefined ? [] : [[`x-${key}`, Array.isArray(value) ? value.join(',') : value]])
  ) as Record<string, string>
}

export const verifyClient = async (
  node: Config['node'],
  hostname: string,
  auth: (Auth & { proof?: string | undefined }) | { apiKey: string },
  apiKey: string | undefined,
  trace: Trace,
  preferTransport: 'TCP' | 'UTP' = node.preferTransport,
  account?: Account,
  identity?: Identity,
  ip?: { address: string },
  ask?: Ask
): Promise<[number, string] | Identity> => {
  if ('apiKey' in auth) {
    trace.step('[HIP1] Verifying API')
    // Without a configured key nobody is the API client, not even a client that sends an empty key.
    return apiKey && auth.apiKey === apiKey
      ? { address: '0x0', ...(node.bio ? { bio: node.bio.slice(0, 140) } : {}), hostname: 'API:0', plugins: [], userAgent: `Hydrabase-API/${VERSION_WITH_HASH}`, username: `${node.username} (API)` }
      : [401, 'Invalid API Key']
  }
  trace.step(`[HIP1] Verifying client ${auth.username} running ${auth.userAgent}`)
  trace.step(`[HIP1] Verifying client address ${auth.address}`)
  if (!isPeerHostname(auth.hostname)) return [400, describeInvalidHostname(auth.hostname)]
  const proofSigner = account && auth.proof !== undefined ? recoverProofSigner(auth.proof, auth.hostname, account.address) : undefined
  if (account && auth.proof !== undefined && proofSigner === undefined) return [400, 'Malformed login proof']
  if (proofSigner !== auth.address) {
    if (proofSigner !== undefined) trace.step(`[HIP1] Login proof for ${auth.address} at ${auth.hostname} is by another account or for another node`)
    // Peers up to 0.1.10 only sign the hostname that they dialled. Any node can pass that login on, so it must be a hostname of this one.
    const signature = Signature.fromString(auth.signature)
    const dialled = getOwnHostnames(node, identity?.hostname, ip?.address).find(own => signature.message === `I am connecting to ${own}`) ?? `${node.hostname}:${node.port}`
    if (!signature.verify(`I am connecting to ${dialled}`, auth.address, trace)) return [403, 'Failed to authenticate address']
  }
  if (account && identity && ip) {
    const isHostnameValid = await upgradeHostname(hostname, auth, trace, preferTransport, identity, ip, ask)
    if (Array.isArray(isHostnameValid)) return isHostnameValid
  }
  return auth
}
