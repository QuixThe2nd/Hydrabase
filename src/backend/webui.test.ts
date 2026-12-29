import { afterAll, beforeAll, describe, expect, it } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BUILD_COMMAND = ['src/backend/build-webui.ts']
/** What the node does when it starts. */
const NODE_STARTUP = ['-e', 'import { buildWebUI } from "./src/backend/webui"; await buildWebUI()']
const SUPERVISED_STARTUP = ['scripts/start.ts']

let directory: string

/** Builds in a directory of its own, so that the real `dist` stays as it is. */
const build = (args: string[], nodeEnv?: string): string => {
  const env: Record<string, string | undefined> = { ...process.env, HYDRABASE_AUTO_UPDATE: 'false', NODE_ENV: nodeEnv, PATH: `${join(directory, 'bin')}${process.platform === 'win32' ? ';' : ':'}${process.env['PATH'] ?? ''}` }
  if (nodeEnv === undefined) delete env['NODE_ENV']
  delete env['HYDRABASE_SUPERVISED']
  const { exitCode, stderr } = Bun.spawnSync([process.execPath, ...args], { cwd: directory, env, timeout: 30_000 })
  expect(stderr.toString()).toBe('')
  expect(exitCode).toBe(0)
  return readFileSync(join(directory, 'dist/main.js'), 'utf8')
}

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'hydrabase-webui-'))
  const root = join(import.meta.dir, '../..')
  // Run the real supervisor in a sandbox where its backend only builds the UI.
  for (const name of ['bin', 'scripts', 'src/backend']) mkdirSync(join(directory, name), { recursive: true })
  symlinkSync(process.execPath, join(directory, 'bin/bun'))
  for (const name of ['node_modules', 'src/frontend', 'src/backend/autoUpdate.ts', 'src/backend/runtime.ts', 'src/backend/build-webui.ts', 'src/backend/webui.ts', 'tsconfig.json', 'VERSION']) {
    symlinkSync(join(root, name), join(directory, name))
  }
  copyFileSync(join(root, 'scripts/start.ts'), join(directory, 'scripts/start.ts'))
  writeFileSync(join(directory, 'src/backend/index.ts'), `
    import { buildWebUI } from './webui'
    try {
      await buildWebUI()
      await Bun.write('backend-env.json', JSON.stringify(process.env.NODE_ENV ?? null))
    } finally {
      process.kill(process.ppid, 'SIGTERM')
    }
  `)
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

  it.each([undefined, 'development'])('has React\'s production build from bun start with NODE_ENV=%s', (nodeEnv) => {
    expect(found(build(SUPERVISED_STARTUP, nodeEnv))).toEqual([])
    expect(readFileSync(join(directory, 'backend-env.json'), 'utf8')).toBe(JSON.stringify(nodeEnv ?? null))
  })
})
