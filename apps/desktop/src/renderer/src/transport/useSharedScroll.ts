import { useEffect, useRef, type RefObject } from 'react'
import type { OverlayLayout, SharedScrollKey } from '@obelisk/shared'
import { applyLayoutPatch } from './useGameState'

/**
 * Keeps a scrolling panel's position in step across every surface.
 *
 * The position is SHARED through layout state, the way the chart toggle
 * is: the surface the caster wheels over publishes its position as a
 * fraction of its range, and every surface — the OBS browser source above
 * all, which renders its own copy of the page and gets no wheel events
 * from the caster — follows. Scrolling locally and publishing on `scroll`
 * (throttled to a frame) keeps the caster's own surface immediate; the
 * `following` guard stops the echo of a followed position from being
 * re-published as a scroll of this surface's own.
 *
 * `contentKey` is anything whose change can move the scroll range (the
 * row count, say): the follow re-runs on it, so a position that arrived
 * before the rows did — or a list that just grew past the box — still
 * lands. Returns the `onScroll` handler for the scroll container.
 */
export function useSharedScroll(
  ref: RefObject<HTMLElement | null>,
  layout: OverlayLayout,
  key: SharedScrollKey,
  contentKey: unknown
): () => void {
  const shared = layout.panelScroll?.[key] ?? 0
  const following = useRef(false)
  const publishFrame = useRef<number | null>(null)
  const latest = useRef({ shared, layout })
  latest.current = { shared, layout }

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const range = el.scrollHeight - el.clientHeight
    if (range <= 0) return
    const target = Math.round(shared * range)
    if (Math.abs(el.scrollTop - target) <= 1) return
    following.current = true
    el.scrollTop = target
    // The programmatic scroll's event lands on the next frame.
    requestAnimationFrame(() => {
      following.current = false
    })
  }, [ref, shared, contentKey])

  useEffect(
    () => () => {
      if (publishFrame.current !== null) cancelAnimationFrame(publishFrame.current)
    },
    []
  )

  return () => {
    if (following.current || publishFrame.current !== null) return
    publishFrame.current = window.requestAnimationFrame(() => {
      publishFrame.current = null
      const el = ref.current
      if (!el) return
      const range = el.scrollHeight - el.clientHeight
      const fraction = range > 0 ? Math.min(Math.max(el.scrollTop / range, 0), 1) : 0
      const { shared: current, layout: now } = latest.current
      if (Math.abs(fraction - current) < 0.002) return
      applyLayoutPatch(now, { panelScroll: { ...now.panelScroll, [key]: fraction } })
    })
  }
}
