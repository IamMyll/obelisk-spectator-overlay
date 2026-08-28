import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { PlayerProfile } from '@obelisk/shared'

interface CacheEntry {
  profile: PlayerProfile
  storedAt: number
}

/**
 * Disk-backed profile cache with stale-while-revalidate semantics. Keyed by
 * lowercased player name. Because every community source is unofficial and
 * flaky, a stale hit is always preferable to nothing on stream.
 */
export class ProfileCache {
  private mem = new Map<string, CacheEntry>()

  constructor(
    private readonly file: string,
    private readonly ttlMs = 24 * 60 * 60 * 1000
  ) {
    this.load()
  }

  private key(name: string): string {
    return name.trim().toLowerCase()
  }

  private load(): void {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as Record<string, CacheEntry>
      for (const [k, v] of Object.entries(raw)) this.mem.set(k, v)
    } catch {
      // no cache yet
    }
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.mem)), 'utf-8')
    } catch {
      // non-fatal
    }
  }

  get(name: string, now: number): { profile: PlayerProfile; fresh: boolean } | null {
    const entry = this.mem.get(this.key(name))
    if (!entry) return null
    return { profile: entry.profile, fresh: now - entry.storedAt < this.ttlMs }
  }

  set(name: string, profile: PlayerProfile, now: number): void {
    this.mem.set(this.key(name), { profile, storedAt: now })
    this.persist()
  }
}
