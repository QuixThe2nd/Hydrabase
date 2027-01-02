import type { HydrabaseOptions } from './page'

import { createFakeRtc } from '../backend/testing/fakeRtc'
import { createPage } from './page'

const cleanups: (() => unknown)[] = []
/** Runs after the test, the last one first. */
export const cleanUpLater = (...tasks: (() => unknown)[]) => { cleanups.push(...tasks) }
/** Call this after each test that opens pages. */
export const cleanUp = async () => {
  for (const task of cleanups.splice(0).reverse()) await task()
}

/** Polls, because real sockets connect these pages to the servers and fake timers cannot drive those. */
export const until = async (isDone: () => boolean, ms = 10_000) => {
  const deadline = Date.now() + ms
  while (!isDone()) {
    if (Date.now() > deadline) throw new Error('The expected state never came about')
    await Bun.sleep(5)
  }
}

/** Opens a page whose WebRTC needs no network. Pages can only meet if they share `rtc`. */
export const open = (options: Partial<HydrabaseOptions> = {}, rtc = createFakeRtc()) => {
  const warnings: string[] = []
  const page = createPage({ onWarning: message => warnings.push(message), plugins: [], ...options }, () => rtc.open())
  cleanUpLater(() => page.close())
  return { page, warnings }
}
