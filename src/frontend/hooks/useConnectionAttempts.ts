import { useEffect, useRef, useState } from 'react'

import type { PeerConnectionAttempt, PeerConnectionError } from '../../types/hydrabase'
import type { AddLog, Send } from './useNodeSocket'

import { error } from '../../utils/log'
import { NOT_CONNECTED } from './useNodeSocket'

const ATTEMPT_TIMEOUT_MS = 30_000
const MAX_ATTEMPTS = 20

export const useConnectionAttempts = (send: Send, addLog: AddLog) => {
  const [attempts, setAttempts] = useState<PeerConnectionAttempt[]>([])
  const attemptsRef = useRef(attempts)
  const timeoutsRef = useRef(new Map<number, ReturnType<typeof setTimeout>>())

  useEffect(() => { attemptsRef.current = attempts }, [attempts])
  useEffect(() => () => timeoutsRef.current.forEach(timeout => clearTimeout(timeout)), [])

  /** Fails the newest matching pending attempt. Returns false if there is none. */
  const failAttempt = (matches: (attempt: PeerConnectionAttempt) => boolean, reason: PeerConnectionError): boolean => {
    const failed = attemptsRef.current.find(attempt => attempt.state === 'pending' && matches(attempt))
    if (!failed) return false
    clearTimeout(timeoutsRef.current.get(failed.nonce))
    timeoutsRef.current.delete(failed.nonce)
    setAttempts(current => current.map(attempt => attempt.nonce === failed.nonce && attempt.state === 'pending'
      ? { ...attempt, error: reason, state: 'failed', timedOut: reason.status === 408 }
      : attempt))
    return true
  }

  const requestConnect = (hostname: `${string}:${number}`) => {
    const attempt: PeerConnectionAttempt = { hostname, nonce: 0, startedAt: Date.now(), state: 'pending' }
    const fail = (message: string, status: number, stack = '') => failAttempt(({ nonce }) => nonce === attempt.nonce, { hostname, message, stack, status })
    try {
      const isSent = send({ connect_peer: { hostname } }, (nonce) => {
        attempt.nonce = nonce
        setAttempts(current => [attempt, ...current].slice(0, MAX_ATTEMPTS))
        timeoutsRef.current.set(nonce, setTimeout(() => {
          fail('Connection attempt timed out after 30s', 408)
          addLog('ERROR', `Connection timeout for ${hostname}`)
        }, ATTEMPT_TIMEOUT_MS))
        addLog('INFO', `Requesting connection to ${hostname}...`)
      })
      if (!isSent) error('ERROR:', NOT_CONNECTED)
    } catch (err) {
      if (err instanceof Error) fail(err.message, 500, err.stack)
      else fail('Failed to send connect request', 500)
      addLog('ERROR', `Failed to send connect request for ${hostname}`)
    }
  }

  const receiveError = (reason: PeerConnectionError, requestNonce: unknown) => {
    if (!failAttempt(({ nonce }) => nonce === Number(requestNonce), reason)) failAttempt(({ hostname }) => hostname === reason.hostname, reason)
    addLog('ERROR', `Connection error for ${reason.hostname}: ${reason.message}`, reason.stack || undefined)
  }

  return { attempts, receiveError, requestConnect }
}
