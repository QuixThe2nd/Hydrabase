/// <reference types="bun" />
import { afterAll, afterEach, expect, it } from 'bun:test'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { mountDashboard, restoreGlobals, type TestDashboard } from './testDashboard'

const PUBLIC = join(import.meta.dir, '../../public')
let app: TestDashboard
const start = async (path: string) => {
  app = await mountDashboard(path)
  await app.open()
}
afterEach(async () => { await app.unmount() })
afterAll(restoreGlobals)

it.each(['/', '/search/tracks', '/search/movies', '/message/0xa11ce', '/peers/0xa11ce'])('finds its own images from %s', async (path) => {
  await start(path)
  const images: string[] = []
  // Matches nothing, so that it sees every image.
  app.element('img', ({ src }) => {
    images.push(new URL(String(src), app.browser.location).pathname)
    return false
  })
  expect(images).toContain('/logo-white.svg')
  expect(images.filter(image => !existsSync(join(PUBLIC, image)))).toEqual([])
})
