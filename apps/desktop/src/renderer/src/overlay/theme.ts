// In-game HUD icons extracted from Retold's UI texture caches (see
// tools/bar/README.md). Each ships at two densities: the base cache's small
// variant as 1x (crisp at 1080p, where the CSS box maps 1:1 to physical
// pixels) and the 4K cache's double-resolution variant as 2x (crisp on
// high-DPI screens). The browser picks per devicePixelRatio via srcSet.
import foodIcon from './assets/food.png'
import foodIcon2x from './assets/food@2x.png'
import woodIcon from './assets/wood.png'
import woodIcon2x from './assets/wood@2x.png'
import goldIcon from './assets/gold.png'
import goldIcon2x from './assets/gold@2x.png'
import favorIcon from './assets/favor.png'
import favorIcon2x from './assets/favor@2x.png'
import villagersIcon from './assets/villagers.png'
import villagersIcon2x from './assets/villagers@2x.png'
import popIcon from './assets/pop.png'
import militaryIcon from './assets/military.png'
import militaryIcon2x from './assets/military@2x.png'
// The game's own idle-villager banner (in_game\hud\idl_villager.dds): the
// red scroll with the thought bubble every AoM player already knows.
import idleIcon from './assets/idle.png'
import idleIcon2x from './assets/idle@2x.png'

export const panel = {
  bg: 'rgba(4, 6, 11, 0.96)',
  bgLight: 'rgba(14, 17, 26, 0.96)',
  border: 'rgba(255, 255, 255, 0.14)',
  gold: '#d9a441',
  text: '#eceae2',
  textDim: 'rgba(236, 234, 226, 0.65)'
}

/**
 * The display face for the big numerals — each player's in-game score and
 * the series score. Bahnschrift is Windows' own DIN Next cut: narrow,
 * flat-sided digits with the broadcast-scoreboard look, and it packs five
 * figures into the panel corner without crowding the name beside it. It
 * ships with Windows 10/11, so the overlay window and an OBS browser source
 * on the same machine both have it; the fallbacks stay in the same
 * squared-off family before landing back on the UI font.
 */
export const scoreFont =
  "'Bahnschrift', 'DIN Alternate', 'Segoe UI Variable Display', 'Segoe UI', system-ui, sans-serif"

/**
 * Army/eco values run from a few hundred to five figures in a long game.
 * Everything from 1000 up reads in thousands — "2.2k", not "2,200" — with
 * a round thousand losing the dead decimal ("2k", never "2.0k"). Shared by
 * the bar's pills and the chart panel's axis, so the same value never reads
 * two ways on screen.
 */
export function formatValue(value: number): string {
  if (value < 1000) return String(value)
  return `${(value / 1000).toFixed(1).replace(/\.0$/, '')}k`
}

/**
 * An icon at its available densities. `src2x` absent means the art only
 * exists at one size (the game ships no other) and serves all densities.
 */
export interface IconSet {
  src: string
  src2x?: string
}

/**
 * Favor holds at most FOUR digits, where the other three resources go to a
 * k-suffix after three. Favor trickles in an order of magnitude slower, so
 * a four-figure pool is a whole match's worth and reads better exact than
 * rounded to "1k"; only the match-total view climbs past it, and that
 * condenses. The box is the standard width, so the fourth digit has room.
 */
export function formatFavor(value: number): string {
  const v = Math.max(0, Math.floor(value))
  if (v < 10000) return String(v)
  return `${Math.min(99, Math.round(v / 1000))}k`
}

/**
 * A player colour lifted off the panel's near-black, as HSL degrees and
 * percents. AoM's palette runs to deep blue and purple: raw, they sit at
 * about 2:1 against the panel, which is a smudge as text and an invisible
 * accent as a rule or a wash. The HUE is kept — it is how a caster tells
 * the two players apart at a glance — and only the lightness is lifted to
 * a floor (with runaway saturation pulled back, which is what makes a pure
 * blue read dark however light it nominally is). The lift takes every
 * colour in the palette past 5.9:1 on the panel.
 *
 * Null when the string is not a #rrggbb the lift can read.
 */
function liftedHsl(hex: string | undefined): { h: number; s: number; l: number } | null {
  const c = hexHsl(hex)
  if (!c) return null
  return { h: c.h, s: Math.round(Math.min(c.s, 0.85) * 100), l: Math.round(Math.max(c.l, 0.68) * 100) }
}

/** #rrggbb → hue in degrees, saturation and lightness as 0..1 fractions.
 *  Null when the string is not a hex colour this can read. */
function hexHsl(hex: string | undefined): { h: number; s: number; l: number } | null {
  const rgb = hex && /^#?[0-9a-f]{6}$/i.test(hex.trim()) ? hex.trim().replace('#', '') : null
  if (!rgb) return null
  const channel = (i: number): number => parseInt(rgb.slice(i, i + 2), 16) / 255
  const r = channel(0)
  const g = channel(2)
  const b = channel(4)
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  return { h: Math.round(h), s, l }
}

/** The lifted colour as a CSS colour — every surface that says WHICH
 *  player this is wears it, so text, rules, washes and the portrait chip
 *  all agree on one blue. Unparseable input passes through unchanged. */
export function readableOnDark(hex: string | undefined): string | undefined {
  const c = liftedHsl(hex)
  return c ? `hsl(${c.h}, ${c.s}%, ${c.l}%)` : hex
}

/** The same lifted colour at an alpha — for the tint washed under a panel,
 *  where the raw colour's own darkness would have left nothing to see. */
export function readableOnDarkAlpha(hex: string | undefined, alpha: number): string | undefined {
  const c = liftedHsl(hex)
  return c ? `hsla(${c.h}, ${c.s}%, ${c.l}%, ${alpha})` : hex
}

/**
 * A player colour DEEPENED to the register the game's own power bars paint
 * in — the opposite pull from readableOnDark. The hue is kept; saturation
 * is driven to near-full and lightness pressed into a dark band, which is
 * what turns the fallback palette's airy mid-tones (a #ef4444 red, a
 * #3b82f6 blue) into the true saturated red and blue of the stock HUD.
 * For solid colour-block fills only — as text this would vanish on the
 * panel. Unparseable input passes through unchanged.
 */
export function deepColor(hex: string | undefined): string | undefined {
  const c = hexHsl(hex)
  if (!c) return hex
  const s = Math.round(Math.max(c.s, 0.92) * 100)
  const l = Math.round(Math.min(Math.max(c.l, 0.3), 0.42) * 100)
  return `hsl(${c.h}, ${s}%, ${l}%)`
}

/**
 * `icon` is Retold's own HUD art, rendered via <img> with srcSet. `width`
 * overrides the readout cell's default footprint, `format` its number
 * formatting (see formatFavor). No per-resource text colour: the readouts
 * draw their amounts in plain white the way the game's spectator panel
 * does, and the icon alone names the resource.
 */
export const RESOURCE_META: Array<{
  key: 'food' | 'wood' | 'gold' | 'favor'
  icon: IconSet
  width?: number
  format?: (value: number) => string
}> = [
  { key: 'food', icon: { src: foodIcon, src2x: foodIcon2x } },
  { key: 'wood', icon: { src: woodIcon, src2x: woodIcon2x } },
  { key: 'gold', icon: { src: goldIcon, src2x: goldIcon2x } },
  // No width override: the four cells must be the same size for the
  // food/wood and gold/favor columns to stand on the RIGHT panel, where the
  // pair is flush against the outer edge and a narrow favor cell would slide
  // out from under gold. formatFavor keeps the number inside it.
  { key: 'favor', icon: { src: favorIcon, src2x: favorIcon2x }, format: formatFavor }
]

// No extracted game icon for fishing ships (the HUD has none — the stat is
// Obelisk's own); a small silhouette in the pill-icon style stands in.
// SVG, so density-independent.
const fishIcon = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
    '<path fill="#9cc4e0" d="M2 12c3-4.5 7.5-6.5 12-5.5 2 .4 3.8 1.4 5.3 2.9L23 6v12l-3.7-3.4c-1.5 1.5-3.3 2.5-5.3 2.9C9.5 18.5 5 16.5 2 12z"/>' +
    '<circle cx="7" cy="11" r="1.3" fill="#0c101c"/>' +
    '</svg>'
)}`

// Town-center silhouette for the settlements pill — same stand-in treatment
// as the fish: a pedimented hall over columns, the shape every AoM town
// center shares whatever the civ's architecture.
const settlementIcon = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
    '<path fill="#d9c9a3" d="M2 9L12 2l10 7v2H2z"/>' +
    '<path fill="#d9c9a3" d="M4 12h3v6H4zM10.5 12h3v6h-3zM17 12h3v6h-3z"/>' +
    '<path fill="#d9c9a3" d="M2 19h20v3H2z"/>' +
    '</svg>'
)}`

// The game's own art for the relics readout:
// `postgame/highlights/highlight_most_deaths` — the gold reliquary
// lantern. 128px in the one cache that carries it, so a single density
// serves every display. (A hand-drawn urn SVG held this spot before.)
import relicIcon from './assets/relic.png'

// The game's own art for the workers-lost readout: `stat_kill_track` from
// UITextureCache(4K).bar — the red tombstone with the black X the game
// uses for kill tracking. It stands where the LOST text label stood.
import lostIcon from './assets/lost.png'
import lostIcon2x from './assets/lost@2x.png'

// The game's own art for the worker-efficiency readout: the minimap's
// economy-filter medallion (`minimap/min_economics`, crossed tools in a
// gold ring) — drawn by the game for tiny display, so it stays crisp at
// stat-cell size.
import effIcon from './assets/eff.png'
import effIcon2x from './assets/eff@2x.png'

// A pack animal for the caravans pill — same stand-in treatment as the
// fish: a laden donkey in side profile, the trade unit every civ shares
// whatever the beast actually is.
const caravanIcon = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
    '<ellipse cx="11" cy="13.5" rx="6.5" ry="3.6" fill="#cfa15f"/>' +
    '<rect x="6" y="15" width="1.9" height="6" fill="#cfa15f"/>' +
    '<rect x="13.6" y="15" width="1.9" height="6" fill="#cfa15f"/>' +
    '<path fill="#cfa15f" d="M16 12.8l3-5.8 2.4 1-1.6 3v2.2L17.5 15z"/>' +
    '<circle cx="20" cy="7.2" r="2" fill="#cfa15f"/>' +
    '<path fill="#cfa15f" d="M18.6 4.4l1.8 1.4-1.5 1z"/>' +
    '<rect x="7" y="7.4" width="6.6" height="4.8" rx="1.3" fill="#7a4f2b"/>' +
    '</svg>'
)}`

// The game's own art for the army-trade bar:
// `postgame/highlights/highlight_most_kills` — the game's sword glyph for
// kill counts. 128px in the one cache that carries it, so a single
// density serves every display. (A tombstone and a hand-drawn skull each
// held this spot briefly.)
import armyTradeIcon from './assets/army_trade.png'

// The game's own art for the military-population readout:
// `postgame/highlights/highlight_largest_army` — the gold Corinthian
// helmet with the red plume. 128px in the one cache that carries it, so a
// single density serves every display. Replaced the helmet SVG.
import milpopIcon from './assets/milpop.png'

// The game's own art for the eAPM readout: `front_end/Lobby/
// icon_inputmode_mouse`, the gold mouse on the lobby's input-mode
// indicator — actions are clicks, and this is the one mouse the game
// draws for small display (the `glyphs/mouse` set is 85px art with wide
// padding). 26px base, 52px 4K. (The top menu's speed chevrons held this
// spot briefly.)
import apmIcon from './assets/apm.png'
import apmIcon2x from './assets/apm@2x.png'

/** Retold HUD icons for the non-resource stat pills. */
export const STAT_ICON: Record<
  | 'villagers'
  | 'fishing'
  | 'caravan'
  | 'settlements'
  | 'relic'
  | 'pop'
  | 'military'
  | 'idle'
  | 'kills'
  | 'helmet'
  | 'lost'
  | 'eff'
  | 'apm',
  IconSet
> = {
  villagers: { src: villagersIcon, src2x: villagersIcon2x },
  fishing: { src: fishIcon },
  caravan: { src: caravanIcon },
  settlements: { src: settlementIcon },
  relic: { src: relicIcon },
  // res_pop.dds is 64×64 in both caches — one file serves every density.
  pop: { src: popIcon },
  military: { src: militaryIcon, src2x: militaryIcon2x },
  idle: { src: idleIcon, src2x: idleIcon2x },
  kills: { src: armyTradeIcon },
  helmet: { src: milpopIcon },
  lost: { src: lostIcon, src2x: lostIcon2x },
  eff: { src: effIcon, src2x: effIcon2x },
  apm: { src: apmIcon, src2x: apmIcon2x }
}

// The map-control cell and the charts toggle draw SVG glyphs instead
// (overlay/icons.tsx): the game ships no map or chart art that reads at
// this size — its map glyph is a scroll, its stats glyph a set of banners.

/** The srcSet value for an IconSet, or undefined when only one density exists. */
export function iconSrcSet(icon: IconSet): string | undefined {
  return icon.src2x ? `${icon.src} 1x, ${icon.src2x} 2x` : undefined
}

/**
 * A 1px black outline for the transparent icon glyphs, as a CSS filter.
 * Stacked cardinal drop-shadows compound (each applies to the previous
 * result), which also fills the diagonals — the standard trick for
 * outlining an <img> without touching the asset.
 */
export const iconOutline =
  'drop-shadow(1px 0 0 #000) drop-shadow(-1px 0 0 #000) drop-shadow(0 1px 0 #000) drop-shadow(0 -1px 0 #000)'

export function formatNumber(n?: number): string {
  if (n === undefined) return '—'
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`
  return String(Math.floor(n))
}
