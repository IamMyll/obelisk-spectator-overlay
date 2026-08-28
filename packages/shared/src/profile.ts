import { z } from 'zod'
import type { PlayerProfile } from './gameState'

/** Zod schema guarding anything fetched from community stat sources. */
export const fetchedProfileSchema = z.object({
  displayName: z.string().min(1).max(64).optional(),
  elo: z.number().int().min(0).max(5000).optional(),
  rank: z.number().int().min(1).optional(),
  winrate: z.number().min(0).max(1).optional(),
  gamesPlayed: z.number().int().min(0).optional(),
  favoriteGod: z.string().max(32).optional(),
  country: z
    .string()
    .length(2)
    .regex(/^[a-zA-Z]{2}$/)
    .transform((c) => c.toLowerCase())
    .optional()
})

export type FetchedProfile = z.infer<typeof fetchedProfileSchema>

export function toPlayerProfile(fetched: FetchedProfile, source: 'aomstats', fetchedAt: string): PlayerProfile {
  return { ...fetched, source, fetchedAt }
}

/**
 * Per-slot caster entries. Identity (name, god, color) is deliberately NOT
 * here — it reads live from game memory — and profile stats resolve
 * automatically from aomstats, so manual stat overrides were removed too.
 * What remains is presence (a configured slot makes the overlay treat a cast
 * as set up) and caster notes.
 */
export interface ManualPlayerConfig {
  slot: number
  note?: string
}
