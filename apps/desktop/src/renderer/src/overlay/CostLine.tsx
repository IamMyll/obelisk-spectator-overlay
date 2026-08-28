import React from 'react'
import type { ProtoClientTable } from '@obelisk/shared'
import { RESOURCE_META, iconSrcSet } from './theme'

/** Icon edge in CSS px — sized to the tooltip's text line. */
const ICON = 13

/**
 * A unit's or tech's cost as one tooltip line: each amount beside the
 * game's own HUD icon for its resource — the icon alone names the
 * resource, as on the spectator panel — in the panel's food, wood, gold,
 * favor order. Resources the thing does not cost are left out; nothing at
 * all renders when it costs nothing the table knows.
 */
export function CostLine(props: {
  cost: ProtoClientTable['units'][string]['cost'] | undefined
  style?: React.CSSProperties
}): React.ReactElement | null {
  const { cost } = props
  if (!cost) return null
  const parts = RESOURCE_META.filter((r) => cost[r.key])
  if (parts.length === 0) return null
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        fontVariantNumeric: 'tabular-nums',
        ...props.style
      }}
    >
      {parts.map((r) => (
        <span key={r.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
          <img
            src={r.icon.src}
            srcSet={iconSrcSet(r.icon)}
            alt={r.key}
            style={{ width: ICON, height: ICON, display: 'block', objectFit: 'contain' }}
          />
          {cost[r.key]}
        </span>
      ))}
    </div>
  )
}
