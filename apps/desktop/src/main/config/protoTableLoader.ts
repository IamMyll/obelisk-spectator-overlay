import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  DEFAULT_LANGUAGE,
  isLanguageCode,
  parseProtoTable,
  toClientTable,
  indexProtoTable,
  type ProtoTable,
  type ProtoUnit
} from '@obelisk/shared'
import type { ProtoClientTable, ProtoIconIndex, ProtoStrings } from '@obelisk/shared'

export interface ProtoTableEntry {
  path: string
  source: 'bundled' | 'user'
  unitCount: number
  idMapping: ProtoTable['idMapping']
}

/**
 * Loads the game's unit table from two roots — bundled (shipped) and the user
 * dir (`%APPDATA%/obelisk/protos`, which wins) — mirroring how signature
 * configs load, and for the same reason: a game patch changes unit costs and
 * ids, and the fix should be a dropped-in JSON rather than a new build.
 *
 * Absence is normal and not an error: without a table the overlay simply has
 * no army value and no unit names, and every other stat is unaffected.
 */
export class ProtoTableLoader {
  private loaded: {
    table: ProtoTable
    byId: Map<number, ProtoUnit>
    client: ProtoClientTable
    path: string
    iconsDir: string
  } | null = null
  private loadError: string | null = null

  constructor(
    private readonly bundledDir: string,
    private readonly userDir: string
  ) {}

  private scanDir(dir: string, source: 'bundled' | 'user'): Array<{ path: string; source: 'bundled' | 'user' }> {
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((n) => n.endsWith('.json') && n !== 'schema.json')
      .map((n) => ({ path: join(dir, n), source }))
  }

  /** Every discovered table, user dir first. */
  listAvailable(): ProtoTableEntry[] {
    const out: ProtoTableEntry[] = []
    for (const { path, source } of [...this.scanDir(this.userDir, 'user'), ...this.scanDir(this.bundledDir, 'bundled')]) {
      try {
        const table = parseProtoTable(JSON.parse(readFileSync(path, 'utf-8')))
        out.push({ path, source, unitCount: table.units.length, idMapping: table.idMapping })
      } catch {
        // skip unreadable/invalid files; absence is how they surface
      }
    }
    return out
  }

  /**
   * Unit icon art, extracted from the game's texture cache (tools/proto).
   * Sits beside the table it belongs to, so a user-dir table brings its own
   * icons rather than pairing new ids with the bundled build's art.
   */
  private iconsDirFor(tablePath: string): string {
    return join(dirname(tablePath), 'icons')
  }

  private readIconIndex(tablePath: string): { icons: ProtoIconIndex; techs: Record<string, string> } {
    try {
      const raw = JSON.parse(readFileSync(join(this.iconsDirFor(tablePath), 'index.json'), 'utf-8')) as {
        icons?: ProtoIconIndex
        /** Upgrade tech name → icon file, from the same extraction. */
        techs?: Record<string, string>
      }
      return { icons: raw.icons ?? {}, techs: raw.techs ?? {} }
    } catch {
      return { icons: {}, techs: {} } // no icons installed: the strip falls back to names
    }
  }

  /**
   * Load the first available table (user dir wins). Cached — the table is
   * static for a game build and is read on every army-value computation
   * otherwise.
   */
  load(): {
    table: ProtoTable
    byId: Map<number, ProtoUnit>
    client: ProtoClientTable
    path: string
    iconsDir: string
  } | null {
    if (this.loaded) return this.loaded
    const candidates = [...this.scanDir(this.userDir, 'user'), ...this.scanDir(this.bundledDir, 'bundled')]
    for (const { path } of candidates) {
      try {
        const table = parseProtoTable(JSON.parse(readFileSync(path, 'utf-8')))
        const { icons, techs } = this.readIconIndex(path)
        this.loaded = {
          table,
          byId: indexProtoTable(table),
          client: toClientTable(table, icons, techs),
          path,
          iconsDir: this.iconsDirFor(path)
        }
        this.loadError = null
        return this.loaded
      } catch (err) {
        this.loadError = `${path}: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    return null
  }

  /** Directory the unit icons are served from; null when no table loaded. */
  get iconsDir(): string | null {
    return this.load()?.iconsDir ?? null
  }

  /** Per-language client tables, built on first request and kept. */
  private clientByLanguage = new Map<string, ProtoClientTable>()

  /**
   * The game's own translations of the table's names, extracted beside it
   * (`strings/<code>.json`, tools/proto/extract-strings.cjs); null for a
   * language the table's folder has no file for, or for English, whose
   * names the table itself carries.
   */
  private readStrings(tablePath: string, lang: string): ProtoStrings | null {
    if (lang === DEFAULT_LANGUAGE || !/^[A-Za-z-]+$/.test(lang)) return null
    try {
      const raw = JSON.parse(readFileSync(join(dirname(tablePath), 'strings', `${lang}.json`), 'utf-8')) as ProtoStrings
      return raw && typeof raw === 'object' && raw.units && raw.techs ? raw : null
    } catch {
      return null
    }
  }

  /**
   * The client slice with names in `lang` — the loaded table's English
   * with that language's strings merged over it — or the English slice for
   * an unknown language or one without a strings file.
   */
  clientTableFor(lang: string | undefined): ProtoClientTable | null {
    const loaded = this.load()
    if (!loaded) return null
    const code = lang && isLanguageCode(lang) ? lang : DEFAULT_LANGUAGE
    if (code === DEFAULT_LANGUAGE) return loaded.client
    const have = this.clientByLanguage.get(code)
    if (have) return have
    const strings = this.readStrings(loaded.path, code)
    const built = strings
      ? toClientTable(loaded.table, this.readIconIndex(loaded.path).icons, this.readIconIndex(loaded.path).techs, strings)
      : loaded.client
    this.clientByLanguage.set(code, built)
    return built
  }

  /** Proto lookup for army value; empty map when no table is installed. */
  get byId(): Map<number, ProtoUnit> {
    return this.load()?.byId ?? new Map()
  }

  /** The slice that crosses to the overlay and OBS clients. */
  get clientTable(): ProtoClientTable | null {
    return this.load()?.client ?? null
  }

  get error(): string | null {
    this.load()
    return this.loadError
  }
}
