import type { LiveSnapshot, LiveSnapshotPlayer, ProtoUnit } from '@obelisk/shared'
import { unitValue } from '@obelisk/shared'

/**
 * Map control from an INFLUENCE MAP: sample the map on a grid and give
 * each cell to the player whose presence there is strongest. Two things
 * project presence:
 *
 *  - Buildings — the territory. Only buildings that can ATTACK count (the
 *    proto table's `attacks`: town centers, towers, fortress-class, docks);
 *    a house, temple, wall or wonder holds no ground by itself. Without a
 *    proto table nothing can be told apart and every building counts.
 *    Each counted building projects a share of its COST (the
 *    proto table's unitValue, scaled by BUILDING_VALUE_SCALE) within
 *    CONTROL_RADIUS (roughly a town center's presence, a TC ring plus its
 *    farms, on Retold's scale where a 1v1 map runs ~270 units across),
 *    falling off to nothing at the edge. Cost is the natural rank: a town
 *    center or fortress (700) is a commitment, a house or granary (50) is
 *    furniture, a wall segment (single digits) barely a claim. Buildings
 *    define territory because they are the commitments: an army walks
 *    away, a town does not.
 *  - Military units — the army presence. Each projects its own VALUE
 *    (unitValue, the same pricing as the army-value pill) within the
 *    shorter ARMY_RADIUS, so a real army standing in the middle of the map
 *    claims the middle, while a lone scout barely registers and an army
 *    parked in its own base only reinforces cells its buildings already
 *    hold. Units that cost nothing project what the player paid for them
 *    another way — a god power's recast cost, the titan research — or
 *    nothing at all (pharaohs, Set's animals): see unitPresence.
 *
 * Three figures come out, each a share of the CLAIMED land so the two
 * sides sum to exactly 100 (a head-to-head split like the power bars,
 * with unreached land left out of the denominator):
 *
 *  - `territoryPct`     — buildings only
 *  - `armyPresencePct`  — units only
 *  - `mapControlPct`    — both together; the figure on the overlay, with
 *                         the other two behind it in the tooltip
 *
 * Cells where the strongest presences tie go to nobody. The radii and the
 * building weight are tuning constants, not measurements.
 *
 * Pure and stateless — safe anywhere in the snapshot pipeline. Needs the
 * provider's `mapSize` and per-player `buildingPositions` /
 * `armyPositions`; a player with neither gets no figures at all.
 */

/** How far a building projects control, in game units. */
export const CONTROL_RADIUS = 40
/** How far a military unit projects presence, in game units. */
export const ARMY_RADIUS = 20
/**
 * A building's presence at its foot is its cost times this, in army-value
 * units: a town center or fortress (700) projects 175 — a couple of
 * hoplites and a half — a temple 75, a house 12. Deliberately light, by
 * request: army presence should count for more than territory. A base
 * still stacks several buildings' overlapping weights, so its heart
 * outweighs a raiding party, but a real army standing in it takes the
 * ground and a squad at the gates contests the edge.
 */
export const BUILDING_VALUE_SCALE = 0.25
/**
 * Bounds on the cost that is scaled: free buildings (lumber and mining
 * camps, which Retold prices at nothing) still claim the ground they
 * stand on, and a Wonder (15000) does not become a continent.
 */
export const BUILDING_VALUE_MIN = 40
export const BUILDING_VALUE_MAX = 700
/**
 * What a costless unit is worth, in army-value units, when the game gives
 * no price to sum — the figure the player actually paid for it, read out
 * of the game data:
 *
 *  - god-power spawns: the power's RECAST favor cost × 10 (favor is 10x
 *    in unitValue). Nidhogg, Son of Osiris and Yinglong's Wrath all
 *    recast for 350 favor (`repeatcost` in gameplay/god_powers/*.godpowers),
 *    so 3500 each.
 *  - titans (any Titan* proto): set by hand to 3500, level with the
 *    god-power spawns (the Secrets of the Titans research would give
 *    2900 — 800/800/800 + 50 favor — but a titan is not worth less than a
 *    Nidhogg).
 *
 * A costless unit NOT listed here — a pharaoh, one of Set's animals, a
 * scenario hero — projects nothing and is left out of map control.
 */
export const GOD_POWER_UNIT_WEIGHT: Record<string, number> = {
  Titan: 3500,
  Nidhogg: 3500,
  SonOfOsiris: 3500,
  YingLong: 3500
}

/**
 * What one unit projects: its price when it has one; otherwise the
 * god-power table (any Titan* proto counts as a titan); otherwise 0, which
 * removes it from the calculation. An id the table does not know at all
 * projects 0 too — it cannot be told from a pharaoh.
 */
export function unitPresence(unit: ProtoUnit | undefined): number {
  if (!unit) return 0
  const value = unitValue(unit)
  if (value > 0) return value
  return GOD_POWER_UNIT_WEIGHT[unit.name] ?? (unit.name.startsWith('Titan') ? GOD_POWER_UNIT_WEIGHT['Titan']! : 0)
}

/** Grid resolution per axis; 45×45 ≈ 2k cells keeps this sub-millisecond. */
const GRID = 45

type Source = { x: number; z: number; w: number; r2: number }

export function applyMapControl(s: LiveSnapshot, byId: Map<number, ProtoUnit> = new Map()): LiveSnapshot {
  const size = s.mapSize
  if (!size) return s
  const [mapX, mapZ] = size
  const contenders = s.players.filter((p) => p.buildingPositions?.length || p.armyPositions?.length)
  if (contenders.length === 0) return s

  const buildings = new Map<number, Source[]>()
  const armies = new Map<number, Source[]>()
  const r2b = CONTROL_RADIUS * CONTROL_RADIUS
  const r2a = ARMY_RADIUS * ARMY_RADIUS
  for (const p of contenders) {
    buildings.set(
      p.slot,
      (p.buildingPositions ?? [])
        .filter(([proto]) => byId.size === 0 || byId.get(proto)?.attacks)
        .map(([proto, x, z]) => {
          const unit = byId.get(proto)
          const value = Math.min(BUILDING_VALUE_MAX, Math.max(BUILDING_VALUE_MIN, unit ? unitValue(unit) : 0))
          return { x, z, w: value * BUILDING_VALUE_SCALE, r2: r2b }
        })
    )
    armies.set(
      p.slot,
      (p.armyPositions ?? [])
        .map(([proto, x, z]) => ({ x, z, w: unitPresence(byId.get(proto)), r2: r2a }))
        .filter((src) => src.w > 0)
    )
  }

  // Presence of one player's sources at a cell: each source contributes
  // its weight scaled by a linear falloff in squared distance, nothing
  // beyond its radius.
  const presence = (sources: Source[], cx: number, cz: number): number => {
    let total = 0
    for (const src of sources) {
      const d2 = (src.x - cx) * (src.x - cx) + (src.z - cz) * (src.z - cz)
      if (d2 < src.r2) total += src.w * (1 - d2 / src.r2)
    }
    return total
  }

  const territory = new Map<number, number>()
  const army = new Map<number, number>()
  const control = new Map<number, number>()
  const perPlayer = contenders.map((p) => ({ slot: p.slot, b: buildings.get(p.slot)!, a: armies.get(p.slot)! }))
  const bScore = new Array<number>(perPlayer.length)
  const aScore = new Array<number>(perPlayer.length)
  for (let ix = 0; ix < GRID; ix++) {
    for (let iz = 0; iz < GRID; iz++) {
      const cx = ((ix + 0.5) / GRID) * mapX
      const cz = ((iz + 0.5) / GRID) * mapZ
      for (let i = 0; i < perPlayer.length; i++) {
        bScore[i] = presence(perPlayer[i]!.b, cx, cz)
        aScore[i] = presence(perPlayer[i]!.a, cx, cz)
      }
      claim(territory, perPlayer, (i) => bScore[i]!)
      claim(army, perPlayer, (i) => aScore[i]!)
      claim(control, perPlayer, (i) => bScore[i]! + aScore[i]!)
    }
  }

  const territoryShares = shares(territory, perPlayer)
  const armyShares = shares(army, perPlayer)
  const controlShares = shares(control, perPlayer)
  const anyArmy = contenders.some((p) => p.armyPositions !== undefined)

  const players = s.players.map((p): LiveSnapshotPlayer => {
    if (!contenders.includes(p)) return p
    return {
      ...p,
      live: {
        ...p.live,
        mapControlPct: controlShares.get(p.slot) ?? 0,
        ...(p.buildingPositions ? { territoryPct: territoryShares.get(p.slot) ?? 0 } : {}),
        ...(anyArmy ? { armyPresencePct: armyShares.get(p.slot) ?? 0 } : {})
      }
    }
  })
  return { ...s, players }
}

/** Hand one cell to the strongest positive presence; ties go to nobody. */
function claim(owned: Map<number, number>, players: Array<{ slot: number }>, score: (i: number) => number): void {
  let best = -1
  let bestScore = 0
  let tie = false
  for (let i = 0; i < players.length; i++) {
    const v = score(i)
    if (v > bestScore) {
      bestScore = v
      best = i
      tie = false
    } else if (v === bestScore && v > 0) {
      tie = true
    }
  }
  if (best !== -1 && !tie) {
    const slot = players[best]!.slot
    owned.set(slot, (owned.get(slot) ?? 0) + 1)
  }
}

/**
 * Shares of the claimed land, rounded so they add up to exactly 100:
 * largest-remainder rounding (floor everything, then hand the leftover
 * points to the largest fractions) — plain Math.round on each side can
 * print 50/50 as 51/50 or 49/50. Nothing claimed means every share is 0.
 */
function shares(owned: Map<number, number>, players: Array<{ slot: number }>): Map<number, number> {
  const out = new Map<number, number>()
  const claimed = [...owned.values()].reduce((a, b) => a + b, 0)
  if (claimed === 0) return out
  const exact = players.map((p) => {
    const raw = ((owned.get(p.slot) ?? 0) / claimed) * 100
    return { slot: p.slot, floor: Math.floor(raw), frac: raw - Math.floor(raw) }
  })
  let left = 100 - exact.reduce((a, e) => a + e.floor, 0)
  for (const e of [...exact].sort((a, b) => b.frac - a.frac)) {
    if (left <= 0) break
    e.floor += 1
    left -= 1
  }
  for (const e of exact) out.set(e.slot, e.floor)
  return out
}
