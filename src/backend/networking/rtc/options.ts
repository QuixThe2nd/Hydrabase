import type { IceServer } from 'node-datachannel'

import z from 'zod'

import type { Account } from '../../crypto/Account'

import { isAllowedPeer, isPeerHostname, splitHostname } from '../utils'
import { Address } from './login'

export interface RtcOptions {
  broker?: boolean
  iceServers?: IceServer[]
  loopbackOnly?: boolean
  peers?: Account['address'][]
  via?: `${string}:${number}`
}

const server = (value: string): IceServer => {
  if (!isPeerHostname(value)) throw new Error('Invalid ICE server')
  const { host, port } = splitHostname(value)
  return { hostname: host, port }
}

/** Read only at startup; TURN secrets must never enter runtime settings or telemetry. */
export const rtcOptions = (env: NodeJS.ProcessEnv): RtcOptions => {
  const { HYDRABASE_RTC_STUN: stun, HYDRABASE_RTC_TURN: turn, HYDRABASE_RTC_TURN_PASSWORD: password, HYDRABASE_RTC_TURN_USER: username, HYDRABASE_RTC_VIA: via } = env
  const broker = env['HYDRABASE_RTC_BROKER'] === 'true'
  if (!via) return { broker }
  const peers = z.array(Address).min(1).max(4).safeParse(env['HYDRABASE_RTC_PEERS']?.split(','))
  if (!peers.success || !isPeerHostname(via) || !isAllowedPeer(splitHostname(via).host, splitHostname(via).port)) throw new Error('Invalid RTC via or peers')
  const loopbackOnly = env['HYDRABASE_RTC_LOOPBACK_ONLY'] === 'true'
  if (loopbackOnly && (turn || stun || splitHostname(via).host !== '127.0.0.1')) throw new Error('RTC loopback requires a local broker and no ICE servers')
  const iceServers = stun ? [server(stun)] : []
  if (turn) {
    if (!username || !password) throw new Error('Missing RTC TURN credentials')
    iceServers.push({ ...server(turn), password, relayType: 'TurnUdp', username })
  }
  return { broker, iceServers, loopbackOnly, peers: [...new Set(peers.data)], via }
}
