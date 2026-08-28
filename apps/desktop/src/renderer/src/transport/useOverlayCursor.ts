import { useEffect, useState, type RefObject } from 'react'

export interface CanvasPoint {
  x: number
  y: number
}

/**
 * Where the pointer is on the overlay canvas, or null when it is elsewhere.
 *
 * Two sources, by context. In the OVERLAY WINDOW, not from DOM events: the
 * window is click-through, and Windows delivers it no mouse events even with
 * Electron's `forward: true` — a full sweep of the canvas produces zero
 * `mousemove`. Main polls the cursor and pushes it over IPC instead. In a
 * PLAIN BROWSER (the OBS source, a localhost tab during mock testing) that
 * bridge does not exist — but there the page is an ordinary web page and
 * real mouse events work, so they feed the same listener set. Without the
 * fallback, no hover affordance ever fired outside the Electron window.
 *
 * ONE listener serves the whole page, however many components ask. Each
 * component registering its own overran Node's ten-listener warning threshold
 * as soon as a player owned ten unit types.
 */
let listeners = new Set<(point: CanvasPoint | null) => void>()
let detach: (() => void) | null = null

function subscribe(fn: (point: CanvasPoint | null) => void): () => void {
  listeners.add(fn)
  if (!detach) {
    const dispatch = (point: CanvasPoint | null): void => {
      for (const listener of listeners) listener(point)
    }
    const bridge = window.obelisk?.onOverlayCursor(dispatch)
    // Real mouse events feed the same dispatch IN ADDITION to the polled
    // bridge. In a plain browser they are the only source. In the overlay
    // window they only ever fire while the window is INTERACTIVE — and
    // that is exactly when they matter: the 20Hz poll can leave the window
    // holding the mouse for a tick after the pointer has moved on (felt as
    // cursor flicker over the control window when a stroke crosses overlay
    // furniture and comes back), while a real mousemove reports the exit
    // immediately. `mouseout` only counts when the pointer truly leaves
    // the window (no relatedTarget), not on every element crossing.
    const move = (e: MouseEvent): void => dispatch({ x: e.clientX, y: e.clientY })
    const leave = (e: MouseEvent): void => {
      if (!e.relatedTarget) dispatch(null)
    }
    const blur = (): void => dispatch(null)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseout', leave)
    window.addEventListener('blur', blur)
    detach = () => {
      bridge?.()
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseout', leave)
      window.removeEventListener('blur', blur)
    }
  }
  return () => {
    listeners.delete(fn)
    if (listeners.size === 0) {
      detach?.()
      detach = null
    }
  }
}

/** The caster's cursor mapped onto this client's canvas, with the size to
 *  draw it at (CSS px) — see `useRemoteCursor`. */
export interface RemoteCursor extends CanvasPoint {
  size: number
}

/** Fallback drawn size, as a fraction of canvas width, for a client whose
 *  server predates the `size` field: 32px on a 1920-wide canvas, i.e. the
 *  1080p case every caster starts from. */
const FALLBACK_CURSOR_FRACTION = 32 / 1920

let remoteListeners = new Set<(point: RemoteCursor | null) => void>()

/**
 * The CASTER's cursor, relayed over the state feed as canvas fractions and
 * mapped onto this client's viewport (see wsProtocol's `cursor` message).
 * Feeds the same listener set as the local sources, so every tooltip and
 * crosshair a caster hovers in game renders on the stream too. An OBS
 * source has no local mouse, so the two sources never actually compete.
 *
 * Remote subscribers are kept SEPARATE from that shared set rather than
 * reading a flag off the point: only the WebSocket transport ever calls
 * this, so a remote subscriber is by construction looking at the caster's
 * pointer and never at a local one. That matters for the drawn cursor —
 * opening the overlay URL in an ordinary tab to preview it would otherwise
 * paint a second arrow chasing the previewer's own mouse.
 */
export function dispatchRemoteCursor(point: { fx: number; fy: number; size?: number } | null): void {
  const mapped: CanvasPoint | null = point
    ? { x: point.fx * window.innerWidth, y: point.fy * window.innerHeight }
    : null
  for (const listener of listeners) listener(mapped)

  const remote: RemoteCursor | null =
    point && mapped
      ? { ...mapped, size: (point.size ?? FALLBACK_CURSOR_FRACTION) * window.innerWidth }
      : null
  for (const listener of remoteListeners) listener(remote)
}

/**
 * The caster's pointer on THIS canvas, delivered to a callback rather than
 * as state — the drawn pointer arrives faster than this page paints, and a
 * React render per sample would be work thrown away between frames.
 *
 * Null when the pointer is off their overlay, and never called at all on
 * the desktop overlay, which is fed over IPC and receives no mirror.
 */
export function useRemoteCursorListener(fn: (point: RemoteCursor | null) => void): void {
  useEffect(() => {
    remoteListeners.add(fn)
    return () => {
      remoteListeners.delete(fn)
    }
  }, [fn])
}

/** The raw pointer position. Prefer `useIsOver` for hover — it re-renders less. */
export function useOverlayCursor(): CanvasPoint | null {
  const [point, setPoint] = useState<CanvasPoint | null>(null)
  useEffect(() => subscribe(setPoint), [])
  return point
}

/**
 * The raw pointer feed WITHOUT a render per position: the listener fires on
 * every cursor update and the component decides for itself what (if
 * anything) becomes state. For consumers like the chart crosshair, which
 * derive a coarse value from the position, this avoids 20 re-renders a
 * second that mostly change nothing.
 */
export function useOverlayCursorListener(fn: (point: CanvasPoint | null) => void): void {
  useEffect(() => subscribe(fn), [fn])
}

/** Whether a canvas point falls inside an element's box. */
export function isOver(el: Element | null, point: CanvasPoint | null): boolean {
  if (!el || !point) return false
  const r = el.getBoundingClientRect()
  return point.x >= r.left && point.x <= r.right && point.y >= r.top && point.y <= r.bottom
}

/**
 * Whether the pointer is over `ref`'s element right now.
 *
 * Re-renders only when the answer CHANGES — the cursor arrives 20 times a
 * second and a row of unit chips would otherwise all re-render on every one of
 * them, to move a highlight on at most one.
 */
export function useIsOver(ref: RefObject<Element | null>): boolean {
  const [over, setOver] = useState(false)
  useEffect(
    () =>
      subscribe((point) => {
        const next = isOver(ref.current, point)
        setOver((prev) => (prev === next ? prev : next))
      }),
    [ref]
  )
  return over
}
