/** Rejects with the reason of `signal` as soon as that aborts. */
export const sleep = (ms: number, signal: AbortSignal): Promise<void> => {
  const { promise, reject, resolve } = Promise.withResolvers<undefined>()
  const stop = () => { reject(signal.reason as Error) }
  const timer = setTimeout(() => { resolve(undefined) }, ms)
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop)
  return promise.finally(() => {
    clearTimeout(timer)
    signal.removeEventListener('abort', stop)
  })
}
