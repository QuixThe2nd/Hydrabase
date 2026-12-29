/* eslint-disable max-lines */
import type { Mapping, MappingInfo, Protocol } from 'node-portmapping'

import type { Config } from '../../types/hydrabase'

import { debug } from '../../utils/log'
import { Trace } from '../../utils/trace'

type PortMappingModule = typeof import('node-portmapping')

// `docker stop` sends SIGKILL 10s after SIGTERM. libplum allows a router 10s per
// request, so one that stops answering would use up that whole window.
const RELEASE_TIMEOUT_MS = 8_000
// The part of it spent waiting for unanswered requests. A UPnP router is only
// asked once libplum has probed for PCP, 3.75s after the first request.
const ANSWER_TIMEOUT_MS = 6_000

let portMappingModulePromise: null | Promise<PortMappingModule> = null
let portMappingInitError: Error | null = null
const activeMappings = new Map<string, Mapping>()
// Requests the router has not answered yet. libplum never closes a UPnP port that
// was granted after destroy(), so these are kept until the router answers.
const pendingMappings = new Set<Mapping>()
// Set once, since a new mapping or init() would race the native cleanup() thread.
let isReleasing = false

const mappingKey = (port: number, protocol: Protocol) => `${port}:${protocol}`

const toError = (error: unknown) => error instanceof Error ? error : new Error(String(error))

const normaliseLoadError = (error: unknown) => {
  const resolved = toError(error)
  if (resolved.message.includes('node_portmapping.node')) {
    return new Error('node-portmapping native addon is unavailable; run `bun pm trust node-portmapping && bun install` to allow Bun to build it, and ensure CMake is installed before starting Hydrabase')
  }

  return resolved
}

const loadPortMappingModule = async (): Promise<PortMappingModule> => {
  const mod = await import('node-portmapping')
  mod.init()
  return mod
}

const getPortMappingModule = (trace?: Trace): Promise<PortMappingModule> => {
  if (portMappingInitError) throw portMappingInitError
  if (portMappingModulePromise) return portMappingModulePromise

  const loadPromise = loadPortMappingModule()
    .catch((error: unknown) => {
      const nextError = normaliseLoadError(error)
      portMappingInitError = nextError
      portMappingModulePromise = null
      trace?.step(`[UPnP] Port mapping init failed: ${nextError.message}`)
      throw nextError
    })

  portMappingModulePromise = loadPromise
  return loadPromise
}

const destroyMapping = (mapping: Mapping): void => {
  pendingMappings.delete(mapping)
  try {
    mapping.destroy()
  } catch {
    // Best-effort cleanup for native mapping handles.
  }
}

const removeActiveMapping = (port: number, protocol: Protocol): void => {
  const existingMapping = activeMappings.get(mappingKey(port, protocol))
  if (!existingMapping) return
  destroyMapping(existingMapping)
  activeMappings.delete(mappingKey(port, protocol))
}

const describeSuccess = (port: number, protocol: Protocol, info: MappingInfo, trace?: Trace): void => {
  trace?.step(`[UPnP] Successfully forwarded ${protocol} port ${port} to ${info.externalHost}:${info.externalPort}`)
  if (!trace) debug(`[UPnP] Successfully renewed ${protocol} forwarding on port ${port}`)
}

const handleMappingState = ({
  info,
  mapping,
  port,
  protocol,
  reject,
  resolve,
  trace,
}: {
  info: MappingInfo
  mapping: Mapping
  port: number
  protocol: Protocol
  reject: (reason?: unknown) => void
  resolve: () => void
  trace: Trace | undefined
}): MappingInfo => {
  if (info.state === 'Success') {
    if (isReleasing) {
      destroyMapping(mapping)
      return info
    }
    pendingMappings.delete(mapping)
    activeMappings.set(mappingKey(port, protocol), mapping)
    describeSuccess(port, protocol, info, trace)
    resolve()
    return info
  }

  if (info.state === 'Failure' || info.state === 'Destroyed') {
    destroyMapping(mapping)
    reject(new Error(`Port mapping failed for ${protocol} port ${port} with state ${info.state}`))
  }

  return info
}

const tryReadMappingInfo = (mapping: Mapping, onInfo: (info: MappingInfo) => MappingInfo): void => {
  try {
    onInfo(mapping.getInfo())
  } catch {
    // Ignore eager query failures and wait for the async callback instead.
  }
}

const createObserverFinish = () => {
  let settled = false
  let timeoutId: null | ReturnType<typeof setTimeout> = null

  return {
    finish: (callback: () => void): void => {
      // A stopping node must not carry on starting, so a request no longer settles.
      if (settled || isReleasing) return
      settled = true
      if (timeoutId) clearTimeout(timeoutId)
      callback()
    },
    setTimeoutId: (nextTimeoutId: ReturnType<typeof setTimeout>): void => {
      timeoutId = nextTimeoutId
    },
  }
}

const createObserverInfoHandler = ({
  finish,
  mapping,
  port,
  protocol,
  reject,
  resolve,
  trace,
}: {
  finish: (callback: () => void) => void
  mapping: Mapping
  port: number
  protocol: Protocol
  reject: (reason?: unknown) => void
  resolve: () => void
  trace: Trace | undefined
}) => (info: MappingInfo): MappingInfo => {
  // A request that timed out can still be answered. Later updates are renewals.
  if (!pendingMappings.has(mapping)) return info

  handleMappingState({
    info,
    mapping,
    port,
    protocol,
    reject: reason => {
      finish(() => {
        reject(reason)
      })
    },
    resolve: () => {
      finish(() => {
        resolve()
      })
    },
    trace,
  })
  return info
}

const scheduleObserverTimeout = ({
  finish,
  port,
  protocol,
  reject,
}: {
  finish: (callback: () => void) => void
  port: number
  protocol: Protocol
  reject: (reason?: unknown) => void
}): ReturnType<typeof setTimeout> => setTimeout(() => {
  finish(() => {
    reject(new Error(`Port mapping timeout after 5s for ${protocol} port ${port}`))
  })
}, 5000)

const createMappingObserver = ({
  mapping,
  port,
  protocol,
  reject,
  resolve,
  trace,
}: {
  mapping: Mapping
  port: number
  protocol: Protocol
  reject: (reason?: unknown) => void
  resolve: () => void
  trace: Trace | undefined
}) => {
  const { finish, setTimeoutId } = createObserverFinish()
  const onInfo = createObserverInfoHandler({ finish, mapping, port, protocol, reject, resolve, trace })

  setTimeoutId(scheduleObserverTimeout({ finish, port, protocol, reject }))
  return onInfo
}

const createPortMapping = async (port: number, protocol: Protocol, trace?: Trace): Promise<void> => {
  const portMapping = await getPortMappingModule(trace)
  if (isReleasing) throw new Error('Node is shutting down')
  removeActiveMapping(port, protocol)
  await new Promise<void>((resolve, reject) => {
    let observer: (info: MappingInfo) => MappingInfo = info => info
    const onInfo = (info: MappingInfo): MappingInfo => observer(info)
    const mapping = portMapping.createMapping({ externalPort: port, internalPort: port, protocol }, onInfo)
    pendingMappings.add(mapping)
    observer = createMappingObserver({ mapping, port, protocol, reject, resolve, trace })
    tryReadMappingInfo(mapping, observer)
  })
}

const recordMappingError = (errors: string[], protocol: Protocol, error: unknown): void => {
  errors.push(`${protocol}: ${toError(error).message} - Ignore if manually port forwarded`)
}

const logTraceErrors = (trace: Trace, errors: string[], fallback: string): void => {
  for (let i = 0; i < errors.length; i++) {
    const message = errors[i] ?? fallback
    if (i === errors.length - 1) trace.fail(message)
    else trace.caughtError(message)
  }
}

export const requestPort = async (node: Config['node']) => {
  const trace = Trace.start(`[UPnP] Requesting port ${node.port}`)

  const errors: string[] = []
  try {
    await createPortMapping(node.port, 'TCP', trace)
  } catch (err) {
    recordMappingError(errors, 'TCP', err)
  }

  try {
    await createPortMapping(node.port, 'UDP', trace)
  } catch (err) {
    recordMappingError(errors, 'UDP', err)
  }

  if (errors.length > 0) {
    logTraceErrors(trace, errors.map(message => `[UPnP][FAIL] ${message}`), '[UPnP][FAIL] Unknown port mapping error')
    return
  }

  trace.success()
}

const waitForAnswers = async (): Promise<void> => {
  const deadline = performance.now() + ANSWER_TIMEOUT_MS
  while (pendingMappings.size > 0 && performance.now() < deadline) await Bun.sleep(50)
}

/** Waits for the router to confirm the removals, which only cleanup() reports. */
const cleanupPortMappingModule = async (modulePromise: Promise<PortMappingModule>, timeoutMs: number): Promise<void> => {
  const { promise: timeout, reject } = Promise.withResolvers<never>()
  const timeoutId = setTimeout(() => {
    reject(new Error(`no answer from the router after ${RELEASE_TIMEOUT_MS / 1000}s, mapped ports stay open until their lease expires`))
  }, timeoutMs)
  try {
    await Promise.race([modulePromise.then(mod => mod.cleanup()), timeout])
  } finally {
    clearTimeout(timeoutId)
  }
}

export const releasePortLeases = async () => {
  isReleasing = true
  const deadline = performance.now() + RELEASE_TIMEOUT_MS
  const trace = Trace.start('[UPnP] Releasing mapped ports')
  const mappings = [...activeMappings.entries()]
  const modulePromise = portMappingModulePromise

  if (mappings.length === 0 && !modulePromise) {
    trace.softFail('No active mappings to release')
    return
  }

  const errors: string[] = []
  for (const [mappingId, mapping] of mappings) {
    const [portRaw, protocolRaw] = mappingId.split(':')
    try {
      destroyMapping(mapping)
      activeMappings.delete(mappingId)
      trace.step(`[UPnP] Released ${protocolRaw} forwarding on port ${portRaw}`)
    } catch (err) {
      errors.push(`${protocolRaw}:${portRaw}: ${toError(err).message}`)
    }
  }

  await waitForAnswers()
  // Before cleanup(), which only withdraws a request that was destroyed first.
  for (const mapping of pendingMappings) destroyMapping(mapping)

  if (modulePromise) {
    try {
      await cleanupPortMappingModule(modulePromise, deadline - performance.now())
    } catch (err) {
      errors.push(`cleanup: ${toError(err).message}`)
    }
  }

  if (errors.length > 0) {
    logTraceErrors(trace, errors, 'Unknown UPnP cleanup error')
    return
  }

  trace.success()
}
