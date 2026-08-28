import { describe, expect, it } from 'vitest'
import { indexProtoTable, parseProtoTable } from '@obelisk/shared'
import type { LiveSnapshot, PlayerLiveState } from '@obelisk/shared'
import { LossTracker } from '../src/main/state/lossTracker'

const TABLE = parseProtoTable({
  schemaVersion: 1,
  units: [
    { index: 10, name: 'Berserk', pop: 2, military: true, types: ['Unit', 'UnitClass'] },
    { index: 20, name: 'Villager', pop: 1, types: ['Unit', 'UnitClass', 'AbstractVillager'] },
    { index: 21, name: 'HeroCitizen', pop: 1, types: ['Unit', 'UnitClass', 'AbstractVillager', 'VillagerHero'] },
    { index: 30, name: 'House', building: true, types: ['Building'] },
    { index: 40, name: 'Kuafu', pop: 3, types: ['Unit', 'UnitClass', 'AbstractVillager', 'AbstractKuafu'] },
    { index: 99, name: 'FishingShipGreek', pop: 1, types: ['Unit', 'Ship', 'AbstractFishingShip', 'NavalUnit'] },
    { index: 55, name: 'CaravanGreek', pop: 1, types: ['Unit', 'UnitClass', 'EconomicUnit', 'TradeUnit'] },
    { index: 700, name: 'Boar', types: ['Nature', 'Huntable', 'Unit'] },
    { index: 800, name: 'ProjectileArrow', types: ['Projectile'] },
    // The data ships this one mistagged as a bare Unit; the name catches it.
    { index: 902, name: 'ProjectileFireTornado', types: ['Unit'] },
    // The pop-free villager: no pop field, weighs 0, tallied as clay.
    { index: 943, name: 'VillagerChineseClay', types: ['Unit', 'UnitClass', 'AbstractVillager'] },
    // Fog-reveal marker: EMPTY types in the data, caught by name.
    { index: 873, name: 'AttackRevealer', types: [] },
    { index: 950, name: 'WaypointFlag', types: ['EmbellishmentClass'] }
  ]
})
const BY_ID = indexProtoTable(TABLE)

const snap = (
  time: number,
  counts: Record<number, number>,
  extra: Partial<PlayerLiveState> = {},
  god?: string
): LiveSnapshot => ({
  matchTimeSec: time,
  players: [{ slot: 1, ...(god ? { godFromGame: god } : {}), live: { unitCounts: counts, ...extra } }]
})

describe('LossTracker', () => {
  it('counts registry drops as deaths — gaia kills included by construction', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 6, 10: 2 }), BY_ID)
    // A boar takes a villager and a berserk: both totals drop.
    const out = t.apply(snap(12, { 20: 5, 10: 1 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(1)
    expect(out.players[0]!.live.villagersLostPop).toBe(1)
    expect(out.players[0]!.live.specialWorkersLost).toBe(0)
    expect(out.players[0]!.live.unitsLost).toBe(2)
  })

  it('tallies pop-free clay deaths separately: headcount moves, pop does not', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 4, 943: 4 }), BY_ID)
    // A raid kills 4 peasants and 4 clay peasants: 8 heads, 4 pop.
    const out = t.apply(snap(12, { 20: 0, 943: 0 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(8)
    expect(out.players[0]!.live.villagersLostPop).toBe(4)
    expect(out.players[0]!.live.clayWorkersLost).toBe(4)
  })

  it('weighs lost villagers by pop and splits out the specials', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 5, 40: 2 }), BY_ID)
    // A raid takes two villagers and a Kuafu: 2×1 + 1×3 = 5 pop gone.
    const out = t.apply(snap(12, { 20: 3, 40: 1 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(3)
    expect(out.players[0]!.live.villagersLostPop).toBe(5)
    expect(out.players[0]!.live.specialWorkersLost).toBe(1)
  })

  it('sees no death in a same-class conversion', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 6 }), BY_ID)
    // An Atlantean promotion: citizen proto down, hero citizen up — the
    // villager class total is unmoved.
    const out = t.apply(snap(12, { 20: 5, 21: 1 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(0)
    expect(out.players[0]!.live.villagersLostPop).toBe(0)
    // The promotion moves a worker INTO the special subset — a rise, not a
    // drop, so no special reads as lost either.
    expect(out.players[0]!.live.specialWorkersLost).toBe(0)
    expect(out.players[0]!.live.unitsLost).toBe(0)
  })

  it('ignores buildings and wildlife in the unit class', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 10: 3, 30: 4, 700: 2 }), BY_ID)
    // Houses razed and the herd hunted down: not unit deaths.
    const out = t.apply(snap(12, { 10: 3, 30: 1, 700: 0 }), BY_ID)
    expect(out.players[0]!.live.unitsLost).toBe(0)
  })

  it('ignores registry transients — projectiles, revealers, decor', () => {
    const t = new LossTracker()
    // A hunt in progress: arrows fly and land, AttackRevealers blink in and
    // out around the fight, a waypoint flag comes and goes.
    t.apply(snap(10, { 20: 6, 800: 2, 873: 1, 950: 1 }), BY_ID)
    t.apply(snap(11, { 20: 6, 800: 0, 902: 1, 873: 3 }), BY_ID)
    const out = t.apply(snap(12, { 20: 6, 800: 2, 902: 0, 873: 0, 950: 1 }), BY_ID)
    expect(out.players[0]!.live.unitsLost).toBe(0)
    expect(out.players[0]!.live.villagersLost).toBe(0)
  })

  it('seeds from the kills mirror and keeps it as a floor', () => {
    const t = new LossTracker()
    // Joined mid-match: 4 villagers already dead per the opponent's kills.
    t.apply(snap(100, { 20: 10 }, { villagersLost: 4, unitsLost: 4 }), BY_ID)
    // One more lost to gaia (the mirror cannot see it)...
    let out = t.apply(snap(102, { 20: 9 }, { villagersLost: 4, unitsLost: 4 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(5)
    // The pop figure seeds from the same mirror at one pop apiece.
    expect(out.players[0]!.live.villagersLostPop).toBe(5)
    // ...and a masked same-tick trade the mirror DID see: train one, lose
    // one to a raid — the class total never moves, the mirror floor wins.
    // Pop takes no floor: headcount and pop are not comparable figures.
    out = t.apply(snap(104, { 20: 9 }, { villagersLost: 6, unitsLost: 6 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(6)
    expect(out.players[0]!.live.villagersLostPop).toBe(5)
  })

  it('counts a HUD drop immediately, then does not double-count its registry confirmation', () => {
    const t = new LossTracker()
    t.apply(snap(25, { 20: 5 }, { villagers: 5 }), BY_ID)
    // The dwarf dies on screen at t=27: the HUD headcount drops NOW, while
    // the corpse keeps the registry total up for a few more seconds.
    let out = t.apply(snap(27, { 20: 5 }, { villagers: 4 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(1)
    expect(out.players[0]!.live.villagersLostPop).toBe(1)
    // The corpse clears at t=32 and the registry confirms: still ONE death.
    out = t.apply(snap(32, { 20: 4 }, { villagers: 4 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(1)
    expect(out.players[0]!.live.villagersLostPop).toBe(1)
  })

  it('writes off a HUD dip the registry never confirms', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 5 }, { villagers: 5 }), BY_ID)
    let out = t.apply(snap(12, { 20: 5 }, { villagers: 4 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(1)
    // 18 game seconds with no registry drop: that was no death.
    out = t.apply(snap(30, { 20: 5 }, { villagers: 4 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(0)
    expect(out.players[0]!.live.villagersLostPop).toBe(0)
  })

  it('a registry-led drop leaves credit that absorbs the HUD echo', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 5 }, { villagers: 5 }), BY_ID)
    // Masked on the HUD (a fresh villager lands the same tick one dies):
    // the registry drop counts directly.
    let out = t.apply(snap(12, { 20: 4 }, { villagers: 5 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(1)
    // When the HUD's own drop trails in, the credit swallows it.
    out = t.apply(snap(14, { 20: 4 }, { villagers: 4 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(1)
  })

  it('weighs a pending Atlantean death at citizen pop until confirmed', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 5 }, { villagers: 5 }, 'Gaia'), BY_ID)
    const out = t.apply(snap(12, { 20: 5 }, { villagers: 4 }, 'Gaia'), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(1)
    expect(out.players[0]!.live.villagersLostPop).toBe(2)
  })

  it('weighs a pending death at 0 pop when the clay mirror rose with it', () => {
    const t = new LossTracker()
    t.apply(
      snap(10, { 20: 3, 943: 1 }, { villagers: 4, villagersLost: 0, villagersLostPop: 0, clayWorkersLost: 0 }),
      BY_ID
    )
    // A clay peasant is killed by the opponent: the HUD headcount and the
    // kill mirrors move NOW, the registry keeps the corpse for ~5s. The
    // HUD-pending death must weigh 0 pop — the mirror just said it was
    // clay — or the pill reads one over its own tooltip until the corpse
    // clears (observed frozen on a paused replay).
    const out = t.apply(
      snap(12, { 20: 3, 943: 1 }, { villagers: 3, villagersLost: 1, villagersLostPop: 0, clayWorkersLost: 1 }),
      BY_ID
    )
    expect(out.players[0]!.live.villagersLost).toBe(1)
    expect(out.players[0]!.live.villagersLostPop).toBe(0)
    expect(out.players[0]!.live.clayWorkersLost).toBe(1)
  })

  it('seeds the pop and clay figures from their proto-derived mirrors', () => {
    const t = new LossTracker()
    // Joined mid-match: the kill array already says 4 peasants + 3 clay
    // died (7 heads, 4 pop). The registry deltas never saw any of it.
    const out = t.apply(
      snap(200, { 20: 10 }, { villagersLost: 7, villagersLostPop: 4, clayWorkersLost: 3, unitsLost: 7 }),
      BY_ID
    )
    expect(out.players[0]!.live.villagersLost).toBe(7)
    expect(out.players[0]!.live.villagersLostPop).toBe(4)
    expect(out.players[0]!.live.clayWorkersLost).toBe(3)
  })

  it('counts sunk fishing ships and raided caravans as workers lost', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 6, 99: 4, 55: 2 }), BY_ID)
    // A raiding trireme sinks two boats and a raid takes a caravan.
    const out = t.apply(snap(14, { 20: 6, 99: 2, 55: 1 }), BY_ID)
    expect(out.players[0]!.live.fishingShipsLost).toBe(2)
    expect(out.players[0]!.live.caravansLost).toBe(1)
    // The villager figures stay villagers-only; the pill's figure is the
    // whole workforce, three pop of it.
    expect(out.players[0]!.live.villagersLost).toBe(0)
    expect(out.players[0]!.live.villagersLostPop).toBe(0)
    expect(out.players[0]!.live.workersLostPop).toBe(3)
    // They are units too, so the unit tally sees the same three.
    expect(out.players[0]!.live.unitsLost).toBe(3)
  })

  it('adds boat and caravan pop to the villager pop on one pill figure', () => {
    const t = new LossTracker()
    t.apply(snap(10, { 20: 5, 40: 1, 99: 2 }), BY_ID)
    // A Kuafu (3 pop), a peasant (1) and a fishing ship (1) die together.
    const out = t.apply(snap(12, { 20: 4, 40: 0, 99: 1 }), BY_ID)
    expect(out.players[0]!.live.villagersLostPop).toBe(4)
    expect(out.players[0]!.live.fishingShipsLost).toBe(1)
    expect(out.players[0]!.live.workersLostPop).toBe(5)
  })

  it('seeds boats and caravans from their kills mirror and keeps it a floor', () => {
    const t = new LossTracker()
    // Joined mid-match: the opponent's kills already name 2 boats and a
    // caravan, none of which the registry deltas watched die.
    let out = t.apply(
      snap(200, { 20: 10, 99: 3 }, { villagersLost: 0, fishingShipsLost: 2, caravansLost: 1, workersLostPop: 3 }),
      BY_ID
    )
    expect(out.players[0]!.live.fishingShipsLost).toBe(2)
    expect(out.players[0]!.live.caravansLost).toBe(1)
    expect(out.players[0]!.live.workersLostPop).toBe(3)
    // A third boat goes down where the tracker can see it: 4 pop of workers.
    out = t.apply(
      snap(204, { 20: 10, 99: 2 }, { villagersLost: 0, fishingShipsLost: 2, caravansLost: 1, workersLostPop: 3 }),
      BY_ID
    )
    expect(out.players[0]!.live.fishingShipsLost).toBe(3)
    expect(out.players[0]!.live.workersLostPop).toBe(4)
  })

  it('resets when match time runs backward', () => {
    const t = new LossTracker()
    t.apply(snap(100, { 20: 6 }), BY_ID)
    t.apply(snap(102, { 20: 4 }), BY_ID)
    // A restarted replay: fresh world, fresh registry, no carried deaths.
    const out = t.apply(snap(1, { 20: 3 }), BY_ID)
    expect(out.players[0]!.live.villagersLost).toBe(0)
  })
})
