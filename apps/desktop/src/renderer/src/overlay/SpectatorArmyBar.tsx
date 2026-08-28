import React, { useRef } from 'react'
import type { IconSet } from './theme'
import type { OverlayLayout, PlayerState } from '@obelisk/shared'
import { godPantheon } from '@obelisk/shared'
import { STAT_ICON, deepColor, formatValue, iconSrcSet, panel } from './theme'
import { PortalTooltip } from './PortalTooltip'
import { useIsOver } from '../transport/useOverlayCursor'
import { useTips, type Tips } from './tooltips'

/**
 * The tug-of-war power bars, drawn on the game's spectator panel art below
 * the resource rows — the spot the stock HUD's own power bars occupied
 * before the clean-spectator mod emptied them. Each row is one stat for
 * both players: their figures flank a framed strip split at the players'
 * share of the summed value, each half in its player's colour pressed to
 * the stock bars' depth (deepColor), so the stronger side visibly pushes
 * the seam toward the weaker one.
 *
 * Three rows: army value, the army trade — value destroyed by each side
 * — then the worker count, the two army rows kept together on top. Each
 * row hides with the layout toggle that governed its old pill.
 *
 * Design-grid placement (see SpectatorResources for the mapping): the
 * stock bars sat in the panel's second row band, y 80..180; the stack's
 * top edge goes at SPEC_ARMY_BAR_TOP, centred on the screen seam like the
 * stock 550-wide grid was.
 */
export const SPEC_ARMY_BAR_TOP = 83

/** The strip's inner size at natural scale. 140 draws a step narrower
 *  than the stock bar's 190 design px (160 matched it at the 1.2 factor)
 *  — the whole stack was pulled inward by preference, and the strip is
 *  the piece that spans the centre, so narrowing IT is what moves every
 *  glyph, fence and flank toward the seam. The height is squeezed against
 *  the two-row version so THREE rows fit the panel's band without running
 *  off its bottom edge. */
const BAR_W = 140
const BAR_H = 9

/** Vertical space between the stacked rows. Named because the divider
 *  segments bridge it: each row's segment reaches this far past its own
 *  bottom edge, so the three segments read as one unbroken line. */
const ROW_GAP = 5

/** Every flank slot's HARD width — stat or empty spacer alike. The rows
 *  must all measure identical, or centering starts each at a different
 *  subpixel inset and the fence's per-row segments rasterize at
 *  different phases (seen live as a fence thicker on one side than the
 *  other). 68 holds the widest content ("199/200") at the bar rows' own
 *  17px icon and 12px digits; a rare overflow spills outward where
 *  nothing sits. */
const FLANK_W = 68

export function SpectatorBars(props: {
  p1: PlayerState
  p2: PlayerState
  layout: OverlayLayout
}): React.ReactElement | null {
  const { p1, p2, layout } = props
  const tips = useTips()

  // The flank column outside the divider carries TWO fixed-width slots
  // per side per row — an inner one against the fence and an outer one
  // past it — so every row measures identical whatever stats resolve (a
  // width mismatch would restart the fence-phase misalignment; see
  // FlankStat). Occupancy, top to bottom: total population beside the
  // army row (inner slot); military population with the caravans snug
  // outboard of it, packed as one fence-hugging group beside the trade
  // row (see tradeGroup) — the military figure directly under the total
  // population; then idle-count-and-ships as one group on the worker
  // row (see workerGroup) — idlers innermost, the fleet outward of
  // them. Fishing and caravans keep
  // their old cross-player rules — one fleet or one trader anywhere
  // shows the count on BOTH sides, so a zero reads as "behind on
  // water/trade"; on maps where nobody fishes or trades the slot stays
  // an empty spacer.
  const fishingActive = (p1.live.fishingShips ?? 0) > 0 || (p2.live.fishingShips ?? 0) > 0
  const caravansActive = (p1.live.caravans ?? 0) > 0 || (p2.live.caravans ?? 0) > 0
  const showFish = layout.showFishing !== false && fishingActive
  const spacer = (key: string): React.ReactElement => (
    <span key={key} style={{ width: FLANK_W, flexShrink: 0 }} />
  )
  /** Inner and outer stat into the side's two slots, reading outward-in
   *  for the left player and mirrored for the right. */
  const flankPair = (
    which: 'left' | 'right',
    inner: React.ReactElement | null,
    outer: React.ReactElement | null
  ): React.ReactNode => {
    const o = outer ?? spacer('outer')
    const i = inner ?? spacer('inner')
    return which === 'left' ? [o, i] : [i, o]
  }
  // The flank stats speak zeros while their fields haven't resolved —
  // a slot that blinks in when the reader catches up reads as a glitch,
  // and rendering is what the layout toggles govern, not the data.
  const popStat = (p: PlayerState, which: 'left' | 'right'): React.ReactElement | null =>
    layout.showPop !== false ? (
      <FlankStat
        key="pop"
        icon={STAT_ICON.pop}
        value={p.live.popCap !== undefined ? `${p.live.pop ?? 0}/${p.live.popCap}` : (p.live.pop ?? 0)}
        side={which}
        tip={tips.population}
        iconSize={20}
      />
    ) : null
  const militaryPopStat = (p: PlayerState, which: 'left' | 'right'): React.ReactElement => (
    <FlankStat
      key="milpop"
      icon={STAT_ICON.military}
      value={p.live.militaryPop ?? 0}
      side={which}
      tip={tips.militaryPop}
      bare
    />
  )
  const idleStat = (p: PlayerState, which: 'left' | 'right'): React.ReactElement | null =>
    layout.showVillagers ? (
      <FlankStat
        key="idle"
        icon={STAT_ICON.idle}
        value={p.live.idleWorkers ?? 0}
        side={which}
        tip={tips.idleWorkers(p.live.idleWorkers ?? 0)}
        bare
      />
    ) : null
  const fishStat = (p: PlayerState, which: 'left' | 'right'): React.ReactElement | null =>
    showFish && p.live.fishingShips !== undefined ? (
      <FlankStat
        key="fish"
        icon={STAT_ICON.fishing}
        value={p.live.fishingShips}
        side={which}
        tip={tips.fishingShips(p.live.fishingShips)}
        bare
      />
    ) : null
  const caravanStat = (p: PlayerState, which: 'left' | 'right'): React.ReactElement | null =>
    caravansActive && p.live.caravans !== undefined ? (
      <FlankStat
        key="caravans"
        icon={STAT_ICON.caravan}
        value={p.live.caravans}
        side={which}
        tip={tips.caravans(p.live.caravans)}
        bare
      />
    ) : null
  /** The worker row's flank: idle workers and fishing ships as ONE group
   *  hugging the fence — natural widths inside a container spanning both
   *  slots (the tradeGroup arithmetic, so the row still measures like
   *  every other), packed inward: fence, idle count, ships reading
   *  outward — the idlers beside the worker row they qualify. */
  const workerGroup = (p: PlayerState, which: 'left' | 'right'): React.ReactNode => {
    const idle = idleStat(p, which)
    const fish = fishStat(p, which)
    return (
      <span
        style={{
          width: FLANK_W * 2 + 9,
          flexShrink: 0,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 9,
          justifyContent: which === 'left' ? 'flex-end' : 'flex-start'
        }}
      >
        {which === 'left' ? [fish, idle] : [idle, fish]}
      </span>
    )
  }
  /** The trade row's flank: military population and caravans as ONE
   *  group hugging the fence — natural widths inside a container spanning
   *  both slots (so the row still measures like every other), packed
   *  inward: fence, military pop, caravans reading outward. The military
   *  figure sits directly under the army row's total population; the
   *  traders ride one gap outboard. */
  const tradeGroup = (p: PlayerState, which: 'left' | 'right'): React.ReactNode => {
    const mil = militaryPopStat(p, which)
    const caravans = caravanStat(p, which)
    return (
      <span
        style={{
          width: FLANK_W * 2 + 9,
          flexShrink: 0,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 9,
          justifyContent: which === 'left' ? 'flex-end' : 'flex-start'
        }}
      >
        {which === 'left' ? [caravans, mil] : [mil, caravans]}
      </span>
    )
  }

  const rows: React.ReactElement[] = []
  if (layout.showArmyValue !== false) {
    rows.push(
      <PowerBarRow
        key="army"
        icon={STAT_ICON.helmet}
        p1={p1}
        p2={p2}
        v1={p1.live.armyValue}
        v2={p2.live.armyValue}
        partial1={p1.live.armyValuePartial}
        partial2={p2.live.armyValuePartial}
        tip={
          p1.live.armyValuePartial || p2.live.armyValuePartial
            ? tips.armyValuePartial
            : tips.armyValue
        }
        dividerBridge={ROW_GAP}
        flank1={flankPair('left', popStat(p1, 'left'), null)}
        flank2={flankPair('right', popStat(p2, 'right'), null)}
      />
    )
  }
  // Army trade: what each side has DESTROYED, by value — in a 1v1 the two
  // figures are also each other's losses, so one row carries the whole
  // exchange. Grouped under the army-value toggle: it is an army stat —
  // which is also why it stacks directly under the army value, the two
  // army rows together above the worker row.
  if (layout.showArmyValue !== false) {
    rows.push(
      <PowerBarRow
        key="trade"
        icon={STAT_ICON.kills}
        p1={p1}
        p2={p2}
        v1={p1.live.armyValueKilled}
        v2={p2.live.armyValueKilled}
        tip={tips.armyTradeBar}
        dividerBridge={ROW_GAP}
        flank1={tradeGroup(p1, 'left')}
        flank2={tradeGroup(p2, 'right')}
      />
    )
  }
  // The worker row's figure is the one the old villagers pill showed:
  // villager POPULATION (an Atlantean citizen weighs 2, a Kuafu 3),
  // falling back to the game's own villager field — itself a population
  // figure — when the registry could not be weighed. The tooltip speaks
  // BODIES per side in the pill's civ-aware wording, joined "vs.":
  // "10 gatherers, 2 dwarves vs. 7 citizens, 3 hero citizens".
  if (layout.showVillagers) {
    rows.push(
      <PowerBarRow
        key="workers"
        icon={STAT_ICON.villagers}
        p1={p1}
        p2={p2}
        v1={p1.live.villagerPop ?? p1.live.villagers}
        v2={p2.live.villagerPop ?? p2.live.villagers}
        tip={tips.workerBar(workerPhrase(tips, p1), workerPhrase(tips, p2))}
        flank1={workerGroup(p1, 'left')}
        flank2={workerGroup(p2, 'right')}
        dividerBridge={0}
      />
    )
  }
  if (rows.length === 0) return null
  return (
    // Centered rows: the worker row's flanks make it wider than the other
    // two, and left-aligned rows would shove those rows' strips off the
    // worker strip's axis. The flanks are symmetric (both sides show the
    // same stats at the same reserved widths), so centering every row puts
    // all three strips on one column.
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: ROW_GAP }}>
      {rows}
    </div>
  )
}

/** One side of the worker tooltip, by the old villager pill's rules: the
 *  registry HEADCOUNT split into ordinary and special workers with the
 *  civ's own nouns ("10 gatherers, 2 dwarves"), the special part only for
 *  the dual-worker pantheons — the registries hold a zero slot for every
 *  proto, so a Greek player resolves a meaningless 0 that must not show.
 *  Falls back to the population phrasing when the registry can't be read:
 *  no headcount can be divided out of a population figure. */
function workerPhrase(tips: Tips, player: PlayerState): string {
  const live = player.live
  const pantheon = godPantheon(player.majorGod)
  const showSpecial =
    live.specialWorkers !== undefined &&
    (pantheon === 'norse' || pantheon === 'atlantean' || pantheon === 'chinese')
  const special = live.specialWorkers ?? 0
  const heads = live.villagerHeads
  if (heads === undefined)
    return tips.villagerPopulationOnly(live.villagerPop ?? live.villagers ?? 0, pantheon)
  const ordinary = Math.max(0, heads - (showSpecial ? special : 0))
  return tips.villagerCount(ordinary, showSpecial ? special : null, pantheon)
}

/** A small auxiliary stat on a row's outer flank (total population,
 *  fishing ships, trade caravans): icon first, then its figure — the same
 *  reading order as the resource cells, on both sides — with its own
 *  cursor-driven tooltip, like every other readout. A reserved minimum
 *  width with the slack on the outer side keeps a digit gained from
 *  nudging the row's inner block off the shared centre axis. */
function FlankStat(props: {
  icon: IconSet
  value: number | string
  side: 'left' | 'right'
  tip: string
  /** Natural width instead of the FLANK_W slot — for stats grouped
   *  inside a shared container that owns the slot width itself (the
   *  trade row's ships-and-caravans pair). */
  bare?: boolean
  /** Icon box override. The default 17 matches the bar rows' glyphs; the
   *  pop icon's art carries more internal padding than the rest and reads
   *  undersized at that box, so it compensates with a larger one. */
  iconSize?: number
}): React.ReactElement {
  const { icon, value, side, tip } = props
  const iconSize = props.iconSize ?? 17
  const ref = useRef<HTMLSpanElement>(null)
  const hover = useIsOver(ref)
  return (
    <span
      ref={ref}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 3,
        // The shared hard slot width — see FLANK_W.
        ...(props.bare
          ? {}
          : { width: FLANK_W, justifyContent: side === 'left' ? 'flex-end' : 'flex-start' })
      }}
    >
      <img
        src={icon.src}
        srcSet={iconSrcSet(icon)}
        alt=""
        style={{ width: iconSize, height: iconSize, flexShrink: 0, objectFit: 'contain' }}
      />
      <span
        style={{
          color: panel.text,
          opacity: 0.85,
          fontSize: 12,
          fontWeight: 700,
          fontVariantNumeric: 'tabular-nums'
        }}
      >
        {value}
      </span>
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align={side}>
          {tip}
        </PortalTooltip>
      )}
    </span>
  )
}

/** One stat's row: icon, number, the split strip, number, icon — with
 *  optional auxiliary counts on the outer flanks. Unresolved figures
 *  render as zeros (an even 50/50 strip) rather than unmounting the row
 *  — a bar that blinks in when the reader catches up moves every row
 *  under it, which reads worse than a moment of stalemate. */
function PowerBarRow(props: {
  icon: IconSet
  p1: PlayerState
  p2: PlayerState
  v1: number | undefined
  v2: number | undefined
  partial1?: boolean
  partial2?: boolean
  tip: string
  /** Extra outer-flank content, already in reading order (see the worker
   *  row): flank1 renders before the left slot, flank2 after the right. */
  flank1?: React.ReactNode
  flank2?: React.ReactNode
  /** Draw the vertical hairlines that fence the stat block off from the
   *  flanks — one just outward of each glyph column. The value is how far
   *  the segment reaches PAST the row's bottom (the stack's ROW_GAP for
   *  every row but the last), so the per-row segments join into one
   *  unbroken line down the stack. Undefined = no divider. */
  dividerBridge?: number
}): React.ReactElement | null {
  const { icon, p1, p2, tip } = props
  const ref = useRef<HTMLDivElement>(null)
  const hover = useIsOver(ref)
  const v1 = props.v1 ?? 0
  const v2 = props.v2 ?? 0

  // The split: each side's share of the summed value. Two zeros read as a
  // stalemate, not a missing bar.
  const total = v1 + v2
  const leftPct = total > 0 ? (v1 / total) * 100 : 50
  const c1 = deepColor(p1.colorHex) ?? p1.colorHex
  const c2 = deepColor(p2.colorHex) ?? p2.colorHex

  // One side's icon-and-number pair, arranged the way the stock bars
  // arrange theirs: the glyph a fixed step in from the divider — every
  // row's icons land on the same column, stacked directly under each
  // other — then a FLAT-width digit slot with the digits aligned against
  // the bar, slack falling between glyph and digits.
  //
  // Every dimension here is a fixed integer px, twice over. A minWidth
  // the content could exceed let the army row's "10.4k" widen its slot
  // and shove that row's dividers outboard of the other rows' (seen live
  // as misaligned fences); and a fractional width (the old 6ch calc) put
  // the right divider on a different subpixel phase than the left, where
  // it rasterized thinner. The fixed sum keeps the divider spacing at
  // 287.5px — a multiple of 2.5, which every standard canvas scale
  // (×1.2, ×1.6, ×2.4) multiplies to a whole pixel, landing both fences
  // on identical phases.
  const side = (value: number, partial: boolean | undefined, which: 'left' | 'right'): React.ReactElement => {
    const digits = (
      <span
        style={{
          display: 'inline-block',
          minWidth: 38,
          textAlign: which === 'left' ? 'right' : 'left',
          color: panel.text,
          fontSize: 12,
          fontWeight: 700,
          fontVariantNumeric: 'tabular-nums',
          whiteSpace: 'nowrap'
        }}
      >
        {formatValue(value)}
        {/* Same floor marker as the old ARMY pill: units the table cannot
            price make the figure a minimum, and a quietly low number is
            worse than an openly partial one. */}
        {partial && <span style={{ opacity: 0.6 }}>+</span>}
      </span>
    )
    const glyph = (
      <img
        src={icon.src}
        srcSet={iconSrcSet(icon)}
        alt=""
        style={{ width: 17, height: 17, flexShrink: 0, objectFit: 'contain' }}
      />
    )
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 3,
          // The glyph's step off the divider, as PADDING so it is part of
          // the slot's fixed 66px (8 pad + 17 glyph + 3 gap + 38 digit
          // slot) rather than a margin the content could fight.
          ...(which === 'left' ? { paddingLeft: 8 } : { paddingRight: 8 })
        }}
      >
        {which === 'left' ? glyph : digits}
        {which === 'left' ? digits : glyph}
      </span>
    )
  }

  // The fence segment: full row height, stretched past the bottom by the
  // bridge so consecutive rows' segments meet across the gap.
  const divider =
    props.dividerBridge === undefined
      ? null
      : (
          <span
            aria-hidden
            style={{
              // Between the 1px that read too thin and the 2px that read
              // too heavy: 1.5 rasterizes as a soft ~2-physical-px line.
              // Softness is also what keeps the halves matched — an
              // antialiased line hides the half-pixel phase differences
              // that made crisp 1px fences print unevenly.
              width: 1.5,
              flexShrink: 0,
              alignSelf: 'stretch',
              marginBottom: -props.dividerBridge,
              // SOLID light grey, not translucent: an alpha line takes
              // the tint of the art behind it, and over the green panel
              // versus the red one the two fences read as different
              // weights. Solid paint looks the same over both.
              background: '#b8b8b6'
            }}
          />
        )

  return (
    // The OUTER gap spaces the flank stats off the dividers by exactly
    // what the glyphs sit off them on the inside (7 pad + 2 inner gap),
    // so the fence stands centred between its two neighbours. The inner
    // span's own gap is part of the divider-spacing arithmetic (see
    // `side`).
    <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
      {props.flank1}
      {/* The row's own tooltip anchors on the INNER block only — the
          flanks outside the dividers carry their own tips, and one hover
          must never raise two. */}
      <span ref={ref} style={{ display: 'inline-flex', alignItems: 'center', gap: 2, alignSelf: 'stretch' }}>
      {divider}
      {side(v1, props.partial1, 'left')}
      {/* The frame, as the game draws its bars: a thin light line with a
          dark seam outside it and a dark gutter inside, the strip floating
          in the middle. */}
      <div
        style={{
          padding: 2,
          border: '1px solid rgba(190, 210, 210, 0.75)',
          boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.6)',
          background: 'rgba(8, 10, 10, 0.6)',
          borderRadius: 1
        }}
      >
        <div style={{ display: 'flex', width: BAR_W, height: BAR_H }}>
          <div style={{ width: `${leftPct}%`, background: c1, transition: 'width 0.6s ease' }} />
          <div style={{ flex: 1, background: c2 }} />
        </div>
      </div>
      {side(v2, props.partial2, 'right')}
      {divider}
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align="left">
          {tip}
        </PortalTooltip>
      )}
      </span>
      {props.flank2}
    </div>
  )
}
