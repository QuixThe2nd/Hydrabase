/* eslint-disable max-lines-per-function */
import type { UTPConnection } from 'utp-socket'

import { afterEach, describe, expect, it, setSystemTime } from 'bun:test'
import { EventEmitter } from 'node:events'
import utp from 'utp-socket'

import type { Config } from '../../types/hydrabase'

import { Trace } from '../../utils/trace'
import { Account, generatePrivateKey } from '../crypto/Account'
import { proveClient, proveServer } from '../protocol/HIP1_Identity'
import { signLoginProof } from '../protocol/HIP1_Identity/loginProof'
import { upgradeHostname } from '../protocol/HIP4_HostnameUpgrades'
import { authenticatedPeers } from './authenticatedPeers'
import { authenticateServerHTTP } from './http'
import { UTPClient } from './utp/client'

type Hostname = `${string}:${number}`

const HOUR = 3_600_000
/** Hosts stop answering after this many requests, so an authentication that would never end still does. */
const MAX_ANSWERS = 10

const runningHosts: TestHost[] = []

afterEach(async () => {
  setSystemTime()
  await Promise.all(runningHosts.splice(0).map(host => host.stop()))
  authenticatedPeers.clear()
})

const createNodeConfig = (hostname: Hostname): Config['node'] => {
  const [host, port] = hostname.split(':') as [string, string]
  return { connectMessage: '', hostname: host, ip: '127.0.0.1', listenAddress: '127.0.0.1', port: Number(port), preferTransport: 'TCP', username: 'TestHost' }
}

/** A real server that signs whichever hostname it advertises. By default that is its own. */
class TestHost {
  readonly account = new Account(generatePrivateKey())
  requests = 0
  get localName(): Hostname {
    return `127.0.0.1:${Number(this.server.port)}`
  }
  private readonly server = Bun.serve({ fetch: () => this.answer(), hostname: '127.0.0.1', port: 0 })

  constructor() {
    runningHosts.push(this)
  }

  advertise = () => this.getPublicName()

  /**
   * The node treats only the usual spellings of loopback addresses as local routes. This one also reaches 127.0.0.1, with
   * any number of leading zeros, but is upgraded like a public hostname.
   */
  getPublicName(zeros = 0): Hostname {
    return `0x${'0'.repeat(zeros)}7f000001:${Number(this.server.port)}`
  }

  stop() {
    return this.server.stop(true)
  }

  private async answer() {
    this.requests++
    if (this.requests > MAX_ANSWERS) return new Response(null, { status: 503 })
    const trace = Trace.start('Test host auth', true, true)
    const auth = await proveServer(this.account, createNodeConfig(this.advertise()), trace)
    trace.success()
    return Response.json(auth)
  }
}

/** Three hosts. The first two advertise the next one, the last one advertises itself. */
const startChain = () => {
  const [first, second, third] = [new TestHost(), new TestHost(), new TestHost()]
  first.advertise = () => second.getPublicName()
  second.advertise = () => third.getPublicName()
  return [first, second, third] as const
}

const startHostsAdvertisingEachOther = () => {
  const [first, second] = [new TestHost(), new TestHost()]
  first.advertise = () => second.getPublicName()
  second.advertise = () => first.getPublicName()
  return [first, second] as const
}

const countRequests = (hosts: readonly { requests: number }[]) => hosts.map(({ requests }) => requests)

const authenticate = async (hostname: Hostname) => {
  const trace = Trace.start('Test authentication', true, true)
  const result = await authenticateServerHTTP(hostname, trace)
  trace.success()
  const followed = [...trace.getFullTrace().matchAll(/Upgrading hostname → (?<name>\S+)/gu)].map(({ groups }) => groups?.['name'])
  return { followed, result }
}

const REFUSED: [number, string] = [500, expect.stringContaining('advertised')]

describe('following advertised hostnames', () => {
  it('upgrades an address to the domain that its host advertises', async () => {
    const host = new TestHost()
    const [address, domain] = [host.getPublicName(), host.getPublicName(1)]
    host.advertise = () => domain

    const { followed, result } = await authenticate(address)

    expect(result).toMatchObject({ address: host.account.address, hostname: domain })
    expect(followed).toEqual([domain])
    expect(host.requests).toBe(2)
  })

  it('accepts a chain of one advertised hostname', async () => {
    const [, first, last] = startChain()

    const { followed, result } = await authenticate(first.getPublicName())

    expect(result).toMatchObject({ address: last.account.address, hostname: last.getPublicName() })
    expect(followed).toEqual([last.getPublicName()])
    expect(countRequests([first, last])).toEqual([1, 1])
  })

  it('refuses a chain of two advertised hostnames without asking the last one', async () => {
    const [first, second, last] = startChain()

    const { followed, result } = await authenticate(first.getPublicName())

    expect(result).toEqual(REFUSED)
    expect(followed).toEqual([second.getPublicName()])
    expect(countRequests([first, second, last])).toEqual([1, 1, 0])
  })

  it('asks two hosts that advertise each other only once each', async () => {
    const [first, second] = startHostsAdvertisingEachOther()

    const { followed, result } = await authenticate(first.getPublicName())

    expect(countRequests([first, second])).toEqual([1, 1])
    expect(followed).toEqual([second.getPublicName()])
    expect(result).toEqual(REFUSED)
  })

  it('stops asking a host that advertises a new hostname every time', async () => {
    const host = new TestHost()
    host.advertise = () => host.getPublicName(host.requests)

    const { followed, result } = await authenticate(host.getPublicName())

    expect(host.requests).toBe(2)
    expect(followed).toEqual([host.getPublicName(1)])
    expect(result).toEqual(REFUSED)
  })

  it('rejects a client whose claimed hostname leads to hosts that advertise each other', async () => {
    const [first, second] = startHostsAdvertisingEachOther()
    const trace = Trace.start('Test client', true, true)
    const claim = proveClient(first.account, createNodeConfig(first.getPublicName()), 'node.test:4100', trace)

    const result = await upgradeHostname('203.0.113.1:50000', claim, trace, 'TCP', claim, { address: '203.0.113.1' })
    trace.success()

    expect(countRequests([first, second])).toEqual([1, 1])
    expect(result).toEqual(REFUSED)
  })

  it('disconnects a UTP peer whose greeting leads to hosts that advertise each other', async () => {
    const [first, second] = startHostsAdvertisingEachOther()
    let isDestroyed = false
    const connection = Object.assign(new EventEmitter(), { destroy: () => { isDestroyed = true }, remoteAddress: '203.0.113.1' }) as unknown as UTPConnection

    const client = UTPClient.authenticateConnectedPeer(connection, utp(), '0x1', () => undefined)
    const proof = signLoginProof(first.account, first.getPublicName(), '0x1', Trace.start('Test proof', true, true))
    connection.emit('data', Buffer.from(`${JSON.stringify({ hello: first.getPublicName(), proof })}\n`))

    expect(await client).toBe(false)
    expect(isDestroyed).toBe(true)
    expect(countRequests([first, second])).toEqual([1, 1])
  })
})

describe('local routes', () => {
  it('keeps the local route to a host that advertises a public hostname', async () => {
    const [host, publicHost] = startChain()

    const { followed, result } = await authenticate(host.localName)

    expect(result).toMatchObject({ address: host.account.address, hostname: host.localName })
    expect(followed).toEqual([])
    expect((await authenticate(host.localName)).result).toEqual(result)
    expect(countRequests([host, publicHost])).toEqual([1, 0])
  })

  it('keeps an advertised local route to a host that advertises a public hostname', async () => {
    const [first, host, publicHost] = startChain()
    first.advertise = () => host.localName

    const { followed, result } = await authenticate(first.getPublicName())

    expect(result).toMatchObject({ address: host.account.address, hostname: host.localName })
    expect(followed).toEqual([host.localName])
    expect(countRequests([first, host, publicHost])).toEqual([1, 1, 0])
  })
})

it('answers from the cache for one hour', async () => {
  const host = new TestHost()
  const [address, domain] = [host.getPublicName(), host.getPublicName(1)]
  host.advertise = () => domain
  const start = Date.now()
  setSystemTime(start)
  const { result } = await authenticate(address)
  expect(result).toMatchObject({ address: host.account.address, hostname: domain })
  expect(host.requests).toBe(2)

  setSystemTime(start + HOUR - 1)
  expect((await authenticate(domain)).result).toEqual(result)
  expect(host.requests).toBe(2)
  // Only the domain is cached, so the address is asked again, but not the domain it leads to.
  expect((await authenticate(address)).result).toEqual(result)
  expect(host.requests).toBe(3)

  setSystemTime(start + HOUR)
  expect((await authenticate(domain)).result).toEqual(result)
  expect(host.requests).toBe(4)
})
