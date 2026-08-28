import React from 'react'
import { createPortal } from 'react-dom'
import { panel } from './theme'

/**
 * A hover tooltip PORTALED to the document body, positioned off its anchor's
 * viewport rect.
 *
 * Portaled because in-place tooltips kept losing paint battles: the widget
 * boxes clip to rounded corners with `overflow: hidden`, and the strip and
 * upgrade slabs carry `backdrop-filter`, which makes each a stacking context
 * — so a tooltip inside one can NEVER paint above a later sibling, whatever
 * its z-index (unit-chip tooltips rendered behind the upgrades panel this
 * way). At the document root, ancestor clips, transforms and stacking
 * contexts are all irrelevant.
 *
 * Which is why it has to re-apply the scale by hand. Escaping ancestor
 * transforms means escaping the overlay's own: every widget is drawn
 * through `layout.scale` times its surface's canvas factor, so a tooltip at
 * the document root came out at raw CSS pixels — readable at a glance on a
 * 1080p desktop, and conspicuously small everywhere the overlay draws
 * larger, which includes every OBS recording of a caster running above
 * 1080p. It is measured off the ANCHOR rather than passed in: the five call
 * sites sit under three different factors (the bar, the unit columns at
 * their own step down, the upgrade slabs), and a number threaded through
 * all of them is a number that goes stale the next time one changes.
 */

/**
 * The total scale an element is drawn at, from every transform above it:
 * its on-screen width over its layout width. `offsetWidth` rounds to whole
 * pixels, so this is off by under a percent on a pill-sized anchor — far
 * below what a font size can express.
 */
function anchorScale(anchor: Element): number {
  const layoutWidth = (anchor as HTMLElement).offsetWidth
  if (!(layoutWidth > 0)) return 1
  const scale = anchor.getBoundingClientRect().width / layoutWidth
  return Number.isFinite(scale) && scale > 0 ? scale : 1
}
export function PortalTooltip(props: {
  anchor: Element
  /** Which edge hugs the anchor, so an edge tooltip never leaves the screen. */
  align: 'left' | 'right'
  children: React.ReactNode
}): React.ReactElement {
  const rect = props.anchor.getBoundingClientRect()
  const scale = anchorScale(props.anchor)
  return createPortal(
    <span
      style={{
        position: 'fixed',
        // The gap rides the scale too, so the tooltip hugs its anchor by the
        // same visual distance at every size.
        top: rect.bottom + 5 * scale,
        ...(props.align === 'right'
          ? { right: Math.max(0, window.innerWidth - rect.right) }
          : { left: rect.left }),
        // Scaling the whole box rather than the font alone keeps padding,
        // corner radius and shadow in proportion. The origin is the corner
        // pinned to the anchor, so growing the box never walks it off that
        // edge — which on the right-aligned side is the screen edge.
        transform: `scale(${scale})`,
        transformOrigin: props.align === 'right' ? 'top right' : 'top left',
        zIndex: 20,
        padding: '5px 8px',
        borderRadius: 6,
        background: 'rgba(10,12,18,0.96)',
        border: `1px solid ${panel.border}`,
        boxShadow: '0 6px 20px rgba(0,0,0,0.55)',
        whiteSpace: 'nowrap',
        fontWeight: 400,
        fontSize: 12,
        lineHeight: 1.5,
        textAlign: 'left',
        color: panel.text,
        pointerEvents: 'none'
      }}
    >
      {props.children}
    </span>,
    document.body
  )
}
