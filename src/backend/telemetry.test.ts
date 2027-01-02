/* eslint-disable max-lines, max-lines-per-function */
import * as Sentry from '@sentry/bun'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import net from 'node:net'
import * as os from 'node:os'

import type { Config } from '../types/hydrabase'
import type { HydrabaseGlobal } from '../utils/log'

import { Trace } from '../utils/trace'
import { BRANCH } from './branch'
import { Account, generatePrivateKey } from './crypto/Account'
import { authenticatedPeers } from './networking/authenticatedPeers'
import { startServer } from './networking/http'
import { proveClient, proveServer } from './protocol/HIP1_Identity'
import { signLoginProof } from './protocol/HIP1_Identity/loginProof'
import { initTelemetry } from './telemetry'
import { closeTestNodes, createTestNode } from './testing/peerManager'

interface Envelope {
  kind: Kind
  payload: Record<string, unknown>
  text: string
}
type Host = `127.0.0.1:${number}`

type Kind = 'client_report' | 'event' | 'log' | 'session' | 'transaction'

/** Text that no report contains by chance. Sentry lower-cases some names and replaces their dashes, so it has neither. */
const createMarker = (name: string) => `${name}${crypto.randomUUID().replaceAll('-', '')}`

const HARMLESS = createMarker('harmless')
const RIGHT_KEY = createMarker('rightkey')
const WRONG_KEY = createMarker('wrongkey')
const HANDSHAKE = { Connection: 'Upgrade', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Upgrade: 'websocket' }
/** The node takes this for a WebSocket request, but Bun refuses to upgrade it. */
const INCOMPLETE_HANDSHAKE = { Connection: 'Upgrade', Upgrade: 'websocket' }
const NODE: Config['node'] = { connectMessage: '', hostname: '127.0.0.1', ip: '127.0.0.1', listenAddress: '127.0.0.1', port: 0, preferTransport: 'TCP', username: 'TestNode' }

const { serve } = Bun
const realOs = { ...os }
const noCpus: typeof os.cpus = () => []
let cpus = noCpus
await mock.module('node:os', () => ({ ...realOs, cpus: () => cpus() }))

const cleanups: (() => Promise<void> | void)[] = []
let envelopes: Envelope[] = []
let nextEnvelope = Promise.withResolvers<undefined>()

/** Telemetry as the node sets it up, but its reports end up in `envelopes`. */
beforeEach(() => {
  const processEvents = ['uncaughtException', 'unhandledRejection'] as const
  const listeners = processEvents.map(name => process.listeners(name))
  initTelemetry(true, {
    dsn: 'https://public@sentry.invalid/1',
    transport: options => Sentry.createTransport(options, ({ body }) => {
      const text = typeof body === 'string' ? body : new TextDecoder().decode(body)
      const [, header, payload] = text.split('\n').map(line => JSON.parse(line)) as [unknown, { type: Kind }, Envelope['payload']]
      envelopes.push({ kind: header.type, payload, text })
      nextEnvelope.resolve(undefined)
      nextEnvelope = Promise.withResolvers()
      return Promise.resolve({ statusCode: 200 })
    }),
  })
  // Left in place, these would hide the unhandled errors of other tests.
  for (const [index, name] of processEvents.entries()) {
    for (const listener of process.listeners(name)) if (!listeners[index]?.includes(listener)) process.off(name, listener)
  }
  // Sentry starts a session only for the first client of a process.
  Sentry.startSession()
})

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  await closeTestNodes()
  authenticatedPeers.clear()
  await Sentry.close()
  Sentry.getCurrentScope().clear()
  Sentry.getCurrentScope().setClient(undefined)
  Sentry.getIsolationScope().clear()
  Reflect.deleteProperty(globalThis, Symbol.for('opentelemetry.js.api.1'))
  const hydrabaseGlobal = globalThis as HydrabaseGlobal
  delete hydrabaseGlobal.__hydrabaseCaptureException__
  delete hydrabaseGlobal.__hydrabaseLogEvent__
  delete hydrabaseGlobal.__hydrabaseSentryLogger__
  envelopes = []
})

afterAll(async () => {
  Bun.serve = serve
  await mock.module('node:os', () => realOs)
})

const startNode = (): Host => {
  const server = startServer(new Account(generatePrivateKey()), createTestNode().peerManager, NODE, RIGHT_KEY)
  cleanups.push(() => server.stop(true))
  return `127.0.0.1:${Number(server.port)}`
}

/** The bytes of a signature, which look the same however often the JSON around them is escaped. */
const getSignatureBytes = (text: string): string => {
  const bytes = /\d+(?:,\d+){63}/u.exec(text)?.[0]
  if (!bytes) throw new Error('The text has no signature')
  return bytes
}

/** The headers that a peer signs to log in to `host`. The peer is up, so the node can check its hostname. */
const signLogin = (host: Host) => {
  const account = new Account(generatePrivateKey())
  const peer = serve({
    fetch: async (_, { port }) => {
      const trace = Trace.start('Test peer auth', true, true)
      const auth = await proveServer(account, { ...NODE, port: Number(port), username: 'PeerOne' }, trace)
      trace.success()
      return Response.json(auth)
    },
    hostname: '127.0.0.1',
    port: 0,
  })
  cleanups.push(() => peer.stop(true))
  const trace = Trace.start('Test login', true, true)
  const headers = proveClient(account, { ...NODE, port: Number(peer.port), username: 'PeerOne' }, host, trace, [], true)
  trace.success()
  return { headers, signature: getSignatureBytes(headers['x-signature'] ?? '') }
}

/**
 * Sends the header names exactly as written, and returns the status once Sentry has everything about the request. Sentry
 * drops the transactions of a status from 401 to 404 and only counts them in a client report.
 */
const request = async (host: Host, path: string, headers: Record<string, string>) => {
  const { promise, reject, resolve } = Promise.withResolvers<number>()
  const lines = Object.entries({ Host: host, ...headers }).map(([name, value]) => `${name}: ${value}\r\n`)
  const socket = net.connect(Number(host.split(':')[1]), '127.0.0.1', () => { socket.write(`GET ${path} HTTP/1.1\r\n${lines.join('')}\r\n`) })
  socket.once('data', data => { resolve(Number(data.toString().split(' ')[1])) })
  socket.once('error', reject)
  cleanups.push(() => { socket.destroy() })
  const status = await promise
  // The answer to an upgrade is sent before the handler returns, and only then is there a transaction.
  const isRecorded = () => (status >= 401 && status <= 404) || envelopes.some(({ kind, payload }) => kind === 'transaction' && String(payload['transaction']).endsWith(path))
  while (!isRecorded()) await nextEnvelope.promise
  Sentry.endSession()
  await Sentry.flush()
  // What Sentry drops during a flush may only be counted in the next one.
  await Sentry.flush()
  return status
}

const getKinds = (text = '') => [...new Set(envelopes.filter(envelope => envelope.text.toLowerCase().includes(text)).map(({ kind }) => kind))].sort()

describe('Sentry reports', () => {
  it.each<{ description: string; headers: Record<string, string>; key: string; kinds: Kind[]; status: number }>([
    { description: 'right key in X-Api-Key', headers: { ...HANDSHAKE, 'X-Api-Key': RIGHT_KEY }, key: RIGHT_KEY, kinds: ['log', 'session', 'transaction'], status: 101 },
    { description: 'right key in Sec-WebSocket-Protocol', headers: { ...HANDSHAKE, 'Sec-WebSocket-Protocol': `x-api-key-${RIGHT_KEY}` }, key: RIGHT_KEY, kinds: ['log', 'session', 'transaction'], status: 101 },
    { description: 'right key in x-api-key, failed upgrade', headers: { ...INCOMPLETE_HANDSHAKE, 'x-api-key': RIGHT_KEY }, key: RIGHT_KEY, kinds: ['event', 'log', 'session', 'transaction'], status: 500 },
    { description: 'right key in sec-websocket-protocol, failed upgrade', headers: { ...INCOMPLETE_HANDSHAKE, 'sec-websocket-protocol': `x-api-key-${RIGHT_KEY}` }, key: RIGHT_KEY, kinds: ['event', 'log', 'session', 'transaction'], status: 500 },
    { description: 'wrong key in X-API-KEY', headers: { ...HANDSHAKE, 'X-API-KEY': WRONG_KEY }, key: WRONG_KEY, kinds: ['client_report', 'event', 'log', 'session'], status: 401 },
    { description: 'wrong key in sEC-wEBSOCKET-pROTOCOL', headers: { ...HANDSHAKE, 'sEC-wEBSOCKET-pROTOCOL': `x-api-key-${WRONG_KEY}` }, key: WRONG_KEY, kinds: ['client_report', 'event', 'log', 'session'], status: 401 },
  ])('do not contain the API key of a WebSocket request: $description', async ({ headers, key, kinds, status }) => {
    expect(await request(startNode(), '/ws', { ...headers, 'X-Harmless': HARMLESS })).toBe(status)

    expect(getKinds()).toEqual(kinds)
    expect(getKinds(HARMLESS)).toEqual(kinds.filter(kind => kind === 'event' || kind === 'transaction'))
    expect(getKinds(key)).toEqual([])
  })

  it('do not contain the API key of a page request, which only makes a transaction', async () => {
    expect(await request(startNode(), '/peers', { 'Sec-WebSocket-Protocol': `x-api-key-${RIGHT_KEY}`, 'X-Api-Key': RIGHT_KEY, 'X-Harmless': HARMLESS })).toBe(200)

    expect(getKinds()).toEqual(['log', 'session', 'transaction'])
    expect(getKinds(HARMLESS)).toEqual(['transaction'])
    expect(getKinds(RIGHT_KEY)).toEqual([])
  })

  it.each<{ description: string; handshake: Record<string, string>; kinds: Kind[]; status: number }>([
    { description: 'successful login', handshake: HANDSHAKE, kinds: ['transaction'], status: 101 },
    { description: 'failed upgrade', handshake: INCOMPLETE_HANDSHAKE, kinds: ['event', 'transaction'], status: 500 },
  ])('do not contain the signature that a peer logs in with: $description', async ({ handshake, kinds, status }) => {
    const host = startNode()
    const { headers, signature } = signLogin(host)

    expect(await request(host, '/ws', { ...handshake, ...headers, 'X-Harmless': HARMLESS })).toBe(status)

    expect(getKinds(HARMLESS)).toEqual(kinds)
    expect(getKinds(signature)).toEqual([])
  })

  it.each<{ createProof: () => { credential: string; proof: string }; description: string; status: number }>([
    {
      createProof: () => {
        const trace = Trace.start('Test proof', true, true)
        const proof = signLoginProof(new Account(generatePrivateKey()), '127.0.0.1:4545', '0x0', trace)
        trace.success()
        return { credential: getSignatureBytes(proof), proof }
      },
      description: 'failed upgrade',
      status: 500,
    },
    {
      createProof: () => {
        const credential = createMarker('credential')
        return { credential, proof: credential }
      },
      description: 'malformed proof',
      status: 400,
    },
  ])('do not contain the proof that a peer logs in with: $description', async ({ createProof, status }) => {
    const { credential, proof } = createProof()
    const host = startNode()

    expect(await request(host, '/ws', { ...INCOMPLETE_HANDSHAKE, ...signLogin(host).headers, 'X-Harmless': HARMLESS, 'x-proof': proof })).toBe(status)

    expect(getKinds(HARMLESS)).toEqual(['event', 'transaction'])
    expect(getKinds(credential)).toEqual([])
  })

  it('do not contain a malformed signature, which the node cannot read', async () => {
    const credential = createMarker('credential')
    const host = startNode()

    expect(await request(host, '/ws', { ...HANDSHAKE, ...signLogin(host).headers, 'X-Harmless': HARMLESS, 'x-signature': credential })).toBe(400)

    expect(getKinds(HARMLESS)).toEqual(['event', 'transaction'])
    expect(getKinds(credential)).toEqual([])
  })

  it.each<{ description: string; header: string; prefix: string }>([
    { description: 'Authorization', header: 'Authorization', prefix: 'Bearer ' },
    { description: 'Cookie', header: 'Cookie', prefix: 'theme=dark; visitor=' },
    { description: 'Cookie without a name', header: 'Cookie', prefix: 'theme=dark; ' },
  ])('do not contain credentials that the node has no use for: $description', async ({ header, prefix }) => {
    const credential = createMarker('credential')

    expect(await request(startNode(), '/ws', { ...INCOMPLETE_HANDSHAKE, [header]: `${prefix}${credential}`, 'X-Api-Key': RIGHT_KEY, 'X-Harmless': HARMLESS })).toBe(500)

    expect(getKinds(HARMLESS)).toEqual(['event', 'transaction'])
    expect(getKinds(credential)).toEqual([])
  })

  it('do not contain credentials from the headers of a child span', async () => {
    const credential = createMarker('credential')
    const attributes = {
      [`http.request.header.cookie.${credential}`]: '',
      'http.request.header.sec_websocket_protocol': `x-api-key-${credential}`,
      'http.request.header.x_harmless': HARMLESS,
      'http.request.header.x_signature': credential,
    }

    Sentry.startSpan({ name: 'parent' }, () => { Sentry.startSpan({ attributes, name: 'child' }, () => undefined) })
    await Sentry.flush()

    expect(envelopes.flatMap(({ payload }) => payload['spans'] ?? [])).toHaveLength(1)
    expect(getKinds(HARMLESS)).toEqual(['transaction'])
    expect(getKinds(credential)).toEqual([])
  })

  it('do not contain an API key from the URL of a request that the node sends', async () => {
    const key = createMarker('urlkey')
    const server = serve({ fetch: () => new Response(), hostname: '127.0.0.1', port: 0 })
    cleanups.push(() => server.stop(true))
    const query = `?api_key=${key}&query=${HARMLESS}`
    const url = `http://127.0.0.1:${Number(server.port)}/search?query=${HARMLESS}&api_key=${key}#top`
    // What Sentry records depends on the version of Bun, so this adds all of it to what the real request leaves behind.
    const data = { 'http.query': query, 'url.full': url, 'url.query': query.slice(1) }

    await Sentry.startSpan({ attributes: data, name: 'parent' }, async () => {
      await Sentry.startSpan({ attributes: data, name: `GET ${url}` }, () => fetch(url))
      Sentry.addBreadcrumb({ category: 'http', data, message: `GET ${url}` })
      Sentry.captureException(new Error('failure'))
    })
    await Sentry.flush()

    expect(getKinds(HARMLESS)).toEqual(['event', 'transaction'])
    expect(getKinds(key)).toEqual([])
  })

  it('still say which request, release and environment they are about', async () => {
    const host = startNode()
    const { headers } = signLogin(host)

    expect(await request(host, '/ws', { ...INCOMPLETE_HANDSHAKE, ...headers, 'X-Harmless': HARMLESS })).toBe(500)

    expect(getKinds()).toEqual(['event', 'log', 'session', 'transaction'])
    expect(getKinds('peerone')).toEqual(['event', 'log', 'transaction'])
    const origin = { environment: 'test', release: expect.stringMatching(/^hydrabase@/u) }
    const about = { ...origin, request: { headers: { host, 'x-harmless': HARMLESS, 'x-username': 'PeerOne' }, method: 'GET', url: `http://${host}/ws` } }
    const spanData = { 'http.request.header.x_harmless': HARMLESS, 'http.request.header.x_username': 'PeerOne' }
    const expected = {
      client_report: {},
      event: { ...about, tags: { app: 'hydrabase', branch: BRANCH, runtime: 'bun' } },
      log: { items: expect.arrayContaining([expect.objectContaining({ attributes: expect.objectContaining({ 'sentry.environment': { type: 'string', value: 'test' } }) })]) },
      session: { attrs: origin },
      transaction: { ...about, contexts: { trace: { data: spanData } } },
    }
    for (const { kind, payload } of envelopes) expect(payload).toMatchObject(expected[kind])
  })
})

describe('an error that repeats', () => {
  /** Sentry drops what is sent while 64 reports wait, so this waits for each. */
  const report = async (message: string) => {
    Sentry.captureException(new Error(message))
    await Sentry.flush()
  }

  const getReported = () => envelopes.filter(({ kind }) => kind === 'event').map(({ payload }) => (payload as Sentry.Event).exception?.values?.[0]?.value)

  it('is sent 5 times, whatever address, port or number it contains, and other errors still are', async () => {
    const repeated = ['69.254.139.153:4545', '10.0.0.1:80', 'peer-1.example.com:4545', '[2001:db8::1]:4545', '0x73ae2be83ea47b862ffbabd9820f90757e31b562', '192.168.0.1', '::1', '12.5'].map(value => `Failed to reach ${value}`)

    for (const message of [...repeated, 'Failed to save', ...repeated, 'Failed to read']) await report(message)

    expect(getReported()).toEqual([...repeated.slice(0, 5), 'Failed to save', 'Failed to read'])
  })

  it('is sent again only after 200 others', async () => {
    let others = 0
    const reportOthers = async (count: number) => {
      // Without digits, because errors that differ only in those are the same.
      for (const end = others + count; others < end; others++) await report(`Other ${others.toString(2).replaceAll('0', 'x').replaceAll('1', 'y')}`)
    }

    for (let i = 0; i < 6; i++) await report('Failed to save')
    await reportOthers(199)
    await report('Failed to save')
    expect(getReported().filter(message => message === 'Failed to save')).toHaveLength(5)

    await reportOthers(200)
    await report('Failed to save')
    expect(getReported().filter(message => message === 'Failed to save')).toHaveLength(6)
  })
})

describe('on a machine with an offline CPU', () => {
  // Bun throws once a field of an entry of os.cpus() is read there, and Sentry then drops every error and transaction.
  beforeAll(() => { cpus = () => [{ get model(): string { throw new Error('Failed to get CPU information') } } as os.CpuInfo] })

  afterAll(() => { cpus = noCpus })

  it('sends reports with the rest of the device information', async () => {
    const message = createMarker('failure')

    Sentry.captureException(new Error(message))
    Sentry.startSpan({ name: message }, () => undefined)
    await Sentry.flush()

    expect(getKinds(message)).toEqual(['event', 'transaction'])
    const [event] = envelopes.filter(({ kind }) => kind === 'event')
    expect(event?.payload).toMatchObject({ contexts: { device: { arch: os.arch(), memory_size: os.totalmem() } } })
  })
})
