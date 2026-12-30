import * as Sentry from '@sentry/react'

let client: Sentry.BrowserClient | undefined
let isRunning = false
let isWanted = false
let stopping = Promise.resolve()

const start = () => {
  isRunning = true
  if (client) {
    client.getOptions().enabled = true
    Sentry.getCurrentScope().setClient(client)
    Sentry.getReplay()?.start()
    return
  }
  Sentry.init({
    dsn: 'https://5b65ce62e44ac7a7e4d3b6e27f725565@o4511068837314560.ingest.de.sentry.io/4511070311940176',
    enableLogs: true,
    integrations: [
      Sentry.browserTracingIntegration(),
      Sentry.replayIntegration()
    ],
    replaysOnErrorSampleRate: 1,
    replaysSessionSampleRate: 1,
    sendDefaultPii: true,
    tracesSampleRate: 1
  })
  client = Sentry.getClient<Sentry.BrowserClient>()
}

/**
 * Disables and removes the client first, so that what Sentry holds is dropped instead of sent. One thing cannot be
 * dropped: the timing of the page's slowest interaction, which Sentry sends when the page is hidden while it is on.
 */
const stop = () => {
  isRunning = false
  const replay = Sentry.getReplay()
  if (client) client.getOptions().enabled = false
  Sentry.getCurrentScope().setClient(undefined)
  client?.emit('flush')
  Sentry.getActiveSpan()?.end()
  Sentry.getIsolationScope().clearBreadcrumbs()
  if (replay) stopping = replay.stop()
}

/**
 * Turns Sentry on or off. Sentry cannot undo its changes to the page, and allows one session replay per page. So the
 * first "on" initializes it, and after that it is only paused and resumed.
 */
export const setTelemetry = async (isOn: boolean): Promise<void> => {
  isWanted = isOn
  if (!isOn && isRunning) stop()
  // The end of a replay's stop clears its state, which would break a replay started in the meantime.
  await stopping
  if (isWanted && !isRunning) start()
}
