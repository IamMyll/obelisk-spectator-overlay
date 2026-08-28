import type { Pantheon } from '@obelisk/shared'

export interface MockScenarioPlayer {
  slot: number
  name: string
  god: string
  pantheon: Pantheon
  colorHex: string
  /** Scripted elapsed-seconds at which this player advances an age. */
  ageUpTimesSec: number[]
  /** Overall speed multiplier (skill proxy). */
  skillFactor?: number
  gatherWeights?: { food: number; wood: number; gold: number }
  villTarget?: number
  battleLuck?: number
}

export interface BattleWindow {
  start: number
  durationSec: number
}

/**
 * Degradation behavior interpreted by the mock PROVIDER (not the engine):
 * lets us exercise live-partial / stats-only / flapping states without the game.
 */
export interface MockDegradation {
  /** Binding paths to drop from snapshots, e.g. 'player.resources.favor'. */
  droppedFields?: string[]
  /** Simulate attach flapping: alternate attached/detached every N sec. */
  flapIntervalSec?: number
  /** Emit no snapshots at all (stats-only tier). */
  statsOnly?: boolean
}

export interface MockScenario {
  id: string
  label: string
  players: MockScenarioPlayer[]
  durationSec: number
  battleWindowsSec: BattleWindow[]
  degradation?: MockDegradation
}

export const SCENARIOS: MockScenario[] = [
  {
    id: 'standard-1v1',
    label: 'Standard 1v1 (Zeus vs Thor)',
    durationSec: 1500,
    players: [
      {
        slot: 1,
        name: 'TheBoy',
        god: 'Zeus',
        pantheon: 'greek',
        colorHex: '#3b82f6',
        ageUpTimesSec: [265, 590, 1080],
        skillFactor: 1.05,
        gatherWeights: { food: 0.48, wood: 0.27, gold: 0.25 }
      },
      {
        slot: 2,
        name: 'RecoN',
        god: 'Thor',
        pantheon: 'norse',
        colorHex: '#ef4444',
        ageUpTimesSec: [280, 620, 1150],
        skillFactor: 1.0,
        gatherWeights: { food: 0.5, wood: 0.3, gold: 0.2 }
      }
    ],
    battleWindowsSec: [
      { start: 420, durationSec: 45 },
      { start: 760, durationSec: 70 },
      { start: 1200, durationSec: 120 }
    ]
  },
  {
    id: 'long-macro-game',
    label: 'Long macro game (Isis vs Gaia)',
    durationSec: 2800,
    players: [
      {
        slot: 1,
        name: 'Boit',
        god: 'Isis',
        pantheon: 'egyptian',
        colorHex: '#eab308',
        ageUpTimesSec: [300, 700, 1300, 2300],
        villTarget: 70,
        gatherWeights: { food: 0.45, wood: 0.3, gold: 0.25 }
      },
      {
        slot: 2,
        name: 'Nicompoop',
        god: 'Gaia',
        pantheon: 'atlantean',
        colorHex: '#22c55e',
        ageUpTimesSec: [310, 730, 1380, 2450],
        villTarget: 65,
        gatherWeights: { food: 0.44, wood: 0.32, gold: 0.24 }
      }
    ],
    battleWindowsSec: [
      { start: 900, durationSec: 60 },
      { start: 1600, durationSec: 90 },
      { start: 2500, durationSec: 200 }
    ]
  },
  {
    id: 'partial-fields',
    label: 'Degradation: partial fields (favor + vills unresolved)',
    durationSec: 1500,
    players: [
      {
        slot: 1,
        name: 'TheBoy',
        god: 'Zeus',
        pantheon: 'greek',
        colorHex: '#3b82f6',
        ageUpTimesSec: [265, 590, 1080]
      },
      {
        slot: 2,
        name: 'RecoN',
        god: 'Thor',
        pantheon: 'norse',
        colorHex: '#ef4444',
        ageUpTimesSec: [280, 620, 1150]
      }
    ],
    battleWindowsSec: [{ start: 420, durationSec: 45 }],
    degradation: { droppedFields: ['player.resources.favor', 'player.villagers', 'player.score'] }
  },
  {
    id: 'attach-flap',
    label: 'Degradation: attach flapping (game restarting)',
    durationSec: 1500,
    players: [
      {
        slot: 1,
        name: 'TheBoy',
        god: 'Zeus',
        pantheon: 'greek',
        colorHex: '#3b82f6',
        ageUpTimesSec: [265, 590, 1080]
      },
      {
        slot: 2,
        name: 'RecoN',
        god: 'Thor',
        pantheon: 'norse',
        colorHex: '#ef4444',
        ageUpTimesSec: [280, 620, 1150]
      }
    ],
    battleWindowsSec: [],
    degradation: { flapIntervalSec: 12 }
  },
  {
    id: 'stats-only',
    label: 'Degradation: stats-only (no live data)',
    durationSec: 1500,
    players: [
      {
        slot: 1,
        name: 'TheBoy',
        god: 'Zeus',
        pantheon: 'greek',
        colorHex: '#3b82f6',
        ageUpTimesSec: []
      },
      {
        slot: 2,
        name: 'RecoN',
        god: 'Thor',
        pantheon: 'norse',
        colorHex: '#ef4444',
        ageUpTimesSec: []
      }
    ],
    battleWindowsSec: [],
    degradation: { statsOnly: true }
  }
]

export function getScenario(id: string): MockScenario {
  const found = SCENARIOS.find((s) => s.id === id)
  if (!found) throw new Error(`Unknown mock scenario: ${id}`)
  return found
}
