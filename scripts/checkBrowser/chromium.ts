import type { Readable, Writable } from 'node:stream'

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'

import { atEnd } from './cleanUp'

const Message = z.object({
  error: z.object({ message: z.string() }).optional(),
  id: z.number().optional(),
  method: z.string().optional(),
  params: z.unknown(),
  result: z.unknown(),
  sessionId: z.string().optional(),
})
type Listener = (method: string, params: unknown) => void

/** Speaks the DevTools protocol over pipes, because no port of a browser can be reached from another network. */
const connect = (input: Writable, output: Readable) => {
  const pending = new Map<number, PromiseWithResolvers<unknown>>()
  const listeners = new Map<string, Listener>()
  let hasEnded = false
  let lastId = 0
  let unread = ''
  output.setEncoding('utf8')
  output.on('data', (text: string) => {
    const messages = (unread + text).split('\0')
    unread = messages.pop() ?? ''
    for (const message of messages) {
      const { error, id, method, params, result, sessionId } = Message.parse(JSON.parse(message))
      if (id === undefined) listeners.get(sessionId ?? '')?.(method ?? '', params)
      else if (error) pending.get(id)?.reject(new Error(error.message))
      else pending.get(id)?.resolve(result)
      if (id !== undefined) pending.delete(id)
    }
  })
  output.once('close', () => {
    hasEnded = true
    for (const { reject } of pending.values()) reject(new Error('Chromium has ended'))
  })
  input.on('error', () => undefined) // It has ended, which the other pipe says too
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
    if (hasEnded) return Promise.reject(new Error('Chromium has ended'))
    const answer = Promise.withResolvers<unknown>()
    pending.set(++lastId, answer)
    input.write(`${JSON.stringify({ id: lastId, method, params, sessionId })}\0`)
    return answer.promise
  }
  return { listeners, send }
}
export type Browser = ReturnType<typeof connect>

/** `enter` goes before the command, and can bring the browser into another network. */
export const startBrowser = async (chromium = 'chromium', enter: string[] = []): Promise<Browser> => {
  const profile = await mkdtemp(join(tmpdir(), 'hydrabase-chromium-'))
  atEnd(() => rm(profile, { force: true, maxRetries: 5, recursive: true }))
  const [command = chromium, ...args] = [...enter, chromium, '--headless=new', '--no-sandbox', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${profile}`]
  const child = spawn(command, args, { env: { ...process.env, HOME: profile }, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const exited = new Promise(resolve => { child.once('exit', resolve) })
  await once(child, 'spawn') // Throws if there is no such program
  atEnd(async () => {
    child.kill('SIGKILL')
    await exited
  })
  return connect(child.stdio[3] as Writable, child.stdio[4] as Readable)
}

export const getVersion = async ({ send }: Browser) => z.object({ product: z.string() }).parse(await send('Browser.getVersion')).product

const RequestPaused = z.object({ request: z.object({ url: z.string() }), requestId: z.string() })
const Evaluated = z.object({
  exceptionDetails: z.object({ exception: z.object({ description: z.string() }).optional(), text: z.string() }).optional(),
  result: z.object({ value: z.unknown() }),
})

const KEY_CODES: Record<string, number> = { Enter: 13, Escape: 27, Tab: 9 }

/** Opens a URL in a context of its own. `answer` stands in for every server that it asks over HTTP. */
export const openTab = async ({ listeners, send }: Browser, url: string, answer: (url: URL) => Promise<Response> | Response) => {
  const { browserContextId } = z.object({ browserContextId: z.string() }).parse(await send('Target.createBrowserContext'))
  const { targetId } = z.object({ targetId: z.string() }).parse(await send('Target.createTarget', { browserContextId, url: 'about:blank' }))
  const { sessionId } = z.object({ sessionId: z.string() }).parse(await send('Target.attachToTarget', { flatten: true, targetId }))
  const logs: string[] = []
  const loaded = Promise.withResolvers<undefined>()

  const onRequest = async (params: unknown) => {
    const { request, requestId } = RequestPaused.parse(params)
    const response = await answer(new URL(request.url))
    const responseHeaders = [{ name: 'access-control-allow-origin', value: '*' }]
    response.headers.forEach((value, name) => { responseHeaders.push({ name, value }) })
    const body = Buffer.from(await response.arrayBuffer()).toString('base64')
    await send('Fetch.fulfillRequest', { body, requestId, responseCode: response.status, responseHeaders }, sessionId)
  }
  listeners.set(sessionId, (method, params) => {
    if (method === 'Fetch.requestPaused') onRequest(params).catch((e: unknown) => { logs.push(String(e)) })
    else if (method === 'Page.loadEventFired') loaded.resolve(undefined)
    else if (['Log.entryAdded', 'Runtime.consoleAPICalled', 'Runtime.exceptionThrown'].includes(method)) logs.push(JSON.stringify(params))
  })
  await Promise.all(['Fetch.enable', 'Log.enable', 'Page.enable', 'Runtime.enable'].map(method => send(method, {}, sessionId)))
  await send('Page.navigate', { url }, sessionId)
  await loaded.promise

  const evaluate = async (expression: string) => {
    const { exceptionDetails, result } = Evaluated.parse(await send('Runtime.evaluate', { awaitPromise: true, expression, returnByValue: true }, sessionId))
    assert(!exceptionDetails, exceptionDetails?.exception?.description ?? exceptionDetails?.text)
    return result.value
  }
  /** Presses a key as a visitor does: a letter, or one of `KEY_CODES`. */
  const press = async (key: string) => {
    const text = key === 'Enter' ? '\r' : key
    const event = { key, windowsVirtualKeyCode: KEY_CODES[key] ?? key.toUpperCase().charCodeAt(0) }
    await send('Input.dispatchKeyEvent', text.length === 1 ? { ...event, text, type: 'keyDown' } : { ...event, type: 'rawKeyDown' }, sessionId)
    await send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' }, sessionId)
  }
  return { evaluate, /** Whatever went to the console, and every error that nothing caught. */ logs, press }
}
