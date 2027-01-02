import { setImmediate as nextTurn } from 'node:timers/promises'

/** Fake timers stop every clock, but WebCrypto still takes real time. So this blocks for a moment and then lets its results in. */
const nextMillisecond = async () => {
  Bun.sleepSync(1)
  await nextTurn()
}

export const until = async (isDone: () => boolean) => {
  for (let i = 0; i < 2_000; i++) {
    if (isDone()) return
    await nextMillisecond()
  }
  throw new Error('The expected state never came about')
}

/** Gives something that must not happen the time to happen. */
export const settle = async () => { for (let i = 0; i < 100; i++) await nextMillisecond() }
