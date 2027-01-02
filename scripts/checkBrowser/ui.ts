import assert from 'node:assert/strict'
import * as z from 'zod'

import type { openPage } from './page'

import { report, until } from './progress'

type Tab = Pick<Awaited<ReturnType<typeof openPage>>, 'evaluate' | 'press'>
interface Visitor extends Tab {
  join: (room: string) => Promise<unknown>
  leave: () => Promise<unknown>
  peerCount: () => Promise<number>
  search: (query: string) => Promise<string[]>
}

// A style sheet of the website may change the size of an element only if this does not say `!important`
const PLACE = "site.place.style.cssText = 'height: 600px !important; width: 1000px !important'"

/** Makes a website that has styles, shortcuts and an element for the UI, and notes all that the UI could change outside of that element. */
const PREPARE = `(() => {
  const heading = document.createElement('h1')
  const place = document.createElement('main')
  heading.textContent = 'Website'
  document.body.append(heading, place)
  const keys = []
  document.addEventListener('keydown', ({ key }) => { keys.push(key) })

  const listeners = []
  const { addEventListener, removeEventListener } = EventTarget.prototype
  const isOutside = target => [undefined, window, document, document.documentElement, document.head, document.body, place].includes(target)
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    if (isOutside(this)) listeners.push(type)
    return addEventListener.call(this, type, ...rest)
  }
  EventTarget.prototype.removeEventListener = function (type, ...rest) {
    if (isOutside(this) && listeners.includes(type)) listeners.splice(listeners.indexOf(type), 1)
    return removeEventListener.call(this, type, ...rest)
  }

  const site = {
    get dashboard() { return place.firstElementChild.shadowRoot.querySelector('.dashboard') },
    find: text => [...site.dashboard.querySelectorAll('button, [tabindex]')].find(({ textContent }) => textContent.includes(text)),
    keys,
    place,
  }
  Object.assign(window, { site, ui: undefined })
  const names = Reflect.ownKeys(window).map(String)
  site.read = () => ({
    address: location.href,
    added: Reflect.ownKeys(window).map(String).filter(name => !names.includes(name)),
    history: history.length,
    html: document.documentElement.outerHTML,
    listeners,
    sheets: document.adoptedStyleSheets.length,
    stored: [localStorage.length, sessionStorage.length, document.cookie],
  })
})()`

/** Names the styles that change in the UI, and in the website itself, when the website sets every style of everything. */
const CHANGE_STYLES = `(() => {
  const read = element => { const style = getComputedStyle(element); return [...style].map(name => name + ': ' + style.getPropertyValue(name)) }
  const elements = [site.place.firstElementChild, site.dashboard, ...site.dashboard.querySelectorAll('*'), document.querySelector('h1')]
  const before = elements.map(read)
  const sheet = new CSSStyleSheet()
  sheet.replaceSync('* { all: unset !important; color: red !important; font: 30px serif !important; letter-spacing: 9px !important } div { display: none !important } main { display: block !important }')
  document.adoptedStyleSheets = [sheet]
  const changed = elements.map((element, index) => read(element).filter(style => !before[index].includes(style)))
  document.adoptedStyleSheets = []
  const website = changed.pop()
  return { count: changed.length, ui: [...new Set(changed.flat())], website }
})()`

const readText = async ({ evaluate }: Tab) => z.string().parse(await evaluate('site.dashboard.textContent'))
const untilShown = (tab: Tab, text: string) => until(`the UI shows "${text}"`, async () => (await readText(tab)).includes(text))
const click = ({ evaluate }: Tab, text: string) => evaluate(`site.find(${JSON.stringify(text)}).click()`)
const getAddress = async ({ evaluate }: Tab) => z.string().regex(/^0x[0-9a-f]{40}$/u).parse(await evaluate('db.status().address'))

/** Presses Tab until the element that `expression` gives has the focus. */
const tabTo = async ({ evaluate, press }: Tab, expression: string) => {
  for (let i = 0; i < 40; i++) {
    await press('Tab')
    if (await evaluate(`site.dashboard.getRootNode().activeElement === ${expression}`)) return
  }
  assert.fail(`The Tab key never reaches ${expression}`)
}

const checkKeyboardSearch = async (alice: Tab, peer: string) => {
  await tabTo(alice, "site.find('Search')")
  await alice.press('Enter')
  await tabTo(alice, "site.dashboard.querySelector('input')")
  for (const key of ['c', 'l', 'u', 'b', 'Enter', 'Escape']) await alice.press(key)
  await untilShown(alice, '2 movies found')
  await until('a picture has loaded', async () => await alice.evaluate("site.dashboard.querySelector('.film-poster img')?.naturalWidth") === 1)

  const films: Record<string, string>[] = []
  for (const index of [0, 1]) {
    await alice.evaluate(`site.dashboard.querySelectorAll('.film-title')[${index}].click()`)
    await untilShown(alice, 'Original language')
    films.push(z.record(z.string(), z.string()).parse(await alice.evaluate("Object.fromEntries([...site.dashboard.querySelectorAll('dl > div')].map(({ children: [name, value] }) => [name.textContent, value.textContent]))")))
  }
  assert.deepEqual(films.map(film => `${film['Movie ID']} ${film['Address']}`).sort(), ['1 0x0', `2 ${peer}`])
  assert.deepEqual(z.array(z.string()).parse(await alice.evaluate('site.keys')).filter(key => key !== 'Tab'), ['Escape'])
  report('With nothing but the keyboard, the UI of Alice finds film 2, and says that it came from Bob. The website only notices Tab and Escape')
}

const checkNarrow = async (alice: Tab, peer: string) => {
  await alice.evaluate("site.place.style.width = '360px'")
  const screens = { 'one peer': peer, Overview: 'Overview', Peers: 'Peers', Search: 'Search' }
  for (const [screen, button] of Object.entries(screens)) {
    if (button === peer) await click(alice, 'Peers')
    await until(`${screen} can be opened`, async () => await alice.evaluate(`site.find(${JSON.stringify(button)}) !== undefined`) === true)
    await click(alice, button)
    await Bun.sleep(200) // Lets it draw
    assert.deepEqual(await alice.evaluate(`(() => {
      const { right } = site.dashboard.getBoundingClientRect()
      const isCut = element => {
        const { clipPath, overflowX, textOverflow } = getComputedStyle(element)
        if (clipPath === 'inset(50%)') return false // Only for screen readers
        return element.getBoundingClientRect().right > right + 1 || (element.scrollWidth > element.clientWidth + 1 && overflowX !== 'visible' && textOverflow !== 'ellipsis')
      }
      return [...site.dashboard.querySelectorAll('*')].filter(isCut).map(({ localName, textContent }) => [localName, textContent.slice(0, 60)])
    })()`), [], `Something does not fit into ${screen}`)
  }
  await alice.evaluate(PLACE)
  report('All of it fits into an element as wide as a phone')
}

/** Needs Alice and Bob to be connected to each other only, in the room `films`. They still are afterwards. */
export const checkUI = async (alice: Visitor, bob: Tab) => {
  const peer = await getAddress(bob)
  await alice.evaluate(PREPARE)
  await alice.evaluate(PLACE)
  const before = await alice.evaluate('site.read()')
  await alice.evaluate("import('/ui.js').then(({ openHydrabaseUI }) => { window.ui = openHydrabaseUI(site.place, db) })")
  await untilShown(alice, await getAddress(alice))
  await click(alice, 'Peers')
  await untilShown(alice, peer)
  report('The UI of Alice shows her address, and Bob as her peer')

  await checkKeyboardSearch(alice, peer)
  const styles = z.object({ count: z.number(), ui: z.array(z.string()), website: z.array(z.string()) }).parse(await alice.evaluate(CHANGE_STYLES))
  assert.deepEqual(styles.ui, [])
  assert(styles.website.includes('letter-spacing: 9px') && styles.count > 50)
  report(`A website that sets every style of everything changes its own heading, but none of the ${styles.count} elements of the UI`)
  await checkNarrow(alice, peer)

  await alice.evaluate("ui.log('<b>Sharing</b> is on')")
  await untilShown(alice, '<b>Sharing</b> is on')
  await click(alice, 'Overview')
  const old = await getAddress(alice)
  await alice.leave()
  await untilShown(alice, 'Closed')
  await alice.join('films')
  await until('Alice is connected again', async () => await alice.peerCount() === 1)
  await alice.evaluate('ui.show(db)')
  const address = await getAddress(alice)
  assert.notEqual(address, old)
  await untilShown(alice, address)
  assert(!(await readText(alice)).includes(old))
  report('Alice starts over with another Hydrabase object, and the open UI shows that one')

  await alice.evaluate('ui.close()')
  await alice.evaluate(PLACE)
  assert.deepEqual(await alice.evaluate('site.read()'), before)
  assert.equal(await alice.peerCount(), 1)
  assert.deepEqual(await alice.search('soap'), ['1 own', '2 received'])
  report('The UI is closed: the website is as it was before, and Alice and Bob still search each other')
}
