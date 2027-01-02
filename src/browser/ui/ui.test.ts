import { afterAll, afterEach, describe, expect, it } from 'bun:test'

import { restoreGlobals } from '../../frontend/testDashboard'
import { ADDRESS, closeUI, createDb, openUI, OTHER, PEER } from './testUI'

afterEach(closeUI)
afterAll(restoreGlobals)

describe('the dashboard of a web page', () => {
  it('shows what the page measures, and keeps up with it', async () => {
    const source = createDb()
    const { advance, tabs, text } = await openUI(source)
    expect(tabs()).toEqual(['Overview', 'Search', 'Peers'])
    for (const shown of [ADDRESS, 'Connected', '1h 2m', '4.9 KB', '3.9 KB', '123ms', 'Hydrabase/browser', 'RTC']) expect(text()).toContain(shown)

    Object.assign(source.state, { peers: [PEER, OTHER], totalDL: 1_048_576 })
    await advance(1_000)
    expect(text()).toContain('1.0 MB')
    expect(text()).toContain('Peer connected: 0xcccccccc…cccccc')
  })

  it('says that it looks for peers until there is one', async () => {
    const { text } = await openUI(createDb({ peers: [] }))
    expect(text()).toContain('Looking for peers')
  })

  it('opens a peer from everywhere, and returns to the list when that peer leaves', async () => {
    const source = createDb({ peers: [PEER, OTHER] })
    const { advance, click, isShown, props, text } = await openUI(source)
    await click(PEER.userAgent)
    expect(text()).toContain('Full Address')
    await click('Back')
    expect(text()).not.toContain('Full Address')
    expect(text()).toContain(OTHER.address)

    await click(OTHER.address)
    expect(text()).toContain('Full Address')
    source.state.peers = [PEER]
    await advance(1_000)
    expect(text()).not.toContain('Full Address')
    expect(props('Sidebar').tab).toBe('peers')
    await click('Overview')
    expect(isShown('OverviewTab')).toBe(true)
  })

  it('shows what other pages say about themselves as text, and each of their plugins once', async () => {
    const markup = '<img src=x onerror=alert(1)>'
    const { click, element, text } = await openUI(createDb({ peers: [{ ...PEER, plugins: [markup, markup], userAgent: markup, username: markup }] }))
    await click('Peers')
    expect(element('img')).toBeUndefined()
    expect(element('div', props => 'dangerouslySetInnerHTML' in props)).toBeUndefined()
    // Once as a plugin and as the user agent, twice as a name
    expect(text().split(markup)).toHaveLength(5)
  })
})

describe('the dashboard of a web page leaves out', () => {
  it('what only a node has', async () => {
    const { click, text } = await openUI()
    const onlyOnNodes = /Connectable|Connectivity|API key|DHT|Latency|Pong|Confidence|Lifetime|Votes|Disconnected|Announced|Connect to|TRACES|Country|Message/iu
    expect(text()).not.toMatch(onlyOnNodes)
    await click('Waiting for events')
    await click('Peers')
    expect(text()).toContain(PEER.address)
    expect(text()).not.toMatch(onlyOnNodes)
    await click(PEER.address)
    expect(text()).toContain('Identity')
    expect(text()).not.toMatch(onlyOnNodes)
  })

  it('peers and traffic if the page connects to none', async () => {
    const source = createDb({ peers: [], totalDL: 0, totalUL: 0 })
    delete source.state.address
    const { tabs, text } = await openUI(source)
    expect(tabs()).toEqual(['Overview', 'Search'])
    expect(text()).toContain('Searches on its own')
    expect(text()).not.toMatch(/peer|address|upload|download|0x/iu)
  })

  it('the search if no plugin of the page can search', async () => {
    const { tabs } = await openUI(createDb({ searchTypes: [] }))
    expect(tabs()).toEqual(['Overview', 'Peers'])
  })
})

describe('the activity feed of a web page', () => {
  it('names the peers that come and go, but not those that were there before', async () => {
    const source = createDb()
    const { advance, props } = await openUI(source)
    const messages = () => props('ActivityFeed').eventLog.map(({ m }) => m)
    expect(messages()).toEqual([])
    source.state.peers = [PEER, OTHER]
    await advance(1_000)
    source.state.peers = [OTHER]
    await advance(2_000)
    expect(messages()).toEqual(['Peer connected: 0xcccccccc…cccccc', 'Peer disconnected: 0xbbbbbbbb…bbbbbb'])
  })

  it('shows lines of the website as text', async () => {
    const { element, run, text, ui } = await openUI()
    await run(() => ui.log('<b>Sharing is on</b>'))
    expect(text()).toContain('<b>Sharing is on</b>')
    expect(element('b')).toBeUndefined()
  })

  it('survives a line that is no text', async () => {
    const { run, text, ui } = await openUI()
    await run(() => ui.log({ toString: () => 'An object' } as string))
    expect(text()).toContain('An object')
  })
})
