/* eslint-disable max-lines, max-lines-per-function */
/// <reference types="bun" />
import type { ComponentProps } from 'react'

import { jest } from 'bun:test'
import { AsyncLocalStorage } from 'node:async_hooks'

import type { ActivityFeed } from './components/ActivityFeed'
import type { ApiKeyGate } from './components/ApiKeyGate'
import type { PeerDetail } from './components/PeerDetail'
import type { Sidebar } from './components/Sidebar'
import type { StatusBar } from './components/StatusBar'
import type { DhtTab } from './tabs/dht'
import type { MessagesTab } from './tabs/Messages'
import type { NextStepsTab } from './tabs/NextSteps'
import type { OverviewTab } from './tabs/Overview'
import type { PeersTab } from './tabs/Peers'
import type { SearchTab } from './tabs/Search'
import type { SettingsTab } from './tabs/Settings'
import type { VotesTab } from './tabs/votes'

export interface FakeNode {
  [property: string]: unknown
  childNodes: FakeNode[]
  insertBefore: (child: FakeNode, before: FakeNode | null) => FakeNode
  /** What listens to it, in the order of their start. */
  listeners: { listener: (event: Json) => void; type: string }[]
  nodeValue: string
  parentNode: FakeNode | null
  removeChild: (child: FakeNode) => FakeNode
  readonly textContent: string
}

export type Json = Record<string, unknown>

/** What React has rendered, for a test that acts on it as a visitor would. */
export interface RenderedView {
  advance: (ms: number) => Promise<void>
  /** Clicks the first clickable element whose text includes `text`. */
  click: (text: string) => Promise<void>
  /** Props of the first matching rendered HTML element, or undefined if absent. */
  element: (tag: string, matches?: (props: Json) => boolean) => Json | undefined
  /** Whether the named component is currently rendered. */
  isShown: (name: keyof Views) => boolean
  /** How many timers the page has set that are still running. Leaves out those of other code in the process. */
  pendingTimers: () => number
  /** Props last passed to the named component. */
  props: <Name extends keyof Views>(name: Name) => Views[Name]
  /** Runs `action`, then lets React and any already-resolved promises settle. */
  run: (action: () => unknown) => Promise<void>
  text: () => string
}

export interface TestDashboard extends RenderedView {
  browser: FakeBrowser
  close: (code?: number) => Promise<void>
  /** Simulates Back/Forward: the browser changes the URL, then fires the event. */
  goTo: (url: string, event?: 'hashchange' | 'popstate') => Promise<void>
  /** Opens the socket and returns the requests sent on connect. */
  open: () => Promise<Json[]>
  /** Delivers a socket message: a string as is, anything else as JSON. */
  receive: (data: unknown) => Promise<void>
  /** The most recently opened socket. */
  socket: () => FakeSocket
  unmount: () => Promise<void>
  url: () => string
}

/** As in a browser, `play` settles once the audio has loaded, failed or been paused. */
interface FakeAudio {
  load: () => void
  onended?: () => void
  onerror?: () => void
  pause: () => void
  play: () => Promise<void>
  playing: boolean
  /** Fails the pending `play`, if any, with an error of this name. */
  reject: (name: string) => void
  readonly url: string
}

interface FakeBrowser {
  audio: FakeAudio[]
  /** Answers every request the dashboard makes. 404 unless a test replaces it. */
  fetch: Fetch
  history: [mode: 'push' | 'replace', url: string][]
  listeners: Map<string, () => void>
  location: URL
  reloads: number
  sockets: FakeSocket[]
  stored: Record<string, string>
}

type Fetch = (url: string) => Promise<Response>

interface Fiber { child: Fiber | null; memoizedProps: unknown; sibling: Fiber | null; stateNode: unknown; type: unknown }

/** What `setInterval` and `setTimeout` return. Bun sets this once the timer has gone off for the last time or is cleared, on the fake clock too. */
interface Timer { readonly _destroyed: boolean }

/** The components `App` renders. Their props are the dashboard's observable output, their callbacks its input. */
interface Views {
  ActivityFeed: ComponentProps<typeof ActivityFeed>
  ApiKeyGate: ComponentProps<typeof ApiKeyGate>
  DhtTab: ComponentProps<typeof DhtTab>
  MessagesTab: ComponentProps<typeof MessagesTab>
  NextStepsTab: ComponentProps<typeof NextStepsTab>
  OverviewTab: ComponentProps<typeof OverviewTab>
  PeerDetail: ComponentProps<typeof PeerDetail>
  PeersTab: ComponentProps<typeof PeersTab>
  SearchTab: ComponentProps<typeof SearchTab>
  SettingsTab: ComponentProps<typeof SettingsTab>
  Sidebar: ComponentProps<typeof Sidebar>
  StatusBar: ComponentProps<typeof StatusBar>
  VotesTab: ComponentProps<typeof VotesTab>
}

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5)
const TEXT_NODE = 3
const FRAGMENT_NODE = 11
const noop = () => undefined
const notFound: Fetch = () => Promise.resolve(new Response(null, { status: 404 }))

/** The few DOM features react-dom needs to mount the dashboard and run its effects. */
const createNode = (nodeName: string, nodeType: number, ownerDocument?: FakeNode): FakeNode => {
  const node: FakeNode = {
    addEventListener: (type: string, listener: (event: Json) => void) => { node.listeners.push({ listener, type }) },
    appendChild: (child: FakeNode) => node.insertBefore(child, null),
    attachShadow: () => {
      const root = createNode('#document-fragment', FRAGMENT_NODE)
      Reflect.deleteProperty(root, 'ownerDocument')
      // In a browser this is no property of the node itself either, so one that is set and deleted again brings it back
      node['shadowRoot'] = Object.setPrototypeOf(Object.assign(root, { adoptedStyleSheets: [] }), { ownerDocument })
      return node['shadowRoot']
    },
    childNodes: [],
    get firstChild() { return node.childNodes[0] ?? null },
    focus: noop,
    getContext: () => null,
    insertBefore: (child, before) => {
      child.parentNode?.removeChild(child)
      node.childNodes.splice(before ? node.childNodes.indexOf(before) : node.childNodes.length, 0, child)
      child.parentNode = node
      return child
    },
    get lastChild() { return node.childNodes.at(-1) ?? null },
    listeners: [],
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    get nextSibling() { return node.parentNode?.childNodes[node.parentNode.childNodes.indexOf(node) + 1] ?? null },
    nodeName,
    nodeType,
    nodeValue: '',
    get options() { return node.childNodes },
    ownerDocument,
    parentNode: null,
    remove: () => node.parentNode?.removeChild(node),
    removeAttribute: noop,
    removeChild: (child) => {
      node.childNodes.splice(node.childNodes.indexOf(child), 1)
      child.parentNode = null
      return child
    },
    removeEventListener: noop,
    scrollIntoView: noop,
    setAttribute: noop,
    style: {},
    tagName: nodeName,
    get textContent() { return nodeType === TEXT_NODE ? node.nodeValue : node.childNodes.map(child => child.textContent).join('') },
    set textContent(value: string) {
      node.childNodes = []
      if (value) node.insertBefore(Object.assign(createNode('#text', TEXT_NODE, ownerDocument), { nodeValue: value }), null)
    },
  }
  return node
}

const createDocument = (): FakeNode => {
  const document = createNode('#document', 9)
  return Object.assign(document, {
    createElement: (name: string) => createNode(name.toUpperCase(), 1, document),
    createElementNS: (_namespace: string, name: string) => createNode(name, 1, document),
    createTextNode: (text: string) => Object.assign(createNode('#text', TEXT_NODE, document), { nodeValue: text }),
  })
}

class FakeSocket {
  static readonly OPEN = 1
  onclose?: (event: { code: number }) => void
  onerror?: () => void
  onmessage?: (event: { data: string }) => void
  onopen?: () => void
  readyState = 0
  sendError: Error | null = null
  readonly sent: Json[] = []

  constructor(readonly url: string, readonly protocols: string[]) {}

  close(): void { this.readyState = 3 }
  send(raw: string): void {
    if (this.sendError) throw this.sendError
    this.sent.push(JSON.parse(raw) as Json)
  }
}

const createAudio = (url: string): FakeAudio => {
  const { promise, reject, resolve } = Promise.withResolvers<undefined>()
  const audio: FakeAudio = {
    load: () => resolve(undefined),
    pause: () => audio.reject('AbortError'),
    play: () => {
      audio.playing = true
      return promise
    },
    playing: false,
    reject: (name) => {
      audio.playing = false
      reject(new DOMException('The preview did not play', name))
    },
    url,
  }
  return audio
}

/** An HTML element that has a click handler. Those have a string for their type. */
const isClickable = (fiber: Fiber): fiber is Fiber & { memoizedProps: { onClick: (event: Json) => void }; stateNode: FakeNode } =>
  typeof fiber.type === 'string' && typeof fiber.memoizedProps === 'object' && fiber.memoizedProps !== null && 'onClick' in fiber.memoizedProps

const findFiber = (fiber: Fiber | null, matches: (fiber: Fiber) => boolean): Fiber | null => {
  if (!fiber || matches(fiber)) return fiber
  return findFiber(fiber.child, matches) ?? findFiber(fiber.sibling, matches)
}

/** The timers set by the page. Its promises and timers keep this context; code that other tests left running never has it. */
const pageTimers = new AsyncLocalStorage<Timer[]>()

const recordTimers = (start: typeof setInterval | typeof setTimeout) => new Proxy(start, {
  apply: (target, self, args) => {
    const timer: Timer = Reflect.apply(target, self, args)
    pageTimers.getStore()?.push(timer)
    return timer
  },
})

const realTimers = { setInterval, setTimeout }

const realGlobals = new Map<string, PropertyDescriptor | undefined>()

const setGlobals = (globals: Json): void => {
  for (const [name, value] of Object.entries(globals)) {
    if (!realGlobals.has(name)) realGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
    Object.defineProperty(globalThis, name, { configurable: true, value, writable: true })
  }
}

/** Call once per test file, after all dashboards are unmounted. */
export const restoreGlobals = (): void => {
  // App and the modules it loads keep state and saw the fake fetch; drop them so later test files load their own copies.
  // This module stays: a helper outside this folder keeps using it, and a second copy would not know the real globals.
  const library = Bun.resolveSync('@iplookup/country', import.meta.dir)
  for (const path of Object.keys(require.cache)) {
    if (path === library || (path.startsWith(`${import.meta.dir}/`) && path !== import.meta.path)) Reflect.deleteProperty(require.cache, path)
  }
  for (const [name, descriptor] of realGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
  realGlobals.clear()
  jest.useRealTimers()
}

/** Replaces what a browser provides with a fake one that is at `path`, and has a clock, sockets and a network that tests control. */
export const startBrowser = (path: string, stored: Record<string, string> = {}, fetch = notFound): { browser: FakeBrowser; document: FakeNode } => {
  // Bun 1.5 replaces these when the fake clock starts. Set first, so that `restoreGlobals` puts the real ones back and no recorder wraps that of an earlier page.
  setGlobals(realTimers)
  jest.useFakeTimers({ now: NOW })
  jest.clearAllTimers()
  const browser: FakeBrowser = {
    audio: [],
    fetch,
    history: [],
    listeners: new Map(),
    location: new URL(path, 'https://dash.test'),
    reloads: 0,
    sockets: [],
    stored: { ...stored },
  }
  const document = createDocument()
  const navigate = (mode: 'push' | 'replace') => (_state: null, _title: string, url: string) => {
    browser.history.push([mode, url])
    browser.location = new URL(url, browser.location)
  }
  const reload = () => { browser.reloads += 1 }
  setGlobals({
    __CDN_URL__: 'https://cdn.jsdelivr.net/npm/@iplookup/country/',
    Audio: new Proxy(Object, {
      construct: (_target, [url]: [string]) => {
        const audio = createAudio(url)
        browser.audio.push(audio)
        return audio
      },
    }),
    CSSStyleSheet: new Proxy(Object, {
      construct: () => {
        const sheet = { css: '', replaceSync: (css: string) => { sheet.css = css } }
        return sheet
      },
    }),
    document,
    fetch: (url: string) => browser.fetch(url),
    IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: {
      getItem: (key: string) => browser.stored[key] ?? null,
      setItem: (key: string, value: string) => { browser.stored[key] = value },
    },
    ResizeObserver: new Proxy(Object, { construct: () => ({ disconnect: noop, observe: noop }) }),
    setInterval: recordTimers(setInterval),
    setTimeout: recordTimers(setTimeout),
    VERSION: 'test',
    WebSocket: new Proxy(FakeSocket, {
      construct: (_target, [url, protocols]: [string, string[]]) => {
        const socket = new FakeSocket(url, protocols)
        browser.sockets.push(socket)
        return socket
      },
    }),
    window: {
      addEventListener: (type: string, listener: () => void) => browser.listeners.set(type, listener),
      document,
      history: { pushState: navigate('push'), replaceState: navigate('replace') },
      HTMLIFrameElement: noop,
      get location() { return Object.assign(new URL(browser.location), { reload }) },
      removeEventListener: (type: string, listener: () => void) => browser.listeners.get(type) === listener && browser.listeners.delete(type),
    },
  })
  return { browser, document }
}

/** Call this after `startBrowser`. `getContainer` returns the root that React renders into, once there is one. */
export const createView = async (getContainer: () => FakeNode | undefined): Promise<RenderedView> => {
  // Dynamic import: React reads window while it loads.
  const { act } = await import('react')
  const timers: Timer[] = []
  // `act` has to be awaited in here: React renders and runs effects in the context that awaits it.
  const run = (action: () => unknown): Promise<void> => pageTimers.run(timers, async () => {
    await act(async () => {
      action()
      for (let turn = 0; turn < 20; turn += 1) await Promise.resolve()
    })
  })
  const find = (matches: (fiber: Fiber) => boolean): Fiber | null => {
    const container = getContainer()
    const key = container && Object.keys(container).find(property => property.startsWith('__reactContainer$'))
    if (!key) return null
    // React's own root fiber, under a key that it makes up at runtime. It exports no type for this.
    const root = container[key] as { stateNode: { current: Fiber } }
    return findFiber(root.stateNode.current, matches)
  }
  const findView = (name: keyof Views) => find(({ type }) => typeof type === 'function' && type.name === name)

  return {
    // Outside the page's context, which any leftover timer that goes off would otherwise get. The page's own timers bring theirs.
    advance: ms => run(() => pageTimers.exit(() => jest.advanceTimersByTime(ms))),
    click: text => run(() => {
      const fiber = find(candidate => isClickable(candidate) && candidate.stateNode.textContent.includes(text))
      if (!fiber || !isClickable(fiber)) throw new Error(`Nothing clickable says "${text}"`)
      fiber.memoizedProps.onClick({ stopPropagation: noop })
    }),
    element: (tag, matches) => find(({ memoizedProps, type }) => type === tag && (!matches || matches(memoizedProps as Json)))?.memoizedProps as Json | undefined,
    isShown: name => findView(name) !== null,
    pendingTimers: () => timers.filter(timer => !timer._destroyed).length,
    props: <Name extends keyof Views>(name: Name) => {
      const fiber = findView(name)
      if (!fiber) throw new Error(`${name} is not rendered`)
      return fiber.memoizedProps as Views[Name]
    },
    run,
    text: () => getContainer()?.textContent ?? '',
  }
}

/** Mounts the real `App` at `path` with a fake browser, clock, socket and network. */
export const mountDashboard = async (path = '/', stored: Record<string, string> = { api_key: 'secret', socket: 'wss://node.test' }, fetch = notFound): Promise<TestDashboard> => {
  const { browser, document } = startBrowser(path, stored, fetch)
  const container = createNode('DIV', 1, document)
  const view = await createView(() => container)
  // Dynamic imports: react-dom and App read window, fetch and VERSION while they load.
  const { createElement } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { default: App } = await import('./App')
  const root = createRoot(container as unknown as Element)

  const { run } = view
  const socket = () => {
    const latest = browser.sockets.at(-1)
    if (!latest) throw new Error('No socket has been opened')
    return latest
  }
  await run(() => root.render(createElement(App)))

  return {
    ...view,
    browser,
    close: (code = 1006) => run(() => {
      socket().close()
      socket().onclose?.({ code })
    }),
    goTo: (url: string, event: 'hashchange' | 'popstate' = 'popstate') => run(() => {
      browser.location = new URL(url, browser.location)
      browser.listeners.get(event)?.()
    }),
    open: async () => {
      await run(() => {
        socket().readyState = 1
        socket().onopen?.()
      })
      return socket().sent.splice(0)
    },
    receive: (data: unknown) => run(() => socket().onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) })),
    socket,
    unmount: () => run(() => root.unmount()),
    url: () => browser.location.href.slice(browser.location.origin.length),
  }
}
