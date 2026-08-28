import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { DEFAULT_LAYOUT, DEFAULT_WIDGETS, LANGUAGE_AUTO, isLanguageCode } from '@obelisk/shared'

const overlayBoundsSchema = z.object({
  x: z.number().int(),
  y: z.number().int(),
  width: z.number().int().positive(),
  height: z.number().int().positive()
})

// Positions were configurable once; now only visibility is. Old settings
// files still carrying x/y parse fine — the keys are stripped.
const widgetPlacementSchema = (fallback: { visible: boolean }) =>
  z.object({ visible: z.boolean().default(true) }).default(fallback)

// Identity fields (name, god, color) were removed: they read live from game
// memory now. Old settings files still carrying them parse fine — unknown
// keys are stripped — so stale manual identity can never shadow live data.
const manualPlayerSchema = z.object({
  slot: z.number().int().min(1).max(12),
  note: z.string().max(256).optional()
})

const settingsSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  manualPlayers: z.array(manualPlayerSchema).default([]),
  series: z
    .object({
      title: z.string().max(64).optional(),
      scores: z.record(z.string(), z.number().int().min(0)).default({}),
      bestOf: z.number().int().min(1).max(15).optional()
    })
    .default({ scores: {} }),
  layout: z
    .object({
      // The scale is fixed (the slider was removed): whatever an older
      // settings file carries, the parsed layout comes out at the one
      // sanctioned value. `unknown` so no legacy number can fail the parse.
      scale: z.unknown().transform(() => DEFAULT_LAYOUT.scale),
      /** The overlay's language: a LANGUAGES code or 'auto' (see OverlayLayout).
       *  An unknown code falls back to 'auto' rather than failing the parse. */
      language: z
        .string()
        .transform((v) => (v === LANGUAGE_AUTO || isLanguageCode(v) ? v : LANGUAGE_AUTO))
        .default(LANGUAGE_AUTO),
      /** Stream-cursor size, a multiple of the game's own (see OverlayLayout). */
      cursorScale: z.number().min(0.25).max(2).optional(),
      showResources: z.boolean().default(true),
      /** Resource row content: current stockpiles or match totals gathered. */
      resourceView: z.enum(['current', 'gathered']).default('current'),
      showVillagers: z.boolean().default(true),
      showFishing: z.boolean().default(true),
      showPop: z.boolean().default(true),
      showArmyValue: z.boolean().default(true),
      showVillagerKills: z.boolean().default(true),
      showUnitsKilled: z.boolean().default(true),
      showUpgrades: z.boolean().default(false),
      showUnitDrawer: z.boolean().default(true),
      showProfile: z.boolean().default(true),
      // Renamed from `showSeries`, and off by default: an old settings file's
      // `showSeries` is stripped as an unknown key, so existing installs pick
      // up the hidden-by-default score too.
      showSeriesScore: z.boolean().default(false),
      /** The live chart panel and its selected tab (see OverlayLayout). */
      showCharts: z.boolean().default(false),
      chartTab: z.enum(['army', 'eco', 'income', 'villagers', 'kills', 'villagerKills', 'armyEff', 'mapControl']).default('army'),
      /** Players shown on opposite sides (the Series tab's swap button). */
      swapSides: z.boolean().default(false),
      /** The right panel's stats mirrored about the center (Layout tab). */
      // Per-widget placement. Fractional (0..1) so the same layout fits any
      // canvas. Defaults fill in for settings written before widgets existed.
      widgets: z
        .object({
          p1: widgetPlacementSchema(DEFAULT_WIDGETS.p1),
          // Was `clock` before the center block lost its match clock; old
          // settings carrying that key parse fine — it is stripped.
          center: widgetPlacementSchema(DEFAULT_WIDGETS.center),
          p2: widgetPlacementSchema(DEFAULT_WIDGETS.p2)
        })
        .default(DEFAULT_WIDGETS)
    })
    .default(DEFAULT_LAYOUT),
  /**
   * Set once the caster dismisses the "install the clean-spectator mod"
   * banner. Sticky by design — the prompt is a one-time nudge, and the Layout
   * tab keeps the install controls for anyone who changes their mind.
   */
  modNudgeDismissed: z.boolean().default(false),
  mock: z
    .object({
      scenarioId: z.string().default('standard-1v1'),
      speed: z.number().min(0.25).max(64).default(4),
      seed: z.number().int().default(1337)
    })
    .default({ scenarioId: 'standard-1v1', speed: 4, seed: 1337 }),
  overlayBounds: overlayBoundsSchema.optional(),
  serverPort: z.number().int().min(1024).max(65535).default(37401),
  memory: z
    .object({
      exeName: z.string().default('AoMRT_s.exe'),
      pollHz: z.number().min(1).max(30).default(8),
      signaturePath: z.string().optional()
    })
    .default({ exeName: 'AoMRT_s.exe', pollHz: 8 })
})

export type Settings = z.infer<typeof settingsSchema>

export class SettingsStore {
  private settings: Settings
  private saveTimer: NodeJS.Timeout | null = null
  private readonly file: string

  constructor(filePath: string) {
    this.file = filePath
    this.settings = this.load()
  }

  private load(): Settings {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf-8')) as unknown
      return settingsSchema.parse(raw)
    } catch {
      // Missing or corrupt file → defaults (corrupt file is preserved until next save).
      return settingsSchema.parse({})
    }
  }

  get current(): Settings {
    return this.settings
  }

  update(patch: Partial<Settings>): Settings {
    this.settings = settingsSchema.parse({ ...this.settings, ...patch })
    this.scheduleSave()
    return this.settings
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      try {
        mkdirSync(dirname(this.file), { recursive: true })
        writeFileSync(this.file, JSON.stringify(this.settings, null, 2), 'utf-8')
      } catch (err) {
        console.error('settings save failed:', err)
      }
    }, 400)
  }

  /** For tests/shutdown: write immediately. */
  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.settings, null, 2), 'utf-8')
  }
}
