import React, { useRef } from 'react'
import type { OverlayLayout, PlayerState } from '@obelisk/shared'
import { RESOURCE_META } from './theme'
import { ResourceStat } from './ResourceStat'
import { useTips } from './tooltips'

/** Trailing game-time window the favor rate averages over — the income
 *  chart's own constant, for the same reason. */
const RATE_WINDOW_SEC = 60

/**
 * A cumulative counter's per-minute rate over a trailing game-time window,
 * sampled as renders arrive. Needs 10 game-seconds of window before it
 * says anything — a two-sample slope is noise. Game time is monotonic
 * (replays cannot seek), so samples only ever append; a match RESTART
 * (time jumping backward) clears the buffer instead of dividing across
 * two matches.
 */
function useTrailingRate(value: number | undefined, timeSec: number | undefined): number | null {
  const samples = useRef<Array<{ t: number; v: number }>>([])
  if (value === undefined || timeSec === undefined) return null
  const buf = samples.current
  const last = buf[buf.length - 1]
  if (last && timeSec < last.t) buf.length = 0
  if (!last || timeSec > last.t) buf.push({ t: timeSec, v: value })
  while (buf.length > 1 && buf[0]!.t < timeSec - RATE_WINDOW_SEC - 15) buf.shift()
  const oldest = buf[0]
  if (!oldest) return null
  const dt = timeSec - oldest.t
  if (dt < 10) return null
  return ((value - oldest.v) / dt) * 60
}

/**
 * One player's four resource readouts, drawn over the game's own spectator
 * panel artwork. The clean-spectator mod hides the panel's stock rows but
 * keeps the background art and watermarks; this block takes the vacated
 * spot, so the panel reads the way the stock HUD read — with Obelisk's
 * numbers in the game's own dress (see ResourceStat).
 *
 * Geometry, on the game's 1920×1080 design grid: the stock rows live in a
 * 530-wide grid centred on the screen seam — each player's two resource
 * columns span 245 of it, so the BLOCK centres sit ±142.5 from the screen
 * centre, INWARD of the 405-wide panels' own centres (the outer reach of
 * each panel belongs to the god watermark). The rows occupy the panel's
 * top ~80px. OverlayRoot owns the mapping to canvas px — one uniform
 * fit-to-screen factor (min of the width and height ratios, the game's own
 * rule) with the header centred, so the x offsets scale by the same factor
 * as y and the block cannot slide off the art on any aspect ratio.
 */
export const SPEC_PANEL_CENTER_OFFSET = 142.5
/** Design px from the screen top to the block's top edge. */
export const SPEC_RES_TOP = 10
/** Extra scale on the block over the canvas's design factor: at 1.2 the
 *  block's natural 204px spans the stock rows' 245 design px exactly, so
 *  the cells sit where the game's own rows sat. */
export const SPEC_RES_SCALE = 1.2

export function SpectatorResources(props: {
  player: PlayerState
  /** Which screen half the player's panel sits on — tooltips open away
   *  from the centre seam, over that half's own panel. */
  align: 'left' | 'right'
  layout: OverlayLayout
  /** Game time, for the favor rate's trailing window. */
  matchTimeSec?: number
}): React.ReactElement | null {
  const { player, align, layout } = props
  const live = player.live
  const tips = useTips()
  // The favor trickle as a rate, for the favor cell's tooltip — favor has
  // no gatherer count worth reading (it is generated, not gathered), so
  // the rate is the number a caster actually wants from that cell. Hook
  // order: before the early return below.
  const favorRate = useTrailingRate(live.resourcesGathered?.favor, props.matchTimeSec)
  if (layout.showResources === false) return null

  // Current stockpiles or match totals, per the caster's toggle — the same
  // contract the readouts had on the bar. Totals fall back to current
  // amounts while the stats tracker hasn't resolved, rather than blanking.
  const showGathered = layout.resourceView === 'gathered' && live.resourcesGathered !== undefined
  // Clicking any cell flips current ↔ totals. Desktop-only: the OBS client
  // renders the cells as pure display and follows the caster's choice
  // through shared layout state. The gate is on the CLICK only — the
  // tooltip speaks its click hint on every surface (see tips.resource),
  // because the stream must show what the caster sees.
  const toggleResourceView = window.obelisk
    ? (): void => {
        void window.obelisk!.setLayout({
          ...layout,
          resourceView: layout.resourceView === 'gathered' ? 'current' : 'gathered'
        })
      }
    : undefined
  const cell = (r: (typeof RESOURCE_META)[number]): React.ReactElement => (
    <ResourceStat
      key={r.key}
      icon={r.icon}
      value={showGathered ? live.resourcesGathered?.[r.key] : live.resources?.[r.key]}
      // Zero included: a gatherer box that appears only once the reader
      // resolves the count would pop in and shove the amount sideways —
      // the boxes are permanent fixtures, unresolved counts read 0.
      gatherers={live.gatherers?.[r.key] ?? 0}
      title={showGathered ? tips.resourceGathered(r.key) : tips.resourceName(r.key)}
      align={align}
      onToggle={toggleResourceView}
      showingTotals={showGathered}
      width={r.width}
      format={r.format}
      // Spoken even before the trailing window can say anything (rate
      // null) — a favor tooltip with the line sometimes missing reads as
      // broken, so the young-match state shows as "0.0 favor/min".
      extraTip={r.key === 'favor' ? tips.favorRate(favorRate ?? 0) : undefined}
    />
  )
  // The stock pairing, kept from the bar: food over wood, gold over favor —
  // the two bulk resources in the first column, the two that buy things in
  // the second. The cells are fixed-width, so the columns stand without a
  // grid. Both panels read food→gold left to right; the game's own panel
  // never mirrors its rows either.
  const rowOf = (keys: Array<(typeof RESOURCE_META)[number]['key']>): React.ReactElement[] =>
    RESOURCE_META.filter((r) => keys.includes(r.key)).map(cell)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
      <div style={{ display: 'flex', gap: 14 }}>{rowOf(['food', 'gold'])}</div>
      <div style={{ display: 'flex', gap: 14 }}>{rowOf(['wood', 'favor'])}</div>
    </div>
  )
}
