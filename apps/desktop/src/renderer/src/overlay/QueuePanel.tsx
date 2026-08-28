import React, { useEffect, useRef, useState } from 'react'
import type { OverlayLayout, PlayerState, ProtoClientTable } from '@obelisk/shared'
import { prettyProtoName } from '@obelisk/shared'
import { deepColor, panel } from './theme'
import { PortalTooltip } from './PortalTooltip'
import { CostLine } from './CostLine'
import { UPGRADE_PANEL_COLUMNS, UPGRADE_PANEL_LINES, UPGRADE_SLOT_GAP } from './UpgradesPanel'
import { useProtoTable } from '../transport/useProtoTable'
import { usePortraitBase } from '../transport/usePortraitBase'
import { useIsOver } from '../transport/useOverlayCursor'
import { useT } from './i18n'
import { useWindowInteractive } from '../transport/useWindowInteractive'
import { useSharedScroll } from '../transport/useSharedScroll'

/** The queue's slot: the upgrades panel's slot shape (a square-ish box
 *  around the icon, the same gap) a step larger — a 32 px icon to its 28,
 *  by preference — so the queue reads bigger than the panel above it
 *  while the two still share a grammar. The art ships at 64, crisp on 2x. */
const ICON = 32
const SLOT_W = ICON + 8
const SLOT_H = ICON + 4

/** The slab's inner width: the upgrades panel's four columns of the
 *  queue's own slot, so the rows line up with the panel above even
 *  though the slab runs a little wider. */
const ROW_WIDTH = UPGRADE_PANEL_COLUMNS * SLOT_W + (UPGRADE_PANEL_COLUMNS - 1) * UPGRADE_SLOT_GAP

/** The slab's outer width, CSS px: the rows plus 6 px side padding and
 *  1 px borders. Explicit, so it can grow a scrollbar lane (below). */
const QUEUE_PANEL_WIDTH = ROW_WIDTH + 2 * 6 + 2
/** Chromium's `thin` scrollbar, CSS px — the lane the slab grows by,
 *  inward, while it scrolls. */
const SCROLLBAR_WIDTH = 8

/** The slab shows exactly this many rows — the upgrades panel's two. */
const QUEUE_ROWS = 2
/** The slab's outer height, CSS px at the panel scale: the rows and the
 *  gaps between them, 4 px padding top and bottom, a 2 px band and a 1 px
 *  border. Exported so OverlayRoot can place the unit columns beneath. */
export const QUEUE_PANEL_HEIGHT = QUEUE_ROWS * SLOT_H + (QUEUE_ROWS - 1) * UPGRADE_SLOT_GAP + 8 + 3

/**
 * Obelisk's own build/research queue for one player: what they are
 * training and researching RIGHT NOW, as the game's own icons with the
 * game's own progress, drawn the way the spectator UI's global queue draws
 * them — a radial wipe over the icon — but ordered and labelled for a
 * broadcast rather than for the player at the keyboard.
 *
 * It sits directly UNDER the upgrades panel as a second slab, its slots
 * the upgrade panel's own slot shape a step larger (see ICON), rows of
 * four wrapping downward when the queue is long. Techs in flight
 * first, always, then units in training (with the number queued for that
 * proto across the player's buildings as a corner badge), each half
 * furthest-along first so an entry only ever climbs. Techs on the lines
 * the upgrades panel has a slot for (armory, economy, the fortified town
 * center) are LEFT OUT — that panel already shows them in flight, with
 * the same wipe. Both halves are live: research from the tech tree,
 * training from each building's own train action — see
 * PlayerLiveState.trainQueue.
 *
 * Absent data collapses to nothing: a player with an empty queue shows an
 * empty slab (a real "idle" reading, worth seeing on a broadcast); a
 * provider that could not read either half shows no slab at all.
 */
export function QueuePanel(props: {
  player: PlayerState
  /** Which screen edge the slab hugs — tooltips open away from it. */
  align: 'left' | 'right'
  /** The shared layout — the slab's scroll position travels in it. */
  layout: OverlayLayout
}): React.ReactElement | null {
  const table = useProtoTable()
  const base = usePortraitBase()
  const { player, align, layout } = props
  // Past the height budget the rows scroll behind a thin scrollbar, and —
  // exactly like the unit column — flip the click-through window
  // interactive while hovered so the wheel reaches it; a slab that fits
  // stays pure display and never steals a click from the game.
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

  const training = player.live.trainQueue
  const research = player.live.researchQueue
  // The scroll position is shared with every other surface (OBS above
  // all) through layout state — see useSharedScroll.
  const onScroll = useSharedScroll(
    stripRef,
    layout,
    `queue.${align}`,
    (training?.length ?? 0) + (research?.length ?? 0)
  )
  if (!training && !research) return null

  // Techs the upgrades panel shows in its own slots.
  const panelTechs = new Set(
    (table?.upgrades ?? []).filter((t) => UPGRADE_PANEL_LINES.has(t.line)).map((t) => t.name)
  )

  const trainRows = [...(training ?? [])]
    .sort((a, b) => b.pct - a.pct || a.proto - b.proto)
    .map((q) => {
      const entry = table?.units[String(q.proto)]
      return {
        key: `u${q.proto}`,
        kind: 'train' as const,
        label: entry?.label ?? (entry?.name ? prettyProtoName(entry.name) : `proto ${q.proto}`),
        icon: entry?.icon,
        pct: q.pct,
        count: q.count,
        cost: entry?.cost,
        time: undefined as number | undefined,
        description: undefined as string | undefined
      }
    })
  const researchRows = [...(research ?? [])]
    .filter((q) => !panelTechs.has(q.name))
    .sort((a, b) => b.pct - a.pct || a.name.localeCompare(b.name))
    .map((q) => {
      const entry = table?.researches?.[q.name]
      return {
        key: `t${q.name}`,
        kind: 'research' as const,
        label: entry?.label ?? prettyProtoName(q.name),
        icon: entry?.icon,
        pct: q.pct,
        count: 1,
        cost: entry?.cost,
        time: entry?.time,
        description: entry?.description
      }
    })
  const rows = [...researchRows, ...trainRows]

  return (
    <div
      ref={stripRef}
      onScroll={onScroll}
      style={{
        // A FIXED two rows, like the upgrades panel's 4x2 — the slab's
        // bottom edge is what the game's clock and score stack and the
        // unit columns are placed under (see OverlayRoot and the mod's
        // HUD_MouseResources), so it must not grow; a longer queue
        // scrolls inside it.
        height: QUEUE_PANEL_HEIGHT,
        // Widens INWARD by the scrollbar's lane while the queue overflows —
        // the slab is pinned to the screen edge, so extra width can only
        // grow inboard — so the bar never takes room from the slots: the
        // rows are the same scrolling or not (the unit column does the
        // same).
        width: QUEUE_PANEL_WIDTH + (overflowing ? SCROLLBAR_WIDTH : 0),
        boxSizing: 'border-box',
        overflowY: 'auto',
        overflowX: 'hidden',
        scrollbarWidth: 'thin',
        scrollbarColor: 'rgba(255,255,255,0.25) transparent',
        // The bar on the INBOARD edge on both sides: a right-to-left
        // scroll container puts it on the left, for the right-hand slab;
        // the rows inside reset to left-to-right so nothing else flips.
        direction: align === 'right' ? 'rtl' : 'ltr',
        // The upgrades panel's own slab: padding, radius, band and all, so
        // the two read as one column of panels down the screen edge.
        padding: '4px 6px',
        borderRadius: align === 'left' ? '0 8px 8px 0' : '8px 0 0 8px',
        background: panel.bg,
        border: `1px solid ${panel.border}`,
        borderTop: `2px solid ${deepColor(player.colorHex) ?? player.colorHex}`,
        boxShadow: '0 4px 24px rgba(0,0,0,0.45)',
        backdropFilter: 'blur(4px)',
        color: panel.text,
        userSelect: 'none'
      }}
    >
      {/* Rows fill left to right on BOTH sides — the right-hand queue does
          not mirror the left, by preference: reading order stays the same
          wherever the panel sits. */}
      <div
        style={{
          width: ROW_WIDTH,
          flex: 'none',
          direction: 'ltr',
          display: 'flex',
          flexDirection: 'row',
          flexWrap: 'wrap',
          gap: UPGRADE_SLOT_GAP,
          alignContent: 'flex-start'
        }}
      >
        {rows.map(({ key, ...r }) => (
          <QueueSlot key={key} base={base} align={align} {...r} />
        ))}
      </div>
    </div>
  )
}

function QueueSlot(props: {
  base: string
  align: 'left' | 'right'
  kind: 'train' | 'research'
  label: string
  icon?: string
  pct: number
  /** Units queued for this proto; 1 for a tech. */
  count: number
  cost?: ProtoClientTable['units'][string]['cost']
  /** Base research time, seconds, when the table knows it. */
  time?: number
  /** What a tech does, in the game's own rollover words. */
  description?: string
}): React.ReactElement {
  const { base, align, kind, label, icon, pct, count, cost, time, description } = props
  const [broken, setBroken] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  // Hover comes from the polled cursor in the overlay window and real mouse
  // events elsewhere (see useOverlayCursor) — never from `title`, which the
  // click-through window would swallow.
  const hover = useIsOver(ref)
  const t = useT()
  const done = Math.max(0, Math.min(100, pct))

  // Seconds left at base speed — a floor, since the game's own research
  // speed modifiers are not in the table; said as "about".
  const remaining = time !== undefined ? Math.max(0, Math.round((time * (100 - done)) / 100)) : undefined

  return (
    <span
      ref={ref}
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        width: SLOT_W,
        height: SLOT_H,
        borderRadius: 6,
        background: hover ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.08)'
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
        <span style={{ fontSize: 9, opacity: 0.9 }}>{label[0]?.toUpperCase()}</span>
      )}
      {/* Progress as a radial wipe over the icon, the way the game itself
          draws it: the done fraction clear, the remainder shaded, sweeping
          clockwise from 12 o'clock as the item completes. */}
      <span
        style={{
          position: 'absolute',
          left: 4,
          top: 2,
          width: ICON,
          height: ICON,
          borderRadius: 4,
          pointerEvents: 'none',
          background: `conic-gradient(transparent 0% ${done}%, rgba(0,0,0,0.62) ${done}% 100%)`
        }}
      />
      {/* Units queued for the proto, when more than one, in the corner. */}
      {kind === 'train' && count > 1 && (
        <span
          style={{
            position: 'absolute',
            right: 1,
            bottom: 0,
            padding: '0 2px',
            borderRadius: 3,
            background: 'rgba(0,0,0,0.75)',
            fontSize: 9,
            fontWeight: 800,
            lineHeight: '11px',
            fontVariantNumeric: 'tabular-nums',
            pointerEvents: 'none'
          }}
        >
          ×{count}
        </span>
      )}
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align={align}>
          <div style={{ fontWeight: 700, fontSize: 13 }}>
            {label}
            {kind === 'train' && count > 1 && <span style={{ opacity: 0.6, fontWeight: 400 }}> {t('queue.queued', { n: count })}</span>}
          </div>
          <div style={{ opacity: 0.8 }}>
            {kind === 'train' ? t('queue.training') : t('queue.researching')} — {Math.round(done)}%
            {remaining !== undefined && <span style={{ opacity: 0.7 }}> · {t('queue.timeLeft', { s: remaining })}</span>}
          </div>
          <CostLine cost={cost} style={{ opacity: 0.6 }} />
          {/* What the tech does, from the game's own rollover text. */}
          {description && (
            <div style={{ whiteSpace: 'normal', maxWidth: 260, marginTop: 4, opacity: 0.85 }}>{description}</div>
          )}
        </PortalTooltip>
      )}
    </span>
  )
}
