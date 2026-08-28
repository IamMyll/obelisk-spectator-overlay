import { describe, expect, it } from 'vitest'
import { StateBus } from '../src/main/state/stateBus'
import type { LiveSnapshot } from '@obelisk/shared'

const player = (slot: number): LiveSnapshot['players'][number] => ({
  slot,
  live: { resources: { food: 100, wood: 100, gold: 100, favor: 10 }, pop: 12, popCap: 20 }
})

const snap = (extra: Partial<LiveSnapshot> = {}): LiveSnapshot => ({
  players: [player(1), player(2)],
  ...extra
})

describe('StateBus postgame handling', () => {
  it('hides the match while the provider reports the postgame screen, and restores it when it closes', () => {
    const bus = new StateBus()
    bus.setLiveSnapshot(snap({ matchTimeSec: 600, onPostgameScreen: false }))
    expect(bus.current.hasMatch).toBe(true)

    // The report is pushed over the running game: every record still reads,
    // the clock may even still tick — only the flag changes.
    bus.setLiveSnapshot(snap({ matchTimeSec: 601, onPostgameScreen: true }))
    expect(bus.current.hasMatch).toBe(false)

    // "View map" pops the report: the very next tick brings the rows back.
    bus.setLiveSnapshot(snap({ matchTimeSec: 601, onPostgameScreen: false }))
    expect(bus.current.hasMatch).toBe(true)
  })

  it('keeps showing a match whose clock stands still', () => {
    // A pause freezes the clock; that is not a postgame screen and must not
    // hide anything. Only the provider's flag can.
    const bus = new StateBus()
    bus.setLiveSnapshot(snap({ matchTimeSec: 600 }))
    bus.setLiveSnapshot(snap({ matchTimeSec: 600 }))
    expect(bus.current.hasMatch).toBe(true)
  })
})
