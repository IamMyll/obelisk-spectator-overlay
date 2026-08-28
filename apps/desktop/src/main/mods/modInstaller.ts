import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, type Dirent } from 'node:fs'
import { dirname, join } from 'node:path'

export const MOD_FOLDER_NAME = 'obelisk-clean-spectator'

/**
 * Stamp Obelisk leaves inside the installed copy. It is what lets the panel
 * say WHICH build wrote the files sitting in the game folder — the mod has to
 * be re-synced after a game patch (see the mod's own README), and a stale copy
 * is otherwise indistinguishable from a current one at a glance.
 */
export const MOD_MANIFEST_NAME = 'obelisk-mod.json'

export interface ModManifest {
  obeliskVersion: string
  installedAt: string
  /** Fingerprint of the tree as shipped, for the record. */
  fingerprint: string
}

/**
 * Retold keeps one folder per Steam account under
 * `%USERPROFILE%\Games\Age of Mythology Retold`, alongside bookkeeping like
 * `temp` and `_rundata_quit.bin` — only the all-digit names are profiles.
 */
const STEAM_ID_DIR = /^\d{6,20}$/

export type ModStatus = 'installed' | 'outdated' | 'not-installed'

export interface ModProfileReport {
  /** Steam ID — the folder name, and what tells two accounts apart. */
  id: string
  /** `<profile>/mods/local` — created on install if the account has never had a local mod. */
  localModsDir: string
  /** `<localModsDir>/obelisk-clean-spectator` */
  modDir: string
  status: ModStatus
  /** Obelisk version that wrote the installed copy; absent for a hand-copied one. */
  installedVersion?: string
  installedAt?: string
}

export interface ModReport {
  /** False when the shipped mod files are missing (broken install, or a dev tree without them). */
  sourceAvailable: boolean
  sourceDir: string
  gameProfilesDir: string
  /** False before the game has ever run on this machine — nothing to install into yet. */
  gameProfilesDirExists: boolean
  profiles: ModProfileReport[]
}

export type ModActionResult = { ok: true; profiles: string[] } | { ok: false; error: string }

/** Relative POSIX-separated paths of every file under `dir`, sorted. */
function listRelativeFiles(dir: string, prefix = ''): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listRelativeFiles(join(dir, entry.name), rel))
    else if (entry.isFile()) out.push(rel)
  }
  return out.sort()
}

/**
 * Content hash of a whole tree — names and bytes. Comparing the shipped tree
 * against the installed one is what separates "installed" from "outdated".
 * The manifest is skipped: it exists only in the installed copy, so counting
 * it would make every install read as modified.
 */
function fingerprint(dir: string): string {
  const hash = createHash('sha256')
  for (const rel of listRelativeFiles(dir)) {
    if (rel === MOD_MANIFEST_NAME) continue
    hash.update(rel)
    hash.update('\0')
    hash.update(createHash('sha256').update(readFileSync(join(dir, rel))).digest())
  }
  return hash.digest('hex')
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function readManifest(modDir: string): ModManifest | null {
  try {
    const raw = JSON.parse(readFileSync(join(modDir, MOD_MANIFEST_NAME), 'utf-8')) as Partial<ModManifest>
    return typeof raw.obeliskVersion === 'string' ? (raw as ModManifest) : null
  } catch {
    return null // hand-copied, or written by a build that predates the manifest
  }
}

/**
 * Installs the bundled `obelisk-clean-spectator` UI mod into the game's
 * per-account `mods\local` folder.
 *
 * This deliberately does NOT happen at install time: the target path contains
 * a Steam ID that only exists once the game has run, local mods are enabled
 * by default (so a silent copy would rewrite the caster's spectator HUD
 * unannounced), and an installer-planted copy has no way to report itself
 * stale after a patch. Copying on an explicit click solves all three.
 */
export class ModInstaller {
  constructor(
    private readonly sourceDir: string,
    private readonly gameProfilesDir: string,
    /** Obelisk's version, stamped into each copy this writes. */
    private readonly appVersion: string,
    private readonly now: () => Date = () => new Date()
  ) {}

  private sourceAvailable(): boolean {
    try {
      return isDir(this.sourceDir) && listRelativeFiles(this.sourceDir).length > 0
    } catch {
      return false
    }
  }

  private listProfiles(): ModProfileReport[] {
    let entries: Dirent[]
    try {
      entries = readdirSync(this.gameProfilesDir, { withFileTypes: true })
    } catch {
      return [] // game never launched, or a non-standard profile location
    }
    const sourceHash = this.sourceAvailable() ? fingerprint(this.sourceDir) : null
    return entries
      .filter((e) => e.isDirectory() && STEAM_ID_DIR.test(e.name))
      .map((e) => {
        const localModsDir = join(this.gameProfilesDir, e.name, 'mods', 'local')
        const modDir = join(localModsDir, MOD_FOLDER_NAME)
        const report: ModProfileReport = { id: e.name, localModsDir, modDir, status: 'not-installed' }
        if (!isDir(modDir)) return report
        try {
          report.status = sourceHash && fingerprint(modDir) === sourceHash ? 'installed' : 'outdated'
        } catch {
          report.status = 'outdated' // unreadable copy — offer the overwrite
        }
        const manifest = readManifest(modDir)
        if (manifest) {
          report.installedVersion = manifest.obeliskVersion
          report.installedAt = manifest.installedAt
        }
        return report
      })
      .sort((a, b) => a.id.localeCompare(b.id))
  }

  report(): ModReport {
    return {
      sourceAvailable: this.sourceAvailable(),
      sourceDir: this.sourceDir,
      gameProfilesDir: this.gameProfilesDir,
      gameProfilesDirExists: isDir(this.gameProfilesDir),
      profiles: this.listProfiles()
    }
  }

  /**
   * Resolve caller-supplied ids against the discovered profiles. Ids come
   * from the renderer, so nothing is ever built from them directly — an
   * unknown id is an error, which also makes path traversal impossible.
   */
  private resolve(ids: string[] | undefined): ModProfileReport[] | { error: string } {
    const found = this.listProfiles()
    if (found.length === 0) {
      return { error: 'no Age of Mythology: Retold profile folder found — launch the game once, then try again' }
    }
    if (!ids || ids.length === 0) return found
    const chosen = found.filter((p) => ids.includes(p.id))
    if (chosen.length !== ids.length) return { error: 'unknown game profile' }
    return chosen
  }

  /**
   * Copy the shipped mod into each chosen profile, replacing any copy already
   * there. The destination folder is entirely Obelisk's, so it is cleared
   * first — an update that only overwrote would strand files an older version
   * shipped and this one does not, and the game would keep loading them.
   */
  install(ids?: string[]): ModActionResult {
    if (!this.sourceAvailable()) {
      return { ok: false, error: `mod files missing from this build (${this.sourceDir})` }
    }
    const targets = this.resolve(ids)
    if ('error' in targets) return { ok: false, error: targets.error }
    const manifest: ModManifest = {
      obeliskVersion: this.appVersion,
      installedAt: this.now().toISOString(),
      fingerprint: fingerprint(this.sourceDir)
    }
    try {
      for (const p of targets) {
        rmSync(p.modDir, { recursive: true, force: true })
        mkdirSync(dirname(p.modDir), { recursive: true })
        cpSync(this.sourceDir, p.modDir, { recursive: true })
        writeFileSync(join(p.modDir, MOD_MANIFEST_NAME), JSON.stringify(manifest, null, 2), 'utf-8')
      }
    } catch (err) {
      // EBUSY/EPERM here usually means the game is running and holding the
      // XAML open; say so rather than leaking the errno alone.
      return { ok: false, error: `${message(err)} — close Age of Mythology: Retold and try again` }
    }
    return { ok: true, profiles: targets.map((p) => p.id) }
  }

  /** Delete the installed copy. Only the mod's own folder is touched. */
  remove(ids?: string[]): ModActionResult {
    const targets = this.resolve(ids)
    if ('error' in targets) return { ok: false, error: targets.error }
    try {
      for (const p of targets) rmSync(p.modDir, { recursive: true, force: true })
    } catch (err) {
      return { ok: false, error: `${message(err)} — close Age of Mythology: Retold and try again` }
    }
    return { ok: true, profiles: targets.map((p) => p.id) }
  }

  /** The folder to reveal for a profile: the mod copy if present, else `mods\local`. */
  folderToOpen(id: string): string | null {
    const profile = this.listProfiles().find((p) => p.id === id)
    if (!profile) return null
    if (isDir(profile.modDir)) return profile.modDir
    try {
      mkdirSync(profile.localModsDir, { recursive: true })
    } catch {
      // opening is still worth attempting
    }
    return profile.localModsDir
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
