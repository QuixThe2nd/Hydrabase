import { useRef, useState } from 'react'

import type { RuntimeConfigSnapshot, RuntimeConfigUpdate } from '../../types/hydrabase'

import { setTelemetry } from '../telemetry'
import { NOT_CONNECTED, type Send } from './useNodeSocket'

export interface Reply { error?: string; snapshot?: RuntimeConfigSnapshot }
type ReplyKind = 'peer_cache_purged' | 'runtime_config_updated'

const REQUEST_TIMEOUT_MS = 10_000

/** Requests that wait for a reply. They reject on an error reply, after a timeout, or when not connected. */
const useRequests = (send: Send) => {
  const pendingRef = useRef(new Map<unknown, { kind: ReplyKind; resolve: (reply: Reply) => void }>())

  const request = async (kind: ReplyKind, payload: Record<string, unknown>, timeoutError: string): Promise<RuntimeConfigSnapshot | undefined> => {
    const reply = await new Promise<Reply>((resolve) => {
      const isSent = send(payload, (nonce) => {
        const timeout = setTimeout(() => {
          pendingRef.current.delete(nonce)
          resolve({ error: timeoutError })
        }, REQUEST_TIMEOUT_MS)
        pendingRef.current.set(nonce, { kind, resolve: (result) => { clearTimeout(timeout); resolve(result) } })
      })
      if (!isSent) resolve({ error: NOT_CONNECTED })
    })
    if (reply.error) throw new Error(reply.error)
    return reply.snapshot
  }

  /** Answers the pending request with this nonce (and kind, if given). Returns false if there is none. */
  const settle = (nonce: unknown, reply: Reply, kind?: ReplyKind): boolean => {
    const pending = pendingRef.current.get(nonce)
    if (!pending || (kind && pending.kind !== kind)) return false
    pendingRef.current.delete(nonce)
    pending.resolve(reply)
    return true
  }

  return { request, settle }
}

/** Nothing validates what the node sends, so anything but an active `true` counts as off. */
const followTelemetry = (snapshot: null | RuntimeConfigSnapshot) => { setTelemetry(snapshot?.active?.telemetry === true) }

export const useRuntimeConfig = (send: Send) => {
  const [config, setConfig] = useState<null | RuntimeConfigSnapshot>(null)
  const [error, setError] = useState<null | string>(null)
  const [isLoading, setIsLoading] = useState(true)
  const { request, settle } = useRequests(send)

  const startLoading = () => {
    setIsLoading(true)
    setError(null)
  }

  return {
    config,
    error,
    isLoading,
    purgePeerCache: async () => { await request('peer_cache_purged', { purge_peer_cache: true }, 'Peer cache purge timed out') },
    receive: (snapshot: RuntimeConfigSnapshot) => {
      setConfig(snapshot)
      setIsLoading(false)
      setError(null)
      followTelemetry(snapshot)
    },
    refresh: () => {
      if (!send({ get_config: true }, startLoading)) {
        setIsLoading(false)
        setError(NOT_CONNECTED)
      }
      return Promise.resolve()
    },
    save: async (update: RuntimeConfigUpdate) => {
      setError(null)
      const snapshot = await request('runtime_config_updated', { update_config: update }, 'Settings request timed out')
      if (!snapshot) throw new Error('Missing settings payload')
      setConfig(snapshot)
      followTelemetry(snapshot)
    },
    settle,
    startLoading,
  }
}
