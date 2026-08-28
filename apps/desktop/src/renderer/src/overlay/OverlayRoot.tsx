import React, { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { GameState, OverlayLayout } from '@obelisk/shared'
import { DEFAULT_LAYOUT, DEFAULT_WIDGETS } from '@obelisk/shared'
import { applyLayoutPatch, useGameState } from '../transport/useGameState'
import { gameCursor } from './gameCursor'
import { UnitStrip } from './UnitStrip'
import { QueuePanel } from './QueuePanel'
import { UpgradesPanel } from './UpgradesPanel'
import { CHART_DOCK_TOP_FRACTION, CHART_PANEL_HEIGHT, ChartPanel } from './ChartPanel'
import { StreamCursor } from './StreamCursor'
import {
  SPEC_PANEL_CENTER_OFFSET,
  SPEC_RES_SCALE,
  SPEC_RES_TOP,
  SpectatorResources
} from './SpectatorResources'
import { SPEC_ARMY_BAR_TOP, SpectatorBars } from './SpectatorArmyBar'
import {
  SPEC_CARD_INNER_X,
  SpectatorPlayerCard
} from './SpectatorPlayerCard'
import {
  SPEC_SERIES_RIGHT,
  SPEC_SERIES_TOP,
  SpectatorSeriesScore
} from './SpectatorSeriesScore'
import { panel } from './theme'
import { ChartsIcon } from './icons'
import { LanguageProvider, useT } from './i18n'
import { useIsOver, useOverlayCursorListener } from '../transport/useOverlayCursor'
import { useWindowInteractive, useWindowInteractiveState } from '../transport/useWindowInteractive'

/**
 * The overlay canvas — mid-redesign, currently pared down to the pieces
 * that survive it. The old top bar (player panels, center block, backdrop
 * strips and its fit pass) is gone; what renders now is the per-player
 * resource block over the game's own spectator panel art (the
 * clean-spectator mod keeps the art and empties the rows — see
 * SpectatorResources), the unit-composition columns on the screen edges,
 * the upgrade panels beside them, and the chart panel with its edge
 * toggle. The old panels' code (PlayerPanel, fitLayout) stays in the tree
 * for the rebuild.
 */

/** How long the bar keeps rendering its last good data after the gate
 *  fails. Long enough to swallow a torn poll tick or a helper re-sweep
 *  (several ticks at 8Hz), short enough that a real match end still clears
 *  the screen promptly. The main process debounces the overlay window's
 *  visibility by the same amount. */
const BAR_GRACE_MS = 1000

export function OverlayRoot(): React.ReactElement {
  const { state, status, transport } = useGameState()
  const canvasRef = useRef<HTMLDivElement>(null)
  const windowInteractive = useWindowInteractiveState()

  // The pointer over ANY overlay furniture — panels, the unit columns, the
  // chart — holds the window interactive, so the
  // game cursor (gated on interactivity) covers the whole visible overlay
  // rather than just its clickable controls. One geometric test instead of
  // per-widget wiring: anything elementFromPoint finds other than the bare
  // canvas div is furniture; the canvas itself is the transparent
  // pass-through region where the game keeps the mouse. The cursor feed
  // already nulls over other Obelisk windows (see pollCursor), so this can
  // never wrestle the control panel for the pointer.
  const [overFurniture, setOverFurniture] = useState(false)
  useOverlayCursorListener(
    useCallback((point) => {
      const el = point ? document.elementFromPoint(point.x, point.y) : null
      const next = el !== null && el !== canvasRef.current
      setOverFurniture((prev) => (prev === next ? prev : next))
    }, [])
  )
  useWindowInteractive(overFurniture)

  // The canvas's measured size — the scale factor and every design-grid
  // position derive from it.
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number } | null>(null)

  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setCanvasSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    setCanvasSize({ w: el.clientWidth, h: el.clientHeight })
    return () => ro.disconnect()
  }, [])

  // (The unit columns used to be measured here so the upgrade panels
  // could sit flush against them at the top; the columns now live below
  // the queue row and the panels take the screen edges themselves.)

  const rawLayout = state?.layout ?? DEFAULT_LAYOUT
  // The overlay auto-scales to its canvas: the widgets' pixel sizes and
  // layout.scale are tuned against a 1440-tall reference canvas, and every
  // surface multiplies in its own canvas height over that reference — so
  // the bar covers the same FRACTION of the screen at 1080p, 1440p and 4K,
  // instead of fixed pixels crowding smaller screens. Desktop and browser
  // clients derive the factor the same way, which is what makes an OBS
  // source reproduce the proportions the caster sees in game. Folded into
  // layout.scale here so every consumer downstream sees one number.
  // The surface factor ALONE, for surfaces that ignore the shared layout
  // scale (the chart panel, the edge toggle) but must still follow the
  // canvas's proportions.
  const surfaceScale = surfaceScaleFactor(canvasSize?.h)
  const layout = { ...rawLayout, scale: rawLayout.scale * surfaceScale }
  // Defensive: a stale OBS client can hold a pre-widget layout for one tick.
  const widgets = layout.widgets ?? DEFAULT_WIDGETS

  // Nothing is being spectated → render nothing at all, not an empty frame:
  // over the game this keeps menus and lobbies clean, in OBS it blanks the
  // source between matches. (`?? true` tolerates an older state shape.)
  const hasMatch = state ? (state.hasMatch ?? true) : false

  // The bar also stays hidden until the live reader is resolving the four
  // core resources for EVERY player — panels full of dashes (menus,
  // loading screens, broken signatures) are worse than no overlay.
  //
  // The four resources, and ONLY them. Waiting on every stat the bar draws
  // was tried and reverted: it makes each stat a single point of failure for
  // the whole overlay, and one stat whose offset is unwired or wrong on some
  // civ or game mode takes the bar down completely rather than leaving one
  // pill blank. The resources are the fields worth that dependency — a bar
  // with no numbers on it has nothing to say.
  const players = state?.players ?? []
  const hasAllResources = (p: (typeof players)[number]): boolean => {
    const r = p.live.resources
    return (
      r?.food !== undefined && r?.wood !== undefined && r?.gold !== undefined && r?.favor !== undefined
    )
  }
  const resourcesDetected = players.length > 0 && players.every(hasAllResources)
  const gatePassed = hasMatch && resourcesDetected

  // Hold-last-good: a single torn poll tick can blank one resource or the
  // whole player list, and unmounting the bar for it reads as a blink on
  // stream. The last state that passed the full gate keeps rendering
  // through a short grace window; only data that STAYS bad — a real match
  // end, menus — hides the bar. The numbers freeze for the held moment,
  // which is invisible next to the alternative. (The overlay WINDOW has the
  // same grace on its visibility — see the main process's snapshot handler.)
  const heldRef = useRef<{ state: GameState; at: number } | null>(null)
  if (state && gatePassed) heldRef.current = { state, at: Date.now() }
  const holding =
    !gatePassed && heldRef.current !== null && Date.now() - heldRef.current.at < BAR_GRACE_MS
  // What the bar renders this frame: live data, or the held snapshot inside
  // the grace window. Layout deliberately stays on the CURRENT state above —
  // settings changes apply even mid-hold.
  const view = gatePassed ? state : holding ? heldRef.current!.state : null
  const showBar = view !== null

  // A held bar must still expire when state updates stop arriving entirely
  // (a dead provider pushes nothing): re-render once the grace runs out.
  const [, bump] = useReducer((x: number) => x + 1, 0)
  useEffect(() => {
    if (!holding) return
    const remaining = BAR_GRACE_MS - (Date.now() - heldRef.current!.at)
    const t = setTimeout(bump, Math.max(remaining, 0) + 16)
    return () => clearTimeout(t)
  }, [holding])

  // The game's design-grid factor: Retold lays its HUD out on a 1920×1080
  // grid scaled UNIFORMLY to fit the screen, header centred — so a design
  // px is min(canvasW/1920, canvasH/1080) CSS px and design x-offsets
  // measure from the canvas centre. At 16:9 the two ratios are equal; on
  // wider screens height binds and on taller ones width does, which is
  // what keeps the resource blocks on the mod's kept panel art at every
  // resolution instead of sliding off it with the aspect ratio.
  const designScale = canvasSize ? Math.min(canvasSize.w / 1920, canvasSize.h / 1080) : 1

  const content = (
    <div
      ref={canvasRef}
      style={{
        position: 'relative',
        width: '100vw',
        height: '100vh',
        overflow: 'hidden',
        // The game's own arrow (cursor is inherited, so this covers every
        // element that doesn't say otherwise): when an interactive control
        // makes the window take the mouse, the visible cursor stays the
        // game's instead of flipping to the OS arrow on stream. ONLY while
        // interactive — a static cursor on a topmost click-through window
        // flickered the game arrow over other windows beneath it (the
        // control panel); gated, the game cursor cannot exist outside the
        // moments the overlay legitimately owns the mouse.
        cursor: windowInteractive ? gameCursor : undefined
      }}
    >
      {/* The per-player resource blocks, drawn over the game's own
          spectator panel art (the clean-spectator mod keeps the art and
          empties the rows). Positioned on the game's design grid at the
          stock rows' own spots — block centres ±142.5 design px from the
          screen centre, tops where the game drew its rows. No chrome of
          their own — the game's panel IS the background. */}
      {showBar &&
        view &&
        canvasSize &&
        (['p1', 'p2'] as const).map((id) => {
          const player = id === 'p1' ? view.players[0] : view.players[1]
          if (!player || !(widgets[id]?.visible ?? true)) return null
          const left = id === 'p1'
          const centerX =
            canvasSize.w / 2 + (left ? -1 : 1) * SPEC_PANEL_CENTER_OFFSET * designScale
          return (
            <div
              key={`${id}-resources`}
              style={{
                position: 'absolute',
                left: centerX,
                top: SPEC_RES_TOP * designScale,
                transform: `translateX(-50%) scale(${designScale * SPEC_RES_SCALE})`,
                transformOrigin: 'top center',
                userSelect: 'none'
              }}
            >
              <SpectatorResources
                player={player}
                align={left ? 'left' : 'right'}
                layout={layout}
                matchTimeSec={view.matchTimeSec}
              />
            </div>
          )
        })}
      {/* The player identity cards, flanking the panel art where the god
          powers sat (the mod moves those down below the cards). The inner
          edge pins to the art's outer edge; the whole card scales on the
          design grid like everything else. */}
      {showBar &&
        view &&
        canvasSize &&
        (['p1', 'p2'] as const).map((id) => {
          const player = id === 'p1' ? view.players[0] : view.players[1]
          if (!player || !(widgets[id]?.visible ?? true)) return null
          const left = id === 'p1'
          // Distance from the screen centre to the panel art's outer edge
          // (960 − 555 design px), where each card's inner edge pins.
          const innerOffset = (960 - SPEC_CARD_INNER_X) * designScale
          return (
            <div
              key={`${id}-card`}
              style={{
                position: 'absolute',
                top: 0,
                // Pinned by the INNER edge — scaling grows the card outward
                // and down, never over the panel art beside it.
                ...(left
                  ? { right: canvasSize.w / 2 + innerOffset }
                  : { left: canvasSize.w / 2 + innerOffset }),
                transform: `scale(${designScale})`,
                transformOrigin: left ? 'top right' : 'top left'
              }}
            >
              <SpectatorPlayerCard player={player} side={left ? 'left' : 'right'} layout={layout} />
            </div>
          )
        })}
      {/* The power bars (army value, worker count), on the panel art below
          the resource rows — centred on the screen seam where the stock
          HUD's power bars sat. Need both players (a tug-of-war with one
          side is meaningless), and hide with either player's widget
          toggle; each row follows its own layout toggle inside. */}
      {showBar &&
        view &&
        canvasSize &&
        view.players[0] &&
        view.players[1] &&
        (widgets.p1?.visible ?? true) &&
        (widgets.p2?.visible ?? true) && (
          <div
            style={{
              position: 'absolute',
              left: canvasSize.w / 2,
              top: SPEC_ARMY_BAR_TOP * designScale,
              transform: `translateX(-50%) scale(${designScale * SPEC_RES_SCALE})`,
              transformOrigin: 'top center',
              userSelect: 'none',
              // Transparent to hit-testing, the whole stack: the game
              // draws its own furniture UNDER the bars' footprint (the
              // buff gauges sit exactly beneath the flank zone), and the
              // bars are pure display — their tooltips ride the polled
              // cursor's rect tests, not mouse events. Counting them as
              // furniture made the window interactive there, which
              // swallowed the game's hover and killed its buff tooltips.
              pointerEvents: 'none'
            }}
          >
            <SpectatorBars p1={view.players[0]} p2={view.players[1]} layout={layout} />
          </div>
        )}
      {/* The series score, on the game's own clock strip in the top-right
          corner — to the LEFT of the clock text, on the strip's fading
          black reach (see SpectatorSeriesScore for the geometry). Content,
          not a control, and it sits over the game's furniture — so it is
          transparent to hit-testing like the power bars. Follows the
          Series tab's show toggle. */}
      {showBar &&
        view &&
        canvasSize &&
        layout.showSeriesScore &&
        view.players[0] &&
        view.players[1] && (
          <div
            style={{
              position: 'absolute',
              top: SPEC_SERIES_TOP * designScale,
              right: SPEC_SERIES_RIGHT * designScale,
              transform: `scale(${designScale})`,
              transformOrigin: 'top right',
              userSelect: 'none',
              pointerEvents: 'none'
            }}
          >
            <SpectatorSeriesScore p1={view.players[0]} p2={view.players[1]} series={view.series} />
          </div>
        )}
      {/* Charts toggle: a tab on the RIGHT SCREEN EDGE, a quarter of the
          screen up from the bottom. It drives SHARED layout state — click it
          on either surface (the desktop overlay, or the stream page through
          OBS's Interact window / a browser tab) and both follow. (The
          resource-view toggle that used to sit above it is gone: clicking
          any resource box on the bar toggles the view now.) The overlay
          window is click-through; the tab flips interactivity as the
          pointer crosses it. */}
      {showBar && canvasSize && (
        <ChartsToggle
          // Right under the chart panel's bottom edge (panel center + half
          // its height, both in the surface's scale), so toggle and chart
          // read as one right-edge cluster with only a sliver between them.
          top={
            canvasSize.h * CHART_DOCK_TOP_FRACTION + (CHART_PANEL_HEIGHT / 2 + 6) * surfaceScale
          }
          layout={layout}
          scale={surfaceScale}
        />
      )}
      {/* The chart panel: army/eco value over game time, docked against the
          RIGHT EDGE at mid-height — the centre of the screen is the game,
          and a chart floating there would sit on top of the very fight it
          describes. Content, not a control — OBS shows it too, following
          the caster's toggle and tab choice through shared layout state. */}
      {showBar && view && layout.showCharts === true && (
        <ChartPanel view={view} layout={layout} scale={surfaceScale} />
      )}
      {/* Upgrade panels, pinned to the SCREEN EDGES at the very top —
          p1's on the left, p2's the right — with the queue panel stacked
          directly under each. Icon grids; content rather than controls,
          so OBS shows them too. Always on — the show/hide toggle is gone,
          and `layout.showUpgrades` is a dead key old settings files may
          still carry. */}
      {showBar &&
        view &&
        canvasSize &&
        (['p1', 'p2'] as const).map((id) => {
          const player = id === 'p1' ? view.players[0] : view.players[1]
          if (!player || !(widgets[id]?.visible ?? true)) return null
          const left = id === 'p1'
          return (
            <div
              key={`${id}-upgrades`}
              style={{
                position: 'absolute',
                top: 0,
                ...(left ? { left: 0 } : { right: 0 }),
                display: 'flex',
                flexDirection: 'column',
                alignItems: left ? 'flex-start' : 'flex-end',
                gap: 4,
                transform: `scale(${layout.scale})`,
                transformOrigin: left ? 'top left' : 'top right'
              }}
            >
              <UpgradesPanel player={player} align={left ? 'left' : 'right'} />
              {/* Obelisk's own build/research queue, directly UNDER the
                  upgrades panel as a second slab of the same width and
                  slot size, in the same scale — the two stack as one
                  column of panels. The replacement for the spectator UI's
                  global queue, which the clean-spectator mod hides.
                  Content, so OBS shows it too; always on — there is no
                  toggle. A fixed two rows tall (see QUEUE_PANEL_HEIGHT),
                  so the stack's bottom edge is known and the game's
                  clock and scores, and the unit columns, sit under it. */}
              <QueuePanel player={player} align={left ? 'left' : 'right'} layout={layout} />
            </div>
          )
        })}
      {/* Army composition: vertical columns AT the screen edges, below the
          queue rows — p1's toward the left edge, p2's the right, so the
          two never have to be told apart by colour alone. Content rather
          than controls, so OBS shows it too. */}
      {UNIT_STRIP_ENABLED &&
        showBar &&
        layout.showUnitDrawer !== false &&
        view &&
        canvasSize &&
        (['p1', 'p2'] as const).map((id) => {
          const player = id === 'p1' ? view.players[0] : view.players[1]
          if (!player || !(widgets[id]?.visible ?? true)) return null
          const left = id === 'p1'
          return (
            <div
              key={`${id}-units`}
              style={{
                position: 'absolute',
                top: UNIT_STRIP_TOP * designScale,
                ...(left ? { left: 0 } : { right: 0 }),
                // Drawn a step smaller than the rest of the overlay.
                transform: `scale(${layout.scale * UNIT_COLUMN_SCALE})`,
                transformOrigin: left ? 'top left' : 'top right'
              }}
            >
              {/* The height budget is unscaled — the transform brings the
                  box back to exactly the banded screen height. */}
              <UnitStrip
                player={player}
                align={left ? 'left' : 'right'}
                layout={layout}
                maxHeight={
                  ((UNIT_STRIP_BOTTOM - UNIT_STRIP_TOP) * designScale) /
                  (layout.scale * UNIT_COLUMN_SCALE)
                }
              />
            </div>
          )
        })}
      {/* Connection diagnostic, desktop and stream alike: shown only while
          NO state has ever arrived, so it never coexists with the overlay
          proper. */}
      {!state && (
        <div style={waitingCard}>
          <span style={{ color: panel.gold, fontWeight: 800, letterSpacing: 3 }}>OBELISK</span>
          <WaitingText status={status} transport={transport} />
        </div>
      )}
      {/* The caster's pointer, drawn on the stream only — OBS composites the
          real one into the game capture BELOW this source, where every
          widget above covers it. Last child and topmost z-index: it has to
          sit over the bar, the columns and the chart alike. Deliberately
          outside every `showBar` gate — a pointer that blinks out between
          matches would be worse than the problem it fixes. */}
      <StreamCursor scale={layout.cursorScale ?? DEFAULT_LAYOUT.cursorScale ?? 1} />
    </div>
  )
  // Every surface speaks the layout's language (see i18n.tsx). The provider
  // sits inside this component so it reads the layout resolved above —
  // the shared setting, canvas factor folded in — and the pieces below it
  // (tooltips, tabs, the waiting card) take their words from context.
  return <LanguageProvider layout={layout}>{content}</LanguageProvider>
}

/** The connection diagnostic's line, in the overlay's language. */
function WaitingText(props: { status: string; transport: string }): React.ReactElement {
  const t = useT()
  return <>{props.status === 'connected' ? t('status.waiting') : t('status.connecting', { transport: props.transport })}</>
}

/**
 * A caster control as a tab growing out of the left screen edge. Lives on
 * the overlay window (never OBS) so it can be used mid-replay without
 * leaving the game. Collapsed it shows only its glyph; the label expands on
 * hover, growing rightward from the edge so the tab stays unobtrusive.
 *
 * Hover comes from the polled cursor: driving this from onMouseEnter never
 * fired — the click-through canvas gets no mouse events, so the window was
 * never made interactive and the button could not be clicked at all.
 * Flipping interactivity from the polled position (useWindowInteractive) is
 * what makes the click land.
 */
function EdgeTab(props: {
  top: number
  /** The always-visible face of the tab — a text glyph or a small icon. */
  glyph: React.ReactNode
  label: string
  /** The surface's automatic scale factor (canvas height over reference). */
  scale?: number
  onClick: () => void
}): React.ReactElement {
  const ref = useRef<HTMLButtonElement>(null)
  const hover = useIsOver(ref)
  useWindowInteractive(hover)
  return (
    <button
      ref={ref}
      onClick={props.onClick}
      style={{
        position: 'absolute',
        right: 0,
        top: props.top,
        // Pinned to its top-right corner, so scaling never lifts the tab
        // off the screen edge it grows out of.
        transform: `scale(${props.scale ?? 1})`,
        transformOrigin: 'top right',
        padding: '2px 4px 2px 7px',
        // Rounded on the free side only: the tab grows out of the edge.
        borderRadius: '10px 0 0 10px',
        border: `1px solid ${panel.border}`,
        borderRight: 'none',
        background: panel.bg,
        color: hover ? panel.text : panel.textDim,
        fontSize: 14,
        cursor: gameCursor,
        userSelect: 'none',
        whiteSpace: 'nowrap',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 9,
        minHeight: 0
      }}
    >
      {/* Both wrapped in real elements: a string glyph and the label are
          otherwise contiguous TEXT nodes, which the browser fuses into one
          anonymous flex item — and the flex gap never appears between them.
          Label BEFORE glyph: the tab hugs the right edge, so it grows
          leftward and the glyph stays put at the screen edge. */}
      {hover && <span>{props.label}</span>}
      <span style={{ display: 'inline-flex', alignItems: 'center' }}>{props.glyph}</span>
    </button>
  )
}

/** The unit-composition columns draw a step smaller than the overlay's
 *  scale, keeping the screen-edge columns clear of the upgrade panels
 *  flanking the top. */
const UNIT_COLUMN_SCALE = 0.9

/** The unit columns' vertical band, design px. It began as the band the
 *  mod's own vertical queue column occupied before the mod hid it, AS
 *  MEASURED on screen (the 1v1 file's 88 step + the god powers' 55 + its
 *  194 margin = 337, 400 tall to ~735), then its top stepped down (68,
 *  then 20 back up, 15 down again with the larger queue, then 8 up, by preference) together with the game's clock-and-scores stack (the mod's
 *  HUD_MouseResources, top margin 152 -> 227) so both clear the queue
 *  panel with a breath: at the default 1.6 layout scale a panel px is
 *  1.2 design px, and the upgrades panel (78 with its 28 px icons), its
 *  gap (4) and the two-row queue (QUEUE_PANEL_HEIGHT, 86 with its 32 px
 *  icons) end near 202, under the stack's 227. The bottom stayed
 *  at the original ~735 (briefly 720 when the columns grew a step to
 *  0.9, then back, by preference). A longer roster
 *  scrolls behind the thin scrollbar. The
 *  column's WIDTH is fixed (UnitStrip's UNIT_STRIP_WIDTH, 73 CSS px
 *  under the column transform). */
/** The unit-composition columns' master switch — the code stays whole
 *  either way. When on, the layout's showUnitDrawer toggle still governs
 *  them per caster. */
const UNIT_STRIP_ENABLED = true
const UNIT_STRIP_TOP = 390
const UNIT_STRIP_BOTTOM = 735

/** The canvas height (CSS px) the widgets' fixed pixel sizes and the default
 *  layout scale were tuned against. A canvas exactly this tall renders
 *  layout.scale as-is; taller and shorter canvases scale proportionally, so
 *  the overlay always covers the same fraction of the screen. */
const REFERENCE_CANVAS_HEIGHT = 1440

/** A surface's automatic scale factor: its own canvas height over the
 *  reference, bounded so a degenerate measurement can't blank the overlay.
 *  1 until the canvas has been measured. */
function surfaceScaleFactor(canvasHeight: number | undefined): number {
  const h = canvasHeight ?? window.innerHeight
  if (!(h > 0)) return 1
  return Math.min(Math.max(h / REFERENCE_CANVAS_HEIGHT, 0.1), 4)
}

/** Open/close the mid-screen chart panel. OBS follows through layout state. */
function ChartsToggle(props: {
  top: number
  layout: OverlayLayout
  scale?: number
}): React.ReactElement {
  const shown = props.layout.showCharts === true
  const t = useT()
  return (
    <EdgeTab
      top={props.top}
      scale={props.scale}
      // A line chart as the tab's face — gold while the charts are up,
      // grey while they are down (see icons.tsx).
      glyph={<ChartsIcon size={42} on={shown} />}
      label={shown ? t('charts.hide') : t('charts.show')}
      onClick={() => applyLayoutPatch(props.layout, { showCharts: !shown })}
    />
  )
}

const waitingCard: React.CSSProperties = {
  position: 'absolute',
  left: '50%',
  top: 0,
  transform: 'translateX(-50%)',
  height: 56,
  padding: '0 24px',
  borderRadius: '0 0 8px 8px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 12,
  background: panel.bg,
  border: `1px solid ${panel.border}`,
  color: panel.textDim,
  fontSize: 13
}
