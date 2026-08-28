import React from 'react'
import { panel } from './theme'

/**
 * Hand-drawn SVG glyphs for the two readouts the game ships no fitting art
 * for (its only map glyph is a scroll, its only stats glyph a set of
 * banners). Drawn in the HUD's gold with a dark outline, so they sit beside
 * the extracted resource icons as members of the same set. Sized by the
 * caller through `size`; the paths live on a 24-unit grid.
 */

const GOLD = panel.gold
const GOLD_LIGHT = '#f1cf6f'
const OUTLINE = 'rgba(0,0,0,0.85)'

/** A map sheet with a claimed patch and a marker: the map-control cell. */
export function MapControlIcon(props: { size: number }): React.ReactElement {
  const { size } = props
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      {/* Folded map: three panels, the middle one dipped. */}
      <path
        d="M2.5 5.5 8 3.5l8 2 5.5-2v15L16 20.5l-8-2-5.5 2z"
        fill={GOLD}
        stroke={OUTLINE}
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path d="M8 3.5v15M16 5.5v15" stroke={OUTLINE} strokeWidth="1.1" opacity="0.7" />
      {/* Claimed region, lighter, with a pin planted in it. */}
      <path d="M8.9 9.2c1.6-1 3.6-1.2 5.7-.3.9.4 1 1.4.4 2.2-1 1.2-2.8 1.6-4.7 1.2-1.6-.3-2.6-2.1-1.4-3.1z" fill={GOLD_LIGHT} opacity="0.95" />
      <path
        d="M12 7.2c-1.5 0-2.6 1.1-2.6 2.5 0 1.9 2.6 4.6 2.6 4.6s2.6-2.7 2.6-4.6c0-1.4-1.1-2.5-2.6-2.5z"
        fill={GOLD_LIGHT}
        stroke={OUTLINE}
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="9.7" r="1" fill={OUTLINE} />
    </svg>
  )
}

/** A rising line chart over an axis: the charts toggle's face. Gold while
 *  the charts are shown, grey while hidden — the same on/off the game's
 *  minimap statistics button speaks. */
export function ChartsIcon(props: { size: number; on: boolean }): React.ReactElement {
  const { size, on } = props
  const ink = on ? GOLD : '#9a9a9a'
  const inkLight = on ? GOLD_LIGHT : '#c4c4c4'
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      {/* Axes */}
      <path
        d="M4 3.5v16.5h16.5"
        fill="none"
        stroke={OUTLINE}
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M4 3.5v16.5h16.5" fill="none" stroke={ink} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      {/* Two series, the lighter one leading. */}
      <path
        d="M6.5 16.5l3.5-4 3 2.5 3-5 3.5-2.5"
        fill="none"
        stroke={OUTLINE}
        strokeWidth="3.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M6.5 16.5l3.5-4 3 2.5 3-5 3.5-2.5" fill="none" stroke={inkLight} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path
        d="M6.5 13l3.5-1.5 3-3.5 3 1 3.5-4"
        fill="none"
        stroke={OUTLINE}
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity="0.9"
      />
      <path d="M6.5 13l3.5-1.5 3-3.5 3 1 3.5-4" fill="none" stroke={ink} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" opacity="0.85" />
    </svg>
  )
}
