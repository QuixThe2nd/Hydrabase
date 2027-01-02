import { expect, it } from 'bun:test'

import { describeIce, remoteSdp } from './ice'
import { rtcOptions } from './options'

const fingerprint = Array.from({ length: 32 }, () => 'AA').join(':')
const credentials = `a=fingerprint:sha-256 ${fingerprint}\r\na=ice-ufrag:abcd\r\na=ice-pwd:${'a'.repeat(22)}\r\n`
const offer = describeIce(`${credentials}a=candidate:1 1 UDP 100 8.8.8.8 41000 typ srflx raddr 192.168.1.1 rport 33333\r\na=candidate:2 1 UDP 101 10.1.1.1 44000 typ host\r\n`, false)

it('shares only usable public targets and reconstructs data-only SDP', () => {
  const sdp = remoteSdp(offer, 'offer', false)
  expect(sdp).toContain('8.8.8.8 41000 typ srflx')
  expect(sdp).toContain(fingerprint)
  expect(JSON.stringify(offer)).not.toMatch(/192\.168|10\.1\.1/u)
})

it.each(['localhost', '127.0.0.1', '10.0.0.2', '::ffff:127.0.0.1', '169.254.169.254', '100.64.0.1', '198.18.0.1', '0x7f000001', '192.168.1.3', '224.1.1.1', '8.8.8.8\r\na=candidate:1'])('rejects remote target %s before ICE', ip => {
  expect(() => remoteSdp({ ...offer, candidates: [{ ...offer.candidates[0], ip }] }, 'offer', false)).toThrow()
})

it('rejects injected SDP, excessive candidates, privileged ports and non-local loopback mode', () => {
  for (const patch of [{ fingerprint: `${fingerprint}\r\na=setup:active` }, { candidates: Array(9).fill(offer.candidates[0]) }, { candidates: [{ ...offer.candidates[0], port: 53 }] }]) {
    expect(() => remoteSdp({ ...offer, ...patch }, 'offer', false)).toThrow()
  }
  expect(() => remoteSdp(offer, 'offer', true)).toThrow()
})

it('uses operator ICE configuration only, rejecting missing TURN credentials without quoting secrets', () => {
  const env = { HYDRABASE_RTC_PEERS: `0x${'1'.repeat(40)}`, HYDRABASE_RTC_VIA: 'node.example:4545' }
  expect(rtcOptions(env).iceServers).toEqual([])
  const turn = { ...env, HYDRABASE_RTC_STUN: 'stun.example:3478', HYDRABASE_RTC_TURN: 'turn.example:3478', HYDRABASE_RTC_TURN_PASSWORD: 'secret' }
  expect(() => rtcOptions(turn)).toThrow('Missing RTC TURN credentials')
  expect(rtcOptions({ ...turn, HYDRABASE_RTC_TURN_USER: 'user' }).iceServers).toEqual([{ hostname: 'stun.example', port: 3478 }, { hostname: 'turn.example', password: 'secret', port: 3478, relayType: 'TurnUdp', username: 'user' }])
})
