import { describe, expect, it } from 'vitest'
import type { LiveSnapshot } from '@obelisk/shared'
import {
  applyMapControl,
  ARMY_RADIUS,
  BUILDING_VALUE_SCALE,
  CONTROL_RADIUS,
  GOD_POWER_UNIT_WEIGHT,
  unitPresence
} from '../src/main/state/mapControl'
import type { ProtoUnit } from '@obelisk/shared'

const snap = (
  mapSize: [number, number] | undefined,
  players: Array<{ slot: number; buildingPositions?: [number, number, number][]; armyPositions?: [number, number, number][] }>
): LiveSnapshot => ({
  ...(mapSize ? { mapSize } : {}),
  players: players.map((p) => ({
    slot: p.slot,
    live: {},
    ...(p.buildingPositions ? { buildingPositions: p.buildingPositions } : {}),
    ...(p.armyPositions ? { armyPositions: p.armyPositions } : {})
  }))
})

// A priced proto table: hoplite 100, and a scout worth almost nothing.
const HOPLITE = 10
const SCOUT = 11
const TC = 1
const HOUSE = 2
const TOWER = 3
const protos = new Map<number, ProtoUnit>([
  [TC, { name: 'TownCenter', military: false, building: true, attacks: true, cost: { wood: 350, gold: 350 } } as ProtoUnit],
  [TOWER, { name: 'SentryTower', military: false, building: true, attacks: true, cost: { wood: 100 } } as ProtoUnit],
  [HOUSE, { name: 'House', military: false, building: true, cost: { wood: 50 } } as ProtoUnit],
  [HOPLITE, { name: 'Hoplite', military: true, building: false, cost: { food: 60, gold: 40 } } as ProtoUnit],
  [SCOUT, { name: 'Kataskopos', military: true, building: false, cost: { food: 1 } } as ProtoUnit]
])

describe('applyMapControl', () => {
  it('splits a symmetric map 50/50, the unclaimed middle left out', () => {
    // Two bases in opposite corners of a map far wider than their reach:
    // the figure is the share of CLAIMED land, so equal bases read 50 each
    // however much empty map lies between them.
    const out = applyMapControl(
      snap([400, 400], [
        { slot: 1, buildingPositions: [[TC, 50, 50]] },
        { slot: 2, buildingPositions: [[TC, 350, 350]] }
      ])
    )
    expect(out.players[0]!.live.mapControlPct).toBe(50)
    expect(out.players[1]!.live.mapControlPct).toBe(50)
  })

  it('always sums to exactly 100, whatever the rounding', () => {
    // An uneven split whose raw shares carry fractions: the two rounded
    // figures must still meet at 100 (largest-remainder rounding), never
    // 99 or 101.
    const out = applyMapControl(
      snap([400, 400], [
        { slot: 1, buildingPositions: [[TC, 50, 50], [TC, 120, 90], [TC, 200, 210]] },
        { slot: 2, buildingPositions: [[TC, 350, 350]] }
      ])
    )
    const p1 = out.players[0]!.live.mapControlPct!
    const p2 = out.players[1]!.live.mapControlPct!
    expect(p1).toBeGreaterThan(p2)
    expect(p1 + p2).toBe(100)
  })

  it('grows with expansion', () => {
    const base = { slot: 2, buildingPositions: [[TC, 350, 350]] as [number, number, number][] }
    const one = applyMapControl(snap([400, 400], [{ slot: 1, buildingPositions: [[TC, 50, 50]] }, base]))
    const two = applyMapControl(
      snap([400, 400], [{ slot: 1, buildingPositions: [[TC, 50, 50], [TC, 200, 200]] }, base])
    )
    expect(two.players[0]!.live.mapControlPct!).toBeGreaterThan(one.players[0]!.live.mapControlPct!)
  })

  it('gives contested ground to the nearer player', () => {
    // Player 1 crowds the shared middle: the cells between the bases are
    // closer to their forward building.
    const out = applyMapControl(
      snap([2 * CONTROL_RADIUS, 2 * CONTROL_RADIUS], [
        { slot: 1, buildingPositions: [[TC, CONTROL_RADIUS * 0.9, CONTROL_RADIUS]] },
        { slot: 2, buildingPositions: [[TC, CONTROL_RADIUS * 1.5, CONTROL_RADIUS]] }
      ])
    )
    expect(out.players[0]!.live.mapControlPct!).toBeGreaterThan(out.players[1]!.live.mapControlPct!)
  })

  it('does nothing without a map size or positions', () => {
    const noSize = applyMapControl(snap(undefined, [{ slot: 1, buildingPositions: [[TC, 10, 10]] }]))
    expect(noSize.players[0]!.live.mapControlPct).toBeUndefined()
    const noBuildings = applyMapControl(snap([400, 400], [{ slot: 1 }]))
    expect(noBuildings.players[0]!.live.mapControlPct).toBeUndefined()
  })

  describe('army presence', () => {
    // Symmetric bases in opposite corners; the middle is beyond both.
    const bases = (army1: [number, number, number][], army2: [number, number, number][]) =>
      snap([400, 400], [
        { slot: 1, buildingPositions: [[TC, 50, 50]], armyPositions: army1 },
        { slot: 2, buildingPositions: [[TC, 350, 350]], armyPositions: army2 }
      ])

    it('an army in the middle takes the middle; one parked at home changes nothing', () => {
      const home: [number, number, number][] = Array.from({ length: 10 }, () => [HOPLITE, 345, 345])
      const forward: [number, number, number][] = Array.from({ length: 10 }, () => [HOPLITE, 200, 200])
      const out = applyMapControl(bases(forward, home), protos)
      const [p1, p2] = out.players.map((p) => p.live)
      expect(p1!.territoryPct).toBe(50)
      expect(p2!.territoryPct).toBe(50)
      // Equal armies, so presence is roughly even — exactly even only up
      // to grid aliasing, since two circles cover slightly different cell
      // counts depending on where they sit on the grid.
      expect(Math.abs(p1!.armyPresencePct! - 50)).toBeLessThanOrEqual(10)
      expect(p1!.armyPresencePct! + p2!.armyPresencePct!).toBe(100)
      // The combined figure is where the forward army shows: it claims the
      // middle, which no building reaches.
      expect(p1!.mapControlPct!).toBeGreaterThan(50)
      expect(p1!.mapControlPct! + p2!.mapControlPct!).toBe(100)
    })

    it('presence is by value: a scout barely registers against hoplites', () => {
      const out = applyMapControl(
        snap([2 * ARMY_RADIUS, 2 * ARMY_RADIUS], [
          { slot: 1, armyPositions: [[SCOUT, ARMY_RADIUS * 0.9, ARMY_RADIUS]] },
          { slot: 2, armyPositions: [[HOPLITE, ARMY_RADIUS * 1.1, ARMY_RADIUS]] }
        ]),
        protos
      )
      expect(out.players[1]!.live.armyPresencePct!).toBeGreaterThan(out.players[0]!.live.armyPresencePct!)
    })

    it('an army at the gates contests the edge of a base, not its heart', () => {
      const base = snap([200, 200], [
        { slot: 1, buildingPositions: [[TC, 100, 100]], armyPositions: [] },
        { slot: 2, armyPositions: Array.from({ length: 8 }, () => [HOPLITE, 100 + CONTROL_RADIUS * 0.9, 100]) }
      ])
      const out = applyMapControl(base, protos)
      const [p1, p2] = out.players.map((p) => p.live)
      expect(p1!.territoryPct).toBe(100)
      expect(p2!.territoryPct).toBeUndefined()
      expect(p2!.armyPresencePct).toBe(100)
      expect(p1!.mapControlPct!).toBeGreaterThan(50)
      expect(p2!.mapControlPct!).toBeGreaterThan(0)
    })

    it('without army positions the figures are buildings only and the tooltip halves stay off', () => {
      const out = applyMapControl(snap([400, 400], [{ slot: 1, buildingPositions: [[TC, 50, 50]] }, { slot: 2, buildingPositions: [[TC, 350, 350]] }]))
      expect(out.players[0]!.live.mapControlPct).toBe(50)
      expect(out.players[0]!.live.territoryPct).toBe(50)
      expect(out.players[0]!.live.armyPresencePct).toBeUndefined()
    })
  })

  describe('building weight', () => {
    it('a town center outweighs a tower on contested ground', () => {
      // Symmetric: each side's single building the same distance from the
      // middle. Only the cost differs, so the cost decides the middle.
      const out = applyMapControl(
        snap([2 * CONTROL_RADIUS, 2 * CONTROL_RADIUS], [
          { slot: 1, buildingPositions: [[TOWER, CONTROL_RADIUS * 0.5, CONTROL_RADIUS]] },
          { slot: 2, buildingPositions: [[TC, CONTROL_RADIUS * 1.5, CONTROL_RADIUS]] }
        ]),
        protos
      )
      expect(out.players[1]!.live.territoryPct!).toBeGreaterThan(out.players[0]!.live.territoryPct!)
    })

    it('only buildings that attack hold ground: a house claims nothing', () => {
      const out = applyMapControl(
        snap([200, 200], [
          { slot: 1, buildingPositions: [[HOUSE, 60, 100], [HOUSE, 70, 100]] },
          { slot: 2, buildingPositions: [[TOWER, 140, 100]] }
        ]),
        protos
      )
      expect(out.players[0]!.live.territoryPct).toBe(0)
      expect(out.players[1]!.live.territoryPct).toBe(100)
    })

    it('an unknown or free building still claims ground, lightly', () => {
      const out = applyMapControl(snap([200, 200], [{ slot: 1, buildingPositions: [[999, 100, 100]] }, { slot: 2 }]))
      expect(out.players[0]!.live.territoryPct).toBe(100)
      expect(BUILDING_VALUE_SCALE).toBeLessThan(1)
    })
  })

  describe('unitPresence', () => {
    const u = (o: Partial<ProtoUnit>): ProtoUnit => ({ name: 'x', military: true, building: false, ...o }) as ProtoUnit

    it('a priced unit projects its price', () => {
      expect(unitPresence(u({ cost: { food: 60, gold: 40 } }))).toBe(100)
    })

    it('a god-power spawn projects its recast cost, a titan a hardcoded 3500', () => {
      // 350 favor to recast, favor at 10x.
      expect(unitPresence(u({ name: 'Nidhogg' }))).toBe(3500)
      expect(unitPresence(u({ name: 'SonOfOsiris' }))).toBe(3500)
      expect(unitPresence(u({ name: 'YingLong' }))).toBe(3500)
      expect(unitPresence(u({ name: 'TitanAtlantean', pop: 10 }))).toBe(3500)
      expect(unitPresence(u({ name: 'TitanYmir', pop: 10 }))).toBe(3500)
    })

    it('pharaohs, Set animals and unknown ids project nothing', () => {
      expect(unitPresence(u({ name: 'Pharaoh', pop: 2 }))).toBe(0)
      expect(unitPresence(u({ name: 'WolfOfSet', pop: 1 }))).toBe(0)
      expect(unitPresence(undefined)).toBe(0)
    })

    it('Nidhogg alone outweighs a squad of hoplites on the ground it flies over', () => {
      const NID = 20
      const table = new Map(protos)
      table.set(NID, u({ name: 'Nidhogg' }))
      const out = applyMapControl(
        snap([2 * ARMY_RADIUS, 2 * ARMY_RADIUS], [
          { slot: 1, armyPositions: Array.from({ length: 8 }, () => [HOPLITE, ARMY_RADIUS * 0.9, ARMY_RADIUS]) },
          { slot: 2, armyPositions: [[NID, ARMY_RADIUS * 1.1, ARMY_RADIUS]] }
        ]),
        table
      )
      expect(out.players[1]!.live.armyPresencePct!).toBeGreaterThan(out.players[0]!.live.armyPresencePct!)
    })

    it('a pharaoh standing alone holds no ground', () => {
      const PH = 21
      const table = new Map(protos)
      table.set(PH, u({ name: 'Pharaoh', pop: 2 }))
      const out = applyMapControl(
        snap([200, 200], [
          { slot: 1, armyPositions: [[PH, 100, 100]] },
          { slot: 2, armyPositions: [[HOPLITE, 150, 150]] }
        ]),
        table
      )
      expect(out.players[0]!.live.armyPresencePct).toBe(0)
      expect(out.players[1]!.live.armyPresencePct).toBe(100)
    })
  })
})
