import type { Request } from '../../types/hydrabase-schemas'
import type { HydrabasePeer, HydrabaseStatus } from '../status'
import type { HydrabaseSource, HydrabaseUI } from './index'

import { createView, type FakeNode, type RenderedView, startBrowser } from '../../frontend/testDashboard'

export const ADDRESS = `0x${'a'.repeat(40)}` as const
export const PEER: HydrabasePeer = { address: `0x${'b'.repeat(40)}`, answerMs: 123, plugins: ['TMDB'], totalDL: 3_000, totalUL: 2_000, uptimeMs: 61_000, userAgent: 'Hydrabase/browser', username: 'Website' }
export const OTHER: HydrabasePeer = { ...PEER, address: `0x${'c'.repeat(40)}` }

/** A Hydrabase object whose status and answers a test decides. */
export const createDb = (status: Partial<HydrabaseStatus> = {}) => {
  const searches: (PromiseWithResolvers<unknown> & { query: string; type: Request['type'] })[] = []
  const state: HydrabaseStatus = { address: ADDRESS, isClosed: false, peers: [PEER], searchTypes: ['movies', 'shows'], totalDL: 5_000, totalUL: 4_000, uptimeMs: 3_723_000, ...status }
  const search = (type: Request['type'], query: string) => {
    const answer = Promise.withResolvers<unknown>()
    searches.push({ ...answer, query, type })
    return answer.promise
  }
  return {
    db: { search, status: () => ({ ...state }) } as HydrabaseSource,
    /** The search that it was asked for last. */
    last: () => {
      const latest = searches.at(-1)
      if (!latest) throw new Error('Nothing was searched')
      return latest
    },
    searches,
    state,
  }
}
export type Db = ReturnType<typeof createDb>

export interface OpenUI extends RenderedView {
  browser: ReturnType<typeof startBrowser>['browser']
  document: FakeNode
  /** The element that the website gave to the UI. */
  place: FakeNode
  /** Undefined once it is closed. */
  root: () => FakeNode | undefined
  search: (query: string) => Promise<void>
  tabs: () => string[]
  ui: HydrabaseUI
}

const TABS = ['Next Steps', 'Overview', 'Search', 'Messages', 'Peers', 'DHT', 'Settings', 'Votes']

let opened: OpenUI | undefined

/** Opens the UI on a website with a fake browser and clock. */
export const openUI = async (source: Db = createDb()): Promise<OpenUI> => {
  const { browser, document } = startBrowser('/films?sort=new#top')
  const place = (document['createElement'] as (name: string) => FakeNode)('main')
  const root = () => place.childNodes[0]?.['shadowRoot'] as FakeNode | undefined
  const view = await createView(root)
  // Dynamic import: react-dom reads window while it loads
  const { openHydrabaseUI } = await import('./index')
  let ui: HydrabaseUI | undefined
  await view.run(() => { ui = openHydrabaseUI(place as unknown as Element, source.db) })
  if (!ui) throw new Error('It did not open')
  const app: OpenUI = {
    ...view,
    browser,
    document,
    place,
    root,
    search: async (query) => {
      await view.run(() => view.props('SearchTab').setSearchQuery(query))
      await view.click('SEARCH →')
    },
    tabs: () => TABS.filter(label => view.element('button', ({ children }) => Array.isArray(children) && children.includes(label))),
    ui,
  }
  opened = app
  return app
}

/** Call this after each test. */
export const closeUI = async (): Promise<void> => {
  const app = opened
  opened = undefined
  await app?.run(() => app.ui.close())
}
