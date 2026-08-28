import type { Age, LiveSnapshot, LiveSnapshotPlayer, ResourceBank } from '@obelisk/shared'
import { AGES } from '@obelisk/shared'
import type { MockScenario, MockScenarioPlayer } from './scenarios'

/** mulberry32 — tiny deterministic PRNG so same seed ⇒ same match. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface SimPlayer {
  cfg: MockScenarioPlayer
  resources: ResourceBank
  /** Cumulative income this match — spending never subtracts from it. */
  gathered: ResourceBank
  villagers: number
  military: number
  caravans: number
  popCap: number
  ageIndex: number
  score: number
  villProgress: number
  houseProgress: number
  militaryProgress: number
  caravanProgress: number
}

const AGE_UP_COST: ResourceBank[] = [
  { food: 0, wood: 0, gold: 0, favor: 0 },
  { food: 400, wood: 0, gold: 0, favor: 5 },
  { food: 800, wood: 0, gold: 350, favor: 12 },
  { food: 1000, wood: 0, gold: 720, favor: 20 },
  { food: 3000, wood: 3000, gold: 3000, favor: 50 }
]

/** Per-vill gather rates by age index (food, wood, gold per second per vill). */
const GATHER_RATE = [
  { food: 0.55, wood: 0.3, gold: 0.25 },
  { food: 0.6, wood: 0.4, gold: 0.35 },
  { food: 0.65, wood: 0.5, gold: 0.45 },
  { food: 0.7, wood: 0.55, gold: 0.5 },
  { food: 0.7, wood: 0.55, gold: 0.5 }
]

/**
 * Pantheons with a special second worker type (Norse dwarves, Atlantean
 * hero citizens, Chinese Kuafu). The mock reports a slice of its villager
 * count as `specialWorkers` for them so the overlay's parenthesized count
 * can be exercised without the game.
 */
const DUAL_WORKER_PANTHEONS = new Set(['norse', 'atlantean', 'chinese'])

/** Rough favor income per second by pantheon flavor. */
const FAVOR_RATE: Record<string, number> = {
  greek: 0.045,
  egyptian: 0.06,
  norse: 0.05,
  atlantean: 0.055,
  chinese: 0.05
}

export class MatchSimulation {
  private readonly rand: () => number
  private readonly players: SimPlayer[]
  private elapsed = 0

  constructor(
    private readonly scenario: MockScenario,
    seed = 1337,
    /**
     * Fast-forward: tick this many seconds of simulation before the first
     * snapshot, so the match opens mid- or late-game instead of at three
     * villagers. The provider passes ~25 minutes — the interesting overlay
     * is the late-game one (big armies, fat stockpiles, trade and fishing
     * running) — while tests keep the default 0 and watch a match unfold.
     */
    startAtSec = 0
  ) {
    this.rand = mulberry32(seed)
    this.players = scenario.players.map((cfg) => ({
      cfg,
      resources: { food: 300, wood: 300, gold: 150, favor: 0 },
      gathered: { food: 0, wood: 0, gold: 0, favor: 0 },
      villagers: 3,
      military: 0,
      caravans: 0,
      popCap: 20,
      ageIndex: 0,
      score: 0,
      villProgress: 0,
      houseProgress: 0,
      militaryProgress: 0,
      caravanProgress: 0
    }))
    for (let i = 0; i < startAtSec; i++) this.tickOneSecond()
  }

  get elapsedSec(): number {
    return this.elapsed
  }

  /** Advance the simulation and return the current snapshot. */
  step(dtSec: number): LiveSnapshot {
    const steps = Math.max(1, Math.round(dtSec))
    for (let i = 0; i < steps; i++) this.tickOneSecond()
    this.elapsed += dtSec - steps // fractional remainder (kept simple)
    return this.snapshot()
  }

  private tickOneSecond(): void {
    this.elapsed += 1
    for (const p of this.players) {
      const speed = p.cfg.skillFactor ?? 1
      const rate = GATHER_RATE[p.ageIndex] ?? GATHER_RATE[0]!
      const noise = 0.9 + this.rand() * 0.2

      // Economy: villagers gather with per-player allocation weights. The
      // same income also accumulates into the match totals, which spending
      // never touches — mirroring the game's own statistics tracker.
      const alloc = p.cfg.gatherWeights ?? { food: 0.5, wood: 0.28, gold: 0.22 }
      const foodIn = p.villagers * rate.food * alloc.food * noise * speed
      const woodIn = p.villagers * rate.wood * alloc.wood * noise * speed
      const goldIn = (p.villagers * rate.gold * alloc.gold + p.caravans * 0.5) * noise * speed
      const favorIn = (FAVOR_RATE[p.cfg.pantheon] ?? 0.05) * (1 + p.ageIndex * 0.35) * noise
      p.resources.food += foodIn
      p.resources.wood += woodIn
      p.resources.gold += goldIn
      p.resources.favor += favorIn
      p.gathered.food += foodIn
      p.gathered.wood += woodIn
      p.gathered.gold += goldIn
      p.gathered.favor += favorIn

      // Villager production: one every ~14s while below target, costs 50 food.
      const villTarget = p.cfg.villTarget ?? 55
      if (p.villagers < villTarget && p.resources.food >= 50 && this.pop(p) < p.popCap) {
        p.villProgress += 1 * speed
        if (p.villProgress >= 14) {
          p.villProgress = 0
          p.villagers += 1
          p.resources.food -= 50
        }
      }

      // Houses: build when within 6 pop of cap; each takes ~20s, +10 cap, 30 wood.
      if (p.popCap < 140 && this.pop(p) > p.popCap - 6 && p.resources.wood >= 30) {
        p.houseProgress += 1
        if (p.houseProgress >= 20) {
          p.houseProgress = 0
          p.popCap += 10
          p.resources.wood -= 30
        }
      }

      // Military from classical on: batch of 3 every ~18s (60f 40g 30w per batch).
      if (p.ageIndex >= 1 && this.pop(p) + 3 <= p.popCap) {
        if (p.resources.food >= 60 && p.resources.gold >= 40 && p.resources.wood >= 30) {
          p.militaryProgress += 1 * speed
          if (p.militaryProgress >= 18) {
            p.militaryProgress = 0
            p.military += 3
            p.resources.food -= 60
            p.resources.gold -= 40
            p.resources.wood -= 30
          }
        }
      }

      // Trade from heroic on: a caravan every ~25s up to a dozen, 100 gold
      // each. They pay for themselves through the goldIn term above, so a
      // long game shows a real trade economy.
      if (p.ageIndex >= 2 && p.caravans < 12 && p.resources.gold >= 100) {
        p.caravanProgress += 1 * speed
        if (p.caravanProgress >= 25) {
          p.caravanProgress = 0
          p.caravans += 1
          p.resources.gold -= 100
        }
      }

      // Scripted age-ups: pay cost when the time arrives and resources allow.
      const nextAgeTime = p.cfg.ageUpTimesSec[p.ageIndex]
      if (nextAgeTime !== undefined && this.elapsed >= nextAgeTime && p.ageIndex < AGES.length - 1) {
        const cost = AGE_UP_COST[p.ageIndex + 1]!
        p.resources.food = Math.max(0, p.resources.food - cost.food)
        p.resources.wood = Math.max(0, p.resources.wood - cost.wood)
        p.resources.gold = Math.max(0, p.resources.gold - cost.gold)
        p.resources.favor = Math.max(0, p.resources.favor - cost.favor)
        p.ageIndex += 1
      }

      p.score = Math.round(
        p.villagers * 12 +
          p.military * 18 +
          p.ageIndex * 500 +
          (p.resources.food + p.resources.wood + p.resources.gold) * 0.08 +
          p.resources.favor * 3
      )
    }

    // Battles: during scripted windows both sides lose military each second.
    for (const window of this.scenario.battleWindowsSec) {
      if (this.elapsed >= window.start && this.elapsed < window.start + window.durationSec) {
        for (const p of this.players) {
          const losses = Math.min(p.military, Math.round(this.rand() * 2 + (p.cfg.battleLuck ?? 1)))
          p.military = Math.max(0, p.military - losses)
        }
      }
    }
  }

  private pop(p: SimPlayer): number {
    return p.villagers + p.military
  }

  snapshot(): LiveSnapshot {
    const players: LiveSnapshotPlayer[] = this.players.map((p) => ({
      slot: p.cfg.slot,
      nameFromGame: p.cfg.name,
      godFromGame: p.cfg.god,
      live: {
        resources: {
          food: Math.round(p.resources.food),
          wood: Math.round(p.resources.wood),
          gold: Math.round(p.resources.gold),
          favor: Math.round(p.resources.favor * 10) / 10
        },
        resourcesGathered: {
          food: Math.round(p.gathered.food),
          wood: Math.round(p.gathered.wood),
          gold: Math.round(p.gathered.gold),
          favor: Math.round(p.gathered.favor)
        },
        // Per-resource gatherer counts: the villagers split at fixed shares
        // (food-heavy, like a real opening), remainder to food, favor only
        // for the pantheon that prays for it. Deterministic — snapshot()
        // must not draw from the PRNG.
        gatherers: (() => {
          const praying = p.cfg.pantheon === 'greek' && p.villagers >= 8 ? 1 : 0
          const wood = Math.floor(p.villagers * 0.3)
          const gold = Math.floor(p.villagers * 0.2)
          return { food: Math.max(0, p.villagers - wood - gold - praying), wood, gold, favor: praying }
        })(),
        // A small fleet from the first tick, growing early: fishing is one
        // of the stats the overlay should demonstrate without a wait (the
        // pill shows on BOTH panels once anyone has a ship).
        fishingShips: 1 + Math.min(7, Math.floor(this.elapsed / 20)) + (p.cfg.slot % 2),
        caravans: p.caravans,
        villagers: p.villagers,
        // Roughly one special worker per six villagers — deterministic
        // (snapshot() must not draw from the PRNG), and 0 early on so the
        // parenthesis appearing mid-game gets exercised too.
        ...(DUAL_WORKER_PANTHEONS.has(p.cfg.pantheon)
          ? { specialWorkers: Math.floor(p.villagers / 6) }
          : {}),
        // Idle workers: a deterministic wobble — a couple of villagers idle
        // for a few seconds roughly every half minute, 0 in between, so the
        // overlay's red highlight (and its return to dim 0) is exercised.
        idleWorkers: this.elapsed % 31 < 6 ? Math.min(p.villagers, 1 + (Math.floor(this.elapsed / 31) % 3)) : 0,
        // APM, deterministic like everything else here (snapshot() must not
        // draw from the PRNG). Two players who differ, and a rate that rises
        // out of the opening and wobbles, so the bar figure and the chart's
        // trailing-window derivative both have something to show without a
        // game running — a flat line would exercise neither.
        ...(() => {
          const base = 55 + (p.cfg.slot % 2) * 22
          const perMin = base + 28 * Math.sin(this.elapsed / 90) + Math.min(25, this.elapsed / 12)
          return {
            actions: Math.max(0, Math.round((perMin * this.elapsed) / 60)),
            eapm: this.elapsed < 20 ? undefined : Math.round(perMin)
          }
        })(),
        pop: this.pop(p),
        popCap: p.popCap,
        militaryPop: p.military,
        age: (AGES[p.ageIndex] ?? 'archaic') as Age,
        score: p.score
      }
    }))
    return { matchTimeSec: Math.floor(this.elapsed), players }
  }
}
