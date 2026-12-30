import * as Sentry from '@sentry/react'

let client: Sentry.BrowserClient | undefined

/**
 * Turns Sentry on or off. Sentry cannot undo its changes to the page, so the first "on" starts it, and after an "off"
 * it stays stopped until the page is reloaded.
 */
export const setTelemetry = (isOn: boolean): void => {
  if (isOn) {
    if (client) return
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
    return
  }
  // The replay session outlives a reload, after which Sentry may never start and remove it itself.
  try { sessionStorage.removeItem('sentryReplaySession') } catch { /* The browser blocks the storage. */ }
  if (!client) return
  const replay = Sentry.getReplay()
  // Disables and removes the client first, so that what Sentry holds is dropped instead of sent.
  client.getOptions().enabled = false
  Sentry.getCurrentScope().setClient(undefined)
  client.emit('flush')
  Sentry.getActiveSpan()?.end()
  Sentry.getIsolationScope().clearBreadcrumbs()
  replay?.stop()
}
