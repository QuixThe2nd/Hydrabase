import { expect, it } from 'bun:test'

const GLOBALS = ['document', 'fetch', 'setTimeout', 'WebSocket', 'window'] as const

const readGlobals = () => GLOBALS.map(name => Object.getOwnPropertyDescriptor(globalThis, name)?.value as unknown)

/** Does what a test file does that opens the UI, from its imports to its end. */
const runTestFile = async () => {
  const { restoreGlobals } = await import('../../frontend/testDashboard')
  const { closeUI, openUI } = await import('./testUI')
  await openUI()
  const during = readGlobals()
  await closeUI()
  restoreGlobals()
  return during
}

it('gives the real globals back after every test file, not only after the first one', async () => {
  const real = readGlobals()
  for (const file of ['first', 'second', 'third']) {
    const during = await runTestFile()
    expect(during.filter((value, index) => value === real[index]), file).toEqual([])
    expect(readGlobals().map((value, index) => value === real[index]), file).toEqual(GLOBALS.map(() => true))
  }
})
