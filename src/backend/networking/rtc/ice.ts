import z from 'zod'

export const MAX_MESSAGE = 4 * 1024 * 1024

const toNumber = (ip: string) => ip.split('.').reduce((value, part) => value * 256 + Number(part), 0)

// Conservative IPv4 subset. No names, transition mechanisms, alternate IP spellings or related addresses.
const special = ([
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const).map(([base, bits]) => ({ end: toNumber(base) + 2 ** (32 - bits), start: toNumber(base) }))
const isSpecial = (ip: string) => special.some(({ end, start }) => toNumber(ip) >= start && toNumber(ip) < end)

const allowed = (ip: string, local: boolean) => local ? ip === '127.0.0.1' : z.ipv4().safeParse(ip).success && !isSpecial(ip)
const Candidate = z.strictObject({
  ip: z.ipv4(), port: z.int().min(1024).max(65535), priority: z.int().positive().max(2147483647), type: z.enum(['host', 'srflx', 'relay'])
})
const Ice = z.strictObject({
  candidates: z.array(Candidate).min(1).max(8),
  fingerprint: z.string().regex(/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/iu),
  password: z.string().regex(/^[a-zA-Z0-9+/]{22,128}$/u),
  ufrag: z.string().regex(/^[a-zA-Z0-9+/]{4,64}$/u),
})
export type Ice = z.infer<typeof Ice>

/** All addresses in a description that the other side may get. */
export const findCandidates = (sdp: string, local: boolean) => {
  const candidates = []
  for (const line of sdp.split(/\r?\n/u)) {
    if (!line.startsWith('a=candidate:')) continue
    const [, component, protocol, priority, ip, port, , type] = line.split(' ')
    if (component !== '1' || protocol?.toUpperCase() !== 'UDP' || !ip || !allowed(ip, local)) continue
    const candidate = Candidate.safeParse({ ip, port: Number(port), priority: Number(priority), type })
    if (candidate.success) candidates.push(candidate.data)
  }
  return candidates
}

/** Extract only the data-channel parameters from our own, fully gathered description. */
export const describeIce = (sdp: string, local: boolean): Ice => {
  const lines = sdp.split(/\r?\n/u)
  const value = (prefix: string) => lines.find(line => line.startsWith(prefix))?.slice(prefix.length)
  return Ice.parse({ candidates: findCandidates(sdp, local).slice(0, 8), fingerprint: value('a=fingerprint:sha-256 '), password: value('a=ice-pwd:'), ufrag: value('a=ice-ufrag:') })
}

/** Never give a remote SDP string to the native parser. */
export const remoteSdp = (input: unknown, role: 'answer' | 'offer', local: boolean) => {
  const ice = Ice.parse(input)
  if (ice.candidates.some(({ ip }) => !allowed(ip, local))) throw new Error('Unsafe RTC target')
  return [
    'v=0', 'o=- 1 1 IN IP4 0.0.0.0', 's=-', 't=0 0', 'a=group:BUNDLE 0', `a=fingerprint:sha-256 ${ice.fingerprint}`,
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=mid:0', 'a=sendrecv', 'a=sctp-port:5000',
    `a=max-message-size:${MAX_MESSAGE}`, `a=setup:${role === 'offer' ? 'actpass' : 'active'}`, `a=ice-ufrag:${ice.ufrag}`, `a=ice-pwd:${ice.password}`,
    ...ice.candidates.map(({ ip, port, priority, type }, index) => `a=candidate:${index + 1} 1 UDP ${priority} ${ip} ${port} typ ${type}`),
    'a=end-of-candidates', '',
  ].join('\r\n')
}
