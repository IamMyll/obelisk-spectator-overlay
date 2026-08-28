import {
  countCaravans,
  countFishingShips,
  countRelics,
  countSettlements,
  countUnitDeaths,
  countVillageCenters,
  countWorkerKillDetail,
  countVillagerKills,
  countWorkerKills,
  deriveResearchQueue,
  deriveResearching,
  deriveUpgrades,
  economyPopulation,
  militaryPopulation,
  TECH_STATUS_ACTIVE,
  valueArmy,
  valueEconomy,
  valueMilitaryKills,
  villagerHeadcount,
  villagerPopulation,
  type LiveSnapshot,
  type LiveSnapshotPlayer,
  type ProtoUnit,
  type RelicTech,
  type ResearchTech,
  type UpgradeTech
} from '@obelisk/shared'

/**
 * Price every player's living army AND economy on the way into the state
 * bus — one registry pass each, the same cost rule (favor at 10x), military
 * units on one side, villagers/fishing ships/caravans on the other.
 *
 * Deliberately central rather than inside the memory provider: the mock
 * provider's simulated armies get the same number by the same rule, the
 * providers stay ignorant of the game's data files, and there is one place
 * where "army value" is defined.
 *
 * Three outcomes, and the difference between them matters on a broadcast:
 *
 * - no unit counts at all (no registry read yet, or a provider that cannot
 *   supply them) → no `armyValue`. Zero is a claim about an empty army.
 * - counts the table cannot price a single one of → also no `armyValue`. A
 *   civilisation can land entirely outside the numbered protos (the Aztec
 *   roster does), and reporting that player as fielding nothing would be a
 *   confident, wrong number rather than a missing one.
 * - counts partly priceable → `armyValue` with `armyValuePartial`, so the
 *   overlay can show it as the floor it is.
 *
 * The economy figure shares each outcome tick for tick: both valuations see
 * the same registry, so their coverage is identical by construction.
 */
export function priceArmies(snapshot: LiveSnapshot, byId: Map<number, ProtoUnit>): LiveSnapshot {
  if (byId.size === 0) return snapshot
  let touched = false
  const players = snapshot.players.map((p): LiveSnapshotPlayer => {
    if (!p.live.unitCounts) return p
    const army = valueArmy(p.live.unitCounts, byId)
    if (army.knownUnits === 0) return p
    const economy = valueEconomy(p.live.unitCounts, byId)
    touched = true
    return {
      ...p,
      live: {
        ...p.live,
        armyValue: Math.round(army.value),
        economyValue: Math.round(economy.value),
        ...(army.unknownUnits > 0 ? { armyValuePartial: true, economyValuePartial: true } : {})
      }
    }
  })
  return touched ? { ...snapshot, players } : snapshot
}

/**
 * Derive each player's villagers-killed figure from their per-proto kill
 * tally, in the same central spot armies are priced and for the same reason:
 * classification belongs to the proto table, not to any provider.
 *
 * Runs only for players whose `unitKills` exists at all — the helper sends
 * the map (empty included) exactly when the kills array was readable, so a
 * derived 0 really means "no villager kills yet" rather than "could not
 * see". Kills of protos the table cannot classify are left out, which can
 * only undercount.
 */
export function tallyVillagerKills(snapshot: LiveSnapshot, byId: Map<number, ProtoUnit>): LiveSnapshot {
  if (byId.size === 0) return snapshot
  let touched = false
  const players = snapshot.players.map((p): LiveSnapshotPlayer => {
    if (!p.live.unitKills) return p
    touched = true
    return {
      ...p,
      live: {
        ...p.live,
        villagersKilled: countVillagerKills(p.live.unitKills, byId),
        // Every economic kill — villagers plus boats and caravans — for the
        // Worker-kills chart, which counts raiding damage in full.
        workersKilled: countWorkerKills(p.live.unitKills, byId),
        // The same tally priced: what the kills were WORTH (military only),
        // one side of the ARMY EFF ratio; deriveLosses mirrors it to the
        // victim as armyValueDied.
        armyValueKilled: valueMilitaryKills(p.live.unitKills, byId)
      }
    }
  })
  return touched ? { ...snapshot, players } : snapshot
}

/**
 * Derive what each player HOLDS from their living-unit registry, beside the
 * other registry-derived stats and for the same reason: classification by
 * the game's own tags belongs to the proto table, not to any provider.
 *
 * - `settlements`: standing town centers (AbstractTownCenter — TownCenter,
 *   the Chinese VillageCenter, CitadelCenter).
 * - `caravans`: living trade caravans (the TradeUnit tag).
 * - `relicCount`: relics owned (the Relic proto; a relic on the ground is
 *   Gaia's, a carried or garrisoned one is its owner's).
 *
 * Runs only for players whose `unitCounts` exists — a derived 0 means the
 * registry was read and holds none, which for settlements is a headline
 * (they lost every town center), not noise.
 */
export function tallyHoldings(snapshot: LiveSnapshot, byId: Map<number, ProtoUnit>): LiveSnapshot {
  if (byId.size === 0) return snapshot
  let touched = false
  const players = snapshot.players.map((p): LiveSnapshotPlayer => {
    if (!p.live.unitCounts) return p
    touched = true
    const villagerPop = villagerPopulation(p.live.unitCounts, byId)
    const villagerHeads = villagerHeadcount(p.live.unitCounts, byId)
    const economyPop = economyPopulation(p.live.unitCounts, byId)
    const villageCenters = countVillageCenters(p.live.unitCounts, byId)
    return {
      ...p,
      live: {
        ...p.live,
        settlements: countSettlements(p.live.unitCounts, byId),
        ...(villageCenters > 0 ? { villageCenters } : {}),
        caravans: countCaravans(p.live.unitCounts, byId),
        // Overrides the helper's abstract-slot figure: the game's own
        // AbstractFishingShip tally was seen counting a Nereid, and the
        // registry + our table classifies exactly the real fishing ships.
        fishingShips: countFishingShips(p.live.unitCounts, byId),
        relicCount: countRelics(p.live.unitCounts, byId),
        ...(villagerPop !== null ? { villagerPop } : {}),
        ...(villagerHeads !== null ? { villagerHeads } : {}),
        ...(economyPop !== null ? { economyPop } : {})
      }
    }
  })
  return touched ? { ...snapshot, players } : snapshot
}

/** Population-scale sanity bound for adopted candidate fields — the same
 *  ceiling the memory provider applies to its own villager/pop reads. */
const CANDIDATE_MAX = 400

const RESOURCE_KEYS = ['food', 'wood', 'gold', 'favor'] as const

/**
 * The single candidate whose resource stockpiles equal this player's own —
 * the strongest evidence available. The economy record mirrors the four
 * amounts, and the player's `live.resources` come from the stats tracker,
 * which is slot-keyed: four independent quantities agreeing exactly is a
 * fingerprint (verified against a live replay: two records tied on pop,
 * popCap AND military still differed cleanly here). All four must be
 * present on both sides and match exactly — while the game runs, the two
 * structures are read moments apart and can skew transiently, and a skewed
 * tick simply resolves nothing until the next one.
 */
function resourceMatch(p: LiveSnapshotPlayer, candidates: Array<Record<string, number>>): number | null {
  const r = p.live.resources
  if (!r || RESOURCE_KEYS.some((k) => r[k] === undefined)) return null
  const hits = candidates.flatMap((c, i) =>
    RESOURCE_KEYS.every((k) => typeof c[k] === 'number' && Math.round(c[k]!) === r[k]) ? [i] : []
  )
  return hits.length === 1 ? hits[0]! : null
}

/**
 * Attribute ambiguous economy records to their players by evidence only the
 * app holds, in the same central spot armies are priced and for the same
 * reason: pricing a registry is the proto table's knowledge.
 *
 * The memory provider joins each player to their HUD economy record on
 * (pop, popCap); while every player sits at the same values — any match
 * start, and a paused early replay indefinitely — the helper refuses to
 * guess between the matching records and passes them through as
 * `economyCandidates` instead. Two discriminators break the tie:
 *
 * 1. resource fingerprint — the record carries the four stockpiles, and the
 *    player's own come slot-keyed from the stats tracker (resourceMatch);
 * 2. military population — the identity-keyed unit registry priced against
 *    the proto table must equal the record's `military` field, usable only
 *    while the candidates' military figures actually differ.
 *
 * When either pins a player to exactly one candidate — and no two players
 * to the same one — the record's villagers, idle count, military pop and
 * gatherer split are that player's with certainty. Anything short of a
 * unique, collision-free match adopts nothing: a wrong economy on a
 * broadcast is strictly worse than a blank one. Fields the helper already
 * served (the twins' agreed values) are never overwritten, and the
 * candidates are stripped from the outgoing snapshot either way — they are
 * transport, not state.
 */
export function resolveEconomyTwins(snapshot: LiveSnapshot, byId: Map<number, ProtoUnit>): LiveSnapshot {
  if (!snapshot.players.some((p) => p.economyCandidates?.length)) return snapshot

  // Players sharing one ambiguity carry the same candidate list; a team
  // game can hold several independent ambiguities, so group by list.
  const groups = new Map<string, LiveSnapshotPlayer[]>()
  for (const p of snapshot.players) {
    if (!p.economyCandidates?.length) continue
    const key = JSON.stringify(p.economyCandidates)
    const group = groups.get(key)
    if (group) group.push(p)
    else groups.set(key, [p])
  }

  const claimed = new Map<LiveSnapshotPlayer, Record<string, number>>()
  for (const group of groups.values()) {
    const candidates = group[0]!.economyCandidates!
    const mils = candidates.map((c) => c['military'])
    // Military only discriminates while the candidates' figures differ.
    const milsDistinct =
      !mils.some((m) => typeof m !== 'number') && new Set(mils).size === mils.length
    const picks = new Map<LiveSnapshotPlayer, number>()
    const claims = new Map<number, number>()
    for (const p of group) {
      let idx = resourceMatch(p, candidates)
      if (idx === null && milsDistinct && byId.size > 0 && p.live.unitCounts) {
        const derived = militaryPopulation(p.live.unitCounts, byId)
        if (derived !== null && mils.indexOf(derived) >= 0) idx = mils.indexOf(derived)
      }
      if (idx === null) continue
      picks.set(p, idx)
      claims.set(idx, (claims.get(idx) ?? 0) + 1)
    }
    // Two players claiming one record: at least one of them would be
    // wrong, so neither adopts it.
    for (const [p, idx] of picks) {
      if (claims.get(idx) === 1) claimed.set(p, candidates[idx]!)
    }
  }

  const players = snapshot.players.map((p): LiveSnapshotPlayer => {
    if (!p.economyCandidates) return p
    const { economyCandidates: _stripped, ...rest } = p
    const c = claimed.get(p)
    if (!c) return rest
    const num = (k: string): number | undefined => {
      const v = c[k]
      return typeof v === 'number' && v >= 0 && v <= CANDIDATE_MAX ? Math.round(v) : undefined
    }
    const live = { ...rest.live }
    const adopt = (key: 'villagers' | 'idleWorkers' | 'militaryPop', v: number | undefined): void => {
      if (v !== undefined && live[key] === undefined) live[key] = v
    }
    adopt('villagers', num('villagers'))
    adopt('idleWorkers', num('idleVillagers'))
    adopt('militaryPop', num('military'))
    const gatherers = { ...(live.gatherers ?? {}) }
    for (const r of ['food', 'wood', 'gold', 'favor'] as const) {
      if (gatherers[r] === undefined) {
        const v = num(`${r}Gatherers`)
        if (v !== undefined) gatherers[r] = v
      }
    }
    if (Object.keys(gatherers).length) live.gatherers = gatherers
    return { ...rest, live }
  })
  return { ...snapshot, players }
}

/**
 * Derive each player's DEATHS from the opponent's kills — 1v1 only, where
 * the mirror is sound: every unit the opponent killed was this player's
 * (wildlife and buildings filtered out by the proto table; gaia owns no
 * villagers at all, so the villager mirror needs no filter). Runs after
 * `tallyVillagerKills`, whose derived figure it mirrors. Deaths the
 * opponent did not inflict — gaia guardians, deletions — are not counted:
 * an undercount, never a guess. Outside a 1v1 nothing is derived, because
 * kills cannot be attributed to a single victim.
 */
export function deriveLosses(snapshot: LiveSnapshot, byId: Map<number, ProtoUnit>): LiveSnapshot {
  if (snapshot.players.length !== 2) return snapshot
  const [a, b] = snapshot.players as [LiveSnapshotPlayer, LiveSnapshotPlayer]
  const lossesFrom = (killer: LiveSnapshotPlayer): Partial<PlayerLosses> => {
    const out: Partial<PlayerLosses> = {}
    if (killer.live.villagersKilled !== undefined) out.villagersLost = killer.live.villagersKilled
    if (killer.live.unitKills && byId.size > 0) {
      out.unitsLost = countUnitDeaths(killer.live.unitKills, byId)
      // What the opponent's kills were worth IS this player's army value
      // lost — the ARMY EFF ratio's denominator.
      out.armyValueDied = valueMilitaryKills(killer.live.unitKills, byId)
      // The kill array knows WHICH worker protos died, so the pop weight,
      // the clay split and the boats and caravans mirror too — this is what
      // lets the LOST pill's population figure and its per-class tooltip
      // survive an app restart mid-match (the registry deltas only see
      // deaths they watched).
      const detail = countWorkerKillDetail(killer.live.unitKills, byId)
      out.villagersLostPop = detail.villagerPop
      out.clayWorkersLost = detail.clay
      out.fishingShipsLost = detail.fishingShips
      out.caravansLost = detail.caravans
      out.workersLostPop = detail.pop
    }
    return out
  }
  const aLosses = lossesFrom(b)
  const bLosses = lossesFrom(a)
  if (Object.keys(aLosses).length === 0 && Object.keys(bLosses).length === 0) return snapshot
  return {
    ...snapshot,
    players: [
      { ...a, live: { ...a.live, ...aLosses } },
      { ...b, live: { ...b.live, ...bLosses } }
    ]
  }
}

interface PlayerLosses {
  villagersLost: number
  villagersLostPop: number
  clayWorkersLost: number
  fishingShipsLost: number
  caravansLost: number
  workersLostPop: number
  unitsLost: number
  armyValueDied: number
}

/**
 * Turn raw tech statuses into each player's `upgrades` panel state, in the
 * same central spot armies are priced and for the same reason: which tech id
 * is which tier of which line is the proto table's knowledge, not any
 * provider's.
 *
 * Runs only for players carrying `techStatuses` — the memory provider sets it
 * exactly when the player's tech tree was readable and structurally sound
 * (its tech count matched the build's), so a derived empty panel really means
 * "nothing researched yet" rather than "could not see". Players without it
 * (the mock, which writes `upgrades` itself; a failed read) pass through
 * untouched.
 */
export function applyUpgrades(
  snapshot: LiveSnapshot,
  upgrades: UpgradeTech[],
  relics: RelicTech[] = [],
  researches: ResearchTech[] = []
): LiveSnapshot {
  if (upgrades.length === 0 && relics.length === 0 && researches.length === 0) return snapshot
  let touched = false
  const players = snapshot.players.map((p): LiveSnapshotPlayer => {
    if (!p.techStatuses) return p
    touched = true
    // In-flight research rides along when the provider read progress; empty
    // means "nothing in flight" and stays off the state rather than shipping
    // an empty object every tick.
    const researching = p.techProgress ? deriveResearching(p.techProgress, upgrades) : undefined
    // The whole research queue — every researchable tech in flight, not
    // just the tracked lines. Present whenever progress was read and the
    // table can name techs: an EMPTY list is a real "nothing researching",
    // which the queue column shows as an empty column rather than as no
    // column.
    const researchQueue =
      p.techProgress && researches.length ? deriveResearchQueue(p.techProgress, researches) : undefined
    // WHICH relics the player holds: the game researches a relic's `Relic*`
    // tech when it is garrisoned in their temple, so the active ones name
    // the collection. Tech NAMES (identifiers), in id order — the renderer
    // resolves label, bonus text and icon from the client proto table. An
    // empty list is a real answer (nothing garrisoned); a relic still being
    // CARRIED is counted by `relicCount` but not yet named here.
    const statuses = p.techStatuses
    const relicNames = relics
      .filter((r) => statuses[r.index] === TECH_STATUS_ACTIVE)
      .map((r) => r.name)
    // The relic manager names every relic the player OWNS; the ones whose
    // tech has not fired are the relics still being carried home. Only when
    // the provider read the manager — otherwise the count difference stands
    // in, as it always did.
    const byIndex = new Map(relics.map((r) => [r.index, r.name]))
    const relicCarriedNames = p.relicTechs
      ? p.relicTechs
          .filter((t) => statuses[t] !== TECH_STATUS_ACTIVE)
          .map((t) => byIndex.get(t))
          .filter((n): n is string => n !== undefined)
      : undefined
    return {
      ...p,
      live: {
        ...p.live,
        upgrades: deriveUpgrades(statuses, upgrades),
        ...(relics.length ? { relicNames } : {}),
        ...(relics.length && relicCarriedNames ? { relicCarriedNames } : {}),
        ...(researching && Object.keys(researching).length ? { researching } : {}),
        ...(researchQueue ? { researchQueue } : {})
      }
    }
  })
  return touched ? { ...snapshot, players } : snapshot
}
