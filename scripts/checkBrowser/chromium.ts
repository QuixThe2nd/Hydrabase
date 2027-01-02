import type { Readable, Writable } from 'node:stream'

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as z from 'zod'

import { atEnd, createHome } from './network'

const CHROMIUM = process.argv[2] ?? 'chromium'

const Message = z.object({
  error: z.object({ message: z.string() }).optional(),
  id: z.number().optional(),
  method: z.string().optional(),
  params: z.unknown(),
  result: z.unknown(),
  sessionId: z.string().optional(),
})
type Listener = (method: string, params: unknown) => void

/** Speaks the DevTools protocol over pipes, because no port of a browser can be reached from this network. */
const connect = (input: Writable, output: Readable) => {
  const pending = new Map<number, PromiseWithResolvers<unknown>>()
  const listeners = new Map<string, Listener>()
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
  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) => {
    const answer = Promise.withResolvers<unknown>()
    pending.set(++lastId, answer)
    input.write(`${JSON.stringify({ id: lastId, method, params, sessionId })}\0`)
    return answer.promise
  }
  return { listeners, send }
}
type Browser = ReturnType<typeof connect>

/** Starts a browser in a home of its own. */
export const startBrowser = async (id: number): Promise<Browser> => {
  const home = await createHome(id)
  const profile = await mkdtemp(join(tmpdir(), 'hydrabase-chromium-'))
  const child = spawn('nsenter', [
    '--target', String(home), '--net', CHROMIUM, '--headless=new', '--no-sandbox', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
  ], { env: { ...process.env, HOME: profile }, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const exited = new Promise(resolve => { child.once('exit', resolve) })
  atEnd(async () => {
    child.kill('SIGKILL')
    await exited
    await rm(profile, { force: true, maxRetries: 5, recursive: true })
  })
  return connect(child.stdio[3] as Writable, child.stdio[4] as Readable)
}

export const getVersion = async ({ send }: Browser) => z.object({ product: z.string() }).parse(await send('Browser.getVersion')).product

const RequestPaused = z.object({ request: z.object({ url: z.string() }), requestId: z.string() })
const Evaluated = z.object({
  exceptionDetails: z.object({ exception: z.object({ description: z.string() }).optional(), text: z.string() }).optional(),
  result: z.object({ value: z.unknown() }),
})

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
  return { evaluate, /** Whatever went to the console, and every error that nothing caught. */ logs }
}
