import { afterAll, beforeAll, expect, it } from 'bun:test'
import { copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { movie } from '../backend/testing/films'
import { buildBrowserLibrary } from './build'

const REPOSITORY = join(import.meta.dir, '../..')
const TIMEOUT_MS = 60_000

/** What a website does on import, and what the library does to it in return. */
const SITE = `
const before = new Set(Reflect.ownKeys(globalThis))
const used = []
const originals = ['WebSocket', 'fetch', 'queueMicrotask', 'setInterval', 'setTimeout'].map(name => [name, globalThis[name]])
for (const [name] of originals) globalThis[name] = () => { used.push(name) }
// Not a static import, because that would run before the lines above, and they record what an import does
const library = await import('hydrabase/browser')
const ui = await import('hydrabase/browser/ui')
for (const [name, original] of originals) globalThis[name] = original
const added = Reflect.ownKeys(globalThis).filter(name => !before.has(name)).map(String)

const film = JSON.parse(process.argv[2])
const db = await library.createHydrabase({ plugins: [{
  id: 'site',
  searchMovies: query => query === 'broken' ? Promise.reject(new Error('Out of order')) : Promise.resolve([film]),
}] })
const films = await db.search('movies', 'fight')
await db.search('movies', 'broken')
await db.close()
console.log(JSON.stringify({ added, exported: [library, ui].map(names => Object.keys(names).sort()), films, used }))
`

const CONSUMER = `
import { createHydrabase, type MetadataPlugin, type Movie, TMDB } from 'hydrabase/browser'
import { type HydrabaseUI, openHydrabaseUI } from 'hydrabase/browser/ui'

const own: MetadataPlugin = { id: 'own', searchMovies: () => Promise.resolve([]) }
const db = await createHydrabase({ brokers: ['wss://broker.test'], iceServers: [{ urls: 'stun:stun.test' }], plugins: [new TMDB('key'), own], room: 'films' })
const films: Movie[] = await db.search('movies', 'dune')
export const names: string[] = films.map(({ name }) => name)
// @ts-expect-error A film has no artists
export const artists = films.map(({ artists }) => artists)
// @ts-expect-error There is no such type of search
await db.search('films', 'dune')
// @ts-expect-error Plugins are required
await createHydrabase({ room: 'films' })
const ui: HydrabaseUI = openHydrabaseUI(document.body, db)
ui.log('Sharing is on')
ui.show(db)
ui.close()
// @ts-expect-error That is no Hydrabase object
openHydrabaseUI(document.body, films)
await db.close()
`

let directory = ''
let main = ''
let ui = ''

/** Installs only what the package holds, so that nothing else of this repository can help. */
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hydrabase-browser-'))
  const library = join(directory, 'library')
  await buildBrowserLibrary(join(library, 'dist/browser'))
  await copyFile(join(REPOSITORY, 'package.json'), join(library, 'package.json'))
  await symlink(join(REPOSITORY, 'node_modules'), join(library, 'node_modules'))
  await mkdir(join(directory, 'site/node_modules'), { recursive: true })
  await symlink(library, join(directory, 'site/node_modules/hydrabase'))
  await Bun.write(join(directory, 'site/package.json'), '{ "type": "module" }')
  await Bun.write(join(directory, 'site/site.js'), SITE)
  await Bun.write(join(directory, 'site/consumer.ts'), CONSUMER)
  main = await Bun.file(join(library, 'dist/browser/index.js')).text()
  ui = await Bun.file(join(library, 'dist/browser/ui.js')).text()
}, TIMEOUT_MS)
afterAll(() => rm(directory, { force: true, recursive: true }))

const run = async (...args: string[]) => {
  const child = Bun.spawn([process.execPath, ...args], { cwd: join(directory, 'site'), stderr: 'pipe', stdout: 'pipe' })
  const [code, stderr, stdout] = await Promise.all([child.exited, new Response(child.stderr).text(), new Response(child.stdout).text()])
  return { code, stderr, stdout }
}

it('builds two files that need nothing but a browser', () => {
  const transpiler = new Bun.Transpiler({ loader: 'js' })
  expect(transpiler.scan(main)).toEqual({ exports: expect.arrayContaining(['TMDB', 'createHydrabase']), imports: [] })
  expect(transpiler.scan(ui)).toEqual({ exports: ['openHydrabaseUI'], imports: [] })
  expect(main).not.toMatch(/\b(?:bun|node):\w|\brequire\(|node-datachannel/u)
  // React has an object key `node`, and Bun adds a `require` that nothing calls
  expect(ui).not.toMatch(/["'`](?:bun|node):\w|node-datachannel/u)
})

it('brings React only to websites that load the UI', () => {
  const isReact = /react\.(?:transitional\.)?element/u
  expect(main).not.toMatch(isReact)
  expect(ui).toMatch(isReact)
})

it('does nothing on import, then searches with the IDs of a node and leaves nothing running', async () => {
  const film = { ...movie('550'), plugin_id: 'site' }
  const { code, stderr, stdout } = await run('site.js', JSON.stringify(film))
  expect({ code, stderr }).toEqual({ code: 0, stderr: '[Hydrabase] Plugin site: searchMovies() failed: Out of order\n' })
  expect(JSON.parse(stdout)).toEqual({
    added: [],
    exported: [['TMDB', 'createHydrabase'], ['openHydrabaseUI']],
    films: [expect.objectContaining({ address: '0x0', id: '550', soul_id: `soul_${Bun.hash('site:movies:550')}` })],
    used: [],
  })
}, TIMEOUT_MS)

it.each([['ESNext', 'bundler'], ['NodeNext', 'NodeNext']])('has types that a strict website can check with module %s', async (module, moduleResolution) => {
  const { code, stdout } = await run(
    join(REPOSITORY, 'node_modules/typescript/bin/tsc'), 'consumer.ts', '--noEmit', '--strict', '--exactOptionalPropertyTypes', '--skipLibCheck', 'false',
    '--target', 'ESNext', '--lib', 'ESNext,DOM', '--module', module, '--moduleResolution', moduleResolution,
  )
  expect({ code, stdout }).toEqual({ code: 0, stdout: '' })
}, TIMEOUT_MS)
