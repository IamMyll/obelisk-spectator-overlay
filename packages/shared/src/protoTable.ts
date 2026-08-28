import { z } from 'zod'

/**
 * The game's unit definitions, extracted from its own data files by
 * `tools/proto/extract-protos.cjs`. It is what gives the unit registry's
 * per-proto counts a name and a price: counts alone are an army SIZE, and
 * what a broadcast wants is an army VALUE.
 *
 * Shipped as a data file next to the signature configs, and regenerated
 * rather than re-derived after a game patch.
 */

const costSchema = z
  .object({
    food: z.number().nonnegative().optional(),
    wood: z.number().nonnegative().optional(),
    gold: z.number().nonnegative().optional(),
    favor: z.number().nonnegative().optional()
  })
  .optional()

export const protoUnitSchema = z.object({
  /**
   * The game's proto id: the unit's position among proto.xml entries that
   * carry no `orderhint` attribute (see tools/proto). Confirmed against a
   * live game — `idMapping` records how.
   */
  index: z.number().int().min(0),
  name: z.string(),
  /**
   * The game's own localised name ("Yumi Horse Archer", "Nezha (Hero)"),
   * resolved from the English string table at extraction. `name` stays the
   * proto identifier — anchors, docs and diagnostics all speak in it.
   */
  label: z.string().optional(),
  cost: costSchema,
  pop: z.number().nonnegative().optional(),
  /** String-table key the label came from (e.g. `STR_UNIT_HOPLITE_NAME`). */
  displayName: z.string().optional(),
  military: z.boolean().default(false),
  countsTowardMilitaryScore: z.boolean().default(false),
  building: z.boolean().default(false),
  /**
   * The player cannot command this unit: it wears the game's NotCommandable
   * flag (summoned autonomous units — Fimbulwinter and Shrine of the Hunt
   * wolves, the Serpents, Coatlicue's anaconda) or NotSelectable (the
   * Asura's orbiting fire balls). The composition strip leaves these out.
   */
  uncontrollable: z.boolean().default(false),
  /**
   * The proto has an attack action with damage. For buildings this is the
   * map-control filter: a town center, tower, fortress or dock projects
   * control; a house, temple, wall or wonder does not.
   */
  attacks: z.boolean().default(false),
  /** The non-LogicalType half of the unit's type taxonomy. */
  types: z.array(z.string()).default([])
})

/**
 * The tracked upgrade lines: the armory's four (weapons, armor, shields,
 * ballistics), the three economy lines (gold mining, woodcutting, farming),
 * Burning Pitch, and the town center line (Fortified Town Center). The
 * panel lays these out itself (UpgradesPanel's 3x3 grid); order here only
 * has to be stable.
 */
export const UPGRADE_LINES = [
  'weapons',
  'armor',
  'shields',
  'ballistics',
  'pitch',
  'gold',
  'wood',
  'farm',
  'towncenter'
] as const
export type UpgradeLine = (typeof UPGRADE_LINES)[number]

/**
 * One upgrade tech. The armory lines have two parallel sets — the shared
 * Copper/Bronze/Iron set and the Aztec set (Flint/Jade/Obsidian weapons,
 * Feathered/Ceremonial/Sacred armor and shields) — so those lines carry two
 * techs per tier and a player's researched tech names which set they are on.
 * The economy lines and Ballistics are one shared set for every civilisation.
 */
export const upgradeTechSchema = z.object({
  /**
   * The game's own tech id, under the tech id rule (tools/proto/README.md):
   * unhinted `<tech>` entries in file order, then the order-hinted ones
   * appended sorted by hint. VERIFIED exactly against the game's id-ordered
   * tech name table read live — all 1455 ids matched — and pinned by anchors
   * in protoTableLoader.test.ts. This is the index the tech-status memory
   * read is keyed by.
   */
  index: z.number().int().min(0),
  name: z.string(),
  line: z.enum(UPGRADE_LINES),
  tier: z.number().int().min(1),
  /** The game's own localised name ("Bronze Shields"). */
  label: z.string().optional(),
  /** String-table key the label came from. */
  displayName: z.string().optional(),
  /** The game's own rollover text — what the tech does. Shown in the
   *  upgrades panel's tooltip under the name. */
  description: z.string().optional(),
  /** String-table key the description came from, for the per-language
   *  strings sidecar. */
  rolloverId: z.string().optional(),
  /** Art path in the game's files; the client entry carries a served file instead. */
  icon: z.string().optional(),
  /**
   * Major god this tech is exclusive to, when the tech tree gates it that
   * way (Thor's fourth armory tier). Derived by the extractor from which
   * `ArchaicAge<God>` tech unlocks it; absent = available to everyone whose
   * civ has the line.
   */
  god: z.string().optional()
})

export type UpgradeTech = z.infer<typeof upgradeTechSchema>

/**
 * One relic's tech. Every relic power is a tech named `Relic<Name>` that the
 * game activates for a player when the relic is garrisoned in their temple —
 * so a player's ACTIVE relic techs are the relics they hold, and this table
 * is what turns those tech ids back into relic names for the overlay's
 * tooltip. `index` is the game's tech id under the verified tech id rule.
 */
export const relicTechSchema = z.object({
  index: z.number().int().min(0),
  name: z.string(),
  /** The game's own localised relic name ("Ankh of Ra"). */
  label: z.string().optional(),
  /** String-table key the label came from. */
  displayName: z.string().optional(),
  /**
   * The game's own rollover text for the relic — what the bonus is
   * ("Provides a small trickle of Favor."). Shown in the pill's tooltip.
   */
  description: z.string().optional(),
  /** String-table key the description came from. */
  rolloverId: z.string().optional(),
  /** Art path in the game's files; the client entry carries a served file instead. */
  icon: z.string().optional()
})

export type RelicTech = z.infer<typeof relicTechSchema>

/**
 * One RESEARCHABLE tech — anything a player can queue in a building and
 * watch tick: armory and economy upgrades, unit-line upgrades, god techs,
 * the age-ups. The extractor's rule is the game's own data: a positive
 * `researchpoints`, a localised name and an icon. This is the list the
 * research queue names a tech in flight from; `index` is the game's tech
 * id under the verified tech id rule, the same id the memory read is keyed
 * by.
 */
export const researchTechSchema = z.object({
  index: z.number().int().min(0),
  name: z.string(),
  /** The game's own localised name ("Medium Infantry"). */
  label: z.string().optional(),
  displayName: z.string().optional(),
  /** The game's own rollover text — what the tech does. Shown in the
   *  queue's tooltip under the name. */
  description: z.string().optional(),
  /** String-table key the description came from. */
  rolloverId: z.string().optional(),
  /** Art path in the game's files; the client entry carries a served file instead. */
  icon: z.string().optional(),
  /** Research time in seconds at base speed (the tech tree's `researchpoints`). */
  researchPoints: z.number().nonnegative().optional(),
  cost: costSchema
})

export type ResearchTech = z.infer<typeof researchTechSchema>

export const protoTableSchema = z.object({
  schemaVersion: z.literal(1),
  source: z.looseObject({}).optional(),
  /**
   * Whether the table's indices have been confirmed to be the game's own
   * proto ids against a live game. Until they are, anything named from this
   * table is a guess, and the UI says so rather than putting a wrong unit
   * name on a broadcast. A patch that changes the proto list re-opens the
   * question, so this travels with the table rather than with the code.
   */
  idMapping: z
    .object({
      status: z.enum(['provisional', 'verified']).default('provisional'),
      note: z.string().optional(),
      /** Build the mapping was confirmed against, once it has been. */
      verifiedAgainstBuild: z.string().optional()
    })
    .default({ status: 'provisional' }),
  unitCount: z.number().int().optional(),
  units: z.array(protoUnitSchema),
  /**
   * Real units the game orders somewhere other than their file position
   * (`orderhint`), so they take no id from the numbered sequence and this
   * table cannot say which slot they hold. Carried for completeness and
   * never used for lookups: a count read from one of these renders as its
   * raw proto id rather than a name we cannot stand behind.
   */
  unnumbered: z.array(protoUnitSchema.omit({ index: true }).extend({ orderHint: z.string().optional() })).default([]),
  /** The tracked upgrade techs, for the overlay's upgrades panel. Optional
   *  so tables generated before the panel existed keep parsing. */
  upgrades: z.array(upgradeTechSchema).default([]),
  /** The relic techs, for the overlay's relic tooltip. Optional for the
   *  same reason. */
  relics: z.array(relicTechSchema).default([]),
  /** Every researchable tech, for the research queue. Optional for the
   *  same reason. */
  researches: z.array(researchTechSchema).default([])
})

export type ProtoUnit = z.infer<typeof protoUnitSchema>
export type ProtoTable = z.infer<typeof protoTableSchema>

export function parseProtoTable(raw: unknown): ProtoTable {
  return protoTableSchema.parse(raw)
}

/**
 * How each resource weighs into an army value:
 *
 *   value = food + wood + gold + favor × 10
 *
 * Favor is weighted rather than summed at face value because it is generated,
 * not gathered, and trickles in an order of magnitude slower than the mundane
 * resources — a myth unit's 15 favor represents far more of a match than 15
 * gold does. Ten is the multiplier that puts myth units' sticker prices in
 * believable proportion to human soldiers'.
 */
export const ARMY_VALUE_WEIGHTS = { food: 1, wood: 1, gold: 1, favor: 10 } as const

/** Weighted resource value of one unit of this proto. */
export function unitValue(unit: Pick<ProtoUnit, 'cost'>): number {
  if (!unit.cost) return 0
  let total = 0
  for (const r of Object.keys(ARMY_VALUE_WEIGHTS) as Array<keyof typeof ARMY_VALUE_WEIGHTS>) {
    total += (unit.cost[r] ?? 0) * ARMY_VALUE_WEIGHTS[r]
  }
  return total
}

/**
 * Human-readable form of a proto name: `YumiHorseArcher` → `Yumi Horse
 * Archer`, `ChuKoNu` → `Chu Ko Nu`, `UFOLazer` → `UFO Lazer`.
 *
 * FALLBACK only. The real display names come from the game's string table and
 * ship on each unit as `label`; this mechanical CamelCase split covers the
 * handful of protos the game gives no display name (2 of 500 military), and
 * tables generated before labels existed.
 */
export function prettyProtoName(name: string): string {
  return (
    name
      // wordBoundary → word Boundary (also digit→cap: Midas099X stays sane)
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      // capital runs keep together, splitting before a capitalised word:
      // UFOLazer → UFO Lazer
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      // letters → digits boundary: Midas099 → Midas 099
      .replace(/([a-zA-Z])([0-9])/g, '$1 $2')
      .trim()
  )
}

/**
 * Fallback display name for a relic tech: `RelicHeadOfOrpheus` → `Head Of
 * Orpheus`. Like `prettyProtoName`, only for when the table carries no
 * localised label for the tech.
 */
export function prettyRelicName(techName: string): string {
  return prettyProtoName(techName.replace(/^Relic/, ''))
}

/** protoId → living count. Nonzero entries only. */
export type UnitCounts = Record<number, number>

/**
 * Registry indices at or above this are the abstract-type/tag lists
 * (`AbstractFishingShip` and friends), not concrete protos: one entry covers
 * every civilisation's variant of a unit, so the same unit is tallied there
 * AND under its own proto. They are excluded from unit counts — counting both
 * double-counts the army — and read separately by name where a specific one
 * is wanted (the fishing-ship pill). A property of the game's data, so a
 * patch can move it.
 */
export const ABSTRACT_PROTO_BASE = 5000

/**
 * What the renderer needs to draw a unit breakdown: one small record per
 * proto. The full table carries every unit's taxonomy and is ~440KB; this is
 * the slice that crosses to the overlay and the OBS browser source.
 */
export interface ProtoClientEntry {
  name: string
  /** Localised display name; absent for the handful of protos without one. */
  label?: string
  military: boolean
  building: boolean
  /** The player cannot command this unit (see protoUnitSchema); the
   *  composition strip leaves it out. Absent = controllable. */
  uncontrollable?: boolean
  /** Precomputed `unitValue` — what one of these adds to an army value. */
  value: number
  /**
   * Per-resource cost, for the composition tooltip. `value` stays alongside it
   * because that is the number the overlay adds up, and recomputing the sum
   * per frame from this would invite the two to disagree.
   */
  cost?: { food?: number; wood?: number; gold?: number; favor?: number }
  /** Population each one occupies. */
  pop?: number
  /**
   * File name of this unit's icon, served from `/unit-icons/<icon>`. Absent
   * when the game ships no icon for the proto — the composition strip then
   * falls back to the unit's name.
   */
  icon?: string
}

/** What a relic pill needs: the localised name, the bonus text, the art. */
export interface RelicClientEntry {
  label?: string
  /** The game's own rollover text — what the relic does. */
  description?: string
  /** File name under `/unit-icons/`, like a unit entry's `icon`. */
  icon?: string
}

/** What the upgrades panel needs per tech: identity, position in its line, art. */
export interface UpgradeClientTech {
  name: string
  line: UpgradeLine
  tier: number
  label?: string
  /** What the tech does, in the game's own words. */
  description?: string
  /** File name under `/unit-icons/`, like a unit entry's `icon`. */
  icon?: string
  /** Major god this tech is exclusive to; absent = every civ with the line. */
  god?: string
}

/** What the research queue needs per tech: the localised name, the art,
 *  the base research time for the tooltip. */
export interface ResearchClientTech {
  label?: string
  /** What the tech does, in the game's own words. */
  description?: string
  /** File name under `/unit-icons/`, like a unit entry's `icon`. */
  icon?: string
  /** Research time in seconds at base speed. */
  time?: number
  cost?: { food?: number; wood?: number; gold?: number; favor?: number }
}

export interface ProtoClientTable {
  idMapping: ProtoTable['idMapping']
  units: Record<string, ProtoClientEntry>
  /** The tracked upgrade techs; empty for tables generated before them. */
  upgrades: UpgradeClientTech[]
  /** Relic tech name → display data, for the per-relic pills' tooltips. */
  relics: Record<string, RelicClientEntry>
  /** Researchable tech name → display data, for the research queue.
   *  Optional: a client holding a cached table from before the queue
   *  existed must not crash on it. */
  researches?: Record<string, ResearchClientTech>
}

/** protoId → icon file name, as `protos/icons/index.json` stores it. */
export type ProtoIconIndex = Record<string, string>

/**
 * One language's names for the table's entities, as
 * `tools/proto/extract-strings.cjs` writes them to `protos/strings/<code>.json`
 * from the game's own string table for that language: unit labels by proto
 * id, tech labels and descriptions by tech name (upgrades, relics and
 * researchable techs share the namespace, as they do in the tech tree).
 * Merged over the table's English at `toClientTable`; an entity a language
 * lacks keeps its English.
 */
export interface ProtoStrings {
  language: string
  units: Record<string, { label?: string }>
  techs: Record<string, { label?: string; description?: string }>
}

export function toClientTable(
  table: ProtoTable,
  icons: ProtoIconIndex = {},
  techIcons: Record<string, string> = {},
  strings: ProtoStrings | null = null
): ProtoClientTable {
  const unitLabel = (unit: ProtoUnit): string | undefined => strings?.units[String(unit.index)]?.label ?? unit.label
  const techText = (t: { name: string; label?: string; description?: string }): { label?: string; description?: string } => {
    const s = strings?.techs[t.name]
    return { label: s?.label ?? t.label, description: s?.description ?? t.description }
  }
  const units: Record<string, ProtoClientEntry> = {}
  for (const unit of table.units) {
    const icon = icons[String(unit.index)]
    const label = unitLabel(unit)
    units[String(unit.index)] = {
      name: unit.name,
      ...(label ? { label } : {}),
      military: unit.military,
      building: unit.building,
      ...(unit.uncontrollable ? { uncontrollable: true } : {}),
      value: unitValue(unit),
      ...(unit.cost ? { cost: unit.cost } : {}),
      ...(unit.pop ? { pop: unit.pop } : {}),
      ...(icon ? { icon } : {})
    }
  }
  const upgrades: UpgradeClientTech[] = table.upgrades.map((t) => {
    const icon = techIcons[t.name]
    const { label, description } = techText(t)
    return {
      name: t.name,
      line: t.line,
      tier: t.tier,
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
      ...(t.god ? { god: t.god } : {})
    }
  })
  const relics: Record<string, RelicClientEntry> = {}
  for (const r of table.relics) {
    const icon = techIcons[r.name]
    const { label, description } = techText(r)
    relics[r.name] = {
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {})
    }
  }
  const researches: Record<string, ResearchClientTech> = {}
  for (const r of table.researches) {
    const icon = techIcons[r.name]
    const { label, description } = techText(r)
    researches[r.name] = {
      ...(label ? { label } : {}),
      ...(description ? { description } : {}),
      ...(icon ? { icon } : {}),
      ...(r.researchPoints ? { time: r.researchPoints } : {}),
      ...(r.cost ? { cost: r.cost } : {})
    }
  }
  return { idMapping: table.idMapping, units, upgrades, relics, researches }
}

/** Index a table by proto id for repeated lookups. */
export function indexProtoTable(table: ProtoTable): Map<number, ProtoUnit> {
  return new Map(table.units.map((u) => [u.index, u]))
}

export interface ArmyValuation {
  /** Resource value of the living military units the table could price. */
  value: number
  /** Units the table knows, military or not. */
  knownUnits: number
  /**
   * Units whose proto the table cannot name, so cannot price. Not zero in
   * practice: the game leaves some units unnumbered (see `unnumbered`), and a
   * whole civilisation can land there — the Aztec roster does. An army made
   * only of those must not report as an army worth nothing.
   */
  unknownUnits: number
}

/**
 * Value a player's living army. Protos the table does not know are counted as
 * unknown rather than as free: silently contributing 0 makes a missing price
 * look like a small army, which is the one failure that would go unnoticed on
 * a broadcast.
 */
export function valueArmy(counts: UnitCounts, byId: Map<number, ProtoUnit>): ArmyValuation {
  let value = 0
  let knownUnits = 0
  let unknownUnits = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (!unit) {
      unknownUnits += count
      continue
    }
    knownUnits += count
    if (unit.military) value += unitValue(unit) * count
  }
  return { value, knownUnits, unknownUnits }
}

/** Just the number, for callers that have already handled coverage. */
export function armyValueOf(counts: UnitCounts, byId: Map<number, ProtoUnit>): number {
  return valueArmy(counts, byId).value
}

/**
 * Value a player's living ECONOMY the way `valueArmy` values the army: the
 * summed cost (favor at 10x) of every living non-military, non-building
 * unit — villagers and their civ specials, fishing ships, caravans.
 * Buildings stay out deliberately: counting farms and docks would fold map
 * control into a number that means "what was spent on the workforce", and
 * herd animals ride along harmlessly at their (zero) cost. Coverage
 * semantics are identical to `valueArmy`, so the two pills fail the same
 * way on the same registry.
 */
export function valueEconomy(counts: UnitCounts, byId: Map<number, ProtoUnit>): ArmyValuation {
  let value = 0
  let knownUnits = 0
  let unknownUnits = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (!unit) {
      unknownUnits += count
      continue
    }
    knownUnits += count
    if (!unit.military && !unit.building) value += unitValue(unit) * count
  }
  return { value, knownUnits, unknownUnits }
}

/**
 * The military POPULATION a unit registry implies: Σ count × pop over the
 * military, non-building protos — the unit-weighted figure the game's HUD
 * economy record carries in its `military` field (a berserk is 2, not 1).
 *
 * Null the moment certainty is gone: an owned proto the table cannot name
 * might be military, and a military proto without a pop cost cannot be
 * weighed. This figure serves as EVIDENCE for attributing an ambiguous
 * economy record to its player (state/armyValue.ts's resolveEconomyTwins),
 * where "don't know" is safe and a confident wrong sum would pin another
 * player's economy onto the panel.
 */
export function militaryPopulation(counts: UnitCounts, byId: Map<number, ProtoUnit>): number | null {
  let pop = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (!unit) return null
    if (!unit.military || unit.building) continue
    if (unit.pop === undefined) return null
    pop += unit.pop * count
  }
  return pop
}

/**
 * The villager POPULATION a unit registry implies: Σ count × pop over the
 * villager-class protos — what the workforce occupies in the pop bar, so an
 * Atlantean citizen weighs 2 and a Kuafu 3. A villager proto without a
 * `pop` field weighs 0: the table omits the field when the game charges
 * none (the Clay Peasant), which is the opposite convention from
 * `militaryPopulation`'s strict null — a display figure can afford it.
 *
 * Null on any unknown proto, same rule as `militaryPopulation`: it might
 * be a villager, and the overlay falls back to the plain headcount rather
 * than showing a confidently wrong sum.
 */
export function villagerPopulation(counts: UnitCounts, byId: Map<number, ProtoUnit>): number | null {
  let pop = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (!unit) return null
    if (unit.building || !isVillagerProto(unit)) continue
    pop += (unit.pop ?? 0) * count
  }
  return pop
}

/**
 * The villager HEADCOUNT a unit registry implies: Σ count over the
 * villager-class protos, bodies rather than population. The two differ
 * wherever a civ's worker is not one pop — an Atlantean citizen weighs 2,
 * a Kuafu 3, a Clay Peasant nothing — and the memory field the overlay
 * calls `villagers` is the game's POPULATION figure (see the signature
 * notes), so this registry sum is the only true body count.
 *
 * Null on any unknown proto, same rule as `villagerPopulation`: a stranger
 * might be a villager, and a confidently short count is worse than none.
 */
export function villagerHeadcount(counts: UnitCounts, byId: Map<number, ProtoUnit>): number | null {
  let heads = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (!unit) return null
    if (unit.building || !isVillagerProto(unit)) continue
    heads += count
  }
  return heads
}

/** The game's tag for fishing ships, all civs — carried by the concrete
 *  ship protos in their `types`, same shape as VILLAGER_TYPE. */
export const FISHING_SHIP_TYPE = 'AbstractFishingShip'

export function isFishingShipProto(unit: Pick<ProtoUnit, 'types'>): boolean {
  return unit.types.includes(FISHING_SHIP_TYPE)
}

/**
 * The POPULATION the whole gathering economy occupies: Σ count × pop over
 * villagers, fishing ships and trade caravans — the EFF pill's denominator.
 * Pop-free workers (the Clay Peasant) weigh 0 and so drop out, by design:
 * the figure reads "gathered per pop spent on economy". Same null contract
 * as `villagerPopulation`: an unknown proto nulls the answer rather than
 * undercounting a denominator (which would silently inflate the rate).
 */
export function economyPopulation(counts: UnitCounts, byId: Map<number, ProtoUnit>): number | null {
  let pop = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (!unit) return null
    if (unit.building) continue
    if (!isVillagerProto(unit) && !isFishingShipProto(unit) && !isTradeUnitProto(unit)) continue
    pop += (unit.pop ?? 0) * count
  }
  return pop
}

/**
 * The game's cTechStatus encoding, as `kbTechGetStatus` returns it and the
 * helper reports it: 0 unobtainable, 1 obtainable, 2 active (researched).
 */
export const TECH_STATUS_ACTIVE = 2

/**
 * A player's upgrade panel state from raw tech statuses: per line, the NAME
 * of the highest-tier tech whose status reads active/researched — the shape
 * `PlayerLiveState.upgrades` carries and the mock produces directly.
 *
 * The armory's parallel sets (shared and Aztec) coexist in one line; a civ
 * only ever researches one set, so the highest active tier is unambiguous.
 * Statuses 0/1 (locked/merely available) contribute nothing: the panel shows
 * what a player HAS, not what they could buy.
 */
export function deriveUpgrades(
  statuses: Record<number, number>,
  upgrades: Array<Pick<UpgradeTech, 'index' | 'name' | 'line' | 'tier'>>
): Partial<Record<UpgradeLine, string>> {
  const best: Partial<Record<UpgradeLine, { tier: number; name: string }>> = {}
  for (const t of upgrades) {
    if (statuses[t.index] !== TECH_STATUS_ACTIVE) continue
    const cur = best[t.line]
    if (!cur || t.tier > cur.tier) best[t.line] = { tier: t.tier, name: t.name }
  }
  const out: Partial<Record<UpgradeLine, string>> = {}
  for (const line of UPGRADE_LINES) {
    const hit = best[line]
    if (hit) out[line] = hit.name
  }
  return out
}

/**
 * A player's in-flight research from raw per-tech progress (`techId →
 * percent`, strictly 0..100 exclusive — the helper already excludes 0 and
 * 100): per line, the NAME and percent of the upgrade tech being researched —
 * the shape `PlayerLiveState.researching` carries and the overlay draws as a
 * radial wipe. A line can only have one tech in flight; should a misread ever
 * offer two, the higher tier wins, matching deriveUpgrades' direction.
 */
export function deriveResearching(
  progress: Record<number, number>,
  upgrades: Array<Pick<UpgradeTech, 'index' | 'name' | 'line' | 'tier'>>
): Partial<Record<UpgradeLine, { name: string; pct: number }>> {
  const best: Partial<Record<UpgradeLine, { tier: number; name: string; pct: number }>> = {}
  for (const t of upgrades) {
    const pct = progress[t.index]
    if (pct === undefined || !(pct > 0 && pct < 100)) continue
    const cur = best[t.line]
    if (!cur || t.tier > cur.tier) best[t.line] = { tier: t.tier, name: t.name, pct }
  }
  const out: Partial<Record<UpgradeLine, { name: string; pct: number }>> = {}
  for (const line of UPGRADE_LINES) {
    const hit = best[line]
    if (hit) out[line] = { name: hit.name, pct: hit.pct }
  }
  return out
}

/** One tech in flight, as the research queue carries it. */
export interface ResearchQueueEntry {
  /** The tech NAME (identifier); the renderer resolves label and art. */
  name: string
  /** Percent complete, strictly between 0 and 100. */
  pct: number
}

/**
 * A player's whole research queue from raw per-tech progress (`techId →
 * percent`, strictly 0..100 exclusive): every researchable tech in flight,
 * furthest along first — the order a queue column reads top to bottom, and
 * a stable one, since a tech only ever moves up. A tech id the table cannot
 * name is left out: the queue draws the game's own art or nothing, and a
 * raw id would read as clutter on a broadcast.
 */
export function deriveResearchQueue(
  progress: Record<number, number>,
  researches: Array<Pick<ResearchTech, 'index' | 'name'>>
): ResearchQueueEntry[] {
  const out: ResearchQueueEntry[] = []
  for (const t of researches) {
    const pct = progress[t.index]
    if (pct === undefined || !(pct > 0 && pct < 100)) continue
    out.push({ name: t.name, pct })
  }
  out.sort((a, b) => b.pct - a.pct || a.name.localeCompare(b.name))
  return out
}

/**
 * The game's own tag for "this unit is a villager", carried in each proto's
 * `types`. It covers exactly the set a caster means by the word: every
 * civilisation's villager plus the dual-worker specials — Norse dwarves,
 * Atlantean hero citizens, Kuafu and Hero Kuafu — while excluding caravans
 * and fishing ships, which have their own tags.
 */
export const VILLAGER_TYPE = 'AbstractVillager'

export function isVillagerProto(unit: Pick<ProtoUnit, 'types'>): boolean {
  return unit.types.includes(VILLAGER_TYPE)
}

/**
 * The dual-worker civs' SPECIAL workers, by the game's own tags: Norse
 * dwarves (AbstractDwarf), Atlantean hero citizens (VillagerHero), Kuafu
 * and Hero Kuafu (AbstractKuafu). Every one is also AbstractVillager — the
 * specials are a subset of the villager class, which is what lets a loss
 * tally split "villagers, of which specials" without double counting.
 */
const SPECIAL_WORKER_TYPES = ['AbstractDwarf', 'VillagerHero', 'AbstractKuafu']

export function isSpecialWorkerProto(unit: Pick<ProtoUnit, 'types'>): boolean {
  return SPECIAL_WORKER_TYPES.some((t) => unit.types.includes(t))
}

/**
 * Projectiles ARE units in the game's registry: an arrow in flight is an
 * owned unit that appears at the shot and vanishes at the hit, seconds
 * later. Any tally that treats registry disappearance as death must skip
 * them — a hunter firing at a boar otherwise racks up phantom "unit
 * deaths" with every volley. The game's own `Projectile` tag covers the
 * effect transients too (sky lanterns, implosion VFX); the name prefix
 * catches ProjectileFireTornado, which the data ships mistagged as a bare
 * Unit.
 */
export const PROJECTILE_TYPE = 'Projectile'

export function isProjectileProto(unit: Pick<ProtoUnit, 'name' | 'types'>): boolean {
  return unit.types.includes(PROJECTILE_TYPE) || unit.name.startsWith('Projectile')
}

/**
 * Registry transients that are not really anyone's units: projectiles in
 * flight, the EmbellishmentClass decor (waypoint and gather flags, god
 * power effect markers, eye candy — 544 protos, none military and none a
 * villager), and the fog-reveal markers the game spawns around combat.
 * The revealers need the name match: AttackRevealer and its siblings ship
 * with EMPTY types, and they flap in and out fast enough to dominate a
 * delta tally (observed live: +2/-2 every poll around a boar fight).
 */
export const EMBELLISHMENT_TYPE = 'EmbellishmentClass'

export function isEphemeralProto(unit: Pick<ProtoUnit, 'name' | 'types'>): boolean {
  return isProjectileProto(unit) || unit.types.includes(EMBELLISHMENT_TYPE) || unit.name.includes('Revealer')
}

/**
 * Villagers among a per-proto kill tally (`protoId → kills`, the shape the
 * helper reports from the game's kill-statistics array). Classified by the
 * game's own AbstractVillager tag, so dwarves, Kuafu, Hero Kuafu and hero
 * citizens all count. Kills of protos the table does not know cannot be
 * classified and are left out — an undercount, not a guess.
 */
export function countVillagerKills(kills: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let total = 0
  for (const [id, count] of Object.entries(kills)) {
    const unit = byId.get(Number(id))
    if (unit && isVillagerProto(unit)) total += count
  }
  return total
}

/**
 * Every WORKER in a per-proto kill tally: villagers (AbstractVillager, as
 * countVillagerKills) plus fishing ships and caravans by their own tags.
 * The economic damage of raiding in one number. Unknown protos are left
 * out, as above.
 */
export function countWorkerKills(kills: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let total = 0
  for (const [id, count] of Object.entries(kills)) {
    const unit = byId.get(Number(id))
    if (!unit || unit.building) continue
    if (isVillagerProto(unit) || isFishingShipProto(unit) || isTradeUnitProto(unit)) total += count
  }
  return total
}

/**
 * The VALUE of the military units in a per-proto kill tally, priced by the
 * army-value rule (favor ×10) over military non-building protos — killed
 * buildings are razing and killed wildlife is hunting, neither a trade.
 * Feeds the ARMY EFF ratio: in a 1v1 one player's figure is the other's
 * army value LOST, so both sides of the ratio come from one source and
 * fail the same way. Kills of protos the table cannot price are left out
 * — an undercount, not a guess.
 */
export function valueMilitaryKills(kills: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let value = 0
  for (const [id, count] of Object.entries(kills)) {
    const unit = byId.get(Number(id))
    if (unit && unit.military && !unit.building) value += unitValue(unit) * count
  }
  return value
}

/**
 * The WORKER kills inside a per-proto kill tally, broken out the way the
 * LOST pill speaks them: the villagers' pop weight and pop-free (clay)
 * split, the fishing ships and trade caravans sunk or raided, and the
 * total population all of them occupied. Workers here means the same set
 * `economyPopulation` prices — every civ's villager class plus fishing
 * ships and caravans — because a boat lost off the shoreline costs a
 * player their economy exactly the way a raided villager does.
 *
 * These mirror the LOST pill's figures when loss tracking starts
 * mid-match: the registry deltas can only see deaths they watched, but the
 * kill array remembers WHICH protos died. Unknown protos are left out — an
 * undercount, not a guess.
 */
export function countWorkerKillDetail(
  kills: UnitCounts,
  byId: Map<number, ProtoUnit>
): { villagerPop: number; clay: number; fishingShips: number; caravans: number; pop: number } {
  let villagerPop = 0
  let clay = 0
  let fishingShips = 0
  let caravans = 0
  let pop = 0
  for (const [id, count] of Object.entries(kills)) {
    const unit = byId.get(Number(id))
    if (!unit || unit.building) continue
    if (isVillagerProto(unit)) {
      villagerPop += (unit.pop ?? 0) * count
      if ((unit.pop ?? 0) === 0) clay += count
    } else if (isFishingShipProto(unit)) {
      fishingShips += count
    } else if (isTradeUnitProto(unit)) {
      caravans += count
    } else {
      // Not a worker at all — a soldier, a myth unit, a razed wall.
      continue
    }
    pop += (unit.pop ?? 0) * count
  }
  return { villagerPop, clay, fishingShips, caravans, pop }
}

/**
 * The game's own tag for "this building is a town center", carried in each
 * proto's `types`. It covers every functioning variant — TownCenter, the
 * Chinese VillageCenter, CitadelCenter — while excluding the empty
 * `Settlement` socket, which is tagged AbstractSettlement but NOT
 * AbstractTownCenter (an unclaimed site is not a settlement a player HAS).
 */
export const TOWN_CENTER_TYPE = 'AbstractTownCenter'

export function isTownCenterProto(unit: Pick<ProtoUnit, 'types'>): boolean {
  return unit.types.includes(TOWN_CENTER_TYPE)
}

/**
 * The game's own tag for trade caravans, carried in each proto's `types` —
 * every civ's Caravan variant wears it, and nothing else does (fishing
 * ships are EconomicUnit but not TradeUnit).
 */
export const TRADE_UNIT_TYPE = 'TradeUnit'

export function isTradeUnitProto(unit: Pick<ProtoUnit, 'types'>): boolean {
  return unit.types.includes(TRADE_UNIT_TYPE)
}

/**
 * Living trade caravans among a player's units, classified by the game's
 * own TradeUnit tag — same contract as `countSettlements`: protos the table
 * does not know are left out, an undercount rather than a guess.
 */
export function countCaravans(counts: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let total = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (unit && isTradeUnitProto(unit)) total += count
  }
  return total
}

/** The game's tag for gaia's wildlife — every huntable, herdable and
 *  predator carries it, and no player-trained unit does. */
export const NATURE_TYPE = 'Nature'

/**
 * PLAYER-unit deaths implied by a kills tally (`victimProtoId → kills`):
 * hunted wildlife is gathering rather than a unit lost, and a razed
 * building is not a unit, so Nature-tagged and building protos stay out.
 * Unknown protos cannot be classified and stay out too — an undercount,
 * never a guess.
 */
export function countUnitDeaths(kills: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let total = 0
  for (const [id, count] of Object.entries(kills)) {
    const unit = byId.get(Number(id))
    if (unit && !unit.building && !unit.types.includes(NATURE_TYPE)) total += count
  }
  return total
}

/**
 * Standing town centers among a player's living units (`protoId → count`,
 * the registry shape the helper reports). Classified by the game's own
 * AbstractTownCenter tag, like `countVillagerKills` classifies by
 * AbstractVillager. Protos the table does not know cannot be classified and
 * are left out — an undercount, not a guess.
 */
export function countSettlements(counts: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let total = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (unit && isTownCenterProto(unit)) total += count
  }
  return total
}

/**
 * Fishing ships afloat among a player's units, classified by OUR table's
 * AbstractFishingShip tag — same contract as `countCaravans`. Preferred
 * over the game's own abstract-slot tally, which was seen counting a
 * Nereid: the extracted table pins the classification to exactly the seven
 * FishingShip* protos, whatever the running build's abstract membership
 * says.
 */
export function countFishingShips(counts: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let total = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (unit && isFishingShipProto(unit)) total += count
  }
  return total
}

/** The Chinese village center proto. By NAME: it wears the same
 *  AbstractTownCenter tag as everyone's town centers, and no tag singles
 *  it out. */
export const VILLAGE_CENTER_NAME = 'VillageCenter'

/**
 * The village centers among a player's settlements — the subset of the
 * `countSettlements` figure that is the Chinese variant, so the settlement
 * pill's tooltip can split "2 town centers, 1 village center".
 */
export function countVillageCenters(counts: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let total = 0
  for (const [id, count] of Object.entries(counts)) {
    const unit = byId.get(Number(id))
    if (unit && unit.name === VILLAGE_CENTER_NAME) total += count
  }
  return total
}

/**
 * The relic proto. By NAME, not a tag: the game gives relics no abstract
 * type worth filtering on (`Nature`/`NatureClass` covers half the map), and
 * the name-prefixed `RelicMonkey`/`RelicGoldenLion` are myth units, not
 * relics. A relic on the ground belongs to Gaia; one carried by a hero or
 * garrisoned in a temple sits in its OWNER's registry — so a player's count
 * of this proto is exactly the relics they have captured (ground-truthed in
 * docs/retold-findings.md: a Greek player's inventory reading "2 Relic").
 */
export const RELIC_PROTO_NAME = 'Relic'

/** Relics this player holds, from their living-unit registry counts. */
export function countRelics(counts: UnitCounts, byId: Map<number, ProtoUnit>): number {
  let total = 0
  for (const [id, count] of Object.entries(counts)) {
    if (byId.get(Number(id))?.name === RELIC_PROTO_NAME) total += count
  }
  return total
}
