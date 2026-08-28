import { describe, expect, it } from 'vitest'
import type { LiveSnapshot, ProviderStatusSummary } from '@obelisk/shared'
import { computeTier, mergeState, type MergeInput } from '../src/main/state/stateMerger'

const polling: ProviderStatusSummary = { state: 'polling' }

const fullLive: LiveSnapshot = {
  matchTimeSec: 300,
  players: [
    {
      slot: 1,
      nameFromGame: 'LiveName1',
      godFromGame: 'Zeus',
      live: { resources: { food: 100, wood: 200, gold: 300, favor: 10 }, pop: 20, popCap: 30, age: 'classical' }
    },
    {
      slot: 2,
      nameFromGame: 'LiveName2',
      godFromGame: 'Thor',
      live: { resources: { food: 150, wood: 180, gold: 250, favor: 8 }, pop: 22, popCap: 30, age: 'classical' }
    }
  ]
}

function baseInput(overrides: Partial<MergeInput> = {}): MergeInput {
  return {
    live: fullLive,
    providerId: 'mock',
    providerStatus: polling,
    manualPlayers: [],
    profiles: {},
    series: { scores: {} },
    timestamp: 123,
    ...overrides
  }
}

describe('computeTier', () => {
  it('live-full when every core field present for all players', () => {
    expect(computeTier(fullLive, polling)).toBe('live-full')
  })

  it('live-partial when some core fields missing', () => {
    const partial: LiveSnapshot = {
      players: [
        { slot: 1, live: { resources: { food: 1, wood: 2, gold: 3 }, pop: 5 } },
        { slot: 2, live: { resources: { food: 1, wood: 2, gold: 3 }, pop: 5 } }
      ]
    }
    expect(computeTier(partial, polling)).toBe('live-partial')
  })

  it('stats-only with no snapshot, empty players, or errored provider', () => {
    expect(computeTier(null, polling)).toBe('stats-only')
    expect(computeTier({ players: [] }, polling)).toBe('stats-only')
    expect(computeTier(fullLive, { state: 'error' })).toBe('stats-only')
  })
})

describe('mergeState precedence', () => {
  it('live name beats profile name beats default — identity has no manual override', () => {
    const both = mergeState(
      baseInput({
        // A manual entry for the slot exists, but identity still comes from
        // the game: manual identity was removed deliberately.
        manualPlayers: [{ slot: 1 }],
        profiles: { 1: { source: 'aomstats', displayName: 'ProfileName' } }
      })
    )
    expect(both.players[0]!.name).toBe('LiveName1')
    expect(both.players[0]!.majorGod).toBe('Zeus')

    const noLive = mergeState(
      baseInput({ live: null, profiles: { 2: { source: 'aomstats', displayName: 'ProfileName' } }, manualPlayers: [{ slot: 2 }] })
    )
    expect(noLive.players.find((p) => p.slot === 2)!.name).toBe('ProfileName')
  })

  it('fetched profile stats pass through untouched — there are no manual overrides', () => {
    const state = mergeState(
      baseInput({
        manualPlayers: [{ slot: 1 }],
        profiles: { 1: { source: 'aomstats', elo: 1500, winrate: 0.6 } }
      })
    )
    expect(state.players[0]!.profile?.elo).toBe(1500)
    expect(state.players[0]!.profile?.winrate).toBe(0.6)
    expect(state.players[0]!.live.resources?.food).toBe(100)
  })

  it('renders a default 2-player frame with zero inputs', () => {
    const state = mergeState(baseInput({ live: null }))
    expect(state.players.map((p) => p.slot)).toEqual([1, 2])
    expect(state.players[0]!.name).toBe('Player 1')
    expect(state.tier).toBe('stats-only')
  })

  it("orders sides by the game's team number, then by slot", () => {
    const live: LiveSnapshot = {
      players: [
        { slot: 1, teamFromGame: 2, live: {} },
        { slot: 2, teamFromGame: 1, live: {} }
      ]
    }
    const state = mergeState(baseInput({ live }))
    expect(state.players.map((p) => p.slot)).toEqual([2, 1])
    expect(state.players.map((p) => p.team)).toEqual([1, 2])
    const swapped = mergeState(baseInput({ live, layout: { ...state.layout, swapSides: true } }))
    expect(swapped.players.map((p) => p.slot)).toEqual([1, 2])
  })

  it('falls back to slot order without a team reading, teamless slots last', () => {
    const live: LiveSnapshot = { players: [{ slot: 1, live: {} }, { slot: 2, live: {} }] }
    expect(mergeState(baseInput({ live })).players.map((p) => p.slot)).toEqual([1, 2])
    const partial: LiveSnapshot = { players: [{ slot: 1, live: {} }, { slot: 2, teamFromGame: 1, live: {} }] }
    expect(mergeState(baseInput({ live: partial })).players.map((p) => p.slot)).toEqual([2, 1])
  })

  it('unions live and manual slots', () => {
    const state = mergeState(baseInput({ manualPlayers: [{ slot: 3 }] }))
    expect(state.players.map((p) => p.slot)).toEqual([1, 2, 3])
  })

  it('passes avatar URLs through and routes folder files via the local server', () => {
    const state = mergeState(
      baseInput({
        portraits: {
          1: { kind: 'url', url: 'https://avatars.example.com/face_full.jpg' },
          2: { kind: 'file', path: 'C:\\portraits\\boreas.png' }
        }
      })
    )
    expect(state.players.find((p) => p.slot === 1)?.portraitUrl).toBe('https://avatars.example.com/face_full.jpg')
    expect(state.players.find((p) => p.slot === 2)?.portraitUrl).toBe('/portraits/2')
  })
})

describe('hasMatch (overlay hides itself without one)', () => {
  it('false with no live players and no manual setup — menus, between matches', () => {
    expect(mergeState(baseInput({ live: null })).hasMatch).toBe(false)
    expect(mergeState(baseInput({ live: { players: [] } })).hasMatch).toBe(false)
  })

  it('true while live records are read', () => {
    expect(mergeState(baseInput()).hasMatch).toBe(true)
  })

  it('true with only a manual cast setup, so a stats-only broadcast survives', () => {
    const state = mergeState(baseInput({ live: null, manualPlayers: [{ slot: 1 }, { slot: 2 }] }))
    expect(state.hasMatch).toBe(true)
    expect(state.tier).toBe('stats-only')
  })
})
