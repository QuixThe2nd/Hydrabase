import type { UTPConnection, UTPSocket } from 'utp-socket'

import type { Identity, Socket } from '../../../types/hydrabase'

import { Trace } from '../../../utils/trace'
import { recoverProofSigner } from '../../protocol/HIP1_Identity/loginProof'
import { EarlyMessages } from '../EarlyMessages'
import { type Ask, authenticateServerHTTP } from '../http'
import { splitHostname } from '../utils'
import { endConnection, resetConnection } from './reset'

interface Greeting {
  early: EarlyMessages
  /** Whatever the peer sent, or `undefined` if it sent none. */
  proof: unknown
  serviceHostname: `${string}:${number}`
}

export class UTPClient implements Socket {
  private static readonly CONNECT_TIMEOUT_MS = 8_000
  private static readonly FRAME_DELIMITER = '\n'
  private static readonly GREETING_TIMEOUT_MS = 10_000
  private readonly closeHandlers: (() => void)[] = []
  private readonly messageHandlers: ((message: string) => void)[] = []
  private receiveBuffer = ''

  private constructor(public readonly identity: Identity, private readonly conn: UTPConnection, private readonly utpSocket: UTPSocket, private readonly early: EarlyMessages) {
    conn.setTimeout(120_000, () => {
      const trace = Trace.start(`[UTP] Connection timed out for ${identity.address}`)
      this.close()
      trace.fail('Closed timed out connection')
    })
    conn.on('close', () => this.closeHandlers.forEach(h => h()))
    conn.on('error', () => {
      const trace = Trace.start(`[UTP] Connection error for ${identity.address}`)
      this.close()
      trace.fail('Closed errored connection')
    })
  }
  // eslint-disable-next-line max-lines-per-function
  static readonly authenticateConnectedPeer = async (
    conn: UTPConnection,
    utpSocket: UTPSocket,
    ownAddress: `0x${string}`,
    connectBack: (hostname: `${string}:${number}`) => void,
    ask?: Ask
  ): Promise<false | UTPClient> => {
    const trace = Trace.start(`[UTP] Authenticating inbound connection from ${conn.remoteAddress}`)
    // Wait for the connecting peer's in-band greeting containing its service hostname.
    // remotePort is the ephemeral source port, not the peer's service port, so we cannot
    // call authenticateServerHTTP against remoteAddress:remotePort.
    const greetingResult = await UTPClient.readServiceHostnameFromGreeting(conn, utpSocket, trace)
    if (!greetingResult) {
      trace.fail('[UTP] Rejected inbound connection: missing or invalid greeting')
      resetConnection(conn, utpSocket)
      return false
    }
    const { early, proof, serviceHostname } = greetingResult
    if (proof === undefined) {
      // Peers up to 0.1.10 do not send one, and anybody can name any host. Once it is reset, the peer accepts a connection from this node.
      trace.softFail(`[UTP] Rejected inbound connection without a proof for ${serviceHostname}, connecting to that host instead`)
      resetConnection(conn, utpSocket)
      connectBack(serviceHostname)
      return false
    }
    const proofSigner = recoverProofSigner(proof, serviceHostname, ownAddress)
    if (proofSigner === undefined) {
      trace.fail(`[UTP] Rejected inbound connection with a malformed proof for ${serviceHostname}`)
      resetConnection(conn, utpSocket)
      return false
    }
    trace.step(`[UTP] Received greeting, authenticating service at ${serviceHostname}`)
    const identity = await authenticateServerHTTP(serviceHostname, trace, ask)
    if (Array.isArray(identity)) {
      trace.fail(`[UTP] Rejected unauthenticated inbound connection from ${serviceHostname}: ${identity[1]}`)
      early.drop()
      endConnection(conn, utpSocket)
      return false
    }
    if (proofSigner !== identity.address) {
      trace.fail(`[UTP] Rejected inbound connection with an invalid proof for ${serviceHostname}`)
      resetConnection(conn, utpSocket)
      return false
    }
    if (early.isDropped) {
      trace.fail(`[UTP] Rejected inbound connection from ${serviceHostname}, which ended or sent too much before its login was checked`)
      return false
    }
    trace.step(`[UTP] Authenticated inbound peer ${identity.username} (${identity.address})`)
    trace.success()
    return new UTPClient({ ...identity, bio: identity.bio, hostname: serviceHostname }, conn, utpSocket, early)
  }
  static readonly connectToAuthenticatedPeer = (identity: Identity, utpSocket: UTPSocket, greeting: { hello: `${string}:${number}`; proof: string }, trace: Trace): Promise<UTPClient> => new Promise<UTPClient>((res, rej) => {
    trace.step(`[UTP] Establishing outbound connection to ${identity.hostname}`)
    const { host, port } = splitHostname(identity.hostname)
    const conn = utpSocket.connect(port, host)
    let settled = false
    const connectTimeout = setTimeout(() => {
      if (settled) return
      settled = true
      resetConnection(conn, utpSocket)
      trace.step(`[UTP] Connection timed out after ${UTPClient.CONNECT_TIMEOUT_MS}ms`)
      rej(new Error(`UTP connection timeout after ${UTPClient.CONNECT_TIMEOUT_MS}ms`))
    }, UTPClient.CONNECT_TIMEOUT_MS)
    conn.on('connect', () => {
      if (settled) return
      settled = true
      clearTimeout(connectTimeout)
      trace.step('[UTP] Connection established, sending greeting')
      conn.write(`${JSON.stringify(greeting)}${UTPClient.FRAME_DELIMITER}`)
      res(new UTPClient(identity, conn, utpSocket, UTPClient.keepEarlyMessages(conn, utpSocket)))
    })
    conn.on('error', err => {
      if (settled) return
      settled = true
      clearTimeout(connectTimeout)
      trace.step(`[UTP] Connection error: ${String(err)}`)
      rej(err)
    })
  })
  private static readonly extractLegacyJsonFrames = (buffer: string): { frames: string[]; rest: string } => {
    const frames: string[] = []
    let cursor = 0

    while (cursor < buffer.length) {
      while (cursor < buffer.length && /\s/u.test(buffer[cursor] ?? '')) cursor++
      if (cursor >= buffer.length) return { frames, rest: '' }
      if (buffer[cursor] !== '{') break

      const parsed = UTPClient.parseNextLegacyFrame(buffer, cursor)
      if (!parsed.complete) return { frames, rest: buffer.slice(cursor) }
      frames.push(parsed.frame)
      cursor = parsed.nextCursor
    }

    return { frames, rest: buffer.slice(cursor) }
  }
  /** Keeps `first` and what arrives after it. A peer that sends too much is cut off at once, because it may ignore a `destroy`. */
  private static readonly keepEarlyMessages = (conn: UTPConnection, utpSocket: UTPSocket, first = ''): EarlyMessages => {
    const early = new EarlyMessages(() => resetConnection(conn, utpSocket))
    early.hold(first)
    conn.on('data', early.hold)
    conn.once('close', early.drop)
    return early
  }
  private static readonly parseNextLegacyFrame = (buffer: string, start: number):
    { complete: false } | { complete: true; frame: string; nextCursor: number } => {
    let cursor = start
    let depth = 0
    let inString = false
    let escaped = false

    for (; cursor < buffer.length; cursor++) {
      const char = buffer[cursor] ?? ''
      if (inString) {
        if (escaped) {
          escaped = false
          continue
        }
        if (char === '\\') {
          escaped = true
          continue
        }
        if (char === '"') inString = false
        continue
      }

      if (char === '"') {
        inString = true
        continue
      }
      if (char === '{') {
        depth++
        continue
      }
      if (char === '}') {
        depth--
        if (depth === 0) return { complete: true, frame: buffer.slice(start, cursor + 1), nextCursor: cursor + 1 }
      }
    }

    return { complete: false }
  }
  // eslint-disable-next-line max-lines-per-function
  private static readonly readServiceHostnameFromGreeting = (
    conn: UTPConnection,
    utpSocket: UTPSocket,
    trace: Trace
  ): Promise<Greeting | null> => new Promise(resolve => {
    const MAX_GREETING_BYTES = 4_096
    let settled = false
    let timer: NodeJS.Timeout | null = null
    let buffer = ''

    let onData: ((chunk: Buffer) => void) | null = null

    const finish = (result: Greeting | null): void => {
      if (settled) return
      settled = true
      if (timer !== null) clearTimeout(timer)
      if (onData) conn.removeListener('data', onData)
      resolve(result)
    }

    onData = (chunk: Buffer): void => {
      buffer += chunk.toString()
      if (Buffer.byteLength(buffer, 'utf8') > MAX_GREETING_BYTES) {
        trace.step(`[UTP] Greeting exceeded ${MAX_GREETING_BYTES} bytes, rejecting`)
        finish(null)
        return
      }
      const delimiterIndex = buffer.indexOf(UTPClient.FRAME_DELIMITER)
      if (delimiterIndex === -1) return
      const frame = buffer.slice(0, delimiterIndex)
      try {
        const parsed: unknown = JSON.parse(frame)
        if (typeof parsed === 'object' && parsed !== null && 'hello' in parsed) {
          const { hello, proof } = parsed as Record<string, unknown>
          if (typeof hello === 'string' && hello.includes(':')) {
            // More can arrive before whoever waits for the greeting goes on.
            finish({ early: UTPClient.keepEarlyMessages(conn, utpSocket, buffer.slice(delimiterIndex + 1)), proof, serviceHostname: hello as `${string}:${number}` })
            return
          }
        }
        trace.step('[UTP] Greeting parsed but missing valid "hello" field')
        finish(null)
      } catch {
        trace.step('[UTP] Greeting frame was not valid JSON')
        finish(null)
      }
    }

    conn.on('data', onData)
    timer = setTimeout(() => {
      trace.step('[UTP] Greeting timed out waiting for framed greeting message')
      finish(null)
    }, UTPClient.GREETING_TIMEOUT_MS)
  })

  public readonly close = (reason?: 'unresponsive') => {
    this.early.drop()
    if (reason === 'unresponsive') resetConnection(this.conn, this.utpSocket)
    else endConnection(this.conn, this.utpSocket)
  }
  public readonly onClose = (handler: () => void) => this.closeHandlers.push(handler)

  public readonly onMessage = (handler: (message: string) => void) => {
    this.messageHandlers.push(handler)
    if (this.messageHandlers.length > 1) return
    this.conn.removeListener('data', this.early.hold)
    this.conn.on('data', data => this.handleData(data.toString()))
    this.handleData(this.early.take().join(''))
  }

  public readonly send = (message: string) => {
    // The next connection to this peer has the same ids, so a late packet could end up in it.
    if (this.conn._closed) return
    this.conn.write(`${message}${UTPClient.FRAME_DELIMITER}`)
  }

  private readonly flushFrames = (): void => {
    for (;;) {
      const delimiterIndex = this.receiveBuffer.indexOf(UTPClient.FRAME_DELIMITER)
      if (delimiterIndex === -1) return
      const frame = this.receiveBuffer.slice(0, delimiterIndex)
      this.receiveBuffer = this.receiveBuffer.slice(delimiterIndex + 1)
      if (frame.length === 0) continue
      this.messageHandlers.forEach(h => h(frame))
    }
  }

  private readonly flushLegacyJsonFrames = (): void => {
    if (this.receiveBuffer.length === 0) return

    const { frames, rest } = UTPClient.extractLegacyJsonFrames(this.receiveBuffer)
    if (frames.length === 0) return

    this.receiveBuffer = rest
    for (const frame of frames) this.messageHandlers.forEach(h => h(frame))
  }

  private readonly handleData = (chunk: string): void => {
    this.receiveBuffer += chunk
    this.flushFrames()
    this.flushLegacyJsonFrames()
  }
}