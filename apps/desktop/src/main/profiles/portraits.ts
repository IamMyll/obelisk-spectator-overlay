import { existsSync, readdirSync } from 'node:fs'
import { extname, join, parse } from 'node:path'

/** Where a slot's portrait comes from: a local file (served by the local
 *  HTTP server) or a remote URL used directly by the renderer. */
export type PortraitSource = { kind: 'file'; path: string } | { kind: 'url'; url: string }

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

export interface PortraitResolverDeps {
  /** Folder of tournament portraits, files named by in-game alias. */
  dir: string
  fetchImpl?: typeof fetch
}

/**
 * Portraits resolve automatically, per player name:
 *  1. the portraits folder — a file whose name (minus extension) matches the
 *     in-game alias case-insensitively, so a tournament ships one folder and
 *     the streamer never types a path;
 *  2. the player's Steam avatar (via the steamId aomstats publishes), fetched
 *     from Steam's public profile XML — uncurated but better than initials.
 * The folder re-scans on every lookup, so dropping a file in mid-event takes
 * effect at the next match without a restart.
 */
export class PortraitResolver {
  private readonly fetchImpl: typeof fetch
  /** steamId → avatar URL (or null after a failed attempt; no retry storms). */
  private steamCache = new Map<string, string | null>()

  constructor(private readonly deps: PortraitResolverDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch
  }

  async resolve(name: string, steamId?: string): Promise<PortraitSource | null> {
    const file = this.findFile(name)
    if (file) return { kind: 'file', path: file }
    if (steamId) {
      const url = await this.steamAvatar(steamId)
      if (url) return { kind: 'url', url }
    }
    return null
  }

  private findFile(name: string): string | null {
    const target = name.trim().toLowerCase()
    if (!target || !existsSync(this.deps.dir)) return null
    try {
      const candidates = readdirSync(this.deps.dir)
        .filter((f) => IMAGE_EXTS.has(extname(f).toLowerCase()) && parse(f).name.toLowerCase() === target)
        .sort()
      return candidates.length ? join(this.deps.dir, candidates[0]!) : null
    } catch {
      return null
    }
  }

  private async steamAvatar(steamId: string): Promise<string | null> {
    if (!/^\d{5,20}$/.test(steamId)) return null
    if (this.steamCache.has(steamId)) return this.steamCache.get(steamId)!
    let url: string | null = null
    try {
      const res = await this.fetchImpl(`https://steamcommunity.com/profiles/${steamId}?xml=1`, {
        signal: AbortSignal.timeout(8000)
      })
      if (res.ok) {
        const xml = await res.text()
        // <avatarFull><![CDATA[https://avatars...jpg]]></avatarFull>
        const m = /<avatarFull>\s*<!\[CDATA\[(https?:[^\]]+)\]\]>\s*<\/avatarFull>/.exec(xml)
        url = m?.[1] ?? null
      }
    } catch {
      url = null
    }
    this.steamCache.set(steamId, url)
    return url
  }
}
