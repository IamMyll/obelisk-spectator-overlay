import { createGunzip } from 'node:zlib'
import { createInterface } from 'node:readline'
import { Readable } from 'node:stream'
import type { PlayerProfile } from '@obelisk/shared'

/**
 * aomstats.io publishes a weekly gzipped leaderboard CSV (no live API).
 * We ingest it once into an in-memory index keyed by lowercased alias, then
 * answer profile lookups offline. Header (observed 2026-08):
 *   leaderboard_id,rank,rating,profile_id,alias,wins,losses,streak,
 *   highestrank,highestrating,lastmatchdate,social_link,country,
 *   one_trick_god,clan_id,clan_rank,clan_tag,clan_name
 */
export const AOMSTATS_DUMPS_API = 'https://aomstats.io/api/db_dumps'
export const AOMSTATS_BASE = 'https://aomstats.io'

export interface AomstatsRow {
  leaderboardId: number
  rank: number
  rating: number
  alias: string
  wins: number
  losses: number
  oneTrickGod?: string
  /** ISO 3166-1 alpha-2, lowercase, as published in the dump's country column. */
  country?: string
  /** SteamID64 parsed from the social_link column ("/steam/<id64>"). */
  steamId?: string
}

export interface AomstatsIndex {
  ingestedAt: number
  /** lowercased alias → best row (highest rating across leaderboards) */
  byAlias: Map<string, AomstatsRow>
  rowCount: number
}

function splitCsvLine(line: string): string[] {
  // The dump is simple comma-delimited; alias/clan fields observed without
  // embedded commas. Kept minimal but tolerant of trailing empties.
  return line.split(',')
}

/** Parse a leaderboard CSV stream into an alias index. */
export async function parseLeaderboardCsv(stream: Readable): Promise<AomstatsIndex> {
  const rl = createInterface({ input: stream, crlfDelay: Infinity })
  const byAlias = new Map<string, AomstatsRow>()
  let header: Record<string, number> | null = null
  let rowCount = 0

  for await (const raw of rl) {
    if (!raw) continue
    const cols = splitCsvLine(raw)
    if (!header) {
      header = {}
      cols.forEach((name, i) => (header![name.trim()] = i))
      continue
    }
    const get = (name: string): string | undefined => {
      const idx = header![name]
      return idx === undefined ? undefined : cols[idx]
    }
    const alias = get('alias')?.trim()
    if (!alias) continue
    const row: AomstatsRow = {
      leaderboardId: Number(get('leaderboard_id') ?? -1),
      rank: Number(get('rank') ?? -1),
      rating: Number(get('rating') ?? 0),
      alias,
      wins: Number(get('wins') ?? 0),
      losses: Number(get('losses') ?? 0),
      oneTrickGod: get('one_trick_god')?.trim() || undefined,
      country: get('country')?.trim().toLowerCase() || undefined,
      steamId: /\/steam\/(\d+)/.exec(get('social_link') ?? '')?.[1]
    }
    rowCount++
    const key = alias.toLowerCase()
    const existing = byAlias.get(key)
    // A player appears once per leaderboard; keep the highest-rated entry.
    if (!existing || row.rating > existing.rating) byAlias.set(key, row)
  }

  return { ingestedAt: 0, byAlias, rowCount }
}

export function rowToProfile(row: AomstatsRow, fetchedAt: string): PlayerProfile {
  const games = row.wins + row.losses
  const profile: PlayerProfile = { source: 'aomstats', fetchedAt, displayName: row.alias, elo: Math.round(row.rating) }
  if (row.rank > 0) profile.rank = row.rank
  if (games > 0) {
    profile.winrate = row.wins / games
    profile.gamesPlayed = games
  }
  if (row.oneTrickGod) profile.favoriteGod = row.oneTrickGod
  if (row.country && /^[a-z]{2}$/.test(row.country)) profile.country = row.country
  if (row.steamId) profile.steamId = row.steamId
  return profile
}

/** Resolve the current leaderboard dump URL from the db_dumps API. */
export async function resolveLeaderboardUrl(fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(AOMSTATS_DUMPS_API, { signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`db_dumps HTTP ${res.status}`)
  const json = (await res.json()) as { leaderboard?: { url?: string } }
  const url = json.leaderboard?.url
  if (!url) throw new Error('db_dumps response missing leaderboard.url')
  return url.startsWith('http') ? url : `${AOMSTATS_BASE}${url}`
}

/** Download + decompress + index the current leaderboard dump. */
export async function ingestLeaderboard(now: number, fetchImpl: typeof fetch = fetch): Promise<AomstatsIndex> {
  const url = await resolveLeaderboardUrl(fetchImpl)
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(120000) })
  if (!res.ok || !res.body) throw new Error(`leaderboard dump HTTP ${res.status}`)
  const gunzip = createGunzip()
  const nodeStream = Readable.fromWeb(res.body as unknown as Parameters<typeof Readable.fromWeb>[0])
  const index = await parseLeaderboardCsv(nodeStream.pipe(gunzip))
  index.ingestedAt = now
  return index
}
