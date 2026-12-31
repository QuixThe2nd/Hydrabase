import type { Trace } from '../../../utils/trace'
import type { Auth, Identity } from '../HIP1_Identity'

import { type Ask, authenticatePeer } from '../../networking/http'
import { splitHostname } from '../../networking/utils'


const authenticateHostname = async (claimedHostname: `${string}:${number}`, claimedAddress: `0x${string}`, preferTransport: 'TCP' | 'UTP', trace: Trace, identity: Identity, ip: { address: string }, ask?: Ask): Promise<[number, string] | Identity> => {
  const result = await authenticatePeer(claimedHostname, preferTransport, trace, ask)
  // Whoever used up its requests must not be taken for a peer that cannot be reached, or it could pass for any peer behind its IP.
  if (!Array.isArray(result) || result[0] === 429) return result
  const actualIP = ip.address
  const { host: claimedIP } = splitHostname(claimedHostname)
  if (actualIP === claimedIP) {
    trace.step(`[WS] [SERVER] NAT detected: same IP (${actualIP}), accepting claimed peer ${claimedAddress} at ${claimedHostname}`)
    return { address: claimedAddress, hostname: claimedHostname, plugins: identity.plugins, userAgent: identity.userAgent, username: identity.username }
  }
  return result
}

export const upgradeHostname = async (hostname: string, auth: Auth, trace: Trace, preferTransport: 'TCP' | 'UTP', _identity: Identity, ip: { address: string }, ask?: Ask) =>
  hostname === auth.hostname || await new Promise<[number, string] | true>(resolve => {
    trace.step(`[HIP4] Verifying claimed hostname ${auth.address} ${auth.hostname}`);
    (async () => {
      const identity = await authenticateHostname(auth.hostname, auth.address, preferTransport, trace, _identity, ip, ask)
      if (Array.isArray(identity)) return resolve(identity)
      if (identity.address !== auth.address) {
        trace.step(`[HIP4] Invalid Address - Expected ${auth.address} - Got ${identity.address}`)
        return resolve([500, 'Invalid address'])
      }
      return resolve(true)
    })()
  })
