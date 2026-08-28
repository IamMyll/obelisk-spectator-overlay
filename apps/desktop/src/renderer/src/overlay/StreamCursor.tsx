import React, { useCallback, useEffect, useRef } from 'react'
import cursorPng from './assets/cur_standard.png'
import { useRemoteCursorListener, type RemoteCursor } from '../transport/useOverlayCursor'

/**
 * The caster's mouse pointer, drawn INTO the overlay.
 *
 * In an OBS scene the real pointer belongs to the game capture source, and
 * OBS composites it there — underneath the overlay stacked above it. So in
 * a recording the pointer slides behind the bar, the unit columns and the
 * chart panel the moment it touches them, and no scene ordering fixes that:
 * a capture's cursor cannot be lifted above a separate source. Drawing it
 * here puts it in the overlay's own layer, above everything.
 *
 * Only browser clients ever see this. The desktop overlay window takes its
 * state over IPC and never receives the cursor mirror, so the listener
 * never fires there — which is what we want, since that window sits under a
 * real pointer already and a drawn one would double it.
 *
 * **Turn OFF "Capture Cursor" on the game capture source** once this is
 * running, or the recording carries both: OBS's underneath the overlay and
 * this one on top.
 *
 * The art is the game's own `cur_standard`, converted from the very .cur
 * the CSS cursor uses (`tools/bar/cur2png.cjs`) so the drawn pointer and
 * the one the caster sees in game cannot drift apart. Its hotspot is 0,0,
 * so the sprite's top-left corner goes exactly on the reported point — no
 * offset to get wrong.
 *
 * ## Why this paints itself instead of rendering
 *
 * Smoothness here is a frame-rate problem, not a React problem. The
 * recording composites this source every frame, so the sprite has to hold a
 * fresh position in every one of them or the motion reads as stepping. Two
 * things make that happen: main samples the cursor at ~125Hz (see
 * pollCursor), and this component writes the position straight to the DOM
 * node inside a requestAnimationFrame loop — exactly one write per painted
 * frame, whatever rate the samples arrive at. Routing them through React
 * state instead would re-render the whole subtree several times per frame
 * and paint the same pixel anyway.
 *
 * Deliberately NOT interpolated between samples: interpolation smooths by
 * rendering a position the pointer has already left, and a cursor that lags
 * the action it is pointing at is worse than one that is a frame stale.
 */
export function StreamCursor(props: { scale?: number }): React.ReactElement {
  const ref = useRef<HTMLImageElement>(null)
  // The caster's size preference, read by the frame loop through a ref so a
  // change repaints on the next frame without restarting the loop.
  const scaleRef = useRef(props.scale ?? 1)
  scaleRef.current = props.scale ?? 1
  // The latest sample, and whether it has been painted yet. Both refs: they
  // are read by the frame loop, never by a render.
  const latest = useRef<RemoteCursor | null>(null)
  const painted = useRef<RemoteCursor | null>(null)

  useRemoteCursorListener(
    useCallback((point: RemoteCursor | null) => {
      latest.current = point
    }, [])
  )

  useEffect(() => {
    let frame = 0
    const paint = (): void => {
      frame = requestAnimationFrame(paint)
      const el = ref.current
      const sample = latest.current
      const next = sample ? { ...sample, size: sample.size * scaleRef.current } : null
      const prev = painted.current
      if (!el) return
      if (next === prev) return
      if (next && prev && next.x === prev.x && next.y === prev.y && next.size === prev.size) return
      painted.current = next
      if (!next || !(next.size > 0)) {
        el.style.display = 'none'
        return
      }
      el.style.display = 'block'
      el.style.width = `${next.size}px`
      el.style.height = `${next.size}px`
      // translate3d rather than left/top: a transform is a compositor
      // change, so the sprite moves without relaying out the overlay
      // underneath it every frame.
      el.style.transform = `translate3d(${next.x}px, ${next.y}px, 0)`
    }
    frame = requestAnimationFrame(paint)
    return () => cancelAnimationFrame(frame)
  }, [])

  return (
    <img
      ref={ref}
      src={cursorPng}
      alt=""
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        // Hidden until the first sample places it — otherwise the sprite
        // would sit in the canvas corner for the first frames on any page
        // that loads while the caster's pointer is elsewhere.
        display: 'none',
        // Above every widget, backdrop and panel: a pointer that any of
        // them can cover is the bug this component exists to fix.
        zIndex: 2147483647,
        pointerEvents: 'none',
        userSelect: 'none'
      }}
    />
  )
}
