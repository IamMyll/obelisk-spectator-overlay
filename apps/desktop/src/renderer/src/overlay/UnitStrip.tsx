import React, { useCallback, useEffect, useRef, useState } from 'react'
import { prettyProtoName } from '@obelisk/shared'
import type { OverlayLayout, PlayerState, ProtoClientEntry } from '@obelisk/shared'
import { applyLayoutPatch } from '../transport/useGameState'
import { deepColor, panel } from './theme'
import { PortalTooltip } from './PortalTooltip'
import { CostLine } from './CostLine'
import { useProtoTable } from '../transport/useProtoTable'
import { usePortraitBase } from '../transport/usePortraitBase'
import { useIsOver, useOverlayCursorListener } from '../transport/useOverlayCursor'
import { useLanguage, useT } from './i18n'
import { useWindowInteractive } from '../transport/useWindowInteractive'

/** Icon edge in CSS px — under the column's 0.9 draw scale (see
 *  OverlayRoot's UNIT_COLUMN_SCALE) this lands a hair over the queue
 *  panel's 32, so the two read as one size on screen. The art ships at 64, so this
 *  stays crisp on a 2x display. */
const ICON = 38

/**
 * The column's outer width, CSS px, FIXED rather than content-driven, so
 * it does not move with the digits in it. A chip of icon, a 4 px gap and
 * a TWO-digit count in 12 px tabular figures, inside 2 px chip padding,
 * the column's 3 px padding and its border, PLUS room for the thin
 * scrollbar that appears on a long roster: it draws inside the box, and
 * at the old tight 65 it sat over the count's last digit (the fixed inner
 * width, below, is what keeps it off the count now). A
 * three-digit count (rare in a 1v1) and a rare wider fallback label (no
 * icon) are clipped rather than paid for on every row.
 */
export const UNIT_STRIP_WIDTH = 73
/** The chips' width: the column less its 3 px side padding and 1 px
 *  borders. Fixed, so the scrollbar cannot narrow it (see the column). */
const STRIP_INNER_WIDTH = UNIT_STRIP_WIDTH - 2 * 3 - 2
/** Chromium's `thin` scrollbar, CSS px — the lane the column grows by,
 *  inward, while it scrolls. */
const SCROLLBAR_WIDTH = 8

/**
 * One player's army composition, drawn under their panel: the units they own
 * right now as the game's own icons, with counts.
 *
 * Buildings and the abstract-type entries are filtered out. The registry
 * counts every proto a player owns, and tallies the same unit again under each
 * abstract list it belongs to, so an unfiltered strip double-counts and buries
 * the army in houses.
 */
export function UnitStrip(props: {
  player: PlayerState
  /** Which screen edge the column hugs — tooltips open away from it. */
  align: 'left' | 'right'
  maxHeight: number
  /** The shared layout — the column's scroll position travels in it. */
  layout: OverlayLayout
}): React.ReactElement | null {
  const table = useProtoTable()
  const base = usePortraitBase()
  const { player, align, maxHeight, layout } = props
  // One COLUMN, always: on overflow the strip scrolls vertically behind a
  // thin scrollbar instead of growing past the screen. Scrolling needs
  // real mouse events, which the click-through window only gets while
  // interactive — so an OVERFLOWING strip flips interactivity on hover,
  // the way the edge tabs and the chart panel do; a strip that fits stays
  // pure display and never steals clicks from the game.
  const stripRef = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  const stripHover = useIsOver(stripRef)
  useWindowInteractive(stripHover && overflowing)
  useEffect(() => {
    const el = stripRef.current
    if (el) {
      const next = el.scrollHeight > el.clientHeight + 1
      if (next !== overflowing) setOverflowing(next)
    }
  })

  // The scroll position is SHARED through layout state, the way the chart
  // toggle is: the surface the caster wheels over publishes its position
  // as a fraction of its range, and every surface — the OBS browser
  // source above all, which renders its own copy of the page and gets no
  // wheel events from the caster — follows. Scrolling locally and
  // publishing on `scroll` (throttled to a frame) keeps the caster's own
  // surface immediate; the `following` guard stops the echo of a followed
  // position from being re-published as a scroll of this surface's own.
  const shared = layout.unitScroll?.[align] ?? 0
  const rosterSize = Object.keys(player.live.unitCounts ?? {}).length
  const following = useRef(false)
  const publishFrame = useRef<number | null>(null)
  const latestShared = useRef(shared)
  latestShared.current = shared
  // Re-runs on roster size too, so a position that arrived before the rows
  // did (or a roster that just grew past the box) still lands.
  useEffect(() => {
    const el = stripRef.current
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
  }, [shared, overflowing, rosterSize])
  const onScroll = (): void => {
    if (following.current || publishFrame.current !== null) return
    publishFrame.current = window.requestAnimationFrame(() => {
      publishFrame.current = null
      const el = stripRef.current
      if (!el) return
      const range = el.scrollHeight - el.clientHeight
      const fraction = range > 0 ? Math.min(Math.max(el.scrollTop / range, 0), 1) : 0
      if (Math.abs(fraction - latestShared.current) < 0.002) return
      applyLayoutPatch(layout, { unitScroll: { ...layout.unitScroll, [align]: fraction } })
    })
  }
  useEffect(
    () => () => {
      if (publishFrame.current !== null) cancelAnimationFrame(publishFrame.current)
    },
    []
  )

  const units = Object.entries(player.live.unitCounts ?? {})
    .map(([id, count]) => {
      const entry = table?.units[id]
      return { id: Number(id), count, ...entry }
    })
    // Only the army the player actually steers, drawn in the game's own art:
    // uncontrollable summons (Asura fire balls, Shrine of the Hunt wolves)
    // are out, and so is anything without an icon — which also covers
    // unknown protos, whose chips used to show a raw id as a staleness
    // diagnostic and read as clutter instead (removed by preference).
    .filter((u) => !u.building && u.military !== false && !u.uncontrollable && u.icon !== undefined)
    .sort((a, b) => b.count - a.count || (a.name ?? '').localeCompare(b.name ?? ''))

  if (units.length === 0) return null

  return (
    <div
      ref={stripRef}
      onScroll={onScroll}
      style={{
        maxHeight,
        // Widens INWARD by the scrollbar's lane while the roster overflows
        // (the column is pinned to the screen edge, so extra width can only
        // grow inboard), so the bar never takes room from the chips: the
        // icon and the count's space are the same scrolling or not.
        width: UNIT_STRIP_WIDTH + (overflowing ? SCROLLBAR_WIDTH : 0),
        boxSizing: 'border-box',
        overflowY: 'auto',
        overflowX: 'hidden',
        scrollbarWidth: 'thin',
        scrollbarColor: 'rgba(255,255,255,0.25) transparent',
        // The right-hand column is the left one MIRRORED: its scrollbar
        // on its left (inboard) edge, which is where a right-to-left
        // scroll container puts it — the chips inside reset to
        // left-to-right so nothing else flips.
        direction: align === 'right' ? 'rtl' : 'ltr',
        padding: '5px 3px',
        // Flush against a screen edge but floating mid-height (below the
        // queue row), so both inner corners are free to round.
        borderRadius: align === 'left' ? '0 8px 8px 0' : '8px 0 0 8px',
        // Same slab as the bar, tied to the player by a colour band in the
        // player's DEEP colour — the same register the power bars' fills
        // paint in, so one player is one true red everywhere.
        background: panel.bg,
        border: `1px solid ${panel.border}`,
        borderTop: `2px solid ${deepColor(player.colorHex) ?? player.colorHex}`,
        boxShadow: '0 4px 24px rgba(0,0,0,0.45)',
        backdropFilter: 'blur(4px)',
        color: panel.text,
        userSelect: 'none'
      }}
    >
      {/* The chips' width is FIXED at the column's inner width whether or
          not it scrolls — the column itself grows a lane for the bar (see
          its width), so nothing inside ever narrows or shifts. */}
      <div
        style={{
          width: STRIP_INNER_WIDTH,
          flex: 'none',
          direction: 'ltr',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          // Stretch, so every chip spans the column's width and the counts
          // read as one tidy ledger.
          alignItems: 'stretch'
        }}
      >
        {units.map((u) => (
          <UnitChip
            key={u.id}
            base={base}
            id={u.id}
            count={u.count}
            name={u.name}
            label={u.label}
            icon={u.icon}
            value={u.value}
            cost={u.cost}
            pop={u.pop}
            align={align}
          />
        ))}
      </div>
    </div>
  )
}


function UnitChip(props: {
  base: string
  id: number
  count: number
  name?: string
  /** The game's localised display name, when it ships one. */
  label?: string
  icon?: string
  value?: number
  cost?: ProtoClientEntry['cost']
  pop?: number
  /** Tooltips open away from the screen edge on the right-hand panel. */
  align: 'left' | 'right'
}): React.ReactElement {
  const { base, id, count, name, icon, value, cost, pop, align } = props
  const t = useT()
  const lang = useLanguage()
  // An icon that fails to load falls back to the unit's name rather than
  // leaving a hole: a unit must never silently vanish from the composition.
  const [broken, setBroken] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  // Hover comes from the polled cursor, not from mouse events: the canvas is
  // click-through and receives none (see useOverlayCursor). TOPMOST-aware
  // rather than a bare rect test: elementFromPoint must land inside this
  // chip, so a chip covered by the open chart panel (which shares the
  // right edge and draws above the column) stays silent, and a chip
  // scrolled out of the column's clip cannot haunt the open game area —
  // clipped and occluded pixels alike are simply not hit.
  const [hover, setHover] = useState(false)
  useOverlayCursorListener(
    useCallback((point) => {
      const el = ref.current
      let next = false
      if (el && point) {
        const hit = document.elementFromPoint(point.x, point.y)
        next = hit !== null && el.contains(hit)
      }
      setHover((prev) => (prev === next ? prev : next))
    }, [])
  )
  // The game's own localised name first; the CamelCase splitter only covers
  // protos the game gives no display name. The raw id stays raw — "proto
  // 1483" is a diagnostic, not a name.
  const label = props.label ?? (name ? prettyProtoName(name) : `proto ${id}`)

  return (
    <span
      ref={ref}
      style={{
        position: 'relative',
        display: 'inline-flex',
        // Icon at the screen edge, count inboard — so the right-hand
        // column runs count-then-icon, the mirror of the left.
        flexDirection: align === 'right' ? 'row-reverse' : 'row',
        alignItems: 'center',
        // Tight beside the number: the column's width is fixed and sized
        // to exactly this (see UNIT_STRIP_WIDTH).
        gap: 4,
        padding: icon && !broken ? '1px 2px' : '2px 4px',
        borderRadius: 6,
        background: hover ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.08)',
        // A step down from the bar's 14, by preference — the count sits
        // beside a 36 px icon and read heavy at the larger size.
        fontSize: 12,
        fontWeight: 700,
        fontVariantNumeric: 'tabular-nums'
      }}
    >
      {icon && !broken ? (
        <img
          src={`${base}/unit-icons/${icon}`}
          alt=""
          onError={() => setBroken(true)}
          style={{ width: ICON, height: ICON, display: 'block', objectFit: 'contain' }}
        />
      ) : (
        <span style={{ fontSize: 11, opacity: 0.75, maxWidth: 84, overflow: 'hidden', whiteSpace: 'nowrap' }}>
          {label}
        </span>
      )}
      {/* Centred in the space beside the icon rather than hugging it, so
          one- and two-digit counts line up down the column. */}
      <span style={{ flex: 1, textAlign: 'center' }}>{count}</span>
      {/* Portaled (see PortalTooltip): the strip's backdrop-filter makes it
          a stacking context, so an in-place tooltip could never paint above
          the upgrades panel below it. */}
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align={align}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>
            {label}
            <span style={{ opacity: 0.6, fontWeight: 400 }}> {t('unit.count', { n: count })}</span>
          </div>
          <CostLine cost={cost} style={{ opacity: 0.7 }} />
          {/* The unit's own contribution to the army value beside it, so the
              pill on the bar can be read back to its parts. */}
          {value !== undefined && value > 0 && (
            <div style={{ color: panel.gold }}>
              {(value * count).toLocaleString(lang)}
              <span style={{ opacity: 0.6 }}> {t('unit.armyValue')}</span>
            </div>
          )}
          {pop !== undefined && pop > 0 && (
            <div style={{ opacity: 0.55 }}>{t('unit.pop', { n: pop * count })}</div>
          )}
        </PortalTooltip>
      )}
    </span>
  )
}
