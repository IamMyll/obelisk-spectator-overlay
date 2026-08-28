import React, { useEffect, useRef, useState } from 'react'
import type { OverlayLayout, PlayerState } from '@obelisk/shared'
import { DEFAULT_LAYOUT, godPantheon, prettyRelicName } from '@obelisk/shared'
import {
  RESOURCE_META,
  STAT_ICON,
  formatValue,
  iconOutline,
  iconSrcSet,
  panel,
  readableOnDark,
  readableOnDarkAlpha,
  scoreFont
} from './theme'
import { RESOURCE_BOX_WIDTH, ResourceStat } from './ResourceStat'
import { CountryFlag } from './CountryFlag'
import { PortalTooltip } from './PortalTooltip'
import { portraitSrc, usePortraitBase } from '../transport/usePortraitBase'
import { useIsOver } from '../transport/useOverlayCursor'
import { useProtoTable } from '../transport/useProtoTable'
import { makeTips } from './tooltips'
import { translator } from '@obelisk/shared'

// Dormant (see OverlayRoot): kept compiling in English until the rebuild.
const TIPS = makeTips(translator('en'))

/**
 * One side of the top bar. `align` mirrors the layout so the two players
 * face the center block. Renders whatever live fields exist; the rest
 * collapse (tier-awareness happens for free).
 */
export function PlayerPanel(props: {
  player: PlayerState
  align: 'left' | 'right'
  layout?: OverlayLayout
  /**
   * Whether ANY player in the match has fishing ships right now. While true,
   * every panel shows its count — a zero next to the opponent's fleet is
   * information; on maps where nobody fishes the stat stays off entirely.
   */
  fishingActive?: boolean
  /** Same cross-player rule as fishing: anyone trading shows the pill on
   *  every panel, so a zero reads as "behind on trade", not clutter. */
  caravansActive?: boolean
}): React.ReactElement {
  const { player, align, fishingActive, caravansActive } = props
  const layout = props.layout ?? DEFAULT_LAYOUT
  const { live } = player
  // The RIGHT panel is laid out in reverse throughout — portrait, identity
  // and both stat rows — so everything on it reads from the player's own
  // edge inward, exactly as the left panel does. That is what puts each
  // player's resources beside their own portrait and their worker block
  // against the center stage; the bar's whole shape depends on it, so it is
  // not a setting.
  const mirror = align === 'right'

  const base = usePortraitBase()
  const src = portraitSrc(base, player.portraitUrl)
  // The player's colour, lifted off the panel's near-black once for every
  // surface that carries it: the rule along the top, the wash beneath the
  // card, the portrait chip and the score. Raw, the game's deep blue and
  // purple sit at ~2:1 here — the rule reads as a dark line and the wash as
  // nothing at all, which is the whole point of the accent lost.
  const accent = readableOnDark(player.colorHex) ?? player.colorHex

  // ONE pill per captured relic, wearing the game's own relic art; hovering
  // names the relic and shows its bonus text (both from the client proto
  // table — the state carries only the relic tech identifiers). A relic
  // still being CARRIED home is in the registry count but has no active
  // tech yet: it shows as a dim generic pill whose tooltip says so.
  const relicNames = live.relicNames ?? []
  const relicCarriedNames = live.relicCarriedNames ?? []
  const relicCarried = Math.max(0, (live.relicCount ?? 0) - relicNames.length - relicCarriedNames.length)
  const relicPills =
    layout.showRelics !== false
      ? [
          ...relicNames.map((n) => <RelicPill key={n} techName={n} base={base} align={align} />),
          ...relicCarriedNames.map((n, i) => (
            <RelicPill key={`carrying-${n}-${i}`} techName={n} carried base={base} align={align} />
          )),
          ...Array.from({ length: relicCarried }, (_, i) => (
            <RelicPill key={`carried-${i}`} base={base} align={align} />
          ))
        ]
      : []

  // Identity is one LINE (name, then god/elo inline) rather than a two-line
  // block: stacked above the stats row it sets the card's height, not its
  // width, which is what keeps the whole bar compact. The portrait sits
  // OUTSIDE this row, spanning both lines.
  const identity = (
    <div
      key="identity"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 7,
        flexDirection: mirror ? 'row-reverse' : 'row',
        minWidth: 0,
        // Stretched to the column's width (the stats row sets it) — the
        // eAPM spacer below needs the full span to push the score out to
        // the panel's INNER edge, beside the center block. Without this the
        // row shrinks to its content and the score sits next to the god
        // name instead.
        alignSelf: 'stretch'
      }}
    >
      <div
        style={{
          fontWeight: 700,
          fontSize: 14,
          whiteSpace: 'nowrap',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          maxWidth: 220,
          color: panel.text
        }}
      >
        {player.name}
      </div>
      {/* Country flag (aomstats code). Bundled PNGs rather than flag emoji:
          Windows/Chromium renders flag emoji as bare letter pairs. */}
      {layout.showProfile && player.profile?.country && (
        <CountryFlag code={player.profile.country} base={base} align={align} />
      )}
      {/* God and ELO, in OUTWARD-IN order — nearest the panel's outer
          edge first. This is a flex row that mirrors like the identity row
          around it, rather than the inline spans it used to be: those did not
          mirror, so the right panel read god → ELO left-to-right, the same
          direction as the left panel, instead of the reflection of it.
          Written in one logical order and reversed by the same `mirror`
          flag, the two sides cannot drift apart again. The aomstats winrate
          was a fourth reading here and is deliberately not shown: it is a
          lifetime figure that says little about the match on screen. It is
          still fetched and still shown in the control window's Players tab
          for the caster. */}
      <div
        style={{
          display: 'flex',
          alignItems: 'baseline',
          gap: 5,
          flexDirection: mirror ? 'row-reverse' : 'row',
          fontSize: 11,
          color: panel.textDim,
          whiteSpace: 'nowrap'
        }}
      >
        {player.majorGod && <span>{player.majorGod}</span>}
        {layout.showProfile && player.profile?.elo !== undefined && (
          <TipPill
            align={align}
            tip={TIPS.elo(player.profile.rank, player.profile.gamesPlayed)}
            style={{ color: panel.gold }}
          >
            {player.profile.elo}
          </TipPill>
        )}
      </div>
      {/* eAPM, standing in the middle of the empty run between the god name
          and the relics-and-score block at the inner corner. The wrapper
          takes ALL the row's free space and centres its one child in it,
          which is also what carries that block out to the panel's inner
          edge — it replaces the auto margin the block used to push itself
          there with, because two mechanisms competing for the same free
          space would leave neither where it wants to be. It never shrinks:
          the name at the outer end ellipsises first. The figure itself comes
          from the recording the game writes, not from memory, so it appears
          a little after the match starts and holds a dash until then — a
          dash means "no figure yet", while 0 is a real reading for a player
          who has done nothing. */}
      <div
        style={{
          flexGrow: 1,
          flexShrink: 0,
          display: 'flex',
          justifyContent: 'center',
          fontSize: 11,
          color: panel.textDim,
          whiteSpace: 'nowrap'
        }}
      >
        <TipPill
          align={align}
          tip={live.eapm === undefined ? TIPS.eapmPending : TIPS.eapm}
          style={{ opacity: 0.75 }}
        >
          eAPM: {live.eapm === undefined ? '—' : Math.round(live.eapm)}
        </TipPill>
      </div>
      {/* The relics captured and the game's own SCORE, as one block at the
          panel's INNER top corner, above the stat rows' own inner blocks
          and beside the center stage. The relics sit immediately OUTWARD
          of the score on both panels — left of it on the left panel, right
          of it on the right — which is the same outward-in reading the stat
          rows use. The pair is carried out here by the eAPM spacer above
          growing into the free space, so it needs no margin of its own. The
          score is relocated from the game's scoreboard, which the
          clean-spectator mod collapses. */}
      {(relicPills.length > 0 || live.score !== undefined) && (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            flexDirection: mirror ? 'row-reverse' : 'row',
            gap: 3
          }}
        >
          {relicPills}
          {/* A hairline between the relics and the score: they are two
              unrelated readings sharing one corner, and without a break the
              relic art reads as part of the number's own pill. Only drawn
              when both sides exist — a rule with nothing on one side of it
              is just a mark. */}
          {relicPills.length > 0 && live.score !== undefined && (
            <span
              aria-hidden
              style={{
                width: 1,
                height: 16,
                flexShrink: 0,
                margin: '0 3px',
                background: RULE
              }}
            />
          )}
          {live.score !== undefined && (
            <TipPill
              align={align}
              tip={TIPS.score}
              style={{
                display: 'inline-flex',
                alignItems: 'center'
              }}
            >
              <span
                style={{
                  color: accent,
                  fontFamily: scoreFont,
                  // Bigger than the 14px name beside it — the score is the
                  // number a viewer looks for, not a caption. lineHeight 1
                  // keeps the taller glyphs from growing the identity row
                  // past the portrait beside it (see PORTRAIT_SIZE).
                  fontSize: 18,
                  lineHeight: 1,
                  fontWeight: 800,
                  letterSpacing: 0.3,
                  fontVariantNumeric: 'tabular-nums',
                  whiteSpace: 'nowrap',
                  // A dark halo, not a drop shadow: the score sits over the
                  // colour wash at the panel's inner edge, and on the OBS
                  // source over whatever the stream's own background is.
                  textShadow: '0 0 3px rgba(0, 0, 0, 0.95), 0 1px 2px rgba(0, 0, 0, 0.8)'
                }}
              >
                {live.score.toLocaleString('en-US')}
              </span>
            </TipPill>
          )}
        </span>
      )}
    </div>
  )

  // Stats are BUILT in one fixed order — the resource columns, then
  // villagers and population — for both players; the mirror flag reverses
  // how the right panel lays that order out, never what is in it.
  // Individual stat elements. Each pill reserves the width of its widest
  // realistic value with the digits LEFT-aligned in the slot, so a gained
  // digit never resizes the pill (see numSlot).
  // The resource row shows current stockpiles or the match totals gathered,
  // per the caster's toggle. Totals fall back to current amounts while the
  // stats tracker hasn't resolved, rather than blanking the row.
  const showGathered = layout.resourceView === 'gathered' && live.resourcesGathered !== undefined
  // Clicking any resource box flips current stockpiles ↔ match totals (the
  // job the resource edge tab used to do). Only where the layout bridge
  // exists — the OBS client renders the boxes as pure display and follows
  // the caster's choice through shared layout state.
  //
  // This gates the CLICK only. The tooltip still speaks its click hint on
  // every surface (see TIPS.resource): the stream shows what the caster
  // sees, so wording must never depend on which surface is drawing.
  const toggleResourceView = window.obelisk
    ? (): void => {
        void window.obelisk!.setLayout({
          ...layout,
          resourceView: layout.resourceView === 'gathered' ? 'current' : 'gathered'
        })
      }
    : undefined
  const resourceStat = (r: (typeof RESOURCE_META)[number]): React.ReactElement => (
    <ResourceStat
      key={r.key}
      icon={r.icon}
      value={showGathered ? live.resourcesGathered?.[r.key] : live.resources?.[r.key]}
      gatherers={live.gatherers?.[r.key]}
      title={showGathered ? TIPS.resourceGathered(r.key) : r.key}
      align={align}
      onToggle={toggleResourceView}
      showingTotals={showGathered}
      width={r.width}
      format={r.format}
    />
  )
  // The four resources in TWO COLUMNS rather than one line: food over
  // wood, gold over favor, taking the leading cell of each of the panel's
  // two stat rows. The pairing is the game's own — the two bulk resources
  // in the first column, the two that buy things in the second — and the
  // boxes are fixed-width, so the lower cell of a column starts at exactly
  // the x of the one above it whichever way the row runs (mirroring
  // reverses both rows identically, so a mirrored panel reads gold-food
  // over favor-wood and the columns still stand).
  //
  // Filtering RESOURCE_META rather than indexing it keeps the palette that
  // module owns as the single list; each row takes its own pair from it in
  // that module's order.
  const resourcesTop = layout.showResources
    ? RESOURCE_META.filter((r) => r.key === 'food' || r.key === 'gold').map(resourceStat)
    : []
  const resourcesBottom = layout.showResources
    ? RESOURCE_META.filter((r) => r.key === 'wood' || r.key === 'favor').map(resourceStat)
    : []
  // Dual-worker civs (Norse dwarves, Atlantean hero citizens, Chinese
  // Kuafu) append their special-worker headcount in parentheses. Gated on
  // the god's PANTHEON, not just on the count resolving: the registries
  // hold a zero slot for every proto, so a Greek or Egyptian player
  // resolves a meaningless 0 that must not show as "(0)".
  const pantheon = godPantheon(player.majorGod)
  const showSpecial =
    live.specialWorkers !== undefined &&
    (pantheon === 'norse' || pantheon === 'atlantean' || pantheon === 'chinese')
  const special = live.specialWorkers ?? 0
  // The tooltip speaks BODIES (wording in tooltips.ts) with the civ's own
  // name for its special workers, while the pill's number is the
  // POPULATION those bodies occupy: an Atlantean pill reading 40 says "20
  // citizens", and a pill reading 50 with 5 Kuafu says "45 villagers, 5
  // Kuafus". Only the unit registry can give a headcount — the game's own
  // villager field is a population figure too (an Atlantean citizen weighs
  // 2, see the signature notes), so nothing can be divided back out of it.
  // The special-worker count is already a headcount, and the registry sum
  // includes those workers, so the ordinary figure is the difference.
  const villagerHeads = live.villagerHeads
  const ordinaryVillagers =
    villagerHeads === undefined ? null : Math.max(0, villagerHeads - (showSpecial ? special : 0))
  const villagers =
    layout.showVillagers && live.villagers !== undefined ? (
      <TipPill
        key="villagers"
        style={pillStyle}
        align={align}
        tip={
          ordinaryVillagers === null
            ? TIPS.villagerPopulationOnly(live.villagerPop ?? live.villagers, pantheon)
            : TIPS.villagerCount(ordinaryVillagers, showSpecial ? special : null, pantheon)
        }
      >
        <img src={STAT_ICON.villagers.src} srcSet={iconSrcSet(STAT_ICON.villagers)} alt="" style={pillIconStyle} />
        {/* The number is villager POPULATION (an Atlantean citizen is 2, a
            Kuafu 3), falling back to the headcount when the registry could
            not be weighed; the tooltip keeps speaking headcounts. */}
        <span style={numSlot('3ch')}>{live.villagerPop ?? live.villagers}</span>
      </TipPill>
    ) : null
  // Rendered on EVERY panel while at least one player has ships (so a zero
  // reads as "behind on water", not as clutter); on maps where nobody fishes
  // the stat never appears at all.
  // Idle economy: how many workers stand around right now. The number goes
  // red when nonzero — idle workers ARE the story for a caster — and sits
  // dim at 0. Bundled under the villagers toggle: it is an economy stat.
  const idleWorkers =
    layout.showVillagers && live.idleWorkers !== undefined ? (
      <TipPill key="idle" style={pillStyle} align={align} tip={TIPS.idleWorkers(live.idleWorkers)}>
        <img src={STAT_ICON.idle.src} srcSet={iconSrcSet(STAT_ICON.idle)} alt="" style={pillIconStyle} />
        <span
          style={{
            ...numSlot('2ch'),
            color: live.idleWorkers > 0 ? '#f87171' : undefined,
            opacity: live.idleWorkers > 0 ? 1 : 0.55
          }}
        >
          {live.idleWorkers}
        </span>
      </TipPill>
    ) : null
  // Worker EFFICIENCY: trailing food+wood+gold per minute per worker (see
  // state/efficiencyTracker.ts). An outcome measure — walking, fleeing and
  // idling all drag it — worded like ARMY: a label, since no icon says
  // "efficiency". Bundled under the villagers toggle: it is an economy stat.
  const efficiency =
    layout.showVillagers && live.workerEfficiency !== undefined ? (
      <TipPill key="eff" style={pillStyle} align={align} tip={TIPS.workerEfficiency}>
        <span style={statLabelStyle}>EFF</span>
        <span style={numSlot('2ch')}>{Math.round(live.workerEfficiency)}</span>
      </TipPill>
    ) : null
  // MAP CONTROL: territory by buildings (state/mapControl.ts). A label
  // pill like EFF — no icon says "territory". Present whenever the
  // derivation ran; there is nothing to toggle separately from the stats
  // row it rides in.
  const mapControl =
    live.mapControlPct !== undefined ? (
      <TipPill key="map" style={pillStyle} align={align} tip={TIPS.mapControl}>
        <span style={statLabelStyle}>MAP</span>
        <span style={numSlot('3ch')}>{live.mapControlPct}%</span>
      </TipPill>
    ) : null
  // ARMY EFFICIENCY: army value killed ÷ army value lost (military units
  // only — razed buildings and hunted wildlife are not trades; see
  // valueMilitaryKills). Both sides come from the same per-proto kill
  // arrays, so they fail the same way. Green above 1 (winning the trades),
  // red below, capped at 10 so one early snipe cannot flash an absurd
  // number. Everything from a ten-to-one trade upward reads the same "10":
  // past that the exact figure says nothing a caster can use, and the pill
  // has three characters to say it in.
  //
  // Every case is a number; the pill never shows a dash. Army traded away
  // with nothing killed back is 0 in the same red the rest of the sub-1
  // range wears, and kills with nothing lost divides by zero to Infinity,
  // which the cap turns into the green 10 a rout deserves. Before the
  // first trade, 0/0 is 0 too — but drawn dim and uncoloured, because
  // "nothing has happened yet" is not the rout that a red 0 claims.
  //
  // Zero alone drops the decimal place. The two ends of the scale are flat
  // ("0", "10") and only the range between them is written to a tenth,
  // which is the only place a tenth distinguishes anything.
  const armyTraded = (live.armyValueKilled ?? 0) > 0 || (live.armyValueDied ?? 0) > 0
  const armyEffRatio =
    live.armyValueKilled !== undefined && live.armyValueDied !== undefined
      ? live.armyValueDied > 0
        ? Math.round((live.armyValueKilled / live.armyValueDied) * 10) / 10
        : live.armyValueKilled > 0
          ? Infinity
          : 0
      : null
  const armyEff =
    live.armyValueKilled !== undefined && live.armyValueDied !== undefined ? (
      <TipPill
        key="armyEff"
        style={pillStyle}
        align={align}
        tip={TIPS.armyEff(live.armyValueKilled, live.armyValueDied)}
      >
        <span style={statLabelStyle}>ARMY TRADE</span>
        <span
          style={{
            ...numSlot('3ch'),
            color:
              armyEffRatio === null || !armyTraded
                ? undefined
                : armyEffRatio > 1
                  ? '#4ade80'
                  : armyEffRatio < 1
                    ? '#f87171'
                    : undefined,
            opacity: armyTraded ? 1 : 0.55
          }}
        >
          {armyEffRatio === null || armyEffRatio === 0
            ? '0'
            : armyEffRatio >= 10
              ? '10'
              : armyEffRatio.toFixed(1)}
        </span>
      </TipPill>
    ) : null
  const fishing =
    layout.showFishing && fishingActive && live.fishingShips !== undefined ? (
      <TipPill key="fishing" style={pillStyle} align={align} tip={TIPS.fishingShips(live.fishingShips)}>
        <img src={STAT_ICON.fishing.src} srcSet={iconSrcSet(STAT_ICON.fishing)} alt="" style={pillIconStyle} />
        <span style={numSlot('2ch')}>{live.fishingShips}</span>
      </TipPill>
    ) : null
  // Trade caravans, by the fishing pill's cross-player rule: one trader
  // anywhere puts the count on every panel, and a zero says "behind on
  // trade" rather than nothing.
  const caravans =
    caravansActive && live.caravans !== undefined ? (
      <TipPill key="caravans" style={pillStyle} align={align} tip={TIPS.caravans(live.caravans)}>
        <img src={STAT_ICON.caravan.src} alt="" style={pillIconStyle} />
        <span style={numSlot('2ch')}>{live.caravans}</span>
      </TipPill>
    ) : null
  // Standing town centers, by the game's own AbstractTownCenter tag. Always
  // on while readable — every player starts with one, and the number going
  // RED at zero is the headline state (they have no town center left).
  const settlements =
    layout.showSettlements !== false && live.settlements !== undefined ? (
      <TipPill
        key="settlements"
        style={pillStyle}
        align={align}
        tip={TIPS.settlements(live.settlements, live.villageCenters ?? 0)}
      >
        <img src={STAT_ICON.settlements.src} alt="" style={pillIconStyle} />
        <span
          style={{
            ...numSlot('2ch'),
            color: live.settlements === 0 ? '#f87171' : undefined
          }}
        >
          {live.settlements}
        </span>
      </TipPill>
    ) : null
  const population =
    layout.showPop && (live.pop !== undefined || live.popCap !== undefined) ? (
      <TipPill key="pop" style={pillStyle} align={align} tip={TIPS.population}>
        <img src={STAT_ICON.pop.src} srcSet={iconSrcSet(STAT_ICON.pop)} alt="" style={pillIconStyle} />
        <span style={numSlot('7.5ch')}>
          {live.pop ?? '—'}
          <span style={{ opacity: 0.55 }}>/{live.popCap ?? '—'}</span>
        </span>
      </TipPill>
    ) : null
  // Army VALUE: pop says how much of the cap an army occupies, value says
  // what was spent to field it, which is the number that separates a cheap
  // mass from a myth-unit push.
  // A word rather than an icon — the military glyph is already taken by the
  // pill beside it, and two of the same icon reads as one stat twice.
  const armyValue =
    layout.showArmyValue !== false && live.armyValue !== undefined ? (
      <TipPill
        key="armyValue"
        style={pillStyle}
        align={align}
        tip={live.armyValuePartial ? TIPS.armyValuePartial : TIPS.armyValue}
      >
        <span style={statLabelStyle}>ARMY</span>
        {/* A trailing + when some units could not be priced: the number is a
            floor, and a quietly low figure is worse than an openly partial
            one. 5ch holds the usual widest form ("23.4k"); the rare partial
            "+" widens the pill instead of being reserved for. */}
        <span style={{ ...numSlot('5ch'), color: panel.gold }}>
          {formatArmyValue(live.armyValue)}
          {live.armyValuePartial && <span style={{ opacity: 0.6 }}>+</span>}
        </span>
      </TipPill>
    ) : null
  // No ECO pill: the economy value still exists (the chart panel's Eco tab
  // charts it) but the bar shows only the army figure — the eco number on
  // the bar was removed by preference.
  // WORKER deaths, back on the bar by preference (the unit-deaths twin
  // stays off). The figure comes from the registry-delta lossTracker, so
  // it counts every way a worker can leave the world — raids, boars and
  // wolves, tower fire, the delete key, an Aztec temple sacrifice — not
  // just what the opponent's kill counter credits. Workers means what the
  // EFF pill means by it: villagers, fishing ships and caravans, so a boat
  // sunk off the shoreline shows here the way a raided villager does. The
  // NUMBER is the POPULATION the dead occupied, matching the villager
  // pill's unit; the tooltip splits the headcounts the way that pill's
  // does. The villager icon plus a LOST label keeps the pair from reading
  // as duplicates; 0 is shown dim — "not raided yet" is information.
  const lostPop = live.workersLostPop ?? live.villagersLostPop ?? live.villagersLost ?? 0
  const lostSpecial = showSpecial ? (live.specialWorkersLost ?? 0) : 0
  // Clay Peasants are excluded from this pill entirely, by preference:
  // they weigh 0 pop (so the number never counted them) and the tooltip's
  // headcount subtracts them to match. Pantheon-gated like the specials.
  const lostClay = pantheon === 'chinese' ? (live.clayWorkersLost ?? 0) : 0
  const lostOrdinary = Math.max(0, (live.villagersLost ?? 0) - lostSpecial - lostClay)
  const lostFishingShips = live.fishingShipsLost ?? 0
  const lostCaravans = live.caravansLost ?? 0
  const villagerDeaths =
    live.villagersLost !== undefined ? (
      <TipPill
        key="villagerDeaths"
        style={pillStyle}
        align={align}
        tip={TIPS.workersLost(
          lostOrdinary,
          showSpecial ? lostSpecial : null,
          pantheon,
          lostFishingShips,
          lostCaravans
        )}
      >
        <img src={STAT_ICON.villagers.src} srcSet={iconSrcSet(STAT_ICON.villagers)} alt="" style={pillIconStyle} />
        <span style={statLabelStyle}>LOST</span>
        <span
          style={{
            ...numSlot('3ch'),
            color: lostPop > 0 ? '#f87171' : undefined,
            opacity: lostPop > 0 ? 1 : 0.55
          }}
        >
          {lostPop}
        </span>
      </TipPill>
    ) : null
  // Military POPULATION, back on the bar by preference: unit-weighted the
  // way every population figure here is (a berserk counts 2), read from
  // the same economy record as the villager figure it mirrors.
  const militaryPop =
    live.militaryPop !== undefined ? (
      <TipPill
        key="militaryPop"
        style={pillStyle}
        align={align}
        tip={TIPS.militaryPop}
      >
        <img src={STAT_ICON.military.src} srcSet={iconSrcSet(STAT_ICON.military)} alt="" style={pillIconStyle} />
        <span style={numSlot('3ch')}>{live.militaryPop}</span>
      </TipPill>
    ) : null
  // Both panels read outside-in: each row runs in identical order toward
  // the center on both sides, unless the Layout tab's mirror is on, which
  // reverses the right panel so the two face each other. In-game score is
  // deliberately not shown on the stat rows: it has its own slot at the
  // panel's inner top corner. (The age chip lived here once; removed — the
  // game's HUD already shows each player's age.)
  // Row 1 carries TWO groups pinned to opposite ends of the card, not one
  // flowing line: the resource column stays out at the player's own edge
  // beside the portrait, and the worker block is pushed all the way in,
  // against the center stage. The four worker stats are the ones a caster
  // reads as a set — what the workforce is, how hard it is working, what it
  // has cost — so they sit together where both players' sets meet, one on
  // each side of the logo, rather than trailing off into the resources.
  // A pill block reverses with the row, so its own cells face the center
  // like everything else on the right panel.
  const pillGroupStyle: React.CSSProperties = {
    display: 'inline-flex',
    flexDirection: mirror ? 'row-reverse' : 'row',
    gap: 3
  }
  // The resource pair does NOT: food reads before gold and wood before
  // favor on both panels, left to right, even though the pair as a whole
  // moves to the right panel's outer edge. Reversing them would flip the
  // reading order of a stack a caster learns once, for no gain — the
  // columns are what carry the meaning here, not the direction.
  const resourceGroupStyle: React.CSSProperties = {
    display: 'inline-flex',
    flexDirection: 'row',
    gap: RESOURCE_CELL_GAP
  }
  // The resource pair with a hairline closing it off on the INNER side —
  // one rule down the card separating what a player HAS STOCKPILED from
  // everything measured about their play. `bridge` extends the rule 3px
  // past its row to cover the gap to the next one, so the two rows' halves
  // meet as a single unbroken line rather than a dashed pair. The wrapper
  // reverses with the panel, which is what puts the rule inboard of the
  // pair on the right panel too; the pair itself never reverses.
  const resourceEnd = (cells: React.ReactElement[], bridge: boolean): React.ReactElement => (
    <span
      style={{
        display: 'inline-flex',
        flexDirection: mirror ? 'row-reverse' : 'row',
        alignItems: 'stretch',
        gap: RESOURCE_RULE_GAP
      }}
    >
      <span style={resourceGroupStyle}>{cells}</span>
      {cells.length > 0 && (
        <span
          aria-hidden
          style={{
            width: 1,
            flexShrink: 0,
            alignSelf: 'stretch',
            ...(bridge ? { marginBottom: -ROW_SPLIT } : {}),
            background: RULE
          }}
        />
      )}
    </span>
  )
  // Order as read from the outer edge inward: town centers, lost, idle,
  // efficiency, caravans, fishing, workers. The worker HEADCOUNT ends up
  // nearest the center stage, with the stats that qualify it ranged back
  // toward the resources and the settlement count leading the block.
  const workerCells = [mapControl, settlements, villagerDeaths, idleWorkers, efficiency, caravans, fishing, villagers].filter(
    Boolean
  )
  const workerGroup = workerCells.length ? (
    // Centered against the row's height, which the resource cells set —
    // the same trick pillStyle uses, so the pill icons line up with the
    // resource icons rather than riding above them.
    <span key="workers" style={{ ...pillGroupStyle, alignSelf: 'center' }}>
      {workerCells}
    </span>
  ) : null
  // The SECOND stats row's inner block, read from the outer edge inward:
  // the total population, then the three army figures ending on military
  // population nearest the center stage — so the row runs from what a
  // player HAS to what they are fighting with.
  // Row 2 carries the lower half of the resource columns at its OUTER end
  // (wood under food, favor under gold) and this block at its inner one,
  // the same shape as row 1. Rendered only when something in it resolves,
  // so panels keep their height until then. (The relics moved up beside
  // the score; the upgrades have their own panel — see UpgradesPanel.)
  const holdingsCells = [population, armyEff, armyValue, militaryPop].filter(Boolean)
  const holdingsGroup = holdingsCells.length ? (
    <span key="holdings" style={{ ...pillGroupStyle, alignSelf: 'center' }}>
      {holdingsCells}
    </span>
  ) : null

  const statsRowStyle: React.CSSProperties = {
    display: 'flex',
    // The resource cells set the row's height and pin to the top; the
    // pills CENTER themselves against it (pillStyle's alignSelf), so their
    // icons line up with the resource icons — which sit at their cells'
    // vertical middle. The cells are one line now (icon, gatherer box,
    // amount), so the two heights are close and centering moves the pills
    // barely a pixel; with resources hidden it is a no-op.
    alignItems: 'flex-start',
    gap: 3,
    // The RIGHT panel's rows reverse so the two players' stats face each
    // other (food gold / gold food). BOTH rows reverse, which is what keeps
    // the resource columns standing. The element order never changes — only
    // the direction it is laid out in — so every readout keeps its icon
    // before its number.
    flexDirection: mirror ? 'row-reverse' : 'row'
  }
  const stats = (
    // Stretched to the card's width (whichever row is longer sets it) so
    // space-between has a span to work across: the resource group holds the
    // outer end, the worker group the inner one. The resource group is
    // rendered even when the layout hides the resources — an empty box at
    // the outer end is what keeps the worker group pinned inward, where
    // one lone child would otherwise fall back to the start.
    <div
      key="stats"
      style={{ ...statsRowStyle, alignSelf: 'stretch', justifyContent: 'space-between' }}
    >
      {resourceEnd(resourcesTop, true)}
      {workerGroup}
    </div>
  )
  const stats2 =
    resourcesBottom.length || holdingsGroup ? (
      // Pinned to both ends exactly as row 1 is, and for the same two
      // reasons: wood and favor must stay directly under food and gold at
      // the outer edge, and the pills must meet their row-1 neighbours
      // against the center stage rather than trailing off mid-card.
      <div
        key="stats2"
        style={{ ...statsRowStyle, alignSelf: 'stretch', justifyContent: 'space-between' }}
      >
        {resourceEnd(resourcesBottom, false)}
        {holdingsGroup}
      </div>
    ) : null

  return (
    // Portrait on the OUTER edge spanning both lines, with the two stacked
    // text lines (identity above stats) beside it. The stats row still sets
    // the card's width, which keeps the whole bar compact.
    <div
      style={{
        display: 'flex',
        flexDirection: mirror ? 'row-reverse' : 'row',
        alignItems: 'center',
        gap: 8,
        padding: '4px 8px',
        borderTop: `3px solid ${accent}`,
        background: `linear-gradient(${mirror ? '270deg' : '90deg'}, ${readableOnDarkAlpha(player.colorHex, 0.22)}, transparent 34%)`
      }}
    >
      <PlayerPortrait player={player} src={src} />
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          alignItems: mirror ? 'flex-end' : 'flex-start',
          gap: ROW_GAP
        }}
      >
        {identity}
        {stats}
        {/* The rule between the stat rows. It starts AT the vertical one and
            runs inward, leaving the resource block unruled: food over wood
            and gold over favor are two halves of one column each, and a line
            drawn through them would cut the pairs the columns exist to make.
            Where the two rules meet they form a tee, the vertical carrying
            on down past it. The spacer is measured from the box width and
            the two gaps the end-cap is built from, so it cannot drift; with
            resources hidden it is zero and the rule spans the card. */}
        {stats2 && (
          <div
            aria-hidden
            style={{
              alignSelf: 'stretch',
              display: 'flex',
              flexDirection: mirror ? 'row-reverse' : 'row'
            }}
          >
            <span style={{ width: resourceBlockWidth(resourcesTop.length), flexShrink: 0 }} />
            <span style={{ flex: 1, height: 1, background: RULE }} />
          </div>
        )}
        {stats2}
      </div>
    </div>
  )
}

/**
 * One captured relic: the game's own relic art in a pill, with a portaled
 * hover tooltip naming the relic and quoting its rollover text (what the
 * bonus is). `techName` absent means a relic the registry counts but whose
 * tech has not fired — still being carried home — drawn dim with a tooltip
 * that says so. Hover comes from the polled cursor, like the unit chips':
 * the overlay canvas is click-through and receives no mouse events.
 */
function RelicPill(props: {
  techName?: string
  /** Named but not yet garrisoned: the relic manager knows which relic is on someone's back. */
  carried?: boolean
  base: string
  align: 'left' | 'right'
}): React.ReactElement {
  const { techName, carried, base, align } = props
  const ref = useRef<HTMLSpanElement>(null)
  const hover = useIsOver(ref)
  const table = useProtoTable()
  const [broken, setBroken] = useState(false)
  const entry = techName ? table?.relics?.[techName] : undefined
  // The localised name first; the CamelCase splitter covers a table that
  // predates relic entries rather than leaving the tooltip headless.
  const label = techName ? (entry?.label ?? prettyRelicName(techName)) : 'Relic'
  return (
    <span ref={ref} style={{ ...pillStyle, padding: '1px 4px', opacity: techName && !carried ? 1 : 0.55 }}>
      {entry?.icon && !broken ? (
        // The game's relic art is full-square, not a glyph cutout — no
        // outline filter, just a slight rounding to sit in the pill.
        <img
          src={`${base}/unit-icons/${entry.icon}`}
          alt=""
          onError={() => setBroken(true)}
          style={{ width: 18, height: 18, objectFit: 'contain', borderRadius: 3, flexShrink: 0 }}
        />
      ) : (
        <img src={STAT_ICON.relic.src} alt="" style={pillIconStyle} />
      )}
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align={align}>
          <div style={{ fontWeight: 700, fontSize: 13, color: panel.gold }}>
            {label}
            {carried && <span style={{ opacity: 0.75, fontWeight: 400 }}> (being carried)</span>}
          </div>
          {techName ? (
            entry?.description && (
              <div style={{ whiteSpace: 'normal', maxWidth: 240, opacity: 0.85 }}>{entry.description}</div>
            )
          ) : (
            <div style={{ whiteSpace: 'normal', maxWidth: 240, opacity: 0.7 }}>
              Being carried — not yet garrisoned in a temple.
            </div>
          )}
        </PortalTooltip>
      )}
    </span>
  )
}

/** The portrait chip's edge. It spans both text lines on the card's outer
 *  edge, so it is the one element that can set the card's height on its own:
 *  in a reduced layout with a single stats row, this is how tall the card
 *  gets. */
const PORTRAIT_SIZE = 56

/**
 * The player's face slot: full card height on the outer edge. Renders the
 * caster-configured portrait image when one exists (and loads); otherwise
 * initials on the player color.
 */
function PlayerPortrait({ player, src }: { player: PlayerState; src?: string }): React.ReactElement {
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  const initial = (player.majorGod ?? player.name).slice(0, 2)
  return (
    <div
      style={{
        width: PORTRAIT_SIZE,
        height: PORTRAIT_SIZE,
        // Radius and initials are measured from the chip, so a bigger face
        // keeps the same corner softness and the same two letters filling it.
        borderRadius: Math.round(PORTRAIT_SIZE * 0.14),
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontWeight: 800,
        fontSize: Math.round(PORTRAIT_SIZE * 0.34),
        color: '#0c101c',
        // The lifted colour again: the initials are near-black, so a raw
        // deep blue ground left them unreadable on their own chip.
        background: `radial-gradient(circle at 30% 30%, #fff3, transparent), ${readableOnDark(player.colorHex)}`,
        border: `2px solid ${panel.border}`,
        overflow: 'hidden'
      }}
    >
      {src && !failed ? (
        <img
          src={src}
          alt=""
          onError={() => setFailed(true)}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      ) : (
        initial
      )}
    </div>
  )
}

const pillIconStyle: React.CSSProperties = {
  // 18px CSS in a box the icons overfill at 2x DPI — the assets are the 4K
  // UI cache's variants (double the base-cache resolution) precisely so
  // high-DPI screens don't upscale them into mush.
  width: 18,
  height: 18,
  // Non-square glyphs (the 40×34 civilian icon) letterbox instead of
  // stretching.
  objectFit: 'contain',
  flexShrink: 0,
  filter: iconOutline
}

/** Word in place of an icon, for the stats whose glyph would be ambiguous. */
/** The hairline the card's two rules are drawn in — the vertical one
 *  closing off the resources and the horizontal one between the stat rows.
 *  One value, because the two cross and a mismatch reads as a mistake. */
const RULE = 'rgba(255, 255, 255, 0.22)'

/** The stacked column's gap. The horizontal rule sits in its own slot
 *  between the rows, so the space they are actually separated by is
 *  gap + 1 + gap — which is exactly how far the vertical rule has to reach
 *  to stay unbroken across the crossing (see resourceEnd's `bridge`). */
const ROW_GAP = 3
const ROW_SPLIT = ROW_GAP * 2 + 1

/** The gaps the resource end-cap is built from: between the two boxes, and
 *  between the pair and the rule that closes it off. */
const RESOURCE_CELL_GAP = 3
const RESOURCE_RULE_GAP = 7

/** How far the resource block reaches from the card's outer edge, up to and
 *  including the space before its rule — so the horizontal rule between the
 *  stat rows knows where to start. Zero cells means no block and no rule to
 *  start at. */
function resourceBlockWidth(cells: number): number {
  if (cells <= 0) return 0
  return cells * RESOURCE_BOX_WIDTH + (cells - 1) * RESOURCE_CELL_GAP + RESOURCE_RULE_GAP
}

const statLabelStyle: React.CSSProperties = {
  fontSize: 9,
  fontWeight: 800,
  letterSpacing: 0.6,
  opacity: 0.5
}

const pillStyle: React.CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  // Centered against the row rather than pinned to its top, so a pill's
  // icon sits level with the resource icons (see statsRowStyle).
  alignSelf: 'center',
  gap: 3,
  padding: '1px 5px',
  borderRadius: 10,
  background: 'rgba(255,255,255,0.07)',
  fontSize: 12,
  fontWeight: 600,
  color: '#eceae2',
  whiteSpace: 'nowrap',
  fontVariantNumeric: 'tabular-nums'
}

/**
 * A reserved-width slot for a pill's number, sized in `ch` (≈ one tabular
 * digit) for the widest realistic value, so a number gaining a digit
 * changes NOTHING about the pill's geometry — pills never resize, icons
 * never shift, and the fit pass never reshuffles the bar mid-match.
 * LEFT-aligned so the digits hug the icon; the reserved (possibly empty)
 * space trails on the right, where it reads as pill padding (minWidth, so
 * an over-wide value still shows whole rather than clipping).
 */
function numSlot(width: string): React.CSSProperties {
  return {
    display: 'inline-block',
    minWidth: width,
    textAlign: 'left',
    whiteSpace: 'nowrap'
  }
}

// The pill's slot has to hold the value's widest form — see theme.ts's
// formatValue, shared with the chart panel's axis.
const formatArmyValue = formatValue

/**
 * A stat pill with a cursor-driven tooltip. Native `title` popups need the
 * window to receive real mouse events, which the click-through overlay only
 * does while a caster control happens to be hovered — so pills showed their
 * help "sometimes". Every pill rides the polled cursor instead, the way the
 * relic pills always did.
 */
function TipPill(props: {
  tip: React.ReactNode
  align: 'left' | 'right'
  style?: React.CSSProperties
  children: React.ReactNode
}): React.ReactElement {
  const ref = useRef<HTMLSpanElement>(null)
  const hover = useIsOver(ref)
  return (
    <span ref={ref} style={props.style}>
      {props.children}
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align={props.align}>
          {props.tip}
        </PortalTooltip>
      )}
    </span>
  )
}

