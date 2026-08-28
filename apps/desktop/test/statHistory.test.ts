import { describe, expect, it } from 'vitest'
import type { LiveSnapshot } from '@obelisk/shared'
import { StatHistory } from '../src/main/state/statHistory'

const snap = (
  timeSec: number,
  players: Array<{
    slot: number
    army?: number
    eco?: number
    villagers?: number
    kills?: number
    gathered?: { food: number; wood: number; gold: number; favor: number }
    kd?: { killed: number; died: number }
    mapControl?: number
    fishingShips?: number
    caravans?: number
    age?: 'archaic' | 'classical' | 'heroic'
  }>
): LiveSnapshot => ({
  matchTimeSec: timeSec,
  players: players.map((p) => ({
    slot: p.slot,
    live: {
      ...(p.army !== undefined ? { armyValue: p.army } : {}),
      ...(p.eco !== undefined ? { economyValue: p.eco } : {}),
      ...(p.villagers !== undefined ? { villagers: p.villagers } : {}),
      ...(p.kills !== undefined ? { unitsKilled: p.kills } : {}),
      ...(p.gathered ? { resourcesGathered: p.gathered } : {}),
      ...(p.kd ? { armyValueKilled: p.kd.killed, armyValueDied: p.kd.died } : {}),
      ...(p.mapControl !== undefined ? { mapControlPct: p.mapControl } : {}),
      ...(p.fishingShips !== undefined ? { fishingShips: p.fishingShips } : {}),
      ...(p.caravans !== undefined ? { caravans: p.caravans } : {}),
      ...(p.age ? { age: p.age } : {})
    }
  }))
})

describe('StatHistory', () => {
  it('samples on the game clock at the sampling cadence', () => {
    const h = new StatHistory()
    // 8Hz polling hands it many snapshots per game second; only every
    // second game-second becomes a column.
    for (let tenth = 0; tenth <= 50; tenth++) {
      h.sample(snap(tenth / 10, [{ slot: 1, army: tenth, eco: tenth * 2 }]))
    }
    const p = h.payload()
    expect(p.t).toEqual([0, 2, 4])
    expect(p.players[0]!.army).toEqual([0, 20, 40])
    expect(p.players[0]!.eco).toEqual([0, 40, 80])
  })

  it('publishes the value K/D ratio, null until both sides have losses', () => {
    const h = new StatHistory()
    // No losses either way, then a one-sided fight, then a real trade.
    h.sample(snap(0, [{ slot: 1, kd: { killed: 0, died: 0 } }]))
    h.sample(snap(2, [{ slot: 1, kd: { killed: 300, died: 0 } }]))
    h.sample(snap(4, [{ slot: 1, kd: { killed: 300, died: 200 } }]))
    // A rout: capped at 10 so one spike cannot flatten the whole plot.
    h.sample(snap(6, [{ slot: 1, kd: { killed: 9000, died: 200 } }]))
    expect(h.payload().players[0]!.armyEff).toEqual([null, null, 1.5, 10])
  })

  it('samples workers as villagers plus fishing ships and caravans', () => {
    const h = new StatHistory()
    // Boats and caravans unread: villagers alone. Then all three.
    h.sample(snap(0, [{ slot: 1, villagers: 12 }]))
    h.sample(snap(2, [{ slot: 1, villagers: 14, fishingShips: 3, caravans: 2 }]))
    expect(h.payload().players[0]!.villagers).toEqual([12, 19])
  })

  it('samples map control as the percentage it already is, null until resolved', () => {
    const h = new StatHistory()
    h.sample(snap(0, [{ slot: 1 }]))
    h.sample(snap(2, [{ slot: 1, mapControl: 55 }]))
    expect(h.payload().players[0]!.mapControl).toEqual([null, 55])
  })

  it('clears when match time runs backward — a new match or restarted replay', () => {
    const h = new StatHistory()
    h.sample(snap(100, [{ slot: 1, army: 5 }]))
    h.sample(snap(102, [{ slot: 1, army: 6 }]))
    h.sample(snap(1, [{ slot: 1, army: 1 }]))
    const p = h.payload()
    expect(p.t).toEqual([1])
    expect(p.players[0]!.army).toEqual([1])
  })

  it('tolerates clock jitter without wiping the series', () => {
    const h = new StatHistory()
    h.sample(snap(100, [{ slot: 1, army: 5 }]))
    // A torn read half a second back is not a new match.
    h.sample(snap(99.6, [{ slot: 1, army: 5 }]))
    h.sample(snap(102, [{ slot: 1, army: 6 }]))
    expect(h.payload().t).toEqual([100, 102])
  })

  it('records age-ups as events, never the starting age', () => {
    const h = new StatHistory()
    h.sample(snap(10, [{ slot: 1, age: 'archaic' }, { slot: 2, age: 'archaic' }]))
    h.sample(snap(200, [{ slot: 1, age: 'classical' }, { slot: 2, age: 'archaic' }]))
    h.sample(snap(400, [{ slot: 1, age: 'heroic' }, { slot: 2, age: 'classical' }]))
    expect(h.payload().events).toEqual([
      { t: 200, slot: 1, age: 'classical' },
      { t: 400, slot: 1, age: 'heroic' },
      { t: 400, slot: 2, age: 'classical' }
    ])
  })

  it('pads a late-appearing player with nulls so columns stay aligned', () => {
    const h = new StatHistory()
    h.sample(snap(0, [{ slot: 1, army: 1 }]))
    h.sample(snap(2, [{ slot: 1, army: 2 }, { slot: 2, army: 9 }]))
    const p = h.payload()
    expect(p.players.find((x) => x.slot === 2)!.army).toEqual([null, 9])
  })

  it('carries a null for a sample where the value could not be priced', () => {
    const h = new StatHistory()
    h.sample(snap(0, [{ slot: 1, army: 1 }]))
    h.sample(snap(2, [{ slot: 1 }]))
    h.sample(snap(4, [{ slot: 1, army: 3 }]))
    expect(h.payload().players[0]!.army).toEqual([1, null, 3])
  })

  it('samples villagers, kills and the summed gathered total alongside', () => {
    const h = new StatHistory()
    h.sample(
      snap(0, [
        { slot: 1, villagers: 6, kills: 0, gathered: { food: 100, wood: 50, gold: 25, favor: 5 } }
      ])
    )
    const p = h.payload().players[0]!
    expect(p.villagers).toEqual([6])
    expect(p.kills).toEqual([0])
    expect(p.gathered).toEqual([180])
    // Not read this tick → null, never zero.
    expect(p.villagerKills).toEqual([null])
  })
})
