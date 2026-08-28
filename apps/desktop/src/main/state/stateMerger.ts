import {
  CORE_LIVE_FIELDS,
  DEFAULT_LAYOUT,
  canonicalPlayerColor,
  type DataTier,
  type GameState,
  type LiveSnapshot,
  type ManualPlayerConfig,
  type OverlayLayout,
  type PlayerLiveState,
  type PlayerProfile,
  type PlayerState,
  type ProviderId,
  type ProviderStatusSummary,
  type SeriesState
} from '@obelisk/shared'

export interface MergeInput {
  live: LiveSnapshot | null
  providerId: ProviderId
  providerStatus: ProviderStatusSummary
  manualPlayers: ManualPlayerConfig[]
  /** slot → fetched profile */
  profiles: Record<number, PlayerProfile>
  /** slot → automatically resolved portrait (portraits folder / Steam avatar) */
  portraits?: Record<number, { kind: 'file'; path: string } | { kind: 'url'; url: string }>
  series: SeriesState
  layout?: OverlayLayout
  timestamp: number
}

/**
 * Pure merge of live data ⊕ manual config ⊕ fetched profiles into the
 * canonical GameState. Precedence rules:
 *  - identity fields (name, god, color): live-read > profile > default —
 *    there is no manual override; identity comes from the game
 *  - live numeric fields and profile stats: no manual overrides at all —
 *    manual entries only contribute presence (slots) and caster notes
 */
export function mergeState(input: MergeInput): GameState {
  const { live, providerId, providerStatus, manualPlayers, profiles, series, timestamp } = input
  const layout = input.layout ?? DEFAULT_LAYOUT

  const slots = new Set<number>()
  for (const p of live?.players ?? []) slots.add(p.slot)
  for (const m of manualPlayers) slots.add(m.slot)
  // Live records or a manual cast setup mean there is a match to show.
  // Neither means menus / between matches: the overlay hides itself then,
  // but the state still carries a 2-player frame so the control panel and
  // layout preview have something to work against.
  const hasMatch = slots.size > 0
  if (slots.size === 0) {
    slots.add(1)
    slots.add(2)
  }

  // Sides follow the game's spectator HUD, which puts team 1 on the left
  // and team 2 on the right regardless of player number: a player-2-on-
  // team-1 lobby would otherwise show up mirrored against the god-powers
  // panels. Team is read live (kbPlayerGetTeam); without it, slot order,
  // and a slot with no reading sorts after every slot that has one.
  const teamOf = (slot: number): number =>
    live?.players.find((p) => p.slot === slot)?.teamFromGame ?? Number.POSITIVE_INFINITY
  const players: PlayerState[] = [...slots]
    .sort((a, b) => {
      const byTeam = teamOf(a) - teamOf(b)
      const order = Number.isNaN(byTeam) || byTeam === 0 ? a - b : byTeam
      return layout.swapSides ? -order : order
    })
    .map((slot) => {
      const liveP = live?.players.find((p) => p.slot === slot)
      const profile: PlayerProfile | undefined = profiles[slot]

      // Portrait: avatar URLs pass through; folder files are served by the
      // local HTTP server so both the overlay window and OBS browser sources
      // can load them (browsers cannot load file paths from an http page).
      const portrait = input.portraits?.[slot]
      const portraitUrl = portrait
        ? portrait.kind === 'url'
          ? portrait.url
          : `/portraits/${slot}`
        : undefined

      return {
        slot,
        name: liveP?.nameFromGame ?? profile?.displayName ?? `Player ${slot}`,
        majorGod: liveP?.godFromGame,
        ...(liveP?.teamFromGame !== undefined ? { team: liveP.teamFromGame } : {}),
        // The game-read colour snapped to Obelisk's own palette: the
        // game's ASSIGNMENT survives (who is blue, who is red), but the
        // shade rendered is always the palette's, so live matches and the
        // mock paint identical colours (see canonicalPlayerColor).
        colorHex: canonicalPlayerColor(liveP?.colorFromGame, slot),
        live: liveP?.live ?? {},
        ...(profile ? { profile } : {}),
        ...(portraitUrl ? { portraitUrl } : {})
      }
    })

  return {
    tier: computeTier(live, providerStatus),
    hasMatch,
    ...(live?.matchTimeSec !== undefined ? { matchTimeSec: live.matchTimeSec } : {}),
    players,
    series,
    layout,
    provider: { id: providerId, status: providerStatus },
    timestamp
  }
}

/**
 * live-full: every core field present for every live player.
 * live-partial: provider is delivering data but some core fields are missing.
 * stats-only: no live data at all.
 */
export function computeTier(live: LiveSnapshot | null, status: ProviderStatusSummary): DataTier {
  if (!live || live.players.length === 0) return 'stats-only'
  if (status.state === 'error' || status.state === 'stopped') return 'stats-only'

  const allCorePresent = live.players.every((p) =>
    CORE_LIVE_FIELDS.every((field) => liveFieldPresent(p.live, field))
  )
  if (allCorePresent) return 'live-full'

  const anyCorePresent = live.players.some((p) =>
    CORE_LIVE_FIELDS.some((field) => liveFieldPresent(p.live, field))
  )
  return anyCorePresent ? 'live-partial' : 'stats-only'
}

function liveFieldPresent(live: PlayerLiveState, field: string): boolean {
  switch (field) {
    case 'player.resources.food':
      return live.resources?.food !== undefined
    case 'player.resources.wood':
      return live.resources?.wood !== undefined
    case 'player.resources.gold':
      return live.resources?.gold !== undefined
    case 'player.resources.favor':
      return live.resources?.favor !== undefined
    case 'player.pop':
      return live.pop !== undefined
    case 'player.popCap':
      return live.popCap !== undefined
    case 'player.age':
      return live.age !== undefined
    default:
      return false
  }
}
