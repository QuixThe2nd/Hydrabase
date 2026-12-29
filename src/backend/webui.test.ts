import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BUILD_COMMAND = ['src/backend/build-webui.ts']
/** What the node does when it starts. */
const NODE_STARTUP = ['-e', 'import { buildWebUI } from "./src/backend/webui"; await buildWebUI()']

let directory: string

/** Builds in a directory of its own, so that the real `dist` stays as it is. */
const build = (args: string[], nodeEnv?: string): string => {
  const env: Record<string, string | undefined> = { ...process.env, NODE_ENV: nodeEnv }
  if (nodeEnv === undefined) delete env['NODE_ENV']
  const { exitCode, stderr } = Bun.spawnSync([process.execPath, ...args], { cwd: directory, env })
  expect(stderr.toString()).toBe('')
  expect(exitCode).toBe(0)
  return readFileSync(join(directory, 'dist/main.js'), 'utf8')
}

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'hydrabase-webui-'))
  for (const name of ['node_modules', 'src', 'tsconfig.json', 'VERSION']) symlinkSync(join(import.meta.dir, '../..', name), join(directory, name))
})
afterAll(() => rmSync(directory, { force: true, recursive: true }))

describe('the web UI bundle', () => {
  // Only React's development build prints this hint, and only it has jsxDEV, which the development JSX transform calls.
  const DEVELOPMENT_ONLY = ['Download the React DevTools', 'jsxDEV']
  const found = (bundle: string) => DEVELOPMENT_ONLY.filter(text => bundle.includes(text))

  it.each([
    ['the build command', BUILD_COMMAND, undefined],
    ['a node started with NODE_ENV=production, as in Docker', NODE_STARTUP, 'production'],
  ])('has React\'s production build from %s', (_name, args, nodeEnv) => {
    expect(found(build(args, nodeEnv))).toEqual([])
  })

  it('has React\'s development build from a node started without NODE_ENV', () => {
    expect(found(build(NODE_STARTUP))).toEqual(DEVELOPMENT_ONLY)
  })
})
