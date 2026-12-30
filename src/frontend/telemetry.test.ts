/// <reference types="bun" />
/* eslint-disable max-lines, max-lines-per-function, no-console */
import type * as Sentry from '@sentry/react'

import { afterEach, beforeEach, describe, expect, it, type Mock, spyOn } from 'bun:test'

import { type Json, mountDashboard, restoreGlobals, type TestDashboard } from './testDashboard'

type Envelope = [headers: unknown, items: [header: { type: string }, payload: SentEvent][]]
interface SentEvent { breadcrumbs?: { message?: string }[]; exception?: { values: { value: string }[] }; items?: { body: string }[] }

/** What Sentry replaces on the page when it starts, as far as it exists under Bun. */
const PATCHED: [target: object, key: string][] = [
  ...['__SENTRY__', 'fetch', 'location', 'onerror', 'onunhandledrejection', 'setInterval', 'setTimeout'].map((key): [object, string] => [globalThis, key]),
  ...['assert', 'debug', 'error', 'info', 'log', 'trace', 'warn'].map((key): [object, string] => [console, key]),
  ...['addEventListener', 'removeEventListener'].map((key): [object, string] => [EventTarget.prototype, key]),
  [Error, 'stackTraceLimit'],
]
const RECONNECT_MS = 5000
/** Longer than Sentry waits before it sends anything it has buffered. */
const SETTLE_MS = 60_000
/** Where Sentry keeps the replay session, so that it can go on after a reload. */
const REPLAY_KEY = 'sentryReplaySession'

let app: TestDashboard
let envelopes: Envelope[]
let init: Mock<typeof Sentry.init>
let pageBefore: Json
let realProperties: (PropertyDescriptor | undefined)[]
let sentry: typeof Sentry
/** The page's `sessionStorage`, which keeps its items in `tab`. */
let storage: PropertyDescriptor
/** What the browser tab keeps when the page is reloaded. */
let tab: Map<string, string>

const readPage = (): Json => Object.fromEntries(PATCHED.map(([target, key]) => [key, Reflect.get(target, key) as unknown]))
/** Sentry sets up each of its integrations once per loaded copy, so every test needs its own copy. */
const forgetSentry = () => {
  for (const path of Object.keys(require.cache)) if (/[\\/]@sentry(?:-internal)?[\\/]/u.test(path)) Reflect.deleteProperty(require.cache, path)
}

/** Loads the page's entry point with the real Sentry, which records what it would send to a project that does not exist. */
const load = async (stored?: Record<string, string>) => {
  for (const method of ['error', 'log', 'warn'] as const) spyOn(console, method).mockImplementation(() => undefined)
  // The node's Sentry may have run in this process, and the page would use its state.
  if ('__SENTRY__' in globalThis) Object.assign(globalThis, { __SENTRY__: {} })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, ...storage })
  app = await mountDashboard('/', stored)
  // `mountDashboard` has mounted the app already, so the entry point must not find a root to mount it in again.
  Object.assign(document, { getElementById: () => null, querySelector: () => null, readyState: 'complete' })
  Object.defineProperty(globalThis, 'location', { configurable: true, value: new URL('https://dash.test/'), writable: true })
  // Dynamic imports: `forgetSentry` makes every test load both modules anew.
  sentry = await import('@sentry/react')
  const realInit = sentry.init
  init = spyOn(sentry, 'init').mockImplementation(options => realInit({
    ...options,
    dsn: 'https://key@sentry.invalid/1',
    transport: () => ({
      flush: () => Promise.resolve(true),
      send: (envelope) => {
        envelopes.push(envelope as unknown as Envelope)
        return Promise.resolve({ statusCode: 200 })
      },
    }),
  }))
  pageBefore = readPage()
  await import('./main')
}
/** Loads the page and connects it to a node that has not sent its settings yet. */
const connect = async () => {
  await load()
  await app.open()
}
const leave = async () => {
  await app.unmount()
  sentry.getCurrentScope().setClient(undefined)
  restoreGlobals()
  forgetSentry()
  Reflect.deleteProperty(globalThis, 'sessionStorage')
  for (const [index, [target, key]] of PATCHED.entries()) {
    const descriptor = realProperties[index]
    if (descriptor) Object.defineProperty(target, key, descriptor)
    else Reflect.deleteProperty(target, key)
  }
}
const reload = async () => {
  await leave()
  await connect()
}

/** The setting inside just enough other settings for the Settings tab to render. */
const settings = (active: unknown, desired: unknown = active) => {
  const others = { dht: {}, formulas: {}, node: {}, rpc: {}, upnp: {} }
  return { active: { ...others, telemetry: active }, configurableEnvVars: [], desired: { ...others, telemetry: desired }, envLockedPaths: [], liveUpdatePaths: [], pendingRestartPaths: [] }
}
const report = (active: unknown, desired?: unknown) => app.receive({ runtime_config: settings(active, desired) })
const NOT_A_SETTING: [name: string, snapshot: unknown][] = [
  ['the setting is missing', { active: {}, desired: {} }],
  ['the setting is null', settings(null)],
  ['the setting is the text "true"', settings('true')],
  ['the setting is the number 1', settings(1)],
  ['the setting is an object', settings({ enabled: true })],
  ['there are no active settings', { desired: { telemetry: true } }],
  ['the active settings are null', { active: null, desired: { telemetry: true } }],
  ['the settings are empty', {}],
  ['the settings are null', null],
  ['the settings are text', 'telemetry'],
]
/** An uncaught error on the page. */
const crash = (message: string) => app.run(() => (globalThis.onerror as OnErrorEventHandlerNonNull | undefined)?.(message, 'https://dash.test/main.js', 1, 1, new Error(message)))
/** Gives a stopped Sentry its client back, so that it sends whatever it still holds. */
const revive = (client: Sentry.BrowserClient | undefined) => {
  if (!client) throw new Error('Sentry had not started')
  client.getOptions().enabled = true
  sentry.getCurrentScope().setClient(client)
}

const sentItems = (type: string) => envelopes.flatMap(([, items]) => items).filter(([header]) => header.type === type).map(([, payload]) => payload)
const sentErrors = () => sentItems('event').map(({ exception }) => exception?.values[0]?.value)
const sentBreadcrumbs = () => sentItems('event').flatMap(({ breadcrumbs = [] }) => breadcrumbs.map(({ message }) => message))

const expectNeverStarted = async () => {
  await crash('unreported')
  await app.advance(SETTLE_MS)
  expect(init).not.toHaveBeenCalled()
  expect(envelopes).toEqual([])
  expect(readPage()).toEqual(pageBefore)
}

beforeEach(() => {
  realProperties = PATCHED.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key))
  storage = { value: { removeItem: (key: string) => { tab.delete(key) } } }
  tab = new Map()
  envelopes = []
  forgetSentry()
})
afterEach(leave)

describe('Sentry stays out of the page', () => {
  it('on the login page', async () => {
    await load({})
    expect(app.isShown('ApiKeyGate')).toBe(true)
    await expectNeverStarted()
  })

  it('when the node refuses the API key', async () => {
    await load({ api_key: 'wrong', socket: 'wss://node.test' })
    await app.close(1008)
    await expectNeverStarted()
  })

  it('while the node is unreachable', async () => {
    await load()
    await app.close()
    await app.advance(RECONNECT_MS)
    await app.close()
    expect(app.browser.sockets.length).toBeGreaterThan(1)
    await expectNeverStarted()
  })

  it('until the node sends its settings', async () => {
    await connect()
    await expectNeverStarted()
  })

  it('when telemetry is off', async () => {
    await connect()
    await report(false)
    await expectNeverStarted()
  })

  it('when telemetry is desired but not active', async () => {
    await connect()
    await report(false, true)
    await expectNeverStarted()
  })

  it('when saving the setting leaves it waiting for a restart', async () => {
    await connect()
    await report(false)
    await app.run(() => app.props('Sidebar').setTab('settings'))
    await app.run(() => { app.props('SettingsTab').onSave({ config: { telemetry: true } }).catch(() => undefined) })
    const { nonce } = app.socket().sent.at(-1) ?? {}
    await app.receive({ nonce, runtime_config_updated: settings(false, true) })
    expect(app.props('SettingsTab').config?.desired.telemetry).toBe(true)
    await expectNeverStarted()
  })

  it.each(NOT_A_SETTING)('when %s', async (_name, snapshot) => {
    await connect()
    await app.receive({ runtime_config: snapshot })
    expect(app.isShown('OverviewTab')).toBe(true)
    await expectNeverStarted()
  })
})

describe('Sentry follows the active setting', () => {
  it('starts when the node reports telemetry on, and reports only errors from then on', async () => {
    await connect()
    await crash('before')
    expect(init).not.toHaveBeenCalled()

    await report(true)
    expect(init).toHaveBeenCalledTimes(1)
    await crash('after')
    await app.advance(SETTLE_MS)
    expect(sentErrors()).toEqual(['after'])
    expect(sentItems('transaction')).toHaveLength(1)
  })

  it('starts when telemetry is active but no longer desired', async () => {
    await connect()
    await report(true, false)
    await crash('reported')
    expect(sentErrors()).toEqual(['reported'])
  })

  it('starts when telemetry goes from off to on', async () => {
    await connect()
    await report(false)
    await crash('while off')
    await report(true)
    await crash('while on')
    expect(init).toHaveBeenCalledTimes(1)
    expect(sentErrors()).toEqual(['while on'])
  })

  it('does not start again when the node repeats that telemetry is on', async () => {
    await connect()
    await report(true)
    const page = readPage()
    await report(true)
    await app.close()
    await app.advance(RECONNECT_MS)
    await app.open()
    await report(true)

    expect(init).toHaveBeenCalledTimes(1)
    expect(readPage()).toEqual(page)
    await crash('once')
    expect(sentErrors()).toEqual(['once'])
  })

  it('sends nothing more once the node reports telemetry off', async () => {
    await connect()
    await report(true)
    await crash('while on')
    expect(sentErrors()).toEqual(['while on'])

    await app.close()
    await app.advance(RECONNECT_MS)
    await app.open()
    envelopes = []
    await report(false)
    await crash('while off')
    await app.advance(SETTLE_MS)
    expect(envelopes).toEqual([])
  })

  it('stops when a later setting is malformed', async () => {
    await connect()
    await report(true)
    envelopes = []
    await report('true')
    await crash('while malformed')
    await app.advance(SETTLE_MS)
    expect(envelopes).toEqual([])
  })

  it('stays stopped, even when telemetry is on again, until the page is reloaded', async () => {
    await connect()
    await report(true)
    const page = readPage()
    envelopes = []
    await report(false)
    await crash('while off')
    await report(true)
    await crash('while on again')
    await app.close()
    await app.advance(RECONNECT_MS)
    await app.open()
    await report(true)
    await crash('after a reconnect')
    await app.advance(SETTLE_MS)
    expect(init).toHaveBeenCalledTimes(1)
    expect(readPage()).toEqual(page)
    expect(envelopes).toEqual([])

    await reload()
    await crash('before the settings')
    expect(init).not.toHaveBeenCalled()
    await report(true)
    await crash('after a reload')
    await app.advance(SETTLE_MS)
    expect(init).toHaveBeenCalledTimes(1)
    expect(sentErrors()).toEqual(['after a reload'])
    expect(sentItems('transaction')).toHaveLength(1)
  })

  it('discards what it had collected when telemetry goes off, and collects nothing when it is on again', async () => {
    await connect()
    await report(true)
    const client = sentry.getClient<Sentry.BrowserClient>()
    console.log('while first on')
    envelopes = []
    await report(false)
    console.log('while off')
    await report(true)
    console.log('while on again')
    await crash('while on again')
    expect(envelopes).toEqual([])

    revive(client)
    await crash('revived')
    await app.advance(SETTLE_MS)
    expect(sentErrors()).toEqual(['revived'])
    expect(sentBreadcrumbs()).toEqual([])
    // The timing of the page load was still being measured when telemetry went off.
    expect(sentItems('transaction')).toEqual([])
  })

  it('discards buffered logs when telemetry goes off, and collects none when it is on again', async () => {
    await connect()
    await report(true)
    const client = sentry.getClient<Sentry.BrowserClient>()
    sentry.logger.info('while first on')
    envelopes = []
    await report(false)
    sentry.logger.info('while off')
    await report(true)
    sentry.logger.info('while on again')
    expect(envelopes).toEqual([])

    // At once, because a stopped Sentry drops its logs by itself after a few seconds.
    revive(client)
    sentry.logger.info('revived')
    await app.advance(SETTLE_MS)
    expect(sentItems('log').flatMap(({ items = [] }) => items.map(({ body }) => body))).toEqual(['revived'])
  })

  it('stops when the reply to a saved setting says that telemetry is off', async () => {
    await connect()
    await report(true)
    await app.run(() => app.props('Sidebar').setTab('settings'))
    await app.run(() => { app.props('SettingsTab').onSave({ config: { telemetry: false } }).catch(() => undefined) })
    const { nonce } = app.socket().sent.at(-1) ?? {}
    tab.set(REPLAY_KEY, 'this session')
    envelopes = []
    await app.receive({ nonce, runtime_config_updated: settings(false) })
    await crash('while off')
    await app.advance(SETTLE_MS)
    expect(envelopes).toEqual([])
    expect(tab.has(REPLAY_KEY)).toBe(false)
  })
})

// Session replay does not run under Bun, so these tests store its session themselves.
describe('The replay session kept in the tab', () => {
  beforeEach(() => { tab.set(REPLAY_KEY, 'from before the reload').set('other', 'kept') })

  it.each([['telemetry is off', settings(false)], ...NOT_A_SETTING])('is removed when Sentry never started and %s', async (_name, snapshot) => {
    await connect()
    await app.receive({ runtime_config: snapshot })
    expect(init).not.toHaveBeenCalled()
    expect([...tab.keys()]).toEqual(['other'])
  })

  it('is removed when telemetry goes from on to off', async () => {
    await connect()
    await report(true)
    await report(false)
    expect([...tab.keys()]).toEqual(['other'])
  })

  it('is kept until the node sends its settings', async () => {
    await load()
    await app.run(() => app.props('Sidebar').setTab('settings'))
    await app.run(() => app.props('SettingsTab').onRefresh())
    expect(app.props('SettingsTab').isLoading).toBe(false)
    await app.close()
    await app.advance(RECONNECT_MS)
    await app.open()
    await app.receive({ search_history: [] })
    await app.receive({ config_error: 'not allowed' })
    await app.advance(SETTLE_MS)
    expect(tab.get(REPLAY_KEY)).toBe('from before the reload')
  })

  it('is kept while telemetry is on, also after a reconnect and a reload', async () => {
    await connect()
    await report(true)
    await app.close()
    await app.advance(RECONNECT_MS)
    await app.open()
    await report(true)
    await reload()
    await report(true)
    await app.advance(SETTLE_MS)
    expect(init).toHaveBeenCalledTimes(1)
    expect(tab.get(REPLAY_KEY)).toBe('from before the reload')
  })

  it.each<[name: string, storage: PropertyDescriptor]>([
    ['missing', { value: undefined }],
    ['null', { value: null }],
    ['blocked', { get: () => { throw new Error('blocked') } }],
    ['unable to remove anything', { value: { removeItem: () => { throw new Error('blocked') } } }],
  ])('does not break the page or keep Sentry running when the storage is %s', async (_name, brokenStorage) => {
    storage = brokenStorage
    await connect()
    await report(false)
    await app.run(() => app.props('Sidebar').setTab('settings'))
    expect(app.props('SettingsTab')).toMatchObject({ config: { active: { telemetry: false } }, error: null, isLoading: false })
    await report(true)
    await crash('while on')
    expect(sentErrors()).toEqual(['while on'])

    envelopes = []
    await report(false)
    await crash('while off')
    await app.advance(SETTLE_MS)
    expect(app.props('SettingsTab').config?.active.telemetry).toBe(false)
    expect(envelopes).toEqual([])
  })
})
