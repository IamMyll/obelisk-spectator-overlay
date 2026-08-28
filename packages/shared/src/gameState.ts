import type { UnitCounts } from './protoTable'

export type DataTier = 'live-full' | 'live-partial' | 'stats-only'

export type Age = 'archaic' | 'classical' | 'heroic' | 'mythic' | 'wonder'

export const AGES: Age[] = ['archaic', 'classical', 'heroic', 'mythic', 'wonder']

export type Pantheon = 'greek' | 'egyptian' | 'norse' | 'atlantean' | 'chinese' | 'japanese' | 'aztec'

export interface ResourceBank {
  food: number
  wood: number
  gold: number
  favor: number
}

/**
 * Live-read game data. Every field is optional by design: in the
 * `live-partial` tier some signatures fail to resolve and their fields are
 * simply absent. UI must render whatever exists and collapse the rest.
 */
/**
 * Proto-registry keys for the dual-worker civs' SPECIAL worker types:
 * Norse dwarves, Atlantean hero citizens, Chinese Kuafu — plus the Hero
 * Kuafu (unique to Nüwa), which counts toward the same parenthesis. The
 * signature file's `protos` map uses these exact names; only the owning
 * civ's keys are ever nonzero (the registries carry a slot for every
 * proto, so foreign-civ entries read 0), which is why summing them per
 * player is safe.
 */
export const SPECIAL_WORKER_KEYS = ['dwarf', 'heroCitizen', 'kuafu', 'heroKuafu'] as const

export interface PlayerLiveState {
  resources?: Partial<ResourceBank>
  /**
   * TOTAL resources gathered this match (the post-game Economy table's
   * numbers, read live from the match-statistics tracker). The overlay's
   * resource row shows these instead of `resources` when the layout's
   * resourceView is 'gathered'.
   */
  resourcesGathered?: Partial<ResourceBank>
  /** Workers gathering each resource right now (the spectator UI's per-resource gatherer counts). */
  gatherers?: Partial<ResourceBank>
  /**
   * Match-average **effective** actions per minute.
   *
   * The one stat here that does not come from memory. Commands are reachable
   * in the game's process for under a microsecond, so no poll can count them;
   * the recording the game writes while it plays keeps every command with the
   * player who issued it, and the helper follows that file instead. It works
   * the same for a live observed match and a replay.
   *
   * "Effective" drops the command types that fire in bursts from a held key or
   * a drag — gather points, auto-scout, control groups, wall connectors,
   * transform starts, resign — which is most of the difference between a
   * number people trust and one they argue with.
   *
   * Absent means no figure yet: no recording, a match too young to divide by,
   * or a player the recording has not seen act. **Zero is a real reading** and
   * means a player who has genuinely done nothing.
   */
  eapm?: number
  /**
   * CUMULATIVE effective actions this match — the raw counter `eapm` averages.
   *
   * Sampled into the history so the chart can differentiate it over a trailing
   * window, exactly as the income chart differentiates `gathered`. The match
   * average flattens as a game goes on and makes a dull curve; a trailing rate
   * shows the actual rhythm — the opening burst, the quiet scouting minutes,
   * the spike when a fight starts.
   */
  actions?: number
  villagers?: number
  /**
   * The workforce's POPULATION — Σ count × pop over the villager-class
   * protos, so an Atlantean citizen counts 2 and a Kuafu 3. Derived
   * centrally from `unitCounts` (state/armyValue.ts's tallyHoldings); the
   * villager pill shows this, falling back to the `villagers` headcount
   * when the registry could not be read.
   */
  villagerPop?: number
  /**
   * The workforce's HEADCOUNT — Σ count over the villager-class protos, so
   * ten Atlantean citizens are 10 here and 20 in `villagerPop`. Derived
   * centrally from `unitCounts` (state/armyValue.ts's tallyHoldings) and
   * spoken by the villager pill's tooltip, which counts bodies while the
   * pill itself shows population.
   */
  villagerHeads?: number
  /**
   * HEADCOUNT of the civ's special worker type (dwarves / hero citizens /
   * Kuafu), from the proto registries. Absent when no special-worker proto
   * resolves; the overlay then shows the plain villager figure alone.
   */
  specialWorkers?: number
  /** Workers standing idle right now (the game's own IdleVillagerAmount). */
  idleWorkers?: number
  /**
   * Worker efficiency: food+wood+gold gathered per minute over the trailing
   * minute, per POPULATION spent on the economy (`economyPop`; headcount
   * fallback when the registry could not be read), less the workers
   * currently gathering favor — their output is not in the numerator, so
   * their pop is not in the denominator. Derived centrally
   * (state/efficiencyTracker.ts); absent until the window has enough span.
   */
  workerEfficiency?: number
  /**
   * The POPULATION the gathering economy occupies — Σ count × pop over
   * villagers, fishing ships and caravans, so an Atlantean citizen weighs 2
   * and pop-free Clay Peasants weigh nothing. The EFF pill's denominator;
   * derived centrally from `unitCounts` (state/armyValue.ts's
   * tallyHoldings). Absent when the registry could not be read or priced.
   */
  economyPop?: number
  /**
   * Fishing ships afloat, all civs. Derived centrally from `unitCounts` by
   * the proto table's AbstractFishingShip tag (tallyHoldings), overriding
   * the helper's abstract-slot read — the game's own tally was seen
   * counting a Nereid. The helper figure remains the fallback while the
   * registry is unreadable.
   */
  fishingShips?: number
  /**
   * Standing town centers, counted by the game's own AbstractTownCenter tag
   * — so the Chinese village center and the citadel variant are in, empty
   * settlement sockets are not. Derived centrally from `unitCounts` like
   * `villagersKilled`; 0 is a real answer (all of them lost), absence means
   * the registry could not be read.
   */
  settlements?: number
  /**
   * The Chinese village centers among `settlements` — the settlement pill's
   * tooltip splits them out ("2 town centers, 1 village center"). Only
   * present when nonzero, so every other civ's wire stays unchanged.
   */
  villageCenters?: number
  /**
   * Living trade caravans, from the unit registry by the game's own
   * TradeUnit tag. 0 is a real answer (behind on trade); absence means the
   * registry could not be read.
   */
  caravans?: number
  /**
   * Relics this player holds, from their unit registry's count of the Relic
   * proto — a relic on the ground is Gaia's, one carried or garrisoned is
   * its owner's. 0 is a real answer; absence means the registry could not
   * be read.
   */
  relicCount?: number
  /**
   * WHICH relics, as relic tech NAMES (`RelicAnkhofRa`, ...) — derived from
   * the player's active `Relic*` techs, which the game researches when a
   * relic is garrisoned in their temple. Identifiers rather than display
   * strings so the overlay can look up the localised name, the bonus text
   * and the relic's own icon in the client proto table. Can lag
   * `relicCount`: a relic being CARRIED is owned but not yet garrisoned,
   * so its tech has not fired. Absent when tech state could not be read.
   */
  relicNames?: string[]
  /**
   * Relics this player owns whose tech has NOT fired yet — still being
   * carried home — as relic tech names, from the game's relic manager (which
   * knows every relic unit's identity from the moment it is placed). Present
   * only when the provider reads that manager; without it a carried relic
   * shows as the generic count difference.
   */
  relicCarriedNames?: string[]
  /**
   * Map control: this player's share of the CLAIMED land — the map cells
   * within some building's reach, each given to the player whose building
   * is nearest (state/mapControl.ts). The players' figures sum to exactly
   * 100; unclaimed land is left out of the denominator. Derived; absent
   * when the provider does not read building positions.
   */
  mapControlPct?: number
  /**
   * The two halves behind `mapControlPct`, for its tooltip: the share of
   * claimed land by buildings alone, and by military units alone. Each
   * sums to 100 across the players like the combined figure. Absent when
   * the corresponding input was not read.
   */
  territoryPct?: number
  armyPresencePct?: number
  pop?: number
  popCap?: number
  militaryPop?: number
  /**
   * Living units by proto id, nonzero entries only — the whole per-player
   * unit registry, not a selected few. Names and prices for these ids come
   * from the proto table (`protoTable.ts`), which is static per game build,
   * so the wire stays a compact id→count map at the poll rate.
   */
  unitCounts?: UnitCounts
  /**
   * Weighted resource value (food + wood + gold + favor×10) of the living
   * MILITARY units above.
   * Computed in the main process, where the proto table lives, so every
   * client renders one number rather than a cost table. Absent when the table
   * could not price a single one of the player's units — an unpriceable army
   * is not an army worth nothing.
   */
  armyValue?: number
  /**
   * Some of this player's units could not be priced, so `armyValue` is a
   * floor rather than the total. The overlay marks it, because a quietly
   * low number is worse than an openly incomplete one.
   */
  armyValuePartial?: boolean
  /**
   * The army pill's economic mirror: summed cost (favor at 10x) of living
   * non-military, non-building units — villagers and their civ specials,
   * fishing ships, caravans. Computed centrally beside `armyValue`, same
   * absence rule: an unpriceable economy is not an economy worth nothing.
   */
  economyValue?: number
  /** `armyValuePartial`, for the economy figure. */
  economyValuePartial?: boolean
  /**
   * Units this player has KILLED, by the victim's proto id, nonzero entries
   * only — from the game's own kill-statistics array. Like `unitCounts`, the
   * wire stays an id→count map; names and classification come from the proto
   * table.
   */
  unitKills?: UnitCounts
  /**
   * How many enemy VILLAGERS this player has killed, counted by the game's
   * own AbstractVillager tag — so special workers (dwarves, hero citizens,
   * Kuafu, Hero Kuafu) are included. Derived centrally from `unitKills` where
   * the proto table lives, like `armyValue`. Absent when kills could not be
   * read; 0 is a real answer (no villager kills yet).
   */
  villagersKilled?: number
  /**
   * How many enemy WORKERS this player has killed: `villagersKilled` plus
   * fishing ships and caravans (by their own AbstractFishingShip / TradeUnit
   * tags). Every economic kill in one figure — the Villager-kills chart
   * plots this, by preference. Derived and absent/zero like `villagersKilled`.
   */
  workersKilled?: number
  /**
   * This player's own villagers that DIED, gaia included: registry-delta
   * tracking (a villager vanishing from the identity-keyed registry died,
   * whoever killed it — see state/lossTracker.ts), floored by the 1v1
   * opponent-kills mirror (deriveLosses). Absent until either source
   * resolves.
   */
  villagersLost?: number
  /**
   * The POPULATION those lost villagers occupied — the same registry-delta
   * tracking weighed by pop (an Atlantean citizen 2, a Kuafu 3).
   * `villagersLost` stays the headcount its tooltip speaks.
   */
  villagersLostPop?: number
  /**
   * This player's own FISHING SHIPS that died, headcount — tracked exactly
   * like `villagersLost`, so a boat sunk by a raiding trireme, a rival
   * fisherman or a Kraken all count. On the LOST pill because a sunk boat
   * costs a player their economy the way a raided villager does.
   */
  fishingShipsLost?: number
  /**
   * This player's own trade CARAVANS that died, headcount — same tracking
   * and same reason as `fishingShipsLost`. The Chinese PiXiu counts: it
   * wears the game's TradeUnit tag and does a caravan's job.
   */
  caravansLost?: number
  /**
   * The POPULATION of every worker lost — villagers, fishing ships and
   * caravans together, each weighed by its own pop cost. This is the
   * number the LOST pill shows; the per-class fields above are what its
   * tooltip splits out.
   */
  workersLostPop?: number
  /**
   * The special workers (dwarves / hero citizens / Kuafu) among the lost
   * villagers, headcount — so the tooltip can split "5 villagers, 2
   * Kuafus".
   */
  specialWorkersLost?: number
  /**
   * The pop-FREE workers (Chinese Clay Peasants) among the lost villagers,
   * headcount — the deaths that move the headcount but not the LOST pill's
   * population figure, which the tooltip calls out ("8 villagers lost, 4
   * clay") so the pill reading below its own headcount stays explicable.
   */
  clayWorkersLost?: number
  /**
   * This player's own units that DIED, gaia included — same two sources as
   * `villagersLost`, with wildlife and buildings excluded from the unit
   * class.
   */
  unitsLost?: number
  /**
   * Total enemy UNITS this player has killed — the game's own M_UnitsKilled
   * counter, read directly rather than summed from `unitKills` (the per-proto
   * array is read over a bounded span, so its sum can undercount the total).
   */
  unitsKilled?: number
  /**
   * The VALUE of enemy military units this player has killed — the per-proto
   * kill tally priced by the army-value rule (favor ×10), military
   * non-building protos only. Derived centrally (state/armyValue.ts's
   * tallyVillagerKills pass).
   */
  armyValueKilled?: number
  /**
   * The value of this player's OWN military units that died — the 1v1
   * mirror of the opponent's `armyValueKilled` (deriveLosses). The ARMY EFF
   * pill is killed ÷ died.
   */
  armyValueDied?: number
  /**
   * The player's current upgrades: per line (armory lines plus gold, wood
   * and farm), the tech NAME of the highest tier researched (e.g.
   * `shields: 'BronzeShields'`, or `'SacredShields'` for an Aztec). A
   * missing key means tier 0 — nothing researched on that line; the whole
   * field absent means the tech state could not be read. Names rather than
   * tiers so the overlay can show the exact tech's icon and localised name,
   * Aztec variants included.
   */
  upgrades?: Partial<Record<'weapons' | 'armor' | 'shields' | 'ballistics' | 'gold' | 'wood' | 'farm', string>>
  /**
   * Per line, the upgrade tech currently being researched and its percent
   * complete (strictly between 0 and 100, the game's own
   * kbTechGetPercentComplete scale). The overlay draws it as a radial wipe
   * over the slot's icon, the way the game itself shows research progress.
   * A missing key means nothing is being researched on that line; the whole
   * field absent means progress could not be read (or nothing is researching
   * anywhere — the two render identically, as no wipe).
   */
  researching?: Partial<
    Record<'weapons' | 'armor' | 'shields' | 'ballistics' | 'gold' | 'wood' | 'farm', { name: string; pct: number }>
  >
  /**
   * Every tech this player is researching right now, furthest along
   * first — the research half of the queue column. Tech NAMES with the
   * game's own percent complete (strictly 0..100 exclusive), so the
   * renderer looks up label and art in the client proto table. Unlike
   * `researching`, not limited to the tracked upgrade lines: unit-line
   * upgrades, god techs and the age-up all appear here. An empty list is
   * a real "nothing researching"; absent means progress was not read.
   */
  researchQueue?: Array<{ name: string; pct: number }>
  /**
   * Units this player is training right now, one entry per proto in
   * flight: the proto id (named and drawn from the proto table like
   * `unitCounts`), how many are queued for it across the player's
   * buildings, and the percent complete of the one at the front. The
   * training half of the queue column. Read live off each building's
   * train action (docs/retold-findings.md, "The queue column"); an empty
   * list is a real "nothing training", absent means it could not be read.
   * `count` sums the queue counts the game reports per action; a
   * multi-item queue on ONE building has not been observed, so it may be
   * a floor there.
   */
  trainQueue?: Array<{ proto: number; count: number; pct: number }>
  age?: Age
  score?: number
}

export type ProfileSource = 'aomstats' | 'manual'

/** Fetched or manually entered player profile stats (ELO, rank, ...). */
export interface PlayerProfile {
  displayName?: string
  elo?: number
  rank?: number
  winrate?: number
  gamesPlayed?: number
  /** ISO 3166-1 alpha-2 country code, lowercase (as aomstats publishes it). */
  country?: string
  /** SteamID64 when the stats source links one (drives the avatar fallback). */
  steamId?: string
  favoriteGod?: string
  source: ProfileSource
  /** ISO timestamp of fetch; drives staleness display. Absent for manual. */
  fetchedAt?: string
}

export interface PlayerState {
  /** 1-based player slot as the game sees it. */
  slot: number
  /** Display name. Manual (control panel) beats live-read name. */
  name: string
  majorGod?: string
  /** The game's team number, when read live. Sides follow it, then slot. */
  team?: number
  pantheon?: Pantheon
  colorHex: string
  live: PlayerLiveState
  profile?: PlayerProfile
  /**
   * Ready-to-render portrait image source: an absolute http(s) URL, or a
   * path relative to the OBS server origin (`/portraits/<slot>`, which
   * streams the caster-configured local file).
   */
  portraitUrl?: string
}

export interface SeriesState {
  /** e.g. "Grand Final — Bo5" */
  title?: string
  /** slot → wins */
  scores: Record<number, number>
  bestOf?: number
}

export type ProviderId = 'memory' | 'mock' | 'replay'

export type ProviderRunState = 'stopped' | 'starting' | 'attached' | 'polling' | 'degraded' | 'error'

/** Per-binding availability, e.g. 'player.resources.food' → 'ok'. */
export type FieldAvailability = Record<string, 'ok' | 'unresolved' | 'error'>

export interface ProviderStatusSummary {
  state: ProviderRunState
  /** Human-readable detail: "AoMRT_s.exe not running", "3/9 signatures failed" */
  detail?: string
  fields?: FieldAvailability
  gameBuild?: string
}

/**
 * The pieces of the overlay. `p1`/`p2` are the two player panels, `center` is
 * the block between them. (It was `clock` once; old settings carrying that
 * key parse fine — the key is stripped and `center` falls back to visible.)
 */
export type WidgetId = 'p1' | 'center' | 'p2'

export const WIDGET_IDS: WidgetId[] = ['p1', 'center', 'p2']

/**
 * Whether a widget renders. Positions are not configurable: the overlay lays
 * itself out — fixed anchors along the top, auto-spread on scale, always
 * centered horizontally as a group.
 */
export interface WidgetPlacement {
  visible: boolean
}

/** Overlay layout settings — travel inside GameState so OBS clients stay in sync. */
/** The scrolling panels whose position travels in layout.panelScroll. */
export type SharedScrollKey = 'units.left' | 'units.right' | 'queue.left' | 'queue.right'

export interface OverlayLayout {
  scale: number
  /**
   * The overlay's language: a code from LANGUAGES (packages/shared/src/i18n)
   * or 'auto' to follow the system locale. Every surface reads it from the
   * shared layout — the in-game overlay and the OBS page speak the same
   * language, and unit, tech and relic names follow the game's own
   * translation for it. Optional so older settings files still parse;
   * absent means 'auto'.
   */
  language?: string
  /**
   * Size of the pointer drawn on the stream (StreamCursor), as a multiple of
   * the game's own 32-physical-px cursor. 1 reproduces that size exactly;
   * casters who find it large in a recording turn it down. Only browser
   * clients draw the pointer, but the value travels in the layout so the
   * OBS source picks it up like every other setting.
   */
  cursorScale?: number
  showResources: boolean
  /**
   * What the resource row shows: current stockpiles or the match totals
   * gathered. Optional so pre-toggle saved settings still parse; absent
   * means 'current'.
   */
  resourceView?: 'current' | 'gathered'
  showVillagers: boolean
  showFishing: boolean
  /** Settlements pill (standing town centers, the game's own tag). */
  showSettlements?: boolean
  /** Relics pill (captured relics; hover lists which). */
  showRelics?: boolean
  showPop: boolean
  /** Army value pill (resource value of living military units). */
  showArmyValue?: boolean
  /** Villagers-killed pill (special workers included). */
  showVillagerKills?: boolean
  /** Units-killed pill (the game's own total-kills counter). */
  showUnitsKilled?: boolean
  /**
   * The upgrades panel under each player's side: current armory and economy
   * upgrade tier icons. Toggled from the overlay itself (the button under
   * the resource toggle) as well as the Layout tab.
   */
  showUpgrades?: boolean
  /**
   * The unit breakdown drawer under the bar. Off by default: it is a caster's
   * detail view, not broadcast furniture, and it covers game screen.
   */
  showUnitDrawer?: boolean
  showProfile: boolean
  /**
   * The series score, on the game's clock strip. Off by default, and renamed
   * from the old `showSeries`: the score is opt-in broadcast furniture, and a
   * new key means settings files written before the Series tab toggle existed
   * land on the new default instead of carrying the old one forward.
   */
  showSeriesScore: boolean
  /**
   * The live chart panel in the middle of the screen (army/eco value over
   * game time). Toggled from the overlay's edge tab; travels in layout so
   * OBS shows and hides the panel with the caster's click.
   */
  showCharts?: boolean
  /** Which chart tab the panel shows; shared for the same reason. */
  chartTab?: 'army' | 'eco' | 'income' | 'villagers' | 'kills' | 'villagerKills' | 'armyEff' | 'eapm' | 'mapControl'
  /**
   * Show the players on opposite sides: the merge reverses the player order,
   * so every consumer (panels, charts, unit columns) flips together. For
   * matching the overlay to the casters' or the game's own seating.
   */
  swapSides?: boolean
  /**
   * Each scrolling panel's position (the unit-composition columns and the
   * queue slabs, per screen edge), as a FRACTION (0..1) of its scrollable
   * range. A panel scrolls on the surface the caster wheels over (the
   * desktop overlay, or OBS's Interact window), and every other surface
   * follows — without this the OBS browser source, which renders its own
   * copy of the page, sat at the top of a long list while the caster
   * scrolled. A fraction rather than pixels so surfaces of different
   * canvas heights land on the same rows. Transient: not persisted, reset
   * per match.
   */
  panelScroll?: Partial<Record<SharedScrollKey, number>>
  widgets: Record<WidgetId, WidgetPlacement>
}

/**
 * The per-player series the history sampler stores. `gathered` is the SUM
 * of the four resources gathered this match (face value) — the raw input
 * the income chart differentiates over a trailing game-time window;
 * `armyEff` is the killed/lost value ratio (null until both sides are
 * nonzero, capped at 10); `villagers` (the Workers tab) is living
 * villagers, fishing ships and caravans together; `villagerKills` (the
 * Worker-kills tab) counts every economic kill — villagers, fishing ships
 * and caravans (`workersKilled`); `mapControl` is the player's share of
 * claimed land in percent (the two players' shares sum to 100); the rest
 * chart directly.
 */
export const HISTORY_METRICS = ['army', 'eco', 'villagers', 'kills', 'villagerKills', 'gathered', 'armyEff', 'actions', 'mapControl'] as const
export type HistoryMetric = (typeof HISTORY_METRICS)[number]

/**
 * The sampled time series behind the chart panel, per player over GAME
 * time. Columns are aligned — `t[i]` is the game-time second of every
 * series' `i`-th entry; a null means the value could not be read at that
 * moment. Served at `/history`, rebuilt per match.
 */
export interface StatHistoryPayload {
  /** Game-time seconds, ascending. Playback speed never bends this axis. */
  t: number[]
  players: Array<{ slot: number } & Record<HistoryMetric, Array<number | null>>>
  /**
   * Age-up moments, for vertical event markers on every chart: the game
   * time at which a player's age FIRST read the given value. The starting
   * age is not an event, so archaic never appears here.
   */
  events: Array<{ t: number; slot: number; age: Age }>
}

export const DEFAULT_WIDGETS: Record<WidgetId, WidgetPlacement> = {
  p1: { visible: true },
  center: { visible: true },
  p2: { visible: true }
}

export const DEFAULT_LAYOUT: OverlayLayout = {
  // Fixed by design — the scale slider was removed, and settings pin any
  // persisted value back to this. Tuned against a 1440-tall canvas: every
  // rendering surface multiplies its own canvas-height-over-reference
  // factor on top (see OverlayRoot), so the overlay covers the same screen
  // fraction at every resolution; `scale` stays in the type for that
  // composition.
  scale: 1.6,
  language: 'auto',
  cursorScale: 1,
  showResources: true,
  resourceView: 'current',
  showVillagers: true,
  showFishing: true,
  showSettlements: true,
  showRelics: true,
  showPop: true,
  showArmyValue: true,
  showVillagerKills: true,
  showUnitsKilled: true,
  // Off by default: the upgrades panel is extra furniture below the bar,
  // opted into per broadcast via the overlay's ⚒ toggle or the Layout tab.
  showUpgrades: false,
  showUnitDrawer: true,
  showProfile: true,
  showSeriesScore: false,
  widgets: DEFAULT_WIDGETS
}

export interface GameState {
  tier: DataTier
  /**
   * Whether there is anything real to broadcast: live player records are
   * being read, or the caster configured players manually. False in menus
   * and between matches — overlay surfaces render nothing then, instead of
   * an empty two-player frame.
   */
  hasMatch: boolean
  matchTimeSec?: number
  players: PlayerState[]
  series: SeriesState
  layout: OverlayLayout
  provider: { id: ProviderId; status: ProviderStatusSummary }
  /** ms since epoch when this snapshot was assembled. */
  timestamp: number
}

/** Core live fields that must all resolve (for every player) for `live-full`. */
export const CORE_LIVE_FIELDS = [
  'player.resources.food',
  'player.resources.wood',
  'player.resources.gold',
  'player.resources.favor',
  'player.pop',
  'player.popCap',
  'player.age'
] as const

export const DEFAULT_PLAYER_COLORS = ['#3b82f6', '#ef4444', '#22c55e', '#eab308', '#a855f7', '#f97316', '#14b8a6', '#ec4899']

export function playerColor(slot: number): string {
  return DEFAULT_PLAYER_COLORS[(slot - 1) % DEFAULT_PLAYER_COLORS.length] ?? '#888888'
}

/** #rrggbb → hue in degrees, saturation and lightness as 0..1. Null when
 *  the string is not a hex colour this can read. */
function hexHsl(hex: string): { h: number; s: number; l: number } | null {
  const rgb = /^#?[0-9a-f]{6}$/i.test(hex.trim()) ? hex.trim().replace('#', '') : null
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
  return { h, s, l }
}

const PALETTE_HSL = DEFAULT_PLAYER_COLORS.map((c) => hexHsl(c)!)

/**
 * A game-read player colour SNAPPED to Obelisk's own palette: the entry
 * whose hue is circularly nearest. The game says WHICH colour a player is
 * (blue, red, green…) — that assignment is kept — but the exact shade
 * rendered is always Obelisk's, so a live match and the mock provider
 * (which has no game colour and falls back by slot) paint the same blue
 * and the same red on every surface. A colour too grey to have a
 * meaningful hue, or one that does not parse, falls back to the slot's
 * palette entry.
 */
export function canonicalPlayerColor(gameHex: string | undefined, slot: number): string {
  const c = gameHex ? hexHsl(gameHex) : null
  if (!c || c.s < 0.12) return playerColor(slot)
  let best = 0
  let bestD = Infinity
  for (let i = 0; i < PALETTE_HSL.length; i++) {
    let d = Math.abs(PALETTE_HSL[i]!.h - c.h)
    if (d > 180) d = 360 - d
    if (d < bestD) {
      bestD = d
      best = i
    }
  }
  return DEFAULT_PLAYER_COLORS[best]!
}
