import { describe, expect, it } from 'vitest'
import { HOLD_MS, LiveHold } from '../src/main/state/liveHold'
import type { LiveSnapshot } from '@obelisk/shared'

const snap = (players: LiveSnapshot['players'], extra: Partial<LiveSnapshot> = {}): LiveSnapshot => ({
  players,
  ...extra
})

const p = (slot: number, food: number, wood = 100): LiveSnapshot['players'][number] => ({
  slot,
  live: { resources: { food, wood }, pop: 12, popCap: 20 },
  nameFromGame: `P${slot}`
})

describe('LiveHold', () => {
  it('fills a value the poll did not deliver from the last one that did', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300)]), 1000)

    // Next tick reads the record but not the resource block.
    const out = hold.apply(snap([{ slot: 1, live: { pop: 13 } }]), 1100)

    expect(out.players[0]!.live.resources).toEqual({ food: 300, wood: 100 })
    expect(out.players[0]!.live.pop).toBe(13) // fresh value wins
    expect(out.players[0]!.nameFromGame).toBe('P1')
  })

  it('keeps a player whose record was not readable at all this tick', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300), p(2, 250)]), 1000)

    const out = hold.apply(snap([p(1, 310)]), 1100)

    expect(out.players.map((x) => x.slot)).toEqual([1, 2])
    expect(out.players[1]!.live.resources).toEqual({ food: 250, wood: 100 })
  })

  it('prefers every value the poll did deliver', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300)]), 1000)

    const out = hold.apply(snap([p(1, 999, 888)]), 1100)

    expect(out.players[0]!.live.resources).toEqual({ food: 999, wood: 888 })
  })

  /** A value that stops resolving must age out rather than freeze on screen. */
  it('stops holding a value once it is older than the budget', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300)]), 1000)

    const held = hold.apply(snap([{ slot: 1, live: { pop: 13 } }]), 1000 + HOLD_MS - 1)
    expect(held.players[0]!.live.resources).toEqual({ food: 300, wood: 100 })

    const expired = hold.apply(snap([{ slot: 1, live: { pop: 13 } }]), 1000 + HOLD_MS + 1)
    expect(expired.players[0]!.live.resources).toBeUndefined()
    expect(expired.players[0]!.live.pop).toBe(13)
  })

  it('drops a player entirely once nothing of theirs is fresh enough', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300), p(2, 250)]), 1000)

    const out = hold.apply(snap([p(1, 310)]), 1000 + HOLD_MS + 1)

    expect(out.players.map((x) => x.slot)).toEqual([1])
  })

  /**
   * The case the time box exists for: last match's numbers must never appear
   * over the next match.
   */
  it('forgets everything when a match starts loading', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300), p(2, 250)]), 1000)

    const out = hold.apply(snap([], { matchLoading: true }), 1050)

    expect(out.players).toEqual([])
    expect(out.matchLoading).toBe(true)
  })

  it('forgets everything when the match clock jumps backwards', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300)], { matchTimeSec: 600 }), 1000)

    const out = hold.apply(snap([], { matchTimeSec: 4 }), 1050)

    expect(out.players).toEqual([])
    expect(out.matchTimeSec).toBe(4)
  })

  it('treats small backward clock movement as read jitter, not a new match', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300)], { matchTimeSec: 600 }), 1000)

    const out = hold.apply(snap([], { matchTimeSec: 599 }), 1050)

    expect(out.players.map((x) => x.slot)).toEqual([1])
  })

  it('carries the match clock across a tick that failed to read it', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300)], { matchTimeSec: 600 }), 1000)

    expect(hold.apply(snap([p(1, 300)]), 1100).matchTimeSec).toBe(600)
    expect(hold.apply(snap([p(1, 300)]), 1000 + HOLD_MS + 1).matchTimeSec).toBeUndefined()
  })

  it('forgets everything on clear', () => {
    const hold = new LiveHold()
    hold.apply(snap([p(1, 300)]), 1000)
    hold.clear()

    expect(hold.apply(snap([]), 1100).players).toEqual([])
  })

  it('always emits a live object, even when every field inside it aged out', () => {
    const hold = new LiveHold()
    hold.apply(snap([{ slot: 1, live: {}, nameFromGame: 'P1' }]), 1000)

    const out = hold.apply(snap([{ slot: 1, live: {}, nameFromGame: 'P1' }]), 1100)

    expect(out.players[0]!.live).toEqual({})
  })
})
