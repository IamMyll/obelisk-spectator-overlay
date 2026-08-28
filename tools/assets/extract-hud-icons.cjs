#!/usr/bin/env node
'use strict'
/**
 * The overlay's HUD icons, pulled from the game's own UI texture caches into
 * `apps/desktop/src/renderer/src/overlay/assets/`, where the renderer imports
 * them by name (overlay/theme.ts, ChartPanel.tsx, SpectatorPlayerCard.tsx,
 * gameCursor.ts, StreamCursor.tsx).
 *
 *   node tools/assets/extract-hud-icons.cjs "<game dir>" <outDir>
 *
 * None of this art is in the repository: it is Microsoft's, and it is
 * extracted from the builder's own install at build time (tools/assets/
 * extract-all.cjs). The table below is the whole provenance — every file the
 * renderer imports, the cache entry it comes from, and which caches carry it.
 * A new icon is added HERE, never dropped into the assets folder by hand.
 *
 * Two densities where the art has them (see tools/bar/README.md): `<name>.png`
 * is the base `UITextureCache.bar` entry, `<name>@2x.png` the same name from
 * `UITextureCache4K.bar`, which the browser picks per devicePixelRatio. Art
 * the 4K cache does not carry (the 128px postgame highlights, the scoreboard
 * age medallions, `res_pop` which is 64px in both) ships at one density.
 *
 * Every texture is written with the sRGB→linear transform at 50% strength
 * (`dds2png.cjs --linearize`): the game samples UI textures through an sRGB
 * view and presents without re-encoding, so raw bytes look pale in a
 * browser next to the game — and full strength proved too deep on the
 * overlay's dark panels. The cursor is the one exception (see below).
 */
const fs = require('fs')
const path = require('path')
const { readTable, readEntry } = require('../bar/barread.cjs')
const { decodeDds, encodePng, srgbToLinearTable } = require('../bar/dds2png.cjs')
const { decodeCur } = require('../bar/cur2png.cjs')

const LINEARIZE = 0.5

/** file stem → cache entry (case-insensitive, either slash), and the densities it ships at. */
const ICONS = [
  // Resource pills: the SMALL in-game variants, redrawn by the game with
  // heavier outlines for small display. Never the `_large` ones.
  { file: 'food', entry: 'resources/in_game/res_food.dds', densities: 2 },
  { file: 'wood', entry: 'resources/in_game/res_wood.dds', densities: 2 },
  { file: 'gold', entry: 'resources/in_game/res_gold.dds', densities: 2 },
  { file: 'favor', entry: 'resources/in_game/res_favor.dds', densities: 2 },
  // The spectator power-bar's own civilian/military glyphs.
  { file: 'villagers', entry: 'resources/spectator/icons/vs_civilian.dds', densities: 2 },
  { file: 'military', entry: 'resources/spectator/icons/vs_military.dds', densities: 2 },
  // 64×64 in both caches, so one density.
  { file: 'pop', entry: 'resources/in_game/res_pop.dds', densities: 1 },
  // The lobby's input-mode mouse, for the eAPM readout.
  { file: 'apm', entry: 'resources/front_end/Lobby/icon_inputmode_mouse.dds', densities: 2 },
  // The idle-villager banner.
  { file: 'idle', entry: 'resources/in_game/hud/idl_villager.dds', densities: 2 },
  // Kill-tracking tombstone, for workers lost.
  { file: 'lost', entry: 'resources/in_game/stat_kill_track.dds', densities: 2 },
  // The minimap's economy-filter medallion, for worker efficiency.
  { file: 'eff', entry: 'resources/in_game/minimap/min_economics.dds', densities: 2 },
  // Scoreboard age medallions (NOT the same-named Gamepad_Radial_Menu copies).
  { file: 'age_1', entry: 'resources/in_game/score_age_1.dds', densities: 1 },
  { file: 'age_2', entry: 'resources/in_game/score_age_2.dds', densities: 1 },
  { file: 'age_3', entry: 'resources/in_game/score_age_3.dds', densities: 1 },
  { file: 'age_4', entry: 'resources/in_game/score_age_4.dds', densities: 1 },
  { file: 'age_5', entry: 'resources/in_game/score_age_5.dds', densities: 1 },
  // Postgame highlight art, 128px in the base cache only.
  { file: 'relic', entry: 'resources/postgame/highlights/highlight_most_deaths.dds', densities: 1 },
  { file: 'army_trade', entry: 'resources/postgame/highlights/highlight_most_kills.dds', densities: 1 },
  { file: 'milpop', entry: 'resources/postgame/highlights/highlight_largest_army.dds', densities: 1 },
  { file: 'avatar_border', entry: 'resources/postgame/highlights/highlight_icon_border.dds', densities: 1 }
]

/**
 * The game's mouse cursor, from `ArtUI.bar`. Used as the overlay window's CSS
 * cursor (the .cur itself) and drawn as a sprite in the OBS source (the PNG
 * beside it, generated from the same bytes). The shipped .cur carries a 32px
 * and a 48px frame; only the 32px one is kept, because Chromium suppresses
 * custom cursors larger than 32px near the viewport edge and would otherwise
 * flicker over the edge-hugging controls. No linearize: the cursor is not a
 * UITextureCache texture, and the CSS cursor renders the .cur's bytes as
 * they are, so the sprite has to match those.
 */
const CURSOR = { file: 'cur_standard', entry: 'ui/cursors/cur_standard.cur', frame: 32 }

function normalize(name) {
  return name.replace(/\\/g, '/').toLowerCase()
}

function indexArchive(archive) {
  const map = new Map()
  for (const e of readTable(archive).entries) map.set(normalize(e.name), e)
  return map
}

function lookup(index, archive, entry) {
  const e = index.get(normalize(entry))
  if (!e) throw new Error(`${path.basename(archive)} has no entry ${entry}`)
  return readEntry(archive, e)
}

function linearizedPng(dds, lut) {
  const { width, height, rgba } = decodeDds(dds)
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = lut[rgba[i]]
    rgba[i + 1] = lut[rgba[i + 1]]
    rgba[i + 2] = lut[rgba[i + 2]]
  }
  return { width, height, png: encodePng(width, height, rgba) }
}

/** A .cur holding only the directory entry whose width is `size`. */
function singleFrameCur(buf, size) {
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 2) throw new Error('not a .cur file')
  const count = buf.readUInt16LE(4)
  for (let i = 0; i < count; i++) {
    const dir = 6 + i * 16
    const width = buf[dir] || 256
    if (width !== size) continue
    const bytes = buf.readUInt32LE(dir + 8)
    const offset = buf.readUInt32LE(dir + 12)
    const header = Buffer.alloc(6 + 16)
    buf.copy(header, 0, 0, 6)
    header.writeUInt16LE(1, 4)
    buf.copy(header, 6, dir, dir + 16)
    header.writeUInt32LE(6 + 16, 6 + 12)
    return Buffer.concat([header, buf.subarray(offset, offset + bytes)])
  }
  throw new Error(`cursor has no ${size}px frame`)
}

/** Writes every HUD icon into outDir; returns the list of files written. */
function extractHudIcons(gameDir, outDir) {
  const base = path.join(gameDir, 'ui', 'UITextureCache.bar')
  const hi = path.join(gameDir, 'ui', 'UITextureCache4K.bar')
  const artUi = path.join(gameDir, 'art', 'ArtUI.bar')
  const baseIndex = indexArchive(base)
  const hiIndex = indexArchive(hi)
  const lut = srgbToLinearTable(LINEARIZE)
  fs.mkdirSync(outDir, { recursive: true })
  const written = []

  for (const icon of ICONS) {
    const one = linearizedPng(lookup(baseIndex, base, icon.entry), lut)
    fs.writeFileSync(path.join(outDir, `${icon.file}.png`), one.png)
    written.push(`${icon.file}.png`)
    if (icon.densities === 2) {
      const two = linearizedPng(lookup(hiIndex, hi, icon.entry), lut)
      // The 4K cache rounds odd sizes (min_economics: 37 → 73), so allow a pixel.
      if (Math.abs(two.width - one.width * 2) > 1 || Math.abs(two.height - one.height * 2) > 1) {
        throw new Error(
          `${icon.entry}: 4K cache is ${two.width}x${two.height}, expected twice ${one.width}x${one.height}`
        )
      }
      fs.writeFileSync(path.join(outDir, `${icon.file}@2x.png`), two.png)
      written.push(`${icon.file}@2x.png`)
    }
  }

  const cur = singleFrameCur(lookup(indexArchive(artUi), artUi, CURSOR.entry), CURSOR.frame)
  fs.writeFileSync(path.join(outDir, `${CURSOR.file}.cur`), cur)
  const { width, height, rgba } = decodeCur(cur)
  fs.writeFileSync(path.join(outDir, `${CURSOR.file}.png`), encodePng(width, height, rgba))
  written.push(`${CURSOR.file}.cur`, `${CURSOR.file}.png`)
  return written
}

module.exports = { extractHudIcons, ICONS, CURSOR }

if (require.main === module) {
  const [gameDir, outDir] = process.argv.slice(2)
  if (!gameDir || !outDir) {
    console.error('usage: node tools/assets/extract-hud-icons.cjs "<game dir>" <outDir>')
    process.exit(2)
  }
  const files = extractHudIcons(gameDir, outDir)
  console.log(`${files.length} HUD icon files -> ${outDir}`)
}
