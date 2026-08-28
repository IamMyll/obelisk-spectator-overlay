import { describe, expect, it } from 'vitest'
import { MatchSimulation, getScenario, SCENARIOS } from '../src'

const run = (seed: number, seconds: number) => {
  const sim = new MatchSimulation(getScenario('standard-1v1'), seed)
  let snap = sim.snapshot()
  for (let t = 0; t < seconds; t++) snap = sim.step(1)
  return snap
}

describe('MatchSimulation', () => {
  it('is deterministic: same seed ⇒ identical state', () => {
    expect(run(42, 600)).toEqual(run(42, 600))
  })

  it('different seeds diverge', () => {
    expect(JSON.stringify(run(1, 600))).not.toEqual(JSON.stringify(run(2, 600)))
  })

  it('match time advances monotonically', () => {
    const sim = new MatchSimulation(getScenario('standard-1v1'), 7)
    let last = -1
    for (let t = 0; t < 300; t++) {
      const snap = sim.step(1)
      expect(snap.matchTimeSec!).toBeGreaterThanOrEqual(last)
      last = snap.matchTimeSec!
    }
  })

  it('ages progress in order and reach heroic+ by scripted times', () => {
    const sim = new MatchSimulation(getScenario('standard-1v1'), 3)
    const seen: string[] = []
    for (let t = 0; t < 1200; t++) {
      const snap = sim.step(1)
      const age = snap.players[0]!.live.age!
      if (seen[seen.length - 1] !== age) seen.push(age)
    }
    expect(seen).toEqual(['archaic', 'classical', 'heroic', 'mythic'])
  })

  it('respects invariants: non-negative resources, pop ≤ popCap', () => {
    const sim = new MatchSimulation(getScenario('long-macro-game'), 99)
    for (let t = 0; t < 2000; t++) {
      const snap = sim.step(1)
      for (const p of snap.players) {
        const r = p.live.resources!
        expect(r.food!).toBeGreaterThanOrEqual(0)
        expect(r.wood!).toBeGreaterThanOrEqual(0)
        expect(r.gold!).toBeGreaterThanOrEqual(0)
        expect(r.favor!).toBeGreaterThanOrEqual(0)
        expect(p.live.pop!).toBeLessThanOrEqual(p.live.popCap!)
      }
    }
  })

  it('battles reduce military during battle windows', () => {
    const sim = new MatchSimulation(getScenario('standard-1v1'), 11)
    let peakBefore = 0
    let atWindowEnd = 0
    for (let t = 0; t < 480; t++) {
      const snap = sim.step(1)
      const mil = snap.players[0]!.live.militaryPop!
      if (t < 420) peakBefore = Math.max(peakBefore, mil)
      if (t === 466) atWindowEnd = mil
    }
    expect(peakBefore).toBeGreaterThan(0)
    expect(atWindowEnd).toBeLessThan(peakBefore)
  })

  it('every scenario is well-formed', () => {
    for (const s of SCENARIOS) {
      expect(s.players.length).toBeGreaterThanOrEqual(2)
      const sim = new MatchSimulation(s, 5)
      const snap = sim.step(5)
      expect(snap.players).toHaveLength(s.players.length)
    }
  })
})
