import { type RefObject, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'

import type { WsState } from '../../types/hydrabase'

export type AddLog = (lv: string, m: string, stack?: string) => void
/** Sends `payload` with the next nonce, which `beforeSend` gets first. Returns false, using no nonce, unless the socket is open. */
export type Send = (payload: Record<string, unknown>, beforeSend?: (nonce: number) => void) => boolean

interface ConnectionOptions {
  addLog: AddLog
  apiKey: string
  onMessage: (raw: string) => void
  onOpen: () => void
  socket: string
  wsRef: RefObject<undefined | WebSocket>
}

export const NOT_CONNECTED = 'WebSocket not connected'
const RECONNECT_DELAY_MS = 5000
const FIRST_NONCE = Math.floor(Math.random() * 90_000) + 10_000

export const useSend = () => {
  const wsRef = useRef<undefined | WebSocket>(undefined)
  const nonceRef = useRef(FIRST_NONCE)
  const send = useCallback<Send>((payload, beforeSend) => {
    const ws = wsRef.current
    if (ws?.readyState !== WebSocket.OPEN) return false
    const nonce = nonceRef.current++
    beforeSend?.(nonce)
    ws.send(JSON.stringify({ nonce, ...payload }))
    return true
  }, [])
  return { send, wsRef }
}

/** Keeps a socket to the node open. Only a new `apiKey` or `socket` replaces it; the callbacks may change freely. */
export const useNodeConnection = ({ addLog, apiKey, onMessage, onOpen, socket, wsRef }: ConnectionOptions): WsState => {
  const [wsState, setWsState] = useState<WsState>('connecting')
  const log = useEffectEvent(addLog)
  const handleMessage = useEffectEvent(onMessage)
  const handleOpen = useEffectEvent(onOpen)

  useEffect(() => {
    let destroyed = false
    const connect = () => {
      if (destroyed) return
      log('INFO', `Connecting to ${socket}…`)
      setWsState('connecting')
      const ws = new WebSocket(socket, [`x-api-key-${apiKey}`])
      wsRef.current = ws
      ws.onopen = () => {
        if (destroyed) { ws.close(); return }
        setWsState('open')
        log('INFO', 'WebSocket connected')
        handleOpen()
      }
      ws.onmessage = ({ data }: MessageEvent<string>) => { if (!destroyed) handleMessage(data) }
      ws.onerror = () => { if (!destroyed) { setWsState('error'); log('ERROR', 'WebSocket error') } }
      ws.onclose = ({ code }) => {
        if (destroyed) return
        setWsState('closed')
        log('WARN', `WebSocket closed (${code}). Reconnecting in 5s…`)
        setTimeout(connect, RECONNECT_DELAY_MS)
      }
    }
    connect()
    return () => { destroyed = true; wsRef.current?.close() }
  }, [apiKey, socket, wsRef])

  return wsState
}

/** Restarts the node. It counts as restarting until the socket has dropped and opened again. */
export const useRestart = (send: Send, wsState: WsState) => {
  const [isRestarting, setIsRestarting] = useState(false)
  const sawDisconnectRef = useRef(false)

  useEffect(() => {
    if (!isRestarting) return
    if (wsState !== 'open') sawDisconnectRef.current = true
    else if (sawDisconnectRef.current) {
      setTimeout(() => setIsRestarting(false), 0)
      sawDisconnectRef.current = false
    }
  }, [isRestarting, wsState])

  const restart = () => {
    send({ restart: true }, () => {
      sawDisconnectRef.current = false
      setIsRestarting(true)
    })
  }
  return { isRestarting, restart }
}
