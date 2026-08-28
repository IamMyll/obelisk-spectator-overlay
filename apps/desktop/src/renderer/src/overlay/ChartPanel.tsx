import { serverOriginFromUrl } from '../transport/usePortraitBase'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Age, GameState, OverlayLayout, StatHistoryPayload } from '@obelisk/shared'
import { deepColor, formatValue, panel } from './theme'
import { applyLayoutPatch } from '../transport/useGameState'
import { gameCursor } from './gameCursor'
import { useIsOver, useOverlayCursorListener } from '../transport/useOverlayCursor'
import { useWindowInteractive } from '../transport/useWindowInteractive'
import { PortalTooltip } from './PortalTooltip'
import { useTips } from './tooltips'
import { useT } from './i18n'
// The game's own age icons (see theme.ts for the extraction provenance);
// age_1 is archaic, which never appears as an event.
import age2 from './assets/age_2.png'
import age3 from './assets/age_3.png'
import age4 from './assets/age_4.png'
import age5 from './assets/age_5.png'

/** Chart geometry, CSS px. The plot area is the SVG minus these margins. */
const W = 720
const H = 340

/** Where the panel's vertical CENTER docks, as a fraction of the screen
 *  height. Exported so the edge toggle can sit right under the panel. */
export const CHART_DOCK_TOP_FRACTION = 0.55

/** The panel's full rendered height in px: the plot plus 48px of chrome
 *  (10+8 padding, the header row and its margin, the borders). Fixed
 *  because the plot is, and DERIVED from it so resizing the chart cannot
 *  leave the toggle floating. The toggle anchors to the panel's bottom
 *  edge through this rather than a screen fraction of its own — a fraction
 *  can't hug a fixed-px panel at more than one screen size. */
export const CHART_PANEL_HEIGHT = H + 48
const M = { left: 46, right: 96, top: 24, bottom: 24 }

/** How often an open panel refreshes its series. Matches the sampler's own
 *  2-game-second cadence — polling faster only refetches identical data. */
const POLL_MS = 2000

/** The game's own icon for each age a player can advance TO. */
const AGE_ICON: Partial<Record<Age, string>> = {
  classical: age2,
  heroic: age3,
  mythic: age4,
  wonder: age5
}

// No Eco, eAPM, Army-trade or Kills tab, by preference — the metrics are
// still sampled (they keep flowing through the history), they just have no
// tab; a saved layout still pointing at one falls back to Army below. The
// layout type keeps the old keys so such a layout still parses.
type ChartTab = Exclude<NonNullable<OverlayLayout['chartTab']>, 'eco' | 'eapm' | 'armyEff' | 'kills'>
// Labels are catalog keys (packages/shared/src/i18n), resolved at render.
const TABS: Array<{ key: ChartTab; label: string }> = [
  { key: 'army', label: 'chart.tab.army' },
  { key: 'income', label: 'chart.tab.income' },
  { key: 'villagers', label: 'chart.tab.villagers' },
  { key: 'villagerKills', label: 'chart.tab.villagerKills' },
  { key: 'mapControl', label: 'chart.tab.mapControl' }
]

/** Trailing game-time window the rate charts average over. */
const RATE_WINDOW_SEC = 60

/**
 * A cumulative series turned into a per-MINUTE rate, as its derivative over a
 * trailing window. Needs at least 10 game-seconds of window before it says
 * anything — a two-sample slope is noise.
 *
 * Rates rather than the raw cumulative curve, because the rate is the number
 * casters speak in: "800 res/min". The income chart plots a counter the
 * helper only ever adds to, so the difference between two points is always
 * the work done between them.
 */
function ratePerMinute(
  t: number[],
  cumulative: Array<number | null>,
  round: (v: number) => number = Math.round
): Array<number | null> {
  return cumulative.map((g, i) => {
    if (g === null || g === undefined) return null
    let j = i
    while (j > 0 && t[i]! - t[j - 1]! <= RATE_WINDOW_SEC) j--
    const g0 = cumulative[j]
    if (j === i || g0 === null || g0 === undefined) return null
    const dt = t[i]! - t[j]!
    if (dt < 10) return null
    return round(((g - g0) / dt) * 60)
  })
}

/**
 * The live chart panel: army value, eco value, income, villager count,
 * kills and villager kills over game time — one tab per measure (one
 * measure, one axis — never two scales on one plot), a line per player in
 * the player's own color, and age-up event markers on every tab. Content,
 * so OBS renders it too, and the tabs work from BOTH surfaces — browser
 * clicks flow back over the WebSocket as a layout patch.
 *
 * `scale` follows the surface's automatic canvas factor (own canvas height
 * over the reference — see OverlayRoot): the panel ignores the shared
 * layout scale by design — it is a reading surface sized for legibility,
 * not a HUD element — but it must still shrink and grow with the screen it
 * is on, and the stream must reproduce the proportions the caster sees.
 *
 * Series data is polled from `/history` while the panel is open rather than
 * riding the state feed: the whole series on every 8Hz state push would be
 * almost entirely redundant bytes.
 */
export function ChartPanel(props: {
  view: GameState
  layout: OverlayLayout
  scale?: number
}): React.ReactElement {
  const { view, layout } = props
  const scale = props.scale ?? 1
  const tr = useT()
  const tips = useTips()
  const [history, setHistory] = useState<StatHistoryPayload | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const plotRef = useRef<HTMLDivElement>(null)
  const hover = useIsOver(wrapRef)
  useWindowInteractive(hover)
  // Latest-hover ref, shared by the poll (below) and the cursor listener.
  const hoverRef = useRef(hover)
  hoverRef.current = hover

  // While the cursor is ON the panel, fresh history is STASHED rather than
  // applied: applying it re-renders the plot and rebuilds the paths, a
  // once-per-poll hitch that grows with the match and lands exactly while
  // the user is tracking the crosshair. The chart holds still under
  // inspection and catches up the moment the cursor leaves.
  const pendingHistoryRef = useRef<StatHistoryPayload | null>(null)
  useEffect(() => {
    let live = true
    // Electron windows go over IPC; the OBS browser source fetches from the
    // server it was loaded from (same pattern as useProtoTable — an absolute
    // URL from an Electron window is cross-origin and CORS-blocked in dev).
    const poll = async (): Promise<void> => {
      try {
        const data = window.obelisk
          ? await window.obelisk.getStatHistory()
          : ((await (await fetch(serverOriginFromUrl() + '/history')).json()) as StatHistoryPayload)
        if (!live || !data) return
        if (hoverRef.current) pendingHistoryRef.current = data
        else setHistory(data)
      } catch {
        // Keep the last series; the next poll retries.
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), POLL_MS)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])
  useEffect(() => {
    if (!hover && pendingHistoryRef.current) {
      setHistory(pendingHistoryRef.current)
      pendingHistoryRef.current = null
    }
  }, [hover])

  const tab: ChartTab = TABS.find((x) => x.key === layout.chartTab)?.key ?? 'army'
  const setTab = (key: ChartTab): void => {
    applyLayoutPatch(layout, { chartTab: key })
  }

  // Payload players joined to display players by slot, for name and color.
  const series = useMemo(() => {
    const t = history?.t ?? []
    return (history?.players ?? []).map((p) => {
      const display = view.players.find((v) => v.slot === p.slot)
      return {
        slot: p.slot,
        name: display?.name ?? `Player ${p.slot}`,
        // The player's DEEP colour — the register the power bars' fills
        // paint in, so the chart's lines and the bars agree on one red
        // (was readableOnDark, changed by preference).
        color: deepColor(display?.colorHex) ?? '#9ca3af',
        values:
          tab === 'income' ? ratePerMinute(t, p.gathered) : p[tab],
        t
      }
    })
  }, [history, view.players, tab])

  const t = history?.t ?? []
  const ready = t.length >= 2

  // Domains. X spans the sampled match time (a minute at minimum, so the
  // first samples do not stretch across the whole plot); Y goes 0 → a nice
  // ceiling over the visible series (values only rise from 0, so the
  // baseline is always meaningful).
  const tMin = t[0] ?? 0
  const tMax = Math.max(t[t.length - 1] ?? 0, tMin + 60)
  // A 100 floor, so an opening's handful of samples does not stretch across
  // the whole plot. Map control is a share: its axis is exactly 0..100, so
  // the two players' lines mirror around the middle.
  const rawMax = Math.max(100, ...series.flatMap((s) => s.values.filter((v): v is number => v !== null)))
  const yMax = tab === 'mapControl' ? 100 : niceCeil(rawMax * 1.05)
  const fmtVal = (v: number): string => formatValue(Math.round(v))

  const xOf = (sec: number): number => M.left + ((sec - tMin) / (tMax - tMin)) * (W - M.left - M.right)
  const yOf = (v: number): number => H - M.bottom - (v / yMax) * (H - M.top - M.bottom)

  // The crosshair: the pointer's plot x, SNAPPED to the nearest sample —
  // so the only state worth a render is the sample INDEX, not the raw
  // pixel. Real mousemove events drive it at full rate while the panel is
  // hovered (the window is interactive then); the 20Hz polled feed is the
  // fallback for the tick before interactivity engages and for browser
  // clients. Deduplicating on the index is what makes the line feel glued
  // to the pointer: re-rendering this panel per pixel rebuilt every series
  // path and queued frames behind the mouse.
  const [crosshairIdx, setCrosshairIdx] = useState<number | null>(null)
  const idxFromClientPoint = useCallback(
    (px: number, py: number): number | null => {
      if (!ready || !plotRef.current) return null
      const r = plotRef.current.getBoundingClientRect()
      // A zero box (unmounted mid-measure) would divide into NaN, and NaN
      // fails every bounds test below — which reads as "inside" and pins a
      // phantom crosshair to the first sample.
      if (!(r.width > 0) || !(r.height > 0)) return null
      // The SVG's coordinate space is W×H but it RENDERS at r.width×r.height
      // (preserveAspectRatio="none"), so screen pixels must be scaled into
      // viewBox units — unscaled, the crosshair lands increasingly left of
      // the pointer toward the right edge.
      //
      // BOTH axes. Height was treated as 1:1, which it is only when the
      // panel draws at scale 1: every surface multiplies its own canvas
      // factor on top (see OverlayRoot), so at 1440p and above the panel
      // renders TALLER than H and the `y > H - M.bottom` test then rejected
      // the lower part of the plot — a third of the chart at 4K, where the
      // crosshair simply refused to appear.
      const x = (px - r.left) * (W / r.width)
      const y = (py - r.top) * (H / r.height)
      if (x < M.left || x > W - M.right || y < M.top || y > H - M.bottom) return null
      const sec = tMin + ((x - M.left) / (W - M.left - M.right)) * (tMax - tMin)
      let best = 0
      for (let i = 1; i < t.length; i++) if (Math.abs(t[i]! - sec) < Math.abs(t[best]! - sec)) best = i
      return best
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- t is derived from history
    [ready, history, tMin, tMax]
  )
  const moveCrosshair = useCallback(
    (px: number | null, py: number | null): void => {
      const next = px === null || py === null ? null : idxFromClientPoint(px, py)
      setCrosshairIdx((prev) => (prev === next ? prev : next))
    },
    [idxFromClientPoint]
  )
  // While hovered in the Electron overlay, REAL mousemove events drive the
  // crosshair; the polled feed lags them by a tick and would jitter the
  // index backward, so it only speaks when the window is not interactive
  // under the pointer (and in browser clients, where it IS the mouse feed).
  useOverlayCursorListener(
    useCallback(
      (point) => {
        if (hoverRef.current && window.obelisk) return
        moveCrosshair(point?.x ?? null, point?.y ?? null)
      },
      [moveCrosshair]
    )
  )

  const timeTicks = ready ? pickTimeTicks(tMin, tMax) : []
  const yTicks = [0.25, 0.5, 0.75, 1].map((f) => f * yMax)

  // The series paths are the heavy part of a render (hundreds of points
  // per line); memoized so a crosshair move never rebuilds them.
  const paths = useMemo(
    () =>
      series.map((s) => {
        const dec = decimate(s.t, s.values)
        return {
          slot: s.slot,
          color: s.color,
          d: pathOf(dec.t, dec.values, xOf, yOf)
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- xOf/yOf are pure in (tMin, tMax, yMax)
    [series, tMin, tMax, yMax]
  )

  return (
    <div
      ref={wrapRef}
      style={{
        position: 'absolute',
        // Docked to the right edge a little above mid-height, clear of the
        // top HUD, the game's own panels and the centre of the map view —
        // same side as the edge toggles that drive it. Above the unit
        // composition column sharing this edge: an OPEN chart is the
        // caster's foreground reading and must not peek out from under
        // the roster.
        zIndex: 5,
        right: 0,
        top: `${CHART_DOCK_TOP_FRACTION * 100}%`,
        // Origin right-center: scaling keeps the right edge docked and the
        // vertical middle at 55.5% (translateY resolves against the UNSCALED
        // box height, which cancels against the origin shift exactly).
        transform: `translateY(-50%) scale(${scale})`,
        transformOrigin: 'right center',
        width: W,
        borderRadius: '10px 0 0 10px',
        background: panel.bg,
        border: `1px solid ${panel.border}`,
        boxShadow: '0 8px 40px rgba(0,0,0,0.55)',
        backdropFilter: 'blur(4px)',
        userSelect: 'none',
        padding: '10px 12px 8px'
      }}
    >
      {/* Header: tabs on the left, legend on the right. The legend is always
          present — line identity must never be color-alone. */}
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', rowGap: 2 }}>
        {TABS.map((x) => (
          <TabButton key={x.key} label={tr(x.label)} active={tab === x.key} tip={tips.chartTab[x.key]} onClick={() => setTab(x.key)} />
        ))}
        <span style={{ marginLeft: 'auto', display: 'flex', gap: 14 }}>
          {series.map((s) => (
            <span key={s.slot} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <span style={{ width: 10, height: 10, borderRadius: 3, background: s.color }} />
              <span style={{ color: panel.textDim, fontSize: 12 }}>{s.name}</span>
            </span>
          ))}
        </span>
      </div>

      <div
        ref={plotRef}
        onMouseMove={(e) => moveCrosshair(e.clientX, e.clientY)}
        onMouseLeave={() => moveCrosshair(null, null)}
        style={{ position: 'relative', width: W - 24, overflow: 'hidden' }}
      >
        {ready ? (
          <svg width={W - 24} height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
            {/* Recessive grid: horizontal value lines only, labels in muted ink. */}
            {yTicks.map((v) => (
              <g key={v}>
                <line
                  x1={M.left}
                  x2={W - M.right}
                  y1={yOf(v)}
                  y2={yOf(v)}
                  stroke="rgba(255,255,255,0.08)"
                />
                <text x={M.left - 6} y={yOf(v) + 3.5} textAnchor="end" fontSize={10} fill={panel.textDim}>
                  {fmtVal(v)}
                </text>
              </g>
            ))}
            <line x1={M.left} x2={W - M.right} y1={H - M.bottom} y2={H - M.bottom} stroke={panel.border} />
            {/* The rate tab names its unit; the rest plot a count whose
                axis needs no explaining. */}
            {tab === 'income' && (
              <text x={M.left} y={M.top - 8} fontSize={10} fill={panel.textDim}>
                res/min
              </text>
            )}
            {tab === 'mapControl' && (
              <>
                <text x={M.left} y={M.top - 8} fontSize={10} fill={panel.textDim}>
                  % of claimed land
                </text>
                {/* Even split: above this line the player holds more of the map. */}
                <line
                  x1={M.left}
                  x2={W - M.right}
                  y1={yOf(50)}
                  y2={yOf(50)}
                  stroke="rgba(255,255,255,0.3)"
                  strokeDasharray="5 4"
                />
              </>
            )}
            {timeTicks.map((sec) => (
              <text key={sec} x={xOf(sec)} y={H - M.bottom + 14} textAnchor="middle" fontSize={10} fill={panel.textDim}>
                {formatClock(sec)}
              </text>
            ))}

            {/* Age-up markers: a vertical tick in the player's color with
                the game's own icon for the age reached, icon rows staggered
                per player so simultaneous age-ups cannot collide. The tick's
                color carries the player; the icon needs no translation for
                anyone who has seen the game's HUD. */}
            {(history?.events ?? []).map((e, i) => {
              const icon = AGE_ICON[e.age]
              if (!icon || e.t < tMin || e.t > tMax) return null
              const s = series.find((x) => x.slot === e.slot)
              const rowIdx = Math.max(
                series.findIndex((x) => x.slot === e.slot),
                0
              )
              return (
                <g key={`${e.slot}-${e.age}-${i}`}>
                  <line
                    x1={xOf(e.t)}
                    x2={xOf(e.t)}
                    y1={M.top}
                    y2={H - M.bottom}
                    stroke={s?.color ?? panel.textDim}
                    strokeOpacity={0.45}
                    strokeWidth={2}
                    strokeDasharray="4 4"
                  />
                  <image
                    href={icon}
                    x={xOf(e.t) + 3}
                    y={M.top + 1 + rowIdx * 24}
                    width={22}
                    height={22}
                  />
                </g>
              )
            })}

            {/* The series: 2px lines in the player's color, broken where a
                value could not be priced rather than bridged with a guess. */}
            {paths.map((s) => (
              <path
                key={s.slot}
                d={s.d}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            ))}

            {/* Direct labels at each line's end: a dot in the series color,
                the name in text ink. */}
            {series.map((s) => {
              const last = lastPoint(s.t, s.values)
              if (!last) return null
              return (
                <g key={`label-${s.slot}`}>
                  <circle cx={xOf(last.t)} cy={yOf(last.v)} r={3} fill={s.color} />
                  <text x={xOf(last.t) + 6} y={yOf(last.v) + 3.5} fontSize={10} fill={panel.text}>
                    {s.name}
                  </text>
                </g>
              )
            })}

            {/* Crosshair with per-series readouts. */}
            {crosshairIdx !== null && (
              <g>
                <line
                  x1={xOf(t[crosshairIdx]!)}
                  x2={xOf(t[crosshairIdx]!)}
                  y1={M.top}
                  y2={H - M.bottom}
                  stroke="rgba(255,255,255,0.35)"
                />
                {series.map((s) => {
                  const v = s.values[crosshairIdx]
                  if (v === null || v === undefined) return null
                  return (
                    <circle
                      key={`x-${s.slot}`}
                      cx={xOf(t[crosshairIdx]!)}
                      cy={yOf(v)}
                      r={3.5}
                      fill={s.color}
                      stroke={panel.bg}
                      strokeWidth={2}
                    />
                  )
                })}
              </g>
            )}
          </svg>
        ) : (
          <div
            style={{
              height: H,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: panel.textDim,
              fontSize: 13
            }}
          >
            {tr('chart.collecting')}
          </div>
        )}
        {/* Tooltip as HTML over the SVG, flipping sides at the plot middle.
            xOf speaks viewBox units; the div is CSS-positioned in screen
            pixels, so the x scales by the rendered width first. */}
        {crosshairIdx !== null && (
          <div
            style={{
              position: 'absolute',
              top: M.top + 4,
              ...((xOf(t[crosshairIdx]!) * (W - 24)) / W < (W - 24) / 2
                ? { left: (xOf(t[crosshairIdx]!) * (W - 24)) / W + 10 }
                : { right: W - 24 - (xOf(t[crosshairIdx]!) * (W - 24)) / W + 10 }),
              background: panel.bgLight,
              border: `1px solid ${panel.border}`,
              borderRadius: 6,
              padding: '5px 8px',
              fontSize: 11,
              pointerEvents: 'none',
              whiteSpace: 'nowrap'
            }}
          >
            <div style={{ color: panel.textDim, marginBottom: 2 }}>{formatClock(t[crosshairIdx]!)}</div>
            {series.map((s) => {
              const v = s.values[crosshairIdx]
              return (
                <div key={s.slot} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: s.color }} />
                  <span style={{ color: panel.textDim }}>{s.name}</span>
                  <span style={{ color: panel.text, marginLeft: 'auto', paddingLeft: 10 }}>
                    {v === null || v === undefined ? '—' : fmtVal(v)}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

/** Round up to the nearest 1/2/5 × 10ⁿ — calm axis ceilings. */
/** One tab of the strip, with a cursor-driven tooltip saying what it
 *  plots — the polled cursor, not mouse events, the way every overlay
 *  readout speaks its help (see PortalTooltip). Right-aligned: the panel
 *  docks on the right edge. */
function TabButton(props: { label: string; active: boolean; tip: string; onClick: () => void }): React.ReactElement {
  const ref = useRef<HTMLButtonElement>(null)
  const hover = useIsOver(ref)
  return (
    <button
      ref={ref}
      onClick={props.onClick}
      style={{
        background: 'none',
        border: 'none',
        borderBottom: `2px solid ${props.active ? panel.gold : 'transparent'}`,
        color: props.active ? panel.text : panel.textDim,
        fontSize: 12,
        fontWeight: 600,
        padding: '2px 7px 4px',
        cursor: gameCursor
      }}
    >
      {props.label}
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align="right">
          {props.tip}
        </PortalTooltip>
      )}
    </button>
  )
}

function niceCeil(v: number): number {
  const p = 10 ** Math.floor(Math.log10(Math.max(v, 1)))
  const m = v / p
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p
}

/** Game seconds → m:ss (h:mm:ss past the hour). */
function formatClock(sec: number): string {
  const s = Math.floor(sec)
  const m = Math.floor(s / 60)
  const rest = `${(s % 60).toString().padStart(2, '0')}`
  return m >= 60 ? `${Math.floor(m / 60)}:${(m % 60).toString().padStart(2, '0')}:${rest}` : `${m}:${rest}`
}

/** X tick positions: the smallest standard step yielding ≤ 7 ticks. */
function pickTimeTicks(tMin: number, tMax: number): number[] {
  const span = tMax - tMin
  const step = [30, 60, 120, 300, 600, 900, 1800, 3600].find((s) => span / s <= 7) ?? 3600
  const ticks: number[] = []
  for (let s = Math.ceil(tMin / step) * step; s <= tMax; s += step) ticks.push(s)
  return ticks
}

/** The most points a drawn path carries. The plot is ~500 viewBox units
 *  wide, so ~1.4 points per unit already over-resolves the screen; without
 *  a bound, a long match hands the rasterizer thousands of segments per
 *  repaint and the whole panel gets slower the longer the game runs. */
const MAX_PATH_POINTS = 700

/**
 * Min/max bucket decimation for DRAWING only (the crosshair and tooltip
 * keep reading the full-resolution samples). Each bucket contributes its
 * extreme values in time order, so spikes survive where a plain stride
 * would erase them; a null inside a bucket keeps its pen-up break.
 */
function decimate(
  t: number[],
  values: Array<number | null>
): { t: number[]; values: Array<number | null> } {
  const n = Math.min(t.length, values.length)
  if (n <= MAX_PATH_POINTS) return { t, values }
  const bucket = Math.ceil(n / (MAX_PATH_POINTS / 2))
  const dt: number[] = []
  const dv: Array<number | null> = []
  for (let start = 0; start < n; start += bucket) {
    const end = Math.min(start + bucket, n)
    let minI = -1
    let maxI = -1
    let hasNull = false
    for (let i = start; i < end; i++) {
      const v = values[i]
      if (v === null || v === undefined) {
        hasNull = true
        continue
      }
      if (minI === -1 || v < values[minI]!) minI = i
      if (maxI === -1 || v > values[maxI]!) maxI = i
    }
    if (hasNull) {
      dt.push(t[start]!)
      dv.push(null)
    }
    if (minI !== -1) {
      const a = Math.min(minI, maxI)
      const b = Math.max(minI, maxI)
      dt.push(t[a]!)
      dv.push(values[a]!)
      if (b !== a) {
        dt.push(t[b]!)
        dv.push(values[b]!)
      }
    }
  }
  return { t: dt, values: dv }
}

/** An SVG path over the samples, with a pen-up at every null. */
function pathOf(
  t: number[],
  values: Array<number | null>,
  xOf: (sec: number) => number,
  yOf: (v: number) => number
): string {
  let d = ''
  let pen = false
  for (let i = 0; i < values.length && i < t.length; i++) {
    const v = values[i]
    if (v === null || v === undefined) {
      pen = false
      continue
    }
    d += `${pen ? 'L' : 'M'}${xOf(t[i]!).toFixed(1)},${yOf(v).toFixed(1)}`
    pen = true
  }
  return d
}

function lastPoint(t: number[], values: Array<number | null>): { t: number; v: number } | null {
  for (let i = Math.min(values.length, t.length) - 1; i >= 0; i--) {
    const v = values[i]
    if (v !== null && v !== undefined) return { t: t[i]!, v }
  }
  return null
}
