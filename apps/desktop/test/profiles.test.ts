import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseLeaderboardCsv, rowToProfile } from '../src/main/profiles/sources/aomstats'
import { ProfileCache } from '../src/main/profiles/cache'
import { ProfileService } from '../src/main/profiles/profileService'

const sampleCsv = readFileSync(join(import.meta.dirname, 'fixtures', 'leaderboard-sample.csv'), 'utf-8')

function csvStream(): Readable {
  return Readable.from([sampleCsv])
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obelisk-profiles-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('aomstats CSV ingest', () => {
  it('indexes by alias and keeps the highest-rated row per player', async () => {
    const index = await parseLeaderboardCsv(csvStream())
    expect(index.rowCount).toBe(4)
    // TheBoy appears twice (rating 2100 and 1500) → keep 2100.
    const theBoy = index.byAlias.get('theboy')!
    expect(theBoy.rating).toBe(2100)
    expect(theBoy.oneTrickGod).toBe('Zeus')
    // Country rides along with the winning row (de on the 2100 entry).
    expect(theBoy.country).toBe('de')
  })

  it('converts a row to a PlayerProfile', async () => {
    const index = await parseLeaderboardCsv(csvStream())
    const profile = rowToProfile(index.byAlias.get('recon')!, '2026-08-10T00:00:00.000Z')
    expect(profile.source).toBe('aomstats')
    expect(profile.elo).toBe(1850)
    expect(profile.gamesPlayed).toBe(400)
    expect(profile.winrate).toBeCloseTo(210 / 400)
    expect(profile.favoriteGod).toBe('Thor')
    expect(profile.country).toBe('co')
  })
})

describe('ProfileService ladder', () => {
  const now = () => 1_000_000
  const iso = new Date(now()).toISOString()

  it('serves fresh cache without touching the index', async () => {
    const cache = new ProfileCache(join(dir, 'c.json'))
    cache.set('TheBoy', { source: 'aomstats', elo: 999, fetchedAt: iso }, now())
    const svc = new ProfileService({ cache, now })
    const res = await svc.resolve('TheBoy')
    expect(res.source).toBe('cache')
    expect(res.profile?.elo).toBe(999)
  })

  it('resolves from the aomstats index and caches the hit', async () => {
    const cache = new ProfileCache(join(dir, 'c.json'))
    const svc = new ProfileService({ cache, now })
    // Seed the aomstats index directly via the parser.
    const index = await parseLeaderboardCsv(csvStream())
    ;(svc as unknown as { aomstats: unknown }).aomstats = index
    const res = await svc.resolve('RecoN')
    expect(res.source).toBe('aomstats')
    expect(res.profile?.elo).toBe(1850)
    expect(res.profile?.country).toBe('co')
    expect(cache.get('RecoN', now())?.fresh).toBe(true)
  })

  it('serves stale cache when the index has no answer', async () => {
    const cache = new ProfileCache(join(dir, 'c.json'), 1) // 1ms TTL → immediately stale
    cache.set('Ghost', { source: 'aomstats', elo: 1234, fetchedAt: iso }, now() - 10)
    const svc = new ProfileService({ cache, now })
    const res = await svc.resolve('Ghost')
    expect(res.source).toBe('cache-stale')
    expect(res.profile?.elo).toBe(1234)
  })

  it('returns none for an unknown player with empty sources', async () => {
    const cache = new ProfileCache(join(dir, 'c.json'))
    const svc = new ProfileService({ cache, now })
    const res = await svc.resolve('Nobody')
    expect(res.source).toBe('none')
    expect(res.profile).toBeNull()
  })
})
