import React from 'react'
import type { PlayerState, SeriesState } from '@obelisk/shared'
import { deepColor, scoreFont } from './theme'

/**
 * The series score, drawn onto the game's own clock strip — the black
 * gradient band in the top-right corner where the InGameTimer paints the
 * match time (the mod steps that whole stack down; see HUD_MouseResources).
 * The strip fades leftward from the clock, which leaves exactly this much
 * dead black beside the time — the score takes it, so the corner reads as
 * one broadcast line: score, then clock.
 *
 * Geometry, on the game's 1920×1080 design grid, measured off the XAML:
 * the timer stack hangs 10 design px off the right screen edge with its
 * strip top at 227 − 20 (the rectangle's negative top margin) = 207 — the
 * stack stepped down under the queue panel, see OverlayRoot — and
 * the clock text ends ~15 px from the edge. The right offset here clears
 * the widest realistic clock ("1:23:45") with a breath of black between.
 */
export const SPEC_SERIES_RIGHT = 115
export const SPEC_SERIES_TOP = 207
/** The strip's visible band height — the score centers inside it. */
const STRIP_H = 28

export function SpectatorSeriesScore(props: {
  p1: PlayerState
  p2: PlayerState
  series: SeriesState
}): React.ReactElement {
  const { p1, p2, series } = props
  const s1 = series.scores[p1.slot] ?? 0
  const s2 = series.scores[p2.slot] ?? 0
  return (
    <div
      style={{
        height: STRIP_H,
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        // The theme's scoreboard face (see scoreFont) — squared broadcast
        // digits beside the game's own serif clock, close enough in weight
        // and colour temperature to share the strip without matching it.
        fontFamily: scoreFont,
        fontSize: 21,
        fontWeight: 700,
        fontVariantNumeric: 'tabular-nums',
        lineHeight: 1,
        whiteSpace: 'nowrap',
        // The strip's left reach is a gradient — where the score sits the
        // black may already be thinning, so the digits carry their own
        // grounding the way the game's outlined HUD text does.
        textShadow: '0 1px 2px rgba(0, 0, 0, 0.9), 0 0 4px rgba(0, 0, 0, 0.6)'
      }}
    >
      {/* The series length, when the caster set one — "BO5" ahead of the
          digits, the strip's reading order running format → score → clock.
          The same plain white the game paints the clock in, so the label
          reads as part of the strip's own text. */}
      {series.bestOf !== undefined && (
        <span
          style={{
            color: '#fff',
            fontSize: 15,
            fontWeight: 600,
            marginRight: 2
          }}
        >
          {`Bo${series.bestOf}`}
        </span>
      )}
      {/* Player colours pressed to the stock bars' depth (deepColor) — the
          same paint the army value bar splits in, so the digits and the
          bar halves name each player in one colour. */}
      <span style={{ color: deepColor(p1.colorHex) ?? '#fff' }}>{s1}</span>
      <span style={{ color: 'rgba(236, 234, 226, 0.6)', fontSize: 15, fontWeight: 600 }}>–</span>
      <span style={{ color: deepColor(p2.colorHex) ?? '#fff' }}>{s2}</span>
    </div>
  )
}
