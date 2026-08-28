import React, { useEffect, useRef, useState } from 'react'
import type { OverlayLayout, PlayerState } from '@obelisk/shared'
import { godPantheon, prettyRelicName } from '@obelisk/shared'
import { STAT_ICON, deepColor, iconSrcSet, panel } from './theme'
import { MapControlIcon } from './icons'
import { portraitSrc, usePortraitBase } from '../transport/usePortraitBase'
import { useProtoTable } from '../transport/useProtoTable'
import { CountryFlag } from './CountryFlag'
import { PortalTooltip } from './PortalTooltip'
import { useIsOver } from '../transport/useOverlayCursor'
import { useTips } from './tooltips'
import { useT } from './i18n'
import avatarBorder from './assets/avatar_border.png'

/**
 * One player's identity card, sitting where the game's god-power stacks
 * used to (the clean-spectator mod moves those down to make the room).
 *
 * The card's BACKDROP is not drawn here: the mod adds it in
 * HUD_SpectatorBase.xaml — the upper half of the player's own panel art at
 * native size, tucked under the main panel. This component overlays that
 * backdrop with Obelisk's content: the player avatar in the game's own
 * highlight frame (`postgame/highlights/highlight_icon_border`, the thin
 * gold square the postgame highlight icons wear), with room beside it for
 * the stat block still to come.
 *
 * Geometry, design grid (see SpectatorResources for the mapping): each
 * card's INNER edge sits against its side's panel art (x 555 left, 1365
 * right), top flush with the screen. The mod's backdrop is 375×84 — the
 * UPPER HALF of the art at native size — with 25px tucked under the main
 * panel, so this stage covers the VISIBLE 350 of it.
 */
export const SPEC_CARD_W = 350
export const SPEC_CARD_H = 84
/** Design x of each card's inner edge: the panel art's outer edge. */
export const SPEC_CARD_INNER_X = 555

/** The avatar's edge. The card is 84 tall, but the backdrop art's usable
 *  interior is shallower than its box — this keeps the frame comfortably
 *  inside the painted panel. */
const AVATAR_SIZE = 58

export function SpectatorPlayerCard(props: {
  player: PlayerState
  side: 'left' | 'right'
  layout: OverlayLayout
}): React.ReactElement {
  const { player, side, layout } = props
  const base = usePortraitBase()
  const t = useT()
  const tips = useTips()
  const src = portraitSrc(base, player.portraitUrl)
  // Same fallback contract as the old bar's portrait chip: a configured
  // image when it exists and loads, otherwise initials on the player
  // colour (lifted — near-black initials need the light ground).
  const [failed, setFailed] = useState(false)
  useEffect(() => setFailed(false), [src])
  const initial = (player.majorGod ?? player.name).slice(0, 2)
  const live = player.live

  // The worker-loss split, by the old LOST pill's rules: the figure is the
  // POPULATION the dead occupied; the tooltip speaks headcounts with the
  // civ's own nouns, specials only for the dual-worker pantheons, and Clay
  // Peasants excluded entirely (they weigh 0 pop).
  const pantheon = godPantheon(player.majorGod)
  const showSpecial =
    live.specialWorkers !== undefined &&
    (pantheon === 'norse' || pantheon === 'atlantean' || pantheon === 'chinese')
  const lostPop = live.workersLostPop ?? live.villagersLostPop ?? live.villagersLost ?? 0
  const lostSpecial = showSpecial ? (live.specialWorkersLost ?? 0) : 0
  const lostClay = pantheon === 'chinese' ? (live.clayWorkersLost ?? 0) : 0
  const lostOrdinary = Math.max(0, (live.villagersLost ?? 0) - lostSpecial - lostClay)

  // The relic ledger: every captured relic with the game's own art and
  // rollover text, all in ONE tooltip on the cell (the old bar drew a pill
  // per relic; the card has one cell, so the roster moves into its tip).
  // Relics still being CARRIED home have no active tech yet — they count,
  // and the tip says where they are.
  const table = useProtoTable()
  const relicNames = live.relicNames ?? []
  const relicCount = live.relicCount ?? relicNames.length
  // Carried relics named by the relic manager, when the provider reads it;
  // any owned beyond those (an older config) stay the generic rows.
  const relicCarriedNames = live.relicCarriedNames ?? []
  const relicCarried = Math.max(0, relicCount - relicNames.length - relicCarriedNames.length)
  const relicTip = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 7, maxWidth: 270 }}>
      {relicCount === 0 && <span>{t('relics.none')}</span>}
      {relicNames.map((n) => {
        const entry = table?.relics?.[n]
        return (
          <div key={n} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            {/* The game's relic art is full-square — no outline filter,
                just the rounding the old pills used. */}
            {entry?.icon && (
              <img
                src={`${base}/unit-icons/${entry.icon}`}
                alt=""
                style={{ width: 28, height: 28, objectFit: 'contain', borderRadius: 4, flexShrink: 0 }}
              />
            )}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 12, color: panel.gold }}>
                {entry?.label ?? prettyRelicName(n)}
              </div>
              {entry?.description && (
                <div style={{ whiteSpace: 'normal', fontSize: 11, opacity: 0.85 }}>
                  {entry.description}
                </div>
              )}
            </div>
          </div>
        )
      })}
      {/* Relics still being carried, named: the game's relic manager knows
          every relic unit's identity from placement, so the row shows the
          relic and its bonus with a "being carried" tag — the bonus starts
          once it is garrisoned. */}
      {relicCarriedNames.map((n, i) => {
        const entry = table?.relics?.[n]
        return (
          <div key={`carried-${n}-${i}`} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', opacity: 0.85 }}>
            {entry?.icon ? (
              <img
                src={`${base}/unit-icons/${entry.icon}`}
                alt=""
                style={{ width: 28, height: 28, objectFit: 'contain', borderRadius: 4, flexShrink: 0 }}
              />
            ) : (
              <img
                src={STAT_ICON.relic.src}
                alt=""
                style={{ width: 28, height: 28, objectFit: 'contain', borderRadius: 4, flexShrink: 0 }}
              />
            )}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 12, color: panel.gold }}>
                {entry?.label ?? prettyRelicName(n)}{' '}
                <span style={{ opacity: 0.75, fontWeight: 400 }}>{t('relics.carried')}</span>
              </div>
              {entry?.description && (
                <div style={{ whiteSpace: 'normal', fontSize: 11, opacity: 0.85 }}>{entry.description}</div>
              )}
            </div>
          </div>
        )
      })}
      {/* Carried relics the provider could not name (a config without the
          relic manager): the generic reliquary art, and the tip says why. */}
      {Array.from({ length: relicCarried }, (_, i) => (
        <div key={`carried-${i}`} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', opacity: 0.8 }}>
          <img
            src={STAT_ICON.relic.src}
            alt=""
            style={{ width: 28, height: 28, objectFit: 'contain', borderRadius: 4, flexShrink: 0 }}
          />
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 700, fontSize: 12, color: panel.gold }}>
              Relic <span style={{ opacity: 0.75, fontWeight: 400 }}>{t('relics.carried')}</span>
            </div>
            <div style={{ whiteSpace: 'normal', fontSize: 11, opacity: 0.85 }}>
              Being carried home — not yet garrisoned in a temple, so which
              relic it is (and its bonus) is not revealed yet.
            </div>
          </div>
        </div>
      ))}
    </div>
  )

  // The compact stat cells, each the old pill's data and tooltip in card
  // dress. Icon before number on BOTH sides, like the pills — only the
  // cluster's position mirrors, never its reading order.
  const stats: React.ReactNode[] = []
  // Zero included: an unresolved count shows as 0 rather than dropping
  // the cell and reshuffling the grid mid-match. (An ACTUAL zero is the
  // cell's loudest reading anyway — no town centers left.)
  if (layout.showSettlements !== false) {
    stats.push(
      <StatCell
        key="tc"
        side={side}
        icon={STAT_ICON.settlements}
        tip={tips.settlements(live.settlements ?? 0, live.villageCenters ?? 0)}
        value={live.settlements ?? 0}
      />
    )
  }
  // Always on, zero included: "no relics yet" is a reading of its own,
  // and a cell that appears only on the first capture would reshuffle the
  // grid mid-match.
  if (layout.showRelics !== false) {
    stats.push(
      <StatCell
        key="relics"
        side={side}
        icon={STAT_ICON.relic}
        tip={relicTip}
        value={relicCount}
      />
    )
  }
  // Map control, in the slot worker efficiency held (that cell is hidden by
  // preference; the tracker still runs for the chart). Zero included: an
  // unresolved share shows as 0% rather than dropping the cell and
  // reshuffling the grid mid-match.
  stats.push(
    <StatCell
      key="map"
      side={side}
      glyph={<MapControlIcon size={21} />}
      tip={tips.mapControl}
      value={`${live.mapControlPct ?? 0}%`}
    />
  )
  if (live.villagersLost !== undefined) {
    stats.push(
      <StatCell
        key="lost"
        side={side}
        icon={STAT_ICON.lost}
        tip={tips.workersLost(
          lostOrdinary,
          showSpecial ? lostSpecial : null,
          pantheon,
          live.fishingShipsLost ?? 0,
          live.caravansLost ?? 0
        )}
        value={lostPop}
      />
    )
  }

  return (
    <div
      style={{
        position: 'relative',
        width: SPEC_CARD_W,
        height: SPEC_CARD_H,
        boxSizing: 'border-box',
        display: 'flex',
        alignItems: 'center',
        // Avatar on the card's OUTER end, mirrored — the stat block joins
        // on the inner side, reading toward the panel.
        flexDirection: side === 'left' ? 'row' : 'row-reverse',
        // The bottom padding lifts the vertically-centred content a few px
        // up the backdrop, clear of its lower edge. The INNER padding is a
        // sliver: the divider and stat cluster ride as close to the panel
        // seam as the backdrop allows.
        padding: side === 'left' ? '0 2px 10px 10px' : '0 10px 10px 2px',
        userSelect: 'none'
      }}
    >
      <span style={{ position: 'relative', width: AVATAR_SIZE, height: AVATAR_SIZE, flexShrink: 0 }}>
        <span
          style={{
            position: 'absolute',
            inset: 2,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'hidden',
            fontWeight: 800,
            fontSize: Math.round(AVATAR_SIZE * 0.32),
            // Light initial on the deep chip — the player colour is pressed
            // to the army bar's dark register (deepColor, by preference over
            // the lifted light variant), so the letter flips to white.
            color: panel.text,
            background: src && !failed
              ? '#0c101c'
              : `radial-gradient(circle at 30% 30%, #fff3, transparent), ${deepColor(player.colorHex) ?? panel.border}`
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
        </span>
        {/* The game's own highlight frame, drawn OVER the portrait so its
            gold line surrounds the face with no gap. */}
        <img
          src={avatarBorder}
          alt=""
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }}
        />
      </span>
      {/* The identity block, inward of the avatar and mirrored with it:
          name and flag lead, the god under them, the two figures beneath.
          Text grows toward the panel; a dark halo keeps it legible over
          the backdrop art whatever the civ's palette. */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 2,
          flex: 1,
          minWidth: 0,
          margin: '0 10px',
          alignItems: side === 'left' ? 'flex-start' : 'flex-end',
          textShadow: '0 1px 2px rgba(0, 0, 0, 0.85)'
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            flexDirection: side === 'left' ? 'row' : 'row-reverse',
            maxWidth: '100%',
            // Without these min-widths the ellipsis never engages: a flex
            // item's min-width defaults to its CONTENT width, so a long
            // name refused to shrink and shoved the divider and stat
            // cluster off their spots instead of truncating.
            minWidth: 0
          }}
        >
          <span
            style={{
              fontWeight: 700,
              fontSize: 15,
              color: panel.text,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              minWidth: 0
            }}
          >
            {player.name}
          </span>
          {layout.showProfile && player.profile?.country && (
            <CountryFlag code={player.profile.country} base={base} align={side} />
          )}
        </div>
        {player.majorGod && (
          <span style={{ fontSize: 12, color: panel.textDim, whiteSpace: 'nowrap' }}>
            {player.majorGod}
          </span>
        )}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            flexDirection: side === 'left' ? 'row' : 'row-reverse',
            fontSize: 12,
            whiteSpace: 'nowrap'
          }}
        >
          {layout.showProfile && player.profile?.elo !== undefined && (
            <TipSpan
              side={side}
              tip={tips.elo(player.profile.rank, player.profile.gamesPlayed)}
              style={{ color: panel.textDim, fontVariantNumeric: 'tabular-nums' }}
            >
              ELO: {player.profile.elo}
            </TipSpan>
          )}
          <TipSpan
            side={side}
            tip={player.live.eapm === undefined ? tips.eapmPending : tips.eapm}
            style={{
              color: panel.textDim,
              fontVariantNumeric: 'tabular-nums',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4
            }}
          >
            {/* The game's own mouse glyph stands in for the "eAPM" label —
                actions are clicks, and the gold mouse sits with the gold
                map scroll on the stat cluster. */}
            <img
              src={STAT_ICON.apm.src}
              srcSet={iconSrcSet(STAT_ICON.apm)}
              alt="eAPM"
              style={{ width: 16, height: 16, flexShrink: 0, objectFit: 'contain' }}
            />
            {player.live.eapm === undefined ? '—' : Math.round(player.live.eapm)}
          </TipSpan>
        </div>
      </div>
      {stats.length > 0 && (
        <>
          {/* The stat cluster: two columns of two, filling down then
              across — town centers over relics, map control over lost —
              hugging the card's inner end (idle workers live on the
              power bars' worker-row flank now, traded for the town
              centers that used to). */}
          <div
            style={{
              display: 'grid',
              gridAutoFlow: 'column',
              gridTemplateRows: 'repeat(2, auto)',
              columnGap: 14,
              rowGap: 13,
              // The identity-side margin kept from the divider days (the
              // fence itself was removed by preference), so the cluster
              // stands the same distance off the identity block.
              margin: side === 'left' ? '0 6px 0 10px' : '0 10px 0 6px',
              flexShrink: 0,
              justifyItems: 'start',
              alignContent: 'center',
              textShadow: '0 1px 2px rgba(0, 0, 0, 0.85)'
            }}
          >
            {stats}
          </div>
        </>
      )}
    </div>
  )
}

/** One compact stat cell: icon and/or label, then the figure — the old
 *  bar pill's data in card dress. */
function StatCell(props: {
  side: 'left' | 'right'
  tip: React.ReactNode
  value: number | string
  icon?: { src: string; src2x?: string }
  /** A ready-drawn glyph (an SVG from icons.tsx) in place of a bitmap icon. */
  glyph?: React.ReactNode
  /** A second glyph riding beside the first — the LOST cell's tombstone,
   *  which qualifies the villager icon the way its text label used to. */
  icon2?: { src: string; src2x?: string }
  label?: string
}): React.ReactElement {
  return (
    <TipSpan
      side={props.side}
      tip={props.tip}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}
    >
      {props.glyph}
      {props.icon && (
        <img
          src={props.icon.src}
          srcSet={iconSrcSet(props.icon)}
          alt=""
          style={{ width: 21, height: 21, flexShrink: 0, objectFit: 'contain' }}
        />
      )}
      {props.icon2 && (
        <img
          src={props.icon2.src}
          srcSet={iconSrcSet(props.icon2)}
          alt=""
          style={{ width: 20, height: 20, flexShrink: 0, objectFit: 'contain' }}
        />
      )}
      {props.label && (
        <span style={{ fontSize: 10, fontWeight: 800, letterSpacing: 0.6, opacity: 0.6, color: panel.text }}>
          {props.label}
        </span>
      )}
      <span
        style={{
          fontSize: 15,
          fontWeight: 700,
          fontVariantNumeric: 'tabular-nums',
          color: panel.text
        }}
      >
        {props.value}
      </span>
    </TipSpan>
  )
}

/** A span with a cursor-driven tooltip, the way every overlay readout
 *  speaks its help — native `title` popups need real mouse events the
 *  click-through window doesn't get. */
function TipSpan(props: {
  side: 'left' | 'right'
  tip: React.ReactNode
  style?: React.CSSProperties
  children: React.ReactNode
}): React.ReactElement {
  const ref = useRef<HTMLSpanElement>(null)
  const hover = useIsOver(ref)
  return (
    <span ref={ref} style={props.style}>
      {props.children}
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align={props.side}>
          {props.tip}
        </PortalTooltip>
      )}
    </span>
  )
}
