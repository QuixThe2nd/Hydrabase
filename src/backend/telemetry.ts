import * as Sentry from '@sentry/bun'
import { cpus } from 'node:os'

import type { HydrabaseTelemetryContext } from '../utils/log'

// @ts-expect-error: This is supported by bun
import VERSION from '../../VERSION' with { type: 'text' }
import { hash64 } from '../utils/hash64'
import { log } from '../utils/log'
import { makeSentryRelease } from '../utils/sentryRelease'
import { BRANCH } from './branch'

const CREDENTIAL_HEADERS = ['authorization', 'cookie', 'sec-websocket-protocol', 'x-api-key', 'x-proof', 'x-signature']
const HEADER_ATTRIBUTE = 'http.request.header.'
/** The key in the URL of a request to a service that takes it there, or in only the query of that URL. */
const URL_KEY = /(?<=(?:^|[?&])api_key=)[^&#\s]+/giu
/** How often a node sends the same error while it runs. The Sentry plan only allows so many errors a month, for all nodes together. */
const MAX_REPORTS_PER_ERROR = 5
const MAX_REMEMBERED_ERRORS = 200
/** What may differ between two reports of the same error: an IP address, a host with a port, an account address or a number. */
const VARIABLE = /(?<![\w.:-])(?:\[?(?:[\da-f]*:){2,}[\da-f.]*\]?(?::\d+)?|[\w.-]+:\d+)|0x[\da-f]+|\d+(?:\.\d+)*/giu

const redactUrlKeys = (record: object) => {
  for (const [name, value] of Object.entries(record)) if (typeof value === 'string') Reflect.set(record, name, value.replace(URL_KEY, '[Filtered]'))
}

/**
 * Sentry copies the request headers to the event and to the attributes of its spans, each cookie as its own attribute.
 * It also records the URL of each request that the node sends, as a span and as a breadcrumb.
 */
const redactCredentials = (event: Sentry.Event): Sentry.Event => {
  const { breadcrumbs = [], request, spans = [] } = event
  const headers = request?.headers
  const attributes = [event.contexts?.trace?.data, ...spans.map(({ data }) => data)]
  for (const record of [request, ...attributes, ...spans, ...breadcrumbs, ...breadcrumbs.map(({ data }) => data)]) if (record) redactUrlKeys(record)
  for (const name of CREDENTIAL_HEADERS) {
    if (headers?.[name] !== undefined) headers[name] = '[Filtered]'
    const attribute = `${HEADER_ATTRIBUTE}${name.replaceAll('-', '_')}`
    for (const data of attributes) if (data?.[attribute] !== undefined) data[attribute] = '[Filtered]'
  }
  delete event.request?.cookies
  // A cookie without a value is the name of its attribute.
  for (const data of attributes) {
    for (const key in data) if (key.startsWith(`${HEADER_ATTRIBUTE}cookie.`)) Reflect.deleteProperty(data, key)
  }
  return event
}

/** Returns whether an error may still be sent. Remembers only the errors that occurred last, so that memory stays bounded. */
const createRepeatLimit = () => {
  const counts = new Map<bigint, number>()
  return ({ exception, message = '' }: Sentry.ErrorEvent): boolean => {
    const text = exception?.values?.map(({ type, value }) => `${type}: ${value}`).join('\n') ?? message
    const key = hash64(text.replace(VARIABLE, '#'))
    const count = (counts.get(key) ?? 0) + 1
    counts.delete(key)
    counts.set(key, count)
    const [oldest] = counts.keys()
    if (counts.size > MAX_REMEMBERED_ERRORS && oldest !== undefined) counts.delete(oldest)
    return count <= MAX_REPORTS_PER_ERROR
  }
}

const applyTelemetryScope = (scope: {
  setExtras: (extras: Record<string, unknown>) => void
  setTag: (key: string, value: string) => void
  setUser: (user: null | { id: string; username?: string }) => void
}, telemetry?: HydrabaseTelemetryContext) => {
  if (!telemetry) return
  if (telemetry.user) scope.setUser(telemetry.user)
  if (telemetry.tags) {
    for (const [key, value] of Object.entries(telemetry.tags)) {
      scope.setTag(key, value)
    }
  }
  if (telemetry.extras) scope.setExtras(telemetry.extras)
}

/** With an offline CPU, Bun throws once a field of an entry of os.cpus() is read. Sentry would then drop every report, so they go without the CPU. */
const describeDevice = () => {
  try {
    const [cpu] = cpus()
    if (cpu?.model !== undefined) return true
  } catch { /* left out below */ }
  return { cpu: false, memory: true }
}

/** `destination` replaces where the reports go, so that tests can record them. */
// eslint-disable-next-line max-lines-per-function
export const initTelemetry = (enabled: boolean, destination: Pick<Sentry.BunOptions, 'dsn' | 'transport'> = {}): void => {
  if (!enabled) {
    log('[TELEMETRY] Disabled (set HYDRABASE_TELEMETRY=true to enable)')
    return
  }
  const release = makeSentryRelease({ app: 'hydrabase', branch: BRANCH, version: VERSION })
  const environment = process.env['NODE_ENV'] ?? 'development'
  const defaultTags = {
    app: 'hydrabase',
    branch: BRANCH,
    runtime: 'bun',
  }

  const mayReport = createRepeatLimit()
  Sentry.init({
    beforeSend(event) {
      if (!mayReport(event)) return null
      event.tags = {
        ...defaultTags,
        ...(event.tags ?? {}),
      }
      return event
    },
    dsn: 'https://e048333b5d85bdc50499b9de2c440f81@o4511068837314560.ingest.de.sentry.io/4511068838625360',
    enableLogs: true,
    environment,
    integrations: [
      Sentry.consoleLoggingIntegration({ levels: ['log', 'warn', 'error'] }),
      Sentry.nodeContextIntegration({ device: describeDevice() }),
      { name: 'RedactCredentials', processEvent: redactCredentials },
    ],
    release,
    sendDefaultPii: true,
    tracesSampleRate: 1.0,
    ...destination,
  });(globalThis as typeof globalThis & {
    __hydrabaseSentryLogger__?: unknown
  }).__hydrabaseSentryLogger__ = Sentry.logger
  ;(globalThis as typeof globalThis & {
    __hydrabaseCaptureException__?: (exception: unknown, telemetry?: HydrabaseTelemetryContext) => void
  }).__hydrabaseCaptureException__ = (exception, telemetry) => {
    if (!telemetry) {
      Sentry.captureException(exception)
      return
    }
    Sentry.withScope((scope) => {
      applyTelemetryScope(scope, telemetry)
      Sentry.captureException(exception)
    })
  }
  ;(globalThis as typeof globalThis & {
    __hydrabaseLogEvent__?: (event: {
      category: string
      context?: unknown
      level: 'debug' | 'error' | 'info' | 'warning'
      message: string
    }) => void
  }).__hydrabaseLogEvent__ = (event: {
    category: string
    context?: unknown
    level: 'debug' | 'error' | 'info' | 'warning'
    message: string
  }) => {
    Sentry.addBreadcrumb({
      category: event.category,
      data: event.context && typeof event.context === 'object' ? (event.context as Record<string, unknown>) : { context: event.context },
      level: event.level,
      message: event.message,
      timestamp: Date.now() / 1000,
      type: 'default',
    })
  }
}
