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

it.each([
  { first: '10.0.0.0', last: '10.255.255.255', outside: ['9.255.255.255', '11.0.0.0'] },
  { first: '100.64.0.0', last: '100.127.255.255', outside: ['100.63.255.255', '100.128.0.0'] },
  { first: '172.16.0.0', last: '172.31.255.255', outside: ['172.15.255.255', '172.32.0.0'] },
  { first: '192.88.99.0', last: '192.88.99.255', outside: ['192.88.98.255', '192.88.100.0'] },
  { first: '198.18.0.0', last: '198.19.255.255', outside: ['198.17.255.255', '198.20.0.0'] },
  { first: '224.0.0.0', last: '255.255.255.255', outside: ['223.255.255.255'] },
])('rejects exactly the special range from $first to $last', ({ first, last, outside }) => {
  const connect = (ip: string) => remoteSdp({ ...offer, candidates: [{ ...offer.candidates[0], ip }] }, 'offer', false)
  for (const ip of [first, last]) expect(() => connect(ip)).toThrow('Unsafe RTC target')
  for (const ip of outside) expect(connect(ip)).toContain(` ${ip} 41000 `)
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
