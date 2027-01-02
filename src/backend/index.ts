import { error } from '../utils/log'
import { createLiveConfig } from './config'
import { releasePortLeases } from './networking/upnp'
import { startNode } from './startNode'
import { initTelemetry } from './telemetry'

process.on('unhandledRejection', (err) => error('ERROR:', '[MAIN] Unhandled rejection', {err}))
process.on('uncaughtException', (err) => error('ERROR:', '[MAIN] Uncaught exception', {err}))

// Shared so a repeated signal waits for the release instead of cutting it short.
// Ctrl-C on `bun start` signals this process twice: once from the terminal, once from the supervisor.
let upnpLeaseCleanup: null | Promise<void> = null
const cleanupUpnpLease = (): Promise<void> => {
  upnpLeaseCleanup ??= releasePortLeases().catch((err: unknown) => {
    error('ERROR:', '[MAIN] Failed to release UPnP leases', { err })
  })
  return upnpLeaseCleanup
}

process.on('SIGINT', () => {
  cleanupUpnpLease()
    .catch(() => undefined)
    .finally(() => { process.exit(0) })
})

process.on('SIGTERM', () => {
  cleanupUpnpLease()
    .catch(() => undefined)
    .finally(() => { process.exit(0) })
})

process.on('beforeExit', () => {
  cleanupUpnpLease().catch(() => undefined)
})

const { config, envLockedPaths } = await createLiveConfig({ env: process.env })
// The environment has the last word, so failures before the saved settings are loaded can be reported. Otherwise startNode decides once they are.
if (envLockedPaths.includes('telemetry')) initTelemetry(config.telemetry)
await startNode(config, envLockedPaths)
