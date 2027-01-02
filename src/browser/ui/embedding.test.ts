import { afterAll, afterEach, describe, expect, it } from 'bun:test'

import type { HydrabaseSource } from './index'

import { type FakeNode, type Json, restoreGlobals } from '../../frontend/testDashboard'
import { closeUI, createDb, openUI, OTHER, PEER } from './testUI'

afterEach(closeUI)
afterAll(restoreGlobals)

describe('showing another Hydrabase object', () => {
  const NEW_ADDRESS = `0x${'d'.repeat(40)}` as const

  it('keeps the screen and the activity, and starts over with the rest', async () => {
    const { advance, click, props, run, text, ui } = await openUI()
    await advance(5_000)
    expect(props('OverviewTab').bwHistory).toHaveLength(5)
    await run(() => ui.log('Sharing is off'))
    await click('Peers')

    const next = createDb({ address: NEW_ADDRESS, peers: [OTHER], totalDL: 900_000, totalUL: 0, uptimeMs: 1_000 })
    await run(() => ui.show(next.db))
    expect(text()).toContain(OTHER.address)
    expect(text()).not.toContain(PEER.address)
    expect(text()).toContain('Sharing is off')
    await advance(1_000)
    await click('Overview')
    expect(text()).toContain(NEW_ADDRESS)
    // What the new one received before it was shown is no traffic of this second
    expect(props('OverviewTab').bwHistory).toMatchObject([{ dl: 0, ul: 0 }])
    expect(props('ActivityFeed').eventLog.map(({ m }) => m)).toEqual(['Sharing is off'])
  })

  it('changes nothing if it is the same one', async () => {
    const source = createDb()
    const { advance, props, run, ui } = await openUI(source)
    await advance(3_000)
    await run(() => ui.show(source.db))
    expect(props('OverviewTab').bwHistory).toHaveLength(3)
  })

  it('returns to the screen that was open before the last one closed', async () => {
    const source = createDb()
    const { advance, click, isShown, run, tabs, text, ui } = await openUI(source)
    await click('Search')
    Object.assign(source.state, { isClosed: true, peers: [] })
    await advance(1_000)
    expect(tabs()).toEqual(['Overview'])
    expect(text()).toContain('Closed')
    expect(isShown('OverviewTab')).toBe(true)
    await run(() => ui.show(createDb().db))
    expect(isShown('SearchTab')).toBe(true)
  })
})

describe('closing the UI of a web page', () => {
  it('removes all that was added, and leaves the Hydrabase object alone', async () => {
    const source = createDb()
    const { click, pendingTimers, place, run, search, ui } = await openUI(source)
    await click('Search')
    await search('fight')
    expect(pendingTimers()).toBeGreaterThan(0)
    await run(() => ui.close())
    expect(place.childNodes).toEqual([])
    expect(pendingTimers()).toBe(0)
    expect(source.state.isClosed).toBe(false)
  })

  it('leaves what the website has put there', async () => {
    const { document, place, run, ui } = await openUI()
    const own = (document['createElement'] as (name: string) => FakeNode)('p')
    place.insertBefore(own, null)
    await run(() => ui.close())
    expect(place.childNodes).toEqual([own])
  })

  it('makes its functions do nothing', async () => {
    const { place, run, ui } = await openUI()
    await run(() => ui.close())
    const next = createDb()
    await run(() => {
      ui.close()
      ui.log('Too late')
      ui.show(next.db)
    })
    expect(place.childNodes).toEqual([])
  })
})

it('adds nothing if it gets something that is no Hydrabase object', async () => {
  const { place, run, ui } = await openUI()
  await run(() => ui.close())
  const { openHydrabaseUI } = await import('./index')
  expect(() => openHydrabaseUI(place as unknown as Element, {} as HydrabaseSource)).toThrow()
  expect(place.childNodes).toEqual([])
})

it('touches nothing of the website outside of its element', async () => {
  const requests: string[] = []
  const { browser, click, document, run, ui } = await openUI()
  browser.fetch = (url) => {
    requests.push(url)
    return Promise.resolve(new Response())
  }
  for (const tab of ['Search', 'Peers', 'Overview']) await click(tab)
  await click(PEER.userAgent)
  await run(() => ui.close())
  expect(browser).toMatchObject({ history: [], reloads: 0, sockets: [], stored: {} })
  expect(browser.location.href).toBe('https://dash.test/films?sort=new#top')
  expect(browser.listeners.size).toBe(0)
  expect(requests).toEqual([])
  expect(document.listeners).toEqual([])
  expect(document.childNodes).toEqual([])
  expect(Object.keys(document).filter(name => name.startsWith('_react'))).toEqual([])
})

describe('the styles of the UI', () => {
  const styles = (root?: FakeNode) => (root?.['adoptedStyleSheets'] as { css: string }[]).map(({ css }) => css).join('\n')

  it('stay in its own root, follow the width of the element, and load nothing', async () => {
    const { click, element, root } = await openUI()
    await click('Search')
    expect(element('style')).toBeUndefined()
    expect(styles(root())).toContain(':host')
    expect(styles(root())).toContain('@container hydrabase (max-width: 640px)')
    expect(styles(root())).not.toMatch(/@import|@media \((?:max|min)-width|url\(/u)
  })

  it('go when the screen that needs them goes', async () => {
    const { click, root } = await openUI()
    await click('Search')
    expect(styles(root())).toContain('.music-table')
    await click('Peers')
    expect(styles(root())).not.toContain('.music-table')
  })
})

describe('keys pressed in the UI', () => {
  const press = async (key: string, modifiers: Json = {}) => {
    const { place } = await openUI()
    let isStopped = false
    const event = { altKey: false, ctrlKey: false, key, metaKey: false, stopPropagation: () => { isStopped = true }, ...modifiers }
    place.childNodes[0]?.listeners.find(({ type }) => type === 'keydown')?.listener(event)
    return isStopped
  }

  it.each(['a', '/', ' ', 'Enter', 'ArrowDown'])('do not trigger shortcuts of the website, such as "%s"', async (key) => {
    expect(await press(key)).toBe(true)
  })

  it.each([['Escape', {}], ['Tab', {}], ['k', { ctrlKey: true }], ['k', { metaKey: true }], ['k', { altKey: true }]])('reach the website if they are %s with %o', async (key, modifiers) => {
    expect(await press(key, modifiers)).toBe(false)
  })
})
