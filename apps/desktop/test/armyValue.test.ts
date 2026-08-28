import { describe, expect, it } from 'vitest'
import {
  armyValueOf,
  countVillagerKills,
  countWorkerKills,
  indexProtoTable,
  militaryPopulation,
  parseProtoTable,
  toClientTable,
  unitValue,
  villagerHeadcount,
  villagerPopulation,
  valueArmy,
  valueEconomy
} from '@obelisk/shared'
import type { LiveSnapshot } from '@obelisk/shared'
import {
  applyUpgrades,
  deriveLosses,
  priceArmies,
  resolveEconomyTwins,
  tallyHoldings,
  tallyVillagerKills
} from '../src/main/state/armyValue'

const TABLE = parseProtoTable({
  schemaVersion: 1,
  units: [
    { index: 10, name: 'Hoplite', cost: { food: 50, gold: 40 }, pop: 2, military: true },
    { index: 11, name: 'Toxotes', cost: { food: 40, wood: 30 }, pop: 2, military: true },
    // Favor counts at 10x: it trickles in an order of magnitude slower than
    // the mundane resources, so face value would undercount myth units.
    { index: 12, name: 'Minotaur', cost: { food: 200, gold: 100, favor: 15 }, military: true },
    { index: 20, name: 'Villager', cost: { food: 50 }, military: false, types: ['AbstractVillager'] },
    // A special worker: tagged a villager by the game itself, which is what
    // makes "villagers killed" include dwarves without a hand-kept list.
    { index: 21, name: 'VillagerDwarf', cost: { food: 60 }, military: false, types: ['AbstractVillager'] },
    { index: 30, name: 'House', cost: { wood: 50 }, military: false, building: true }
  ]
})
const BY_ID = indexProtoTable(TABLE)

const snapshotWith = (unitCounts: Record<number, number> | undefined): LiveSnapshot => ({
  players: [{ slot: 1, live: { militaryPop: 8, ...(unitCounts ? { unitCounts } : {}) } }]
})

describe('unitValue', () => {
  it('sums food, wood and gold at face value and favor at 10x', () => {
    expect(unitValue({ cost: { food: 50, gold: 40 } })).toBe(90)
    // 200 + 100 + 15×10 — the Minotaur's favor is most of what it costs.
    expect(unitValue({ cost: { food: 200, gold: 100, favor: 15 } })).toBe(450)
    expect(unitValue({ cost: undefined })).toBe(0)
  })
})

describe('armyValueOf', () => {
  it('prices only military units', () => {
    // 3 Hoplites (270) + 2 Toxotes (140); villagers and houses are not army.
    expect(armyValueOf({ 10: 3, 11: 2, 20: 12, 30: 4 }, BY_ID)).toBe(410)
  })

  it('skips protos the table does not know rather than counting them free', () => {
    // A stale table must not make a big army look small AND correct — the
    // unknown id contributes nothing and the known one still prices.
    expect(armyValueOf({ 10: 1, 9999: 50 }, BY_ID)).toBe(90)
  })

  it('is zero for an army of nothing', () => {
    expect(armyValueOf({}, BY_ID)).toBe(0)
  })
})

describe('valueArmy coverage', () => {
  it('separates what it could price from what it could not', () => {
    expect(valueArmy({ 10: 3, 20: 12, 9999: 5 }, BY_ID)).toEqual({
      value: 270,
      knownUnits: 15, // hoplites and villagers are both known; only one is army
      unknownUnits: 5
    })
  })
})

describe('valueEconomy', () => {
  it('prices only living economic units — no military, no buildings', () => {
    // 12 villagers (50 food each) + 2 dwarves (60); hoplites and houses out.
    expect(valueEconomy({ 10: 3, 20: 12, 21: 2, 30: 4 }, BY_ID).value).toBe(720)
  })

  it('shares valueArmy\'s coverage semantics on the same registry', () => {
    expect(valueEconomy({ 20: 12, 9999: 5 }, BY_ID)).toEqual({
      value: 600,
      knownUnits: 12,
      unknownUnits: 5
    })
  })
})

describe('priceArmies', () => {
  it('adds an army value to players that have unit counts', () => {
    const priced = priceArmies(snapshotWith({ 10: 2, 12: 1 }), BY_ID)
    expect(priced.players[0]!.live.armyValue).toBe(630) // 2*90 + 450
    expect(priced.players[0]!.live.armyValuePartial).toBeUndefined()
  })

  it('prices the economy beside the army from the same registry', () => {
    const priced = priceArmies(snapshotWith({ 10: 2, 20: 10, 21: 2 }), BY_ID).players[0]!.live
    expect(priced.armyValue).toBe(180)
    expect(priced.economyValue).toBe(620) // 10 villagers (500) + 2 dwarves (120)
    expect(priced.economyValuePartial).toBeUndefined()
  })

  it('marks both figures partial together — one registry, one coverage', () => {
    const priced = priceArmies(snapshotWith({ 10: 2, 20: 4, 9999: 3 }), BY_ID).players[0]!.live
    expect(priced.armyValuePartial).toBe(true)
    expect(priced.economyValuePartial).toBe(true)
    expect(priced.economyValue).toBe(200)
  })

  it('marks the value partial when some units could not be priced', () => {
    const priced = priceArmies(snapshotWith({ 10: 2, 9999: 20 }), BY_ID).players[0]!.live
    expect(priced.armyValue).toBe(180)
    expect(priced.armyValuePartial).toBe(true)
  })

  it('reports no value at all for an army the table cannot price at all', () => {
    // A whole civilisation can land outside the numbered protos — the Aztec
    // roster does — and "0" would be a confident wrong number for a player
    // fielding an army. Absence says the truth: we cannot price this.
    const priced = priceArmies(snapshotWith({ 9998: 12, 9999: 20 }), BY_ID).players[0]!.live
    expect(priced.armyValue).toBeUndefined()
    expect(priced.armyValuePartial).toBeUndefined()
  })

  it('leaves a player with no unit counts without an army value at all', () => {
    // Absence, not 0: zero would claim the player has no army, when the
    // truth is that the registry has not been read.
    const priced = priceArmies(snapshotWith(undefined), BY_ID)
    expect(priced.players[0]!.live.armyValue).toBeUndefined()
  })

  it('passes the snapshot through untouched when no table is installed', () => {
    const snapshot = snapshotWith({ 10: 2 })
    expect(priceArmies(snapshot, new Map())).toBe(snapshot)
  })

  it('does not mutate the snapshot it was given', () => {
    const snapshot = snapshotWith({ 10: 2 })
    priceArmies(snapshot, BY_ID)
    expect(snapshot.players[0]!.live.armyValue).toBeUndefined()
  })
})

describe('countVillagerKills', () => {
  it('counts kills of AbstractVillager protos, special workers included', () => {
    // 5 villagers + 2 dwarves; the hoplite is a kill but not a villager kill.
    expect(countVillagerKills({ 20: 5, 21: 2, 10: 7 }, BY_ID)).toBe(7)
  })

  it('leaves out kills of protos the table cannot classify', () => {
    // An unknown victim cannot be called a villager — undercount, not guess.
    expect(countVillagerKills({ 20: 3, 9999: 4 }, BY_ID)).toBe(3)
  })

  it('is zero for no kills', () => {
    expect(countVillagerKills({}, BY_ID)).toBe(0)
  })
})

describe('tallyVillagerKills', () => {
  const snapshotWithKills = (unitKills: Record<number, number> | undefined): LiveSnapshot => ({
    players: [{ slot: 1, live: { ...(unitKills ? { unitKills } : {}) } }]
  })

  it('derives villagersKilled for players whose kills were read', () => {
    const s = tallyVillagerKills(snapshotWithKills({ 20: 4, 21: 1, 10: 9 }), BY_ID)
    expect(s.players[0]!.live.villagersKilled).toBe(5)
  })

  it('reports 0 for a readable but empty tally — no kills yet is an answer', () => {
    const s = tallyVillagerKills(snapshotWithKills({}), BY_ID)
    expect(s.players[0]!.live.villagersKilled).toBe(0)
  })

  it('prices the military kills into armyValueKilled', () => {
    // 3 Hoplites (270) + 2 Toxotes (140); killed villagers are raiding
    // damage, not a trade, and price nothing here.
    const s = tallyVillagerKills(snapshotWithKills({ 10: 3, 11: 2, 20: 4 }), BY_ID)
    expect(s.players[0]!.live.armyValueKilled).toBe(410)
  })

  it('leaves players without a kills read alone — absence is not zero', () => {
    const s = tallyVillagerKills(snapshotWithKills(undefined), BY_ID)
    expect(s.players[0]!.live.villagersKilled).toBeUndefined()
  })

  it('passes the snapshot through untouched when no table is installed', () => {
    const snapshot = snapshotWithKills({ 20: 4 })
    expect(tallyVillagerKills(snapshot, new Map())).toBe(snapshot)
  })
})

describe('toClientTable', () => {
  it('carries names and precomputed values, and keeps the id-mapping status', () => {
    const client = toClientTable(TABLE)
    expect(client.units['10']).toEqual({
      name: 'Hoplite',
      military: true,
      building: false,
      value: 90,
      // Carried for the composition tooltip, alongside the summed value the
      // overlay actually adds up.
      cost: { food: 50, gold: 40 },
      pop: 2
    })
    expect(client.units['30']!.building).toBe(true)
    // Nothing has verified these ids against a live game yet.
    expect(client.idMapping.status).toBe('provisional')
    // A table from before the upgrades panel still yields a well-formed slice.
    expect(client.upgrades).toEqual([])
  })

  it('carries upgrade techs with their served icon files', () => {
    const t = parseProtoTable({
      schemaVersion: 1,
      units: [],
      upgrades: [{ index: 683, name: 'CopperWeapons', line: 'weapons', tier: 1, label: 'Copper Weapons' }]
    })
    const client = toClientTable(t, {}, { CopperWeapons: 'copper_weapons_icon.png' })
    expect(client.upgrades).toEqual([
      { name: 'CopperWeapons', line: 'weapons', tier: 1, label: 'Copper Weapons', icon: 'copper_weapons_icon.png' }
    ])
  })
})

describe('applyUpgrades', () => {
  // Ids are the game's own tech ids, as the verified rule assigns them
  // (shared armory 380+, Aztec 833+); statuses use the cTechStatus encoding
  // where only 2 means researched.
  const UPGRADES = parseProtoTable({
    schemaVersion: 1,
    units: [],
    upgrades: [
      { index: 380, name: 'CopperWeapons', line: 'weapons', tier: 1 },
      { index: 381, name: 'BronzeWeapons', line: 'weapons', tier: 2 },
      { index: 382, name: 'IronWeapons', line: 'weapons', tier: 3 },
      { index: 833, name: 'FlintWeapons', line: 'weapons', tier: 1 },
      { index: 386, name: 'CopperShields', line: 'shields', tier: 1 },
      { index: 358, name: 'Pickaxe', line: 'gold', tier: 1 }
    ]
  }).upgrades

  it('derives each line highest researched tech, ignoring merely-obtainable ones', () => {
    const s: LiveSnapshot = {
      players: [
        {
          slot: 1,
          live: {},
          // Copper and Bronze researched, Iron merely obtainable, shields
          // line locked, gold line researched.
          techStatuses: { 380: 2, 381: 2, 382: 1, 386: 0, 358: 2 }
        }
      ]
    }
    const out = applyUpgrades(s, UPGRADES)
    expect(out.players[0]!.live.upgrades).toEqual({ weapons: 'BronzeWeapons', gold: 'Pickaxe' })
  })

  it('reports the Aztec set name when that is what was researched', () => {
    const s: LiveSnapshot = {
      players: [{ slot: 2, live: {}, techStatuses: { 833: 2 } }]
    }
    expect(applyUpgrades(s, UPGRADES).players[0]!.live.upgrades).toEqual({ weapons: 'FlintWeapons' })
  })

  it('derives in-flight research with its percent when progress was read', () => {
    const s: LiveSnapshot = {
      players: [
        {
          slot: 1,
          live: {},
          // Copper researched; Bronze obtainable and 43.5% through research.
          techStatuses: { 380: 2, 381: 1, 358: 1 },
          techProgress: { 381: 43.5, 358: 12 }
        }
      ]
    }
    const out = applyUpgrades(s, UPGRADES).players[0]!.live
    expect(out.upgrades).toEqual({ weapons: 'CopperWeapons' })
    expect(out.researching).toEqual({
      weapons: { name: 'BronzeWeapons', pct: 43.5 },
      gold: { name: 'Pickaxe', pct: 12 }
    })
  })

  it('reports no researching at all when progress was not read', () => {
    const s: LiveSnapshot = {
      players: [{ slot: 1, live: {}, techStatuses: { 380: 2 } }]
    }
    // Absent, not {}: no radial state exists rather than an empty one.
    expect(applyUpgrades(s, UPGRADES).players[0]!.live.researching).toBeUndefined()
  })

  const RESEARCHES = parseProtoTable({
    schemaVersion: 1,
    units: [],
    researches: [
      { index: 380, name: 'CopperWeapons', researchPoints: 30 },
      { index: 381, name: 'BronzeWeapons', researchPoints: 40 },
      { index: 391, name: 'MediumInfantry', researchPoints: 20 },
      { index: 42, name: 'ClassicalAgeAthena', researchPoints: 60 }
    ]
  }).researches

  it('derives the whole research queue, furthest along first, from every tech in flight', () => {
    const s: LiveSnapshot = {
      players: [
        {
          slot: 1,
          live: {},
          techStatuses: { 380: 2, 381: 1 },
          // Bronze on the armory line, Medium Infantry and the age-up all
          // in flight at once; 999 is a tech the table cannot name.
          techProgress: { 381: 43.5, 391: 80, 42: 12, 999: 50 }
        }
      ]
    }
    const out = applyUpgrades(s, UPGRADES, [], RESEARCHES).players[0]!.live
    expect(out.researchQueue).toEqual([
      { name: 'MediumInfantry', pct: 80 },
      { name: 'BronzeWeapons', pct: 43.5 },
      { name: 'ClassicalAgeAthena', pct: 12 }
    ])
    // The upgrades panel's own view is untouched by the queue.
    expect(out.researching).toEqual({ weapons: { name: 'BronzeWeapons', pct: 43.5 } })
  })

  it('reports an EMPTY research queue when progress was read and nothing is in flight', () => {
    const s: LiveSnapshot = {
      players: [{ slot: 1, live: {}, techStatuses: { 380: 2 }, techProgress: {} }]
    }
    // [] is a real "idle" reading the column shows; absence would hide it.
    expect(applyUpgrades(s, UPGRADES, [], RESEARCHES).players[0]!.live.researchQueue).toEqual([])
  })

  it('reports no research queue when progress was not read or the table names no techs', () => {
    const unread: LiveSnapshot = { players: [{ slot: 1, live: {}, techStatuses: { 380: 2 } }] }
    expect(applyUpgrades(unread, UPGRADES, [], RESEARCHES).players[0]!.live.researchQueue).toBeUndefined()
    const read: LiveSnapshot = { players: [{ slot: 1, live: {}, techStatuses: { 380: 2 }, techProgress: { 391: 5 } }] }
    expect(applyUpgrades(read, UPGRADES, []).players[0]!.live.researchQueue).toBeUndefined()
  })

  it('derives an empty panel from a readable tree with nothing researched', () => {
    // {} is a real answer — the tree read fine, nothing is researched —
    // distinct from a player with no techStatuses at all, who is left alone.
    const s: LiveSnapshot = {
      players: [
        { slot: 1, live: {}, techStatuses: { 380: 1, 386: 0 } },
        { slot: 2, live: { upgrades: { weapons: 'IronWeapons' } } }
      ]
    }
    const out = applyUpgrades(s, UPGRADES)
    expect(out.players[0]!.live.upgrades).toEqual({})
    // The mock writes upgrades itself and carries no statuses: untouched.
    expect(out.players[1]!.live.upgrades).toEqual({ weapons: 'IronWeapons' })
  })

  it('names the relics whose techs are active, as identifiers in id order', () => {
    const RELICS = parseProtoTable({
      schemaVersion: 1,
      units: [],
      relics: [
        { index: 402, name: 'RelicAnkhofRa', label: 'Ankh of Ra' },
        { index: 405, name: 'RelicHeadOfOrpheus', label: 'Head of Orpheus' },
        { index: 439, name: 'RelicPygmalionsStatue' }
      ]
    }).relics
    const s: LiveSnapshot = {
      players: [
        {
          slot: 1,
          live: {},
          // Two garrisoned (active); a stray 1 must not read as held.
          techStatuses: { 405: 2, 439: 2, 402: 1 }
        },
        { slot: 2, live: {}, techStatuses: {} }
      ]
    }
    const out = applyUpgrades(s, UPGRADES, RELICS)
    // Tech IDENTIFIERS, not display strings: the renderer resolves label,
    // bonus text and icon from the client proto table per pill.
    expect(out.players[0]!.live.relicNames).toEqual(['RelicHeadOfOrpheus', 'RelicPygmalionsStatue'])
    // A readable tree with no relic techs active is an empty list, not absence.
    expect(out.players[1]!.live.relicNames).toEqual([])
  })
})

describe('tallyHoldings', () => {
  it('counts town centers by the game tag and relics by proto name', () => {
    // 308 TownCenter and 360 CitadelCenter carry AbstractTownCenter; the
    // Settlement socket does not; 601 is the Relic proto.
    const table = parseProtoTable({
      schemaVersion: 1,
      units: [
        { index: 308, name: 'TownCenter', building: true, types: ['Building', 'AbstractTownCenter', 'AbstractSettlement'] },
        { index: 310, name: 'Settlement', building: true, types: ['Socket', 'AbstractSettlement'] },
        { index: 360, name: 'CitadelCenter', building: true, types: ['Building', 'AbstractTownCenter'] },
        { index: 601, name: 'Relic', types: ['Nature'] },
        { index: 55, name: 'CaravanGreek', types: ['Unit', 'EconomicUnit', 'TradeUnit'] },
        { index: 10, name: 'Hoplite', military: true, types: [] }
      ]
    })
    const byId = indexProtoTable(table)
    const s: LiveSnapshot = {
      players: [
        { slot: 1, live: { unitCounts: { 308: 2, 360: 1, 310: 3, 601: 2, 55: 4, 10: 5 } } },
        // Registry read, nothing held: all derive 0 — for settlements
        // that IS the story (no town center left).
        { slot: 2, live: { unitCounts: { 10: 1 } } },
        // No registry at all: untouched, absence stays "could not see".
        { slot: 3, live: {} }
      ]
    }
    const out = tallyHoldings(s, byId)
    expect(out.players[0]!.live.settlements).toBe(3)
    expect(out.players[0]!.live.caravans).toBe(4)
    expect(out.players[0]!.live.relicCount).toBe(2)
    expect(out.players[1]!.live.settlements).toBe(0)
    expect(out.players[1]!.live.caravans).toBe(0)
    expect(out.players[1]!.live.relicCount).toBe(0)
    expect(out.players[2]!.live.settlements).toBeUndefined()
    expect(out.players[2]!.live.caravans).toBeUndefined()
    expect(out.players[2]!.live.relicCount).toBeUndefined()
  })
})

describe('villagerPopulation', () => {
  // The user's own example: 2 villagers + 1 Kuafu is 5 population.
  const WORKERS = parseProtoTable({
    schemaVersion: 1,
    units: [
      { index: 54, name: 'VillagerGreek', pop: 1, types: ['Unit', 'AbstractVillager'] },
      { index: 945, name: 'Kuafu', pop: 3, types: ['Unit', 'AbstractVillager', 'AbstractKuafu'] },
      // The Clay Peasant: a villager the game charges no pop for, which the
      // table encodes by omitting the field entirely.
      { index: 943, name: 'VillagerChineseClay', types: ['Unit', 'AbstractVillager'] },
      { index: 10, name: 'Hoplite', pop: 2, military: true, types: ['Unit'] }
    ]
  })
  const WORKERS_BY_ID = indexProtoTable(WORKERS)

  it('weighs villagers by pop — a Kuafu is 3 — and ignores everything else', () => {
    expect(villagerPopulation({ 54: 2, 945: 1, 10: 4 }, WORKERS_BY_ID)).toBe(5)
  })

  it('weighs a pop-free villager proto at zero rather than refusing', () => {
    expect(villagerPopulation({ 54: 2, 943: 6 }, WORKERS_BY_ID)).toBe(2)
  })

  it('returns null when any owned proto is unknown', () => {
    // The stranger might be a villager; the overlay falls back to the
    // headcount instead of showing a confidently wrong population.
    expect(villagerPopulation({ 54: 2, 9999: 1 }, WORKERS_BY_ID)).toBeNull()
  })

  it('rides tallyHoldings onto the snapshot as villagerPop', () => {
    const s: LiveSnapshot = {
      players: [{ slot: 1, live: { unitCounts: { 54: 2, 945: 1 } } }, { slot: 2, live: {} }]
    }
    const out = tallyHoldings(s, WORKERS_BY_ID)
    expect(out.players[0]!.live.villagerPop).toBe(5)
    expect(out.players[1]!.live.villagerPop).toBeUndefined()
  })
})

describe('villagerHeadcount', () => {
  // The pill shows population, the tooltip counts bodies: the Atlantean
  // case the two figures were confused in — 20 citizens at 2 pop each
  // occupy the 40 the game reports as "villagers".
  const WORKERS = parseProtoTable({
    schemaVersion: 1,
    units: [
      { index: 100, name: 'VillagerAtlantean', pop: 2, types: ['Unit', 'AbstractVillager'] },
      { index: 101, name: 'VillagerAtlanteanHero', pop: 2, types: ['Unit', 'AbstractVillager'] },
      { index: 943, name: 'VillagerChineseClay', types: ['Unit', 'AbstractVillager'] },
      { index: 10, name: 'Hoplite', pop: 2, military: true, types: ['Unit'] },
      { index: 20, name: 'House', pop: 0, building: true, types: ['Building', 'AbstractVillager'] }
    ]
  })
  const WORKERS_BY_ID = indexProtoTable(WORKERS)

  it('counts bodies where villagerPopulation counts pop', () => {
    expect(villagerHeadcount({ 100: 18, 101: 2, 10: 5 }, WORKERS_BY_ID)).toBe(20)
    expect(villagerPopulation({ 100: 18, 101: 2, 10: 5 }, WORKERS_BY_ID)).toBe(40)
  })

  it('counts a pop-free villager as a body and skips buildings', () => {
    expect(villagerHeadcount({ 943: 6, 20: 3 }, WORKERS_BY_ID)).toBe(6)
  })

  it('returns null when any owned proto is unknown', () => {
    expect(villagerHeadcount({ 100: 2, 9999: 1 }, WORKERS_BY_ID)).toBeNull()
  })

  it('rides tallyHoldings onto the snapshot as villagerHeads', () => {
    const s: LiveSnapshot = {
      players: [{ slot: 1, live: { unitCounts: { 100: 18, 101: 2 } } }, { slot: 2, live: {} }]
    }
    const out = tallyHoldings(s, WORKERS_BY_ID)
    expect(out.players[0]!.live.villagerHeads).toBe(20)
    expect(out.players[0]!.live.villagerPop).toBe(40)
    expect(out.players[1]!.live.villagerHeads).toBeUndefined()
  })
})

describe('militaryPopulation', () => {
  it('weighs military units by pop and ignores everything else', () => {
    // 3 Hoplites at 2 pop; villagers and houses carry no military pop.
    expect(militaryPopulation({ 10: 3, 20: 12, 30: 4 }, BY_ID)).toBe(6)
    expect(militaryPopulation({ 20: 5 }, BY_ID)).toBe(0)
  })

  it('refuses to certify when any owned proto is unknown or unweighable', () => {
    // An unknown proto might be military; a military proto without a pop
    // cost (the Minotaur fixture) cannot be weighed. Either way the answer
    // is "don't know", never a partial sum — this figure attributes economy
    // records, where a confident undercount pins the wrong player.
    expect(militaryPopulation({ 10: 1, 9999: 2 }, BY_ID)).toBeNull()
    expect(militaryPopulation({ 12: 1 }, BY_ID)).toBeNull()
  })
})

describe('resolveEconomyTwins', () => {
  // Two candidates that share (pop, popCap) but split 7 pop differently:
  // one player is all villagers, the other has a 2-pop hoplite out.
  const twins = [
    { pop: 7, popCap: 15, military: 0, villagers: 7, idleVillagers: 1, foodGatherers: 4, woodGatherers: 2 },
    { pop: 7, popCap: 15, military: 2, villagers: 5, idleVillagers: 0, foodGatherers: 3, woodGatherers: 1 }
  ]

  it('attributes each twin by the military pop the registry implies', () => {
    const s: LiveSnapshot = {
      players: [
        { slot: 1, live: { unitCounts: { 20: 7 } }, economyCandidates: twins },
        { slot: 2, live: { unitCounts: { 20: 5, 10: 1 } }, economyCandidates: twins }
      ]
    }
    const out = resolveEconomyTwins(s, BY_ID)
    expect(out.players[0]!.live.villagers).toBe(7)
    expect(out.players[0]!.live.idleWorkers).toBe(1)
    expect(out.players[0]!.live.militaryPop).toBe(0)
    expect(out.players[0]!.live.gatherers).toEqual({ food: 4, wood: 2 })
    expect(out.players[1]!.live.villagers).toBe(5)
    expect(out.players[1]!.live.militaryPop).toBe(2)
    expect(out.players[1]!.live.gatherers).toEqual({ food: 3, wood: 1 })
    // Transport scaffolding never reaches clients.
    expect(out.players.every((p) => p.economyCandidates === undefined)).toBe(true)
  })

  it('never overwrites fields the helper already served', () => {
    // The twins' agreed values arrive merged into live before this runs;
    // the candidate's copy must not clobber them.
    const s: LiveSnapshot = {
      players: [
        {
          slot: 1,
          live: { villagers: 99, gatherers: { wood: 9 }, unitCounts: { 20: 7 } },
          economyCandidates: twins
        }
      ]
    }
    const out = resolveEconomyTwins(s, BY_ID)
    expect(out.players[0]!.live.villagers).toBe(99)
    // Missing gatherer keys fill in around the served one.
    expect(out.players[0]!.live.gatherers).toEqual({ wood: 9, food: 4 })
  })

  it('adopts nothing without a unique, collision-free match', () => {
    const bothClaimSame: LiveSnapshot = {
      players: [
        // Both registries imply 0 military pop → both point at the same
        // twin; at least one would be wrong, so neither adopts.
        { slot: 1, live: { unitCounts: { 20: 7 } }, economyCandidates: twins },
        { slot: 2, live: { unitCounts: { 20: 6 } }, economyCandidates: twins }
      ]
    }
    const out = resolveEconomyTwins(bothClaimSame, BY_ID)
    expect(out.players[0]!.live.villagers).toBeUndefined()
    expect(out.players[1]!.live.villagers).toBeUndefined()

    const underivable: LiveSnapshot = {
      // A registry with an unknown proto cannot certify its military pop.
      players: [{ slot: 1, live: { unitCounts: { 20: 5, 9999: 1 } }, economyCandidates: twins }]
    }
    expect(resolveEconomyTwins(underivable, BY_ID).players[0]!.live.villagers).toBeUndefined()

    const indistinct: LiveSnapshot = {
      // Candidates sharing a military figure cannot be told apart by it.
      players: [
        {
          slot: 1,
          live: { unitCounts: { 20: 7 } },
          economyCandidates: [
            { military: 0, villagers: 7 },
            { military: 0, villagers: 6 }
          ]
        }
      ]
    }
    expect(resolveEconomyTwins(indistinct, BY_ID).players[0]!.live.villagers).toBeUndefined()
  })

  it('attributes by resource fingerprint when military pop ties', () => {
    // The observed real case: both records at pop 7 / popCap 15 / military 1
    // — the registry evidence is mute — but the stockpiles differ, and each
    // player's own stats-tracker resources equal exactly one record's.
    const tied = [
      { pop: 7, popCap: 15, military: 1, villagers: 6, food: 65, wood: 200, gold: 125, favor: 10, goldGatherers: 4 },
      { pop: 7, popCap: 15, military: 1, villagers: 5, food: 110, wood: 175, gold: 70, favor: 0, goldGatherers: 0 }
    ]
    const s: LiveSnapshot = {
      players: [
        {
          slot: 1,
          live: { resources: { food: 65, wood: 200, gold: 125, favor: 10 } },
          economyCandidates: tied
        },
        {
          slot: 2,
          live: { resources: { food: 110, wood: 175, gold: 70, favor: 0 } },
          economyCandidates: tied
        }
      ]
    }
    const out = resolveEconomyTwins(s, BY_ID)
    expect(out.players[0]!.live.villagers).toBe(6)
    expect(out.players[0]!.live.gatherers).toEqual({ gold: 4 })
    expect(out.players[1]!.live.villagers).toBe(5)
    expect(out.players[1]!.live.gatherers).toEqual({ gold: 0 })
  })

  it('requires the full four-resource fingerprint to be present and unique', () => {
    const tied = [
      { military: 1, villagers: 6, food: 65, wood: 200, gold: 125, favor: 10 },
      { military: 1, villagers: 5, food: 110, wood: 175, gold: 70, favor: 0 }
    ]
    // A missing favor read leaves three matching amounts — not a fingerprint.
    const partial: LiveSnapshot = {
      players: [
        { slot: 1, live: { resources: { food: 65, wood: 200, gold: 125 } }, economyCandidates: tied }
      ]
    }
    expect(resolveEconomyTwins(partial, BY_ID).players[0]!.live.villagers).toBeUndefined()

    // Resources matching NEITHER record (a skewed mid-play tick): nothing.
    const skewed: LiveSnapshot = {
      players: [
        {
          slot: 1,
          live: { resources: { food: 66, wood: 200, gold: 125, favor: 10 } },
          economyCandidates: tied
        }
      ]
    }
    expect(resolveEconomyTwins(skewed, BY_ID).players[0]!.live.villagers).toBeUndefined()
  })

  it('leaves snapshots without candidates untouched', () => {
    const s: LiveSnapshot = { players: [{ slot: 1, live: { villagers: 4 } }] }
    expect(resolveEconomyTwins(s, BY_ID)).toBe(s)
  })
})

describe('deriveLosses', () => {
  // A table where 700 is a wild deer and 30 a house: kills of those are
  // hunting and razing, not unit deaths.
  const table = parseProtoTable({
    schemaVersion: 1,
    units: [
      { index: 10, name: 'Hoplite', cost: { food: 50, gold: 40 }, military: true, types: ['Unit', 'UnitClass'] },
      { index: 20, name: 'Villager', pop: 1, types: ['Unit', 'UnitClass', 'AbstractVillager'] },
      { index: 30, name: 'House', building: true, types: ['Building'] },
      { index: 700, name: 'Deer', types: ['Nature', 'Huntable', 'Unit'] },
      { index: 40, name: 'Kuafu', pop: 3, types: ['Unit', 'UnitClass', 'AbstractVillager', 'AbstractKuafu'] },
      { index: 943, name: 'VillagerChineseClay', types: ['Unit', 'UnitClass', 'AbstractVillager'] },
      { index: 99, name: 'FishingShipGreek', pop: 1, types: ['Unit', 'Ship', 'AbstractFishingShip'] },
      { index: 55, name: 'CaravanGreek', pop: 1, types: ['Unit', 'UnitClass', 'TradeUnit'] }
    ]
  })
  const byId = indexProtoTable(table)

  it('counts every worker kill: villagers, boats and caravans, nothing else', () => {
    // 2 villagers + a Kuafu + 3 fishing ships + 1 caravan; the hoplite, the
    // deer and the house are kills of another kind.
    expect(countWorkerKills({ 20: 2, 40: 1, 99: 3, 55: 1, 10: 4, 700: 9, 30: 1 }, byId)).toBe(7)
    expect(countWorkerKills({}, byId)).toBe(0)
  })

  it('mirrors the opponent kills into deaths, gaia and buildings excluded', () => {
    const s: LiveSnapshot = {
      players: [
        // A killed 3 hoplites, 2 villagers, 12 deer and razed a house.
        { slot: 1, live: { villagersKilled: 2, unitKills: { 10: 3, 20: 2, 700: 12, 30: 1 } } },
        { slot: 2, live: { villagersKilled: 0, unitKills: {} } }
      ]
    }
    const out = deriveLosses(s, byId)
    // B lost what A killed; the deer and the house are not B's dead units.
    expect(out.players[1]!.live.villagersLost).toBe(2)
    expect(out.players[1]!.live.villagersLostPop).toBe(2)
    expect(out.players[1]!.live.unitsLost).toBe(5)
    // ...and the 3 hoplites A killed (90 each) are B's army value lost.
    expect(out.players[1]!.live.armyValueDied).toBe(270)
    // A lost nothing yet — a readable zero, not absence.
    expect(out.players[0]!.live.villagersLost).toBe(0)
    expect(out.players[0]!.live.unitsLost).toBe(0)
  })

  it('mirrors the pop weight and the clay split from the per-proto kills', () => {
    const s: LiveSnapshot = {
      players: [
        // A killed 4 peasants, 1 Kuafu and 3 clay peasants: 8 heads, 7 pop,
        // of which 3 weigh nothing.
        { slot: 1, live: { villagersKilled: 8, unitKills: { 20: 4, 40: 1, 943: 3 } } },
        { slot: 2, live: { villagersKilled: 0, unitKills: {} } }
      ]
    }
    const out = deriveLosses(s, byId)
    expect(out.players[1]!.live.villagersLost).toBe(8)
    expect(out.players[1]!.live.villagersLostPop).toBe(7)
    expect(out.players[1]!.live.clayWorkersLost).toBe(3)
    // No boats or caravans among the dead — readable zeroes, not absence.
    expect(out.players[1]!.live.fishingShipsLost).toBe(0)
    expect(out.players[1]!.live.caravansLost).toBe(0)
    expect(out.players[1]!.live.workersLostPop).toBe(7)
  })

  it('mirrors sunk fishing ships and raided caravans onto the worker pop', () => {
    const s: LiveSnapshot = {
      players: [
        // A killed 2 villagers, sank 3 fishing ships and took a caravan.
        { slot: 1, live: { villagersKilled: 2, unitKills: { 20: 2, 99: 3, 55: 1 } } },
        { slot: 2, live: { villagersKilled: 0, unitKills: {} } }
      ]
    }
    const out = deriveLosses(s, byId)
    expect(out.players[1]!.live.fishingShipsLost).toBe(3)
    expect(out.players[1]!.live.caravansLost).toBe(1)
    // The villager figures stay villagers-only; the pill's figure is the lot.
    expect(out.players[1]!.live.villagersLostPop).toBe(2)
    expect(out.players[1]!.live.workersLostPop).toBe(6)
  })

  it('derives nothing outside a 1v1 — kills have no single victim there', () => {
    const s: LiveSnapshot = {
      players: [
        { slot: 1, live: { villagersKilled: 4 } },
        { slot: 2, live: { villagersKilled: 1 } },
        { slot: 3, live: { villagersKilled: 0 } }
      ]
    }
    expect(deriveLosses(s, byId)).toBe(s)
  })

  it('leaves a side absent when the opponent kills could not be read', () => {
    const s: LiveSnapshot = {
      players: [
        { slot: 1, live: {} },
        { slot: 2, live: { villagersKilled: 3, unitKills: { 10: 1 } } }
      ]
    }
    const out = deriveLosses(s, byId)
    expect(out.players[0]!.live.villagersLost).toBe(3)
    expect(out.players[0]!.live.unitsLost).toBe(1)
    expect(out.players[1]!.live.villagersLost).toBeUndefined()
    expect(out.players[1]!.live.unitsLost).toBeUndefined()
  })
})
