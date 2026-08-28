import type { PlayerLiveState, ProviderId, ProviderStatusSummary } from './gameState'

/**
 * What a data provider emits: raw live data only. Merging with manual
 * overrides and fetched profiles happens in the state merger, so providers
 * stay dumb and swappable.
 */
export interface LiveSnapshot {
  matchTimeSec?: number
  /**
   * A match is loading right now: the provider saw the world being rebuilt
   * (match-clock reset) and the records are not fully readable yet. Time-
   * boxed by the provider; drops as soon as every player's economy resolves.
   * Internal to the main process — it suppresses the live hold for the
   * duration of the load, so last match's numbers cannot be carried forward
   * into the next one. Not part of the state broadcast to overlay clients.
   */
  matchLoading?: boolean
  /**
   * The game is showing the postgame report over the finished match. The
   * world stays loaded behind that screen and every record keeps reading,
   * so this is the only signal that the numbers are a summary, not a match;
   * the state bus hides the overlay while it is true. Absent when the
   * provider cannot tell, which the bus treats as "not postgame".
   */
  onPostgameScreen?: boolean
  /** Map dimensions in game units, [x, z] — the territory grid's frame. */
  mapSize?: [number, number]
  players: LiveSnapshotPlayer[]
}

export interface LiveSnapshotPlayer {
  slot: number
  live: PlayerLiveState
  nameFromGame?: string
  godFromGame?: string
  /** '#rrggbb' as the game stores it; manual color still wins in the merger. */
  colorFromGame?: string
  /** The game's team number (kbPlayerGetTeam). Orders the sides of the overlay. */
  teamFromGame?: number
  /**
   * Raw upgrade-tech statuses (`techId → 0/1/2`, the game's cTechStatus
   * encoding) as the memory provider read them. Provider-level rather than in
   * `live` because they are an input, not a broadcastable stat: the state
   * pipeline derives `live.upgrades` from them against the proto table
   * (state/armyValue.ts's applyUpgrades), the same central spot armies are
   * priced, and they go no further.
   */
  techStatuses?: Record<number, number>
  /**
   * Relic tech ids of every relic this player OWNS — the game's relic
   * manager names each relic unit, so this covers relics still being
   * carried, whose tech has not fired. An input for the state pipeline
   * (applyUpgrades turns the un-fired ones into `relicCarriedNames`).
   */
  relicTechs?: number[]
  /**
   * [protoId, x, z] of every building this player owns — with `mapSize`,
   * the inputs the territory derivation (state/mapControl.ts) turns into
   * `mapControlPct`, weighted per proto by the building's cost. An input,
   * not a stat: never broadcast as-is.
   */
  buildingPositions?: [number, number, number][]
  /**
   * [protoId, x, z] of every living military unit this player owns — the
   * army-presence input to the same derivation, priced per proto so an
   * army counts for what it is worth. An input, not a stat.
   */
  armyPositions?: [number, number, number][]
  /**
   * Research progress (`techId → percent`, strictly 0..100 exclusive) for
   * techs mid-research, same provider-level reasoning as `techStatuses`: an
   * input the state pipeline turns into `live.researching` against the proto
   * table, not a broadcastable stat by itself.
   */
  techProgress?: Record<number, number>
  /**
   * Ambiguous economy-record candidates from the memory provider's join
   * (numeric fields only), provider-level for the same reason as
   * `techStatuses`: an input, not a stat. The state pipeline attributes one
   * to this player by checking each candidate's `military` figure against
   * what the identity-keyed unit registry implies (state/armyValue.ts's
   * resolveEconomyTwins) and strips the field either way.
   */
  economyCandidates?: Array<Record<string, number>>
}

export interface DataProvider {
  readonly id: ProviderId
  start(): Promise<void>
  stop(): Promise<void>
  onSnapshot(cb: (s: LiveSnapshot) => void): void
  onStatus(cb: (s: ProviderStatusSummary) => void): void
}
