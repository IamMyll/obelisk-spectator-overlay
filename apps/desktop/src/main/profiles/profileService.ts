import type { PlayerProfile } from '@obelisk/shared'
import { ProfileCache } from './cache'
import { ingestLeaderboard, rowToProfile, type AomstatsIndex } from './sources/aomstats'

export interface ProfileFetchResult {
  profile: PlayerProfile | null
  source: 'aomstats' | 'cache' | 'cache-stale' | 'none'
  error?: string
}

export interface ProfileServiceDeps {
  cache: ProfileCache
  now: () => number
  fetchImpl?: typeof fetch
}

/**
 * Resolves a player name to a profile from the aomstats leaderboard dump with
 * a resilience ladder:
 *   fresh cache → aomstats index (ingested dump) → stale cache → nothing.
 * The index ingests automatically at app start (see index.ts) and via the
 * control panel's refresh button. Nothing here ever throws; failures degrade
 * to the next rung.
 */
export class ProfileService {
  private aomstats: AomstatsIndex | null = null
  private ingesting: Promise<void> | null = null
  private readonly fetchImpl: typeof fetch

  constructor(private readonly deps: ProfileServiceDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch
  }

  get aomstatsInfo(): { ingestedAt: number; rowCount: number } | null {
    return this.aomstats ? { ingestedAt: this.aomstats.ingestedAt, rowCount: this.aomstats.rowCount } : null
  }

  /** Download + index the weekly aomstats dump. Safe to call repeatedly. */
  async refreshAomstats(): Promise<{ ok: boolean; rowCount?: number; error?: string }> {
    if (this.ingesting) {
      await this.ingesting
      return { ok: Boolean(this.aomstats), ...(this.aomstats ? { rowCount: this.aomstats.rowCount } : {}) }
    }
    let result: { ok: boolean; rowCount?: number; error?: string } = { ok: false }
    this.ingesting = (async () => {
      try {
        this.aomstats = await ingestLeaderboard(this.deps.now(), this.fetchImpl)
        result = { ok: true, rowCount: this.aomstats.rowCount }
      } catch (err) {
        result = { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    })()
    await this.ingesting
    this.ingesting = null
    return result
  }

  /**
   * SteamID64 straight from the aomstats index. Deliberately NOT read from
   * resolved profiles: cached profiles can predate steamId support and would
   * silently disable the Steam-avatar fallback until their TTL expires.
   */
  steamIdFor(name: string): string | undefined {
    return this.aomstats?.byAlias.get(name.trim().toLowerCase())?.steamId
  }

  private lookupAomstats(name: string): PlayerProfile | null {
    const row = this.aomstats?.byAlias.get(name.trim().toLowerCase())
    if (!row) return null
    return rowToProfile(row, new Date(this.deps.now()).toISOString())
  }

  async resolve(name: string, opts: { forceRefresh?: boolean } = {}): Promise<ProfileFetchResult> {
    const now = this.deps.now()
    const trimmed = name.trim()
    if (!trimmed) return { profile: null, source: 'none' }

    const cached = this.deps.cache.get(trimmed, now)
    if (cached && cached.fresh && !opts.forceRefresh) {
      return { profile: cached.profile, source: 'cache' }
    }

    // Ingested weekly dump.
    const stats = this.lookupAomstats(trimmed)
    if (stats) {
      this.deps.cache.set(trimmed, stats, now)
      return { profile: stats, source: 'aomstats' }
    }

    // Last resort: serve stale cache rather than nothing.
    if (cached) return { profile: cached.profile, source: 'cache-stale' }

    return { profile: null, source: 'none', error: 'no source returned a profile' }
  }
}
