import React, { useRef, useState } from 'react'
import type { PlayerState, UpgradeClientTech, UpgradeLine } from '@obelisk/shared'
import { deepColor, panel } from './theme'
import { PortalTooltip } from './PortalTooltip'
import { useProtoTable } from '../transport/useProtoTable'
import { usePortraitBase } from '../transport/usePortraitBase'
import { useIsOver } from '../transport/useOverlayCursor'
import { useT } from './i18n'

/** Icon edge in CSS px; the art ships at 64, so this stays crisp on 2x.
 *  (The queue panel beneath draws the same slot shape a step larger.) */
export const UPGRADE_ICON = 28
const ICON = UPGRADE_ICON
/** One slot's box, CSS px. */
export const UPGRADE_SLOT_W = ICON + 8
export const UPGRADE_SLOT_H = ICON + 4
/** The gap between slots and between rows, matched by the queue panel. */
export const UPGRADE_SLOT_GAP = 3

/** The panel's 4x2 grid, row by row: the armory lines across the top,
 *  the economy lines and the fortified town center across the bottom.
 *  (Burning Pitch stays tracked in the data but has no slot here, by
 *  preference.) */
const LINE_ROWS: UpgradeLine[][] = [
  ['weapons', 'armor', 'shields', 'ballistics'],
  ['gold', 'wood', 'farm', 'towncenter']
]
/** The lines this panel shows a slot for — the queue panel leaves techs on
 *  these lines out, since the panel already shows them in flight. */
export const UPGRADE_PANEL_LINES: ReadonlySet<UpgradeLine> = new Set(LINE_ROWS.flat())
/** Slots per row, so the queue panel beneath can match the width. */
export const UPGRADE_PANEL_COLUMNS = LINE_ROWS[0]!.length

/**
 * One player's upgrades as a compact slab of icon slots in a 4x2 grid (see
 * LINE_ROWS for the row order). Each slot shows the highest upgrade
 * researched on its line exactly as the game names and draws it (an Aztec's
 * shields slot shows Sacred Shields where everyone else's shows Iron); an
 * unresearched line shows its base tech dimmed, so the panel always has one
 * slot per line and absence reads as "no upgrades yet" rather than as a
 * layout gap.
 *
 * Flanks the top bar on the player's side, top-aligned with the bar's own
 * top edge (see OverlayRoot), so the bar itself stays uncrowded.
 */
export function UpgradesPanel(props: { player: PlayerState; align: 'left' | 'right' }): React.ReactElement | null {
  const table = useProtoTable()
  // Absent upgrade data renders the same as "nothing researched": all slots
  // dim. The panel is a fixture the caster toggles, not a data indicator —
  // hiding it whenever a provider cannot supply tech state (none can, until
  // tech detection lands) just made the toggle look broken.
  const upgrades = props.player.live.upgrades ?? {}
  const researching = props.player.live.researching ?? {}
  // Optional-chained: a client holding a cached /protos payload from before
  // the upgrades existed must not crash the overlay on `.length`.
  if (!table?.upgrades?.length) return null

  const slot = (line: UpgradeLine): React.ReactNode => (
    <UpgradeSlot
      key={line}
      line={line}
      techs={table.upgrades.filter((t) => t.line === line)}
      current={upgrades[line]}
      researching={researching[line]}
      majorGod={props.player.majorGod}
      align={props.align}
    />
  )

  // Rows hug the bar edge the panel sits against: the left panel's rows
  // align right (toward the bar), the right panel's align left, so the
  // shorter economy row mirrors cleanly on both sides.
  const row: React.CSSProperties = {
    display: 'flex',
    gap: 3,
    justifyContent: props.align === 'left' ? 'flex-end' : 'flex-start'
  }

  return (
    <div
      style={{
        display: 'inline-flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: 3,
        padding: '4px 6px',
        // Square on the column-facing side: the panel sits flush against
        // its unit column and fuses with it rather than floating beside it.
        borderRadius: props.align === 'left' ? '0 8px 8px 0' : '8px 0 0 8px',
        background: panel.bg,
        border: `1px solid ${panel.border}`,
        // The player's DEEP colour — the register the power bars' fills
        // paint in, so one player is one true red everywhere.
        borderTop: `2px solid ${deepColor(props.player.colorHex) ?? props.player.colorHex}`,
        boxShadow: '0 4px 24px rgba(0,0,0,0.45)',
        backdropFilter: 'blur(4px)',
        userSelect: 'none'
      }}
    >
      {LINE_ROWS.map((lines, i) => (
        <div key={i} style={row}>
          {lines.map(slot)}
        </div>
      ))}
    </div>
  )
}

/** Case- and diacritic-insensitive god comparison: the tech tree spells
 *  "Nuwa" where the overlay's god map says "Nüwa". */
function sameGod(a: string, b: string): boolean {
  const norm = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  return norm(a) === norm(b)
}

function UpgradeSlot(props: {
  line: UpgradeLine
  /** Every tech of this line — the shared set and any civ variant set. */
  techs: UpgradeClientTech[]
  /** Tech name of the highest researched tier; undefined = none yet. */
  current?: string
  /** The tech being researched right now, with its percent complete. */
  researching?: { name: string; pct: number }
  /** The player's major god, for god-locked tiers (Thor's fourth). */
  majorGod?: string
  align: 'left' | 'right'
}): React.ReactElement | null {
  const base = usePortraitBase()
  const ref = useRef<HTMLSpanElement>(null)
  // Hover comes from the polled cursor in the overlay window and real mouse
  // events elsewhere (see useOverlayCursor) — never from `title`, which the
  // click-through window would swallow.
  const hover = useIsOver(ref)
  const [broken, setBroken] = useState(false)
  const t = useT()

  const researched = props.current ? props.techs.find((t) => t.name === props.current) : undefined
  // Mid-research: the slot shows the tech in flight with a radial wipe over
  // it — the game's own research-progress presentation — and falls back to
  // the researched tier the moment it completes.
  const inFlight = props.researching ? props.techs.find((t) => t.name === props.researching!.name) : undefined
  // Unresearched: the line's base tech, dimmed. The shared set's tech is
  // listed first per tier by the extractor, so this shows Copper rather
  // than the Aztec variant — a neutral "empty slot" face for every civ.
  const shown = inFlight ?? researched ?? props.techs.find((t) => t.tier === 1)
  if (!shown) return null

  // The denominator is CIV-AWARE: god-locked tiers (Thor's fourth) count
  // only for that god, so everyone else's Iron reads 3/3 rather than 3/4.
  // The researched tier is still floored in — a mock or a mis-read that
  // hands the wrong god a locked tech must not show "4/3".
  const available = props.techs.filter((t) => !t.god || (props.majorGod && sameGod(t.god, props.majorGod)))
  const maxTier = Math.max(
    available.reduce((m, t) => Math.max(m, t.tier), 0),
    researched?.tier ?? 0
  )
  const line = t(`line.`)
  const title = inFlight
    ? t('upgrades.researching', { name: inFlight.label ?? inFlight.name, pct: Math.round(props.researching!.pct) })
    : researched
      ? maxTier > 1
        ? t('upgrades.tier', { name: researched.label ?? researched.name, line, tier: researched.tier, max: maxTier })
        : (researched.label ?? researched.name)
      : props.line === 'towncenter'
        ? // The line has exactly one tech, so name it rather than the line.
          t('upgrades.noneTownCenter')
        : t('upgrades.none', { line })

  return (
    <span
      ref={ref}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: ICON + 8,
        height: ICON + 4,
        borderRadius: 6,
        background: hover ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.08)'
      }}
    >
      {shown.icon && !broken ? (
        <img
          src={`${base}/unit-icons/${shown.icon}`}
          alt=""
          onError={() => setBroken(true)}
          style={{
            width: ICON,
            height: ICON,
            display: 'block',
            objectFit: 'contain',
            // The dim state IS the information: a full-strength icon would
            // read as a researched upgrade. Mid-research shows full color —
            // the radial wipe over it already says "not yet".
            opacity: researched || inFlight ? 1 : 0.3,
            filter: researched || inFlight ? undefined : 'grayscale(1)'
          }}
        />
      ) : (
        <span style={{ fontSize: 9, opacity: researched || inFlight ? 0.9 : 0.4 }}>
          {props.line[0]!.toUpperCase()}
        </span>
      )}
      {/* Research progress as a radial wipe, the way the game itself draws
          it: the done fraction is clear, the remainder shaded, sweeping
          clockwise from 12 o'clock as the tech completes. */}
      {inFlight && (
        <span
          style={{
            position: 'absolute',
            left: 4,
            top: 2,
            width: ICON,
            height: ICON,
            borderRadius: 4,
            pointerEvents: 'none',
            background: `conic-gradient(transparent 0% ${props.researching!.pct}%, rgba(0,0,0,0.62) ${props.researching!.pct}% 100%)`
          }}
        />
      )}
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align={props.align}>
          {title}
          {/* What the tech does, from the game's own rollover text — the
              one in flight, else the researched tier; an empty slot's
              dimmed base tech gets none, since nothing is in effect. */}
          {(inFlight ?? researched)?.description && (
            <div style={{ whiteSpace: 'normal', maxWidth: 260, marginTop: 4, opacity: 0.85 }}>
              {(inFlight ?? researched)!.description}
            </div>
          )}
        </PortalTooltip>
      )}
    </span>
  )
}
