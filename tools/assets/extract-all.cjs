#!/usr/bin/env node
'use strict'
/**
 * Regenerate every game-derived asset from the local Age of Mythology:
 * Retold install. Runs before every build (`pnpm build`, `pnpm dev`,
 * `pnpm dist` — see the root package.json) so that nothing extracted from
 * the game is ever committed to this repository: the art and data are
 * Microsoft's, and each builder pulls them from their own copy of the game.
 *
 *   node tools/assets/extract-all.cjs [--force] [--game "<game dir>"]
 *
 * What it produces (all gitignored):
 *
 *   protos/retold-current.json     unit/tech table       tools/proto/extract-protos.cjs
 *   protos/strings/<lang>.json     localised names       tools/proto/extract-strings.cjs
 *   protos/icons/*.png, index.json unit/tech icons       tools/proto/extract-icons.cjs
 *   apps/desktop/src/renderer/src/overlay/assets/*
 *                                  HUD icons + cursor    tools/assets/extract-hud-icons.cjs
 *   mod/obelisk-clean-spectator/game/**
 *                                  the mod's patched XAML tools/assets/build-mod.cjs
 *
 * The game is located by tools/assets/find-game.cjs (Steam libraries, or
 * `OBELISK_GAME_DIR`). A stamp beside the outputs records which archives
 * they came from (path, size, mtime), and an unchanged game with every
 * output present is skipped in well under a second, so the step costs a
 * routine build nothing. `--force` re-extracts regardless — after editing
 * an extraction tool, for instance.
 */
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { findGameDir, asGameDir } = require('./find-game.cjs')
const { extractHudIcons } = require('./extract-hud-icons.cjs')
const { buildMod, patchedEntries } = require('./build-mod.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const PROTOS_DIR = path.join(ROOT, 'protos')
const TABLE = path.join(PROTOS_DIR, 'retold-current.json')
const STRINGS_DIR = path.join(PROTOS_DIR, 'strings')
const ICONS_DIR = path.join(PROTOS_DIR, 'icons')
const HUD_DIR = path.join(ROOT, 'apps', 'desktop', 'src', 'renderer', 'src', 'overlay', 'assets')
const STAMP = path.join(PROTOS_DIR, '.extracted.json')
const MOD_DIR = path.join(ROOT, 'mod', 'obelisk-clean-spectator')

/** The archives the extractions read; a change in any of them invalidates the stamp. */
const ARCHIVES = ['data/Data.bar', 'ui/UITextureCache.bar', 'ui/UITextureCache4K.bar', 'ui/UI.bar', 'art/ArtUI.bar']
/** Files whose absence means an extraction is missing, whatever the stamp says. */
const OUTPUTS = [
  TABLE,
  path.join(STRINGS_DIR, 'en.json'),
  path.join(ICONS_DIR, 'index.json'),
  path.join(HUD_DIR, 'food.png'),
  path.join(HUD_DIR, 'cur_standard.cur'),
  ...patchedEntries().map((entry) => path.join(MOD_DIR, 'game', 'ui_myth', entry))
]
/** The extraction tools themselves: an edit to one re-extracts on the next build. */
const TOOLS = [
  'tools/assets/extract-all.cjs',
  'tools/assets/extract-hud-icons.cjs',
  'tools/assets/build-mod.cjs',
  ...patchedEntries().map((entry) => `mod/obelisk-clean-spectator/patches/${entry}.patch`),
  'tools/proto/extract-protos.cjs',
  'tools/proto/extract-strings.cjs',
  'tools/proto/extract-icons.cjs',
  'tools/proto/xmb.cjs',
  'tools/bar/barread.cjs',
  'tools/bar/alz4.cjs',
  'tools/bar/dds2png.cjs',
  'tools/bar/bc7.cjs',
  'tools/bar/cur2png.cjs'
]

function fingerprint(gameDir) {
  const stat = (file) => {
    const s = fs.statSync(file)
    return { size: s.size, mtimeMs: Math.round(s.mtimeMs) }
  }
  return {
    gameDir,
    archives: Object.fromEntries(ARCHIVES.map((rel) => [rel, stat(path.join(gameDir, rel))])),
    tools: Object.fromEntries(TOOLS.map((rel) => [rel, stat(path.join(ROOT, rel))]))
  }
}

function upToDate(current) {
  if (!OUTPUTS.every((f) => fs.existsSync(f))) return false
  try {
    return JSON.stringify(JSON.parse(fs.readFileSync(STAMP, 'utf-8'))) === JSON.stringify(current)
  } catch {
    return false
  }
}

function run(label, script, args) {
  console.log(`[assets] ${label}`)
  const r = spawnSync(process.execPath, [path.join(ROOT, script), ...args], { stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`${script} exited with ${r.status}`)
}

function main() {
  const argv = process.argv.slice(2)
  const force = argv.includes('--force')
  const gameArg = argv[argv.indexOf('--game') + 1]
  const tried = []
  const gameDir = argv.includes('--game') ? asGameDir(gameArg) : findGameDir(tried)
  if (!gameDir) {
    console.error('[assets] Age of Mythology: Retold not found.')
    if (tried.length) console.error('  looked in:\n    ' + tried.join('\n    '))
    console.error("  Set OBELISK_GAME_DIR to the install's `game` folder, or pass --game.")
    console.error('  The build needs the game installed: its unit table, icons and HUD art')
    console.error('  are extracted from your own copy rather than shipped in the repository.')
    process.exit(1)
  }

  const current = fingerprint(gameDir)
  if (!force && upToDate(current)) {
    console.log(`[assets] up to date (from ${gameDir})`)
    return
  }

  console.log(`[assets] extracting from ${gameDir}`)
  fs.mkdirSync(PROTOS_DIR, { recursive: true })
  run('unit table', 'tools/proto/extract-protos.cjs', [gameDir, TABLE])
  run('localised names', 'tools/proto/extract-strings.cjs', [gameDir, TABLE, STRINGS_DIR])
  run('unit icons', 'tools/proto/extract-icons.cjs', [gameDir, TABLE, ICONS_DIR])
  console.log('[assets] HUD icons')
  const hud = extractHudIcons(gameDir, HUD_DIR)
  console.log(`${hud.length} HUD icon files -> ${path.relative(ROOT, HUD_DIR)}`)
  console.log('[assets] clean-spectator mod')
  const mod = buildMod(gameDir)
  console.log(`${mod.length} patched XAML files -> ${path.relative(ROOT, path.join(MOD_DIR, 'game'))}`)
  fs.writeFileSync(STAMP, JSON.stringify(current, null, 2))
  console.log('[assets] done')
}

main()
