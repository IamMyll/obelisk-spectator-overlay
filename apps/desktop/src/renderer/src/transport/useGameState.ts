import { useEffect, useRef, useState } from 'react'
import { serverHostFromUrl } from './usePortraitBase'
import { encodeWsClientMsg } from '@obelisk/shared'
import type { GameState, OverlayLayout } from '@obelisk/shared'
import { dispatchRemoteCursor } from './useOverlayCursor'

/** The open socket, module-level so `applyLayoutPatch` can reach it from
 *  any component without threading the connection through props. */
let activeSocket: WebSocket | null = null

/**
 * Change the SHARED overlay layout from either surface. Electron windows go
 * over the IPC bridge with the full layout (theirs is the canonical copy;
 * the state bus pins `scale` back to the fixed default, since an overlay
 * surface's copy has its canvas factor folded in). Browser clients (the OBS
 * source, a localhost tab) send only the PATCH over the WebSocket — their
 * local copy is folded the same way, so echoing it whole would clobber the
 * caster's settings.
 */
export function applyLayoutPatch(current: OverlayLayout, patch: Partial<OverlayLayout>): void {
  if (window.obelisk) {
    void window.obelisk.setLayout({ ...current, ...patch })
    return
  }
  if (activeSocket?.readyState === WebSocket.OPEN) {
    activeSocket.send(encodeWsClientMsg({ type: 'setLayout', patch }))
  }
}

export type TransportStatus = 'connecting' | 'connected' | 'disconnected'

export interface GameStateConnection {
  state: GameState | null
  transport: 'ipc' | 'ws'
  status: TransportStatus
}

/**
 * The one state hook every surface uses. Inside Electron windows the preload
 * bridge exists → subscribe over IPC. In plain browsers (OBS browser source)
 * → WebSocket to the local server with auto-reconnect.
 */
export function useGameState(): GameStateConnection {
  const isIpc = typeof window !== 'undefined' && Boolean(window.obelisk)
  const [state, setState] = useState<GameState | null>(null)
  const [status, setStatus] = useState<TransportStatus>('connecting')
  const wsRef = useRef<WebSocket | null>(null)

  useEffect(() => {
    if (isIpc) {
      let unsub: (() => void) | undefined
      void window.obelisk!.getState().then((s) => {
        setState(s)
        setStatus('connected')
      })
      unsub = window.obelisk!.onState((s) => {
        setState(s)
        setStatus('connected')
      })
      return () => unsub?.()
    }

    // WebSocket path (OBS browser source) with auto-reconnect.
    let closed = false
    let retryTimer: number | undefined

    const connect = (): void => {
      if (closed) return
      setStatus('connecting')
      // The page may be served from elsewhere (the Vite dev server in
      // development); `?port=` names the server that actually hosts /ws.
      const url = `ws://${serverHostFromUrl() ?? window.location.host}/ws`
      const ws = new WebSocket(url)
      wsRef.current = ws
      activeSocket = ws

      ws.onopen = () => setStatus('connected')
      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(String(evt.data)) as {
            type: string
            state?: GameState
            point?: { fx: number; fy: number; size?: number } | null
          }
          if (msg.type === 'snapshot' && msg.state) setState(msg.state)
          // The caster's overlay cursor, mirrored so the stream renders the
          // hovers (tooltips, chart crosshair) the caster is looking at.
          else if (msg.type === 'cursor') dispatchRemoteCursor(msg.point ?? null)
        } catch {
          // ignore malformed frames
        }
      }
      ws.onclose = () => {
        if (activeSocket === ws) activeSocket = null
        setStatus('disconnected')
        if (!closed) retryTimer = window.setTimeout(connect, 1500)
      }
      ws.onerror = () => ws.close()
    }

    connect()
    return () => {
      closed = true
      if (retryTimer) window.clearTimeout(retryTimer)
      wsRef.current?.close()
    }
  }, [isIpc])

  return { state, transport: isIpc ? 'ipc' : 'ws', status }
}
