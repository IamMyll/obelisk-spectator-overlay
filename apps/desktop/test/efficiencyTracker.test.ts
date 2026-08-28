import { describe, expect, it } from 'vitest'
import type { LiveSnapshot, PlayerLiveState } from '@obelisk/shared'
import { EfficiencyTracker } from '../src/main/state/efficiencyTracker'

const snap = (time: number, live: Partial<PlayerLiveState>): LiveSnapshot => ({
  matchTimeSec: time,
  players: [{ slot: 1, live }]
})

describe('EfficiencyTracker', () => {
  it('publishes the trailing gather rate per worker', () => {
    const t = new EfficiencyTracker()
    t.apply(snap(0, { resourcesGathered: { food: 100, wood: 0, gold: 0 }, villagers: 10 }))
    // 600 more res over 60s with 10 workers: 600/min ÷ 10 = 60 each.
    const out = t.apply(snap(60, { resourcesGathered: { food: 400, wood: 200, gold: 100 }, villagers: 10 }))
    expect(out.players[0]!.live.workerEfficiency).toBe(60)
  })

  it('stays silent until the window has enough span', () => {
    const t = new EfficiencyTracker()
    t.apply(snap(0, { resourcesGathered: { food: 0 }, villagers: 5 }))
    const out = t.apply(snap(5, { resourcesGathered: { food: 100 }, villagers: 5 }))
    expect(out.players[0]!.live.workerEfficiency).toBeUndefined()
  })

  it('leaves favor out of the numerator', () => {
    const t = new EfficiencyTracker()
    t.apply(snap(0, { resourcesGathered: { food: 0, favor: 0 }, villagers: 10 }))
    // All the growth is favor: the workers earned nothing that counts.
    const out = t.apply(snap(60, { resourcesGathered: { food: 0, favor: 300 }, villagers: 10 }))
    expect(out.players[0]!.live.workerEfficiency).toBe(0)
  })

  it('counts fishing ships and caravans as workers', () => {
    const t = new EfficiencyTracker()
    t.apply(snap(0, { resourcesGathered: { food: 0 }, villagers: 5, fishingShips: 3, caravans: 2 }))
    // 600/min across 10 total workers, not 5 villagers.
    const out = t.apply(snap(60, { resourcesGathered: { food: 600 }, villagers: 5, fishingShips: 3, caravans: 2 }))
    expect(out.players[0]!.live.workerEfficiency).toBe(60)
  })

  it('leaves favor gatherers out of the denominator', () => {
    const t = new EfficiencyTracker()
    // Ten villagers, four of them praying: the 600/min came from the six
    // actually gathering, so it is 100 each — not 60 across all ten.
    t.apply(snap(0, { resourcesGathered: { food: 0, favor: 0 }, villagers: 10, gatherers: { favor: 4 } }))
    const out = t.apply(
      snap(60, { resourcesGathered: { food: 600, favor: 40 }, villagers: 10, gatherers: { favor: 4 } })
    )
    expect(out.players[0]!.live.workerEfficiency).toBe(100)
  })

  it('stays silent when every worker is praying', () => {
    const t = new EfficiencyTracker()
    t.apply(snap(0, { resourcesGathered: { food: 0 }, villagers: 3, gatherers: { favor: 3 } }))
    const out = t.apply(snap(60, { resourcesGathered: { food: 0 }, villagers: 3, gatherers: { favor: 3 } }))
    expect(out.players[0]!.live.workerEfficiency).toBeUndefined()
  })

  it('slides the window rather than averaging the whole match', () => {
    const t = new EfficiencyTracker()
    // A slow first minute, then a fast one: the rate speaks the recent past.
    t.apply(snap(0, { resourcesGathered: { food: 0 }, villagers: 10 }))
    t.apply(snap(60, { resourcesGathered: { food: 60 }, villagers: 10 }))
    const out = t.apply(snap(120, { resourcesGathered: { food: 1260 }, villagers: 10 }))
    // Window holds t=60..120 only: 1200 over 60s = 1200/min ÷ 10 = 120.
    expect(out.players[0]!.live.workerEfficiency).toBe(120)
  })

  it('resets when match time runs backward', () => {
    const t = new EfficiencyTracker()
    t.apply(snap(100, { resourcesGathered: { food: 5000 }, villagers: 10 }))
    t.apply(snap(160, { resourcesGathered: { food: 6000 }, villagers: 10 }))
    // A restarted replay: the old window must not bleed into the new match.
    const out = t.apply(snap(5, { resourcesGathered: { food: 0 }, villagers: 3 }))
    expect(out.players[0]!.live.workerEfficiency).toBeUndefined()
  })
})
