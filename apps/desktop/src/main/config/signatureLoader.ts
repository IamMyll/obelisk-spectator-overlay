import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { parseSignatureFile, type SignatureFile } from '@obelisk/shared'

/** Configs are plain JSON everywhere — shipped, dropped in by a caster after a patch, and in dev. */
function readConfigText(path: string): string {
  return readFileSync(path, 'utf-8')
}

export interface SignatureEntry {
  buildVersion: string
  exeName: string
  path: string
  source: 'bundled' | 'user'
  /** File modification time in ms — freshness breaks ties between copies. */
  mtimeMs: number
  /** Calibration templates (*.example.json) — listed, never auto-selected. */
  isExample: boolean
}

export interface SignatureLoadResult {
  file: SignatureFile | null
  path: string | null
  /** Every discovered config, for the diagnostics dropdown. */
  available: SignatureEntry[]
  error?: string
}

/**
 * Loads signature configs from two roots — bundled (shipped) and the user dir
 * (`%APPDATA%/obelisk/signatures`) — so a post-patch fix is a dropped-in
 * JSON, no reinstall. Picks by build version (exact, then prefix), and among
 * equally-matched copies the NEWEST file wins, not a fixed root: a fresh
 * drop-in outranks the bundle it fixes, and an updated bundle outranks a
 * forgotten old drop-in. (A stale user copy once shadowed a current bundled
 * config for a whole day of "why is this field missing" — the army
 * composition strip read nothing because the drop-in predated `reportAll`.)
 */
export class SignatureLoader {
  constructor(
    private readonly bundledDir: string,
    private readonly userDir: string
  ) {}

  private scanDir(dir: string, source: 'bundled' | 'user'): SignatureEntry[] {
    if (!existsSync(dir)) return []
    const out: SignatureEntry[] = []
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json') || name === 'schema.json') continue
      // *.example.json are calibration templates with placeholder values —
      // listed for reference but never auto-selected.
      const isExample = name.endsWith('.example.json')
      const path = join(dir, name)
      try {
        const parsed = parseSignatureFile(JSON.parse(readConfigText(path)))
        out.push({
          buildVersion: parsed.game.buildVersion,
          exeName: parsed.game.exeName,
          path,
          source,
          mtimeMs: statSync(path).mtimeMs,
          isExample
        })
      } catch {
        // skip invalid files; listAvailable surfaces them via absence
      }
    }
    return out
  }

  listAvailable(): SignatureEntry[] {
    // User dir first: selection sorts are stable, so on an exact mtime tie
    // the drop-in still wins.
    return [...this.scanDir(this.userDir, 'user'), ...this.scanDir(this.bundledDir, 'bundled')]
  }

  /**
   * Pick a config for the attached process. Candidates must be for the same
   * exe (so a test-target or example config is never used for the real game),
   * then matched by build version — exact, then prefix, then any config for
   * that exe as a last resort.
   */
  loadForBuild(buildVersion: string | undefined, exeName?: string): SignatureLoadResult {
    const available = this.listAvailable()
    const candidates = available.filter(
      (a) => !a.isExample && (!exeName || a.exeName.toLowerCase() === exeName.toLowerCase())
    )
    if (candidates.length === 0) {
      return {
        file: null,
        path: null,
        available,
        error: exeName ? `no signature config for ${exeName}` : 'no signature files found'
      }
    }

    // Within a match tier the newest FILE wins, regardless of root — build
    // matching decides which configs are right, freshness only orders copies
    // that are equally right.
    const newest = (list: SignatureEntry[]): SignatureEntry | undefined =>
      [...list].sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
    let chosen: SignatureEntry | undefined
    if (buildVersion) {
      chosen =
        newest(candidates.filter((a) => a.buildVersion === buildVersion)) ??
        newest(
          candidates.filter((a) => buildVersion.startsWith(a.buildVersion) || a.buildVersion.startsWith(buildVersion))
        )
    }
    chosen = chosen ?? newest(candidates)

    try {
      const file = parseSignatureFile(JSON.parse(readConfigText(chosen!.path)))
      const result: SignatureLoadResult = { file, path: chosen!.path, available }
      if (buildVersion && buildVersion !== 'unknown' && file.game.buildVersion !== buildVersion) {
        result.error = `no exact config for build ${buildVersion}; using ${file.game.buildVersion}`
      }
      return result
    } catch (err) {
      return { file: null, path: chosen!.path, available, error: err instanceof Error ? err.message : String(err) }
    }
  }

  /**
   * Load an explicitly chosen config. The stored path selects a config by
   * FILE NAME, not by literal location: when a same-named copy in another
   * root is newer, the newer copy is served (and returned as `path`, so the
   * diagnostics panel shows what was actually loaded). Without this, a
   * settings-pinned path keeps serving a stale drop-in forever even after
   * the bundled config it shadows has moved on.
   */
  loadPath(path: string): SignatureLoadResult {
    const available = this.listAvailable()
    const name = basename(path).toLowerCase()
    let chosenPath = path
    let chosenMtime = -Infinity
    try {
      chosenMtime = statSync(path).mtimeMs
    } catch {
      // Missing file: a same-named copy below can still serve.
    }
    for (const a of available) {
      if (basename(a.path).toLowerCase() === name && a.mtimeMs > chosenMtime) {
        chosenPath = a.path
        chosenMtime = a.mtimeMs
      }
    }
    try {
      const file = parseSignatureFile(JSON.parse(readConfigText(chosenPath)))
      return { file, path: chosenPath, available }
    } catch (err) {
      return { file: null, path: chosenPath, available, error: err instanceof Error ? err.message : String(err) }
    }
  }
}
