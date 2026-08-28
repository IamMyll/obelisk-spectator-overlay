import { useEffect, useState } from 'react'

/**
 * Resolve the OBS server origin once per page. Electron windows are not served
 * from it, so relative paths (`/portraits/<slot>`, `/unit-icons/<file>`) must
 * be absolutized there; browser surfaces (the OBS source) ARE served from it
 * and keep using relative paths (base '').
 *
 * The port arrives on the page URL (`?port=`), so the origin is known on the
 * FIRST render rather than an IPC round-trip later. That matters because the
 * overlay window is destroyed and recreated every time the game leaves the
 * foreground: a recreated window renders a live match immediately, and
 * anything drawn from this base in that first frame would otherwise be given
 * a relative URL that resolves against `file://` and fails. The IPC lookup
 * stays as a fallback for windows opened without the parameter.
 */
/**
 * The server's host:port when the page URL carries `?port=`, else null. Shared
 * with the state feed and the data fetches: a page served from somewhere
 * OTHER than the server — the Vite dev server in development — must still
 * open its WebSocket and fetches against the server, not against wherever
 * the page came from.
 */
export function serverHostFromUrl(): string | null {
  try {
    const port = new URLSearchParams(window.location.search).get('port')
    return port && /^\d+$/.test(port) ? `127.0.0.1:${port}` : null
  } catch {
    return null
  }
}

/** `http://host:port` for relative server paths, or '' when the page IS served by the server. */
export function serverOriginFromUrl(): string {
  const host = serverHostFromUrl()
  return host ? `http://${host}` : ''
}

function originFromUrl(): string | null {
  return serverOriginFromUrl() || null
}

let cachedBase: string | null = null

export function usePortraitBase(): string {
  const [base, setBase] = useState(cachedBase ?? originFromUrl() ?? '')
  useEffect(() => {
    if (cachedBase !== null || originFromUrl() || !window.obelisk) return
    void window.obelisk.getServerInfo().then((info) => {
      // Only remember a REAL origin. Caching the empty string would pin every
      // later lookup to "no server" because of one early miss.
      if (!info.running) return
      cachedBase = `http://127.0.0.1:${info.port}`
      setBase(cachedBase)
    })
  }, [])
  return base
}

/** Absolute-or-passthrough image src for a player's portraitUrl. */
export function portraitSrc(base: string, portraitUrl: string | undefined): string | undefined {
  if (!portraitUrl) return undefined
  return portraitUrl.startsWith('/') ? `${base}${portraitUrl}` : portraitUrl
}
