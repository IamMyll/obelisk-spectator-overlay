// Extract the game's unit icons for the overlay's army composition strip.
//
//   node tools/proto/extract-icons.cjs "<game dir>" protos/retold-current.json protos/icons
//
// proto.xml gives each unit an icon path (`resources\greek\player_color\units\
// hoplite_icon.png`); the art itself lives in `ui\UITextureCache.bar` under the
// same path with a `.dds` extension, 128x128 BC3. This pulls the ones the
// overlay can actually show, downscales them, and writes PNGs named by proto
// id so the renderer needs no lookup table of its own.
//
// Downscaling is the point: 128x128 across ~500 units is ~10MB of art for
// something drawn at 32px. A box filter to 64x64 stays crisp there even on a
// 2x display, at half the payload.
//
// The filter averages in LINEAR light and weights by alpha. Both halves matter
// here: these icons are player-coloured cutouts on transparency, so averaging
// in gamma space darkens their edges, and averaging without alpha weighting
// drags transparent black into every edge pixel and leaves a grey halo.
const fs = require('fs')
const path = require('path')
const { readTable, readEntry } = require('../bar/barread.cjs')
const { decodeDds, encodePng } = require('../bar/dds2png.cjs')

const SIZE = 64

/** sRGB byte -> linear float, and back. Averaging in gamma space darkens edges. */
const TO_LINEAR = new Float32Array(256)
for (let i = 0; i < 256; i++) {
  const c = i / 255
  TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}
function toSrgb(v) {
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055
  return Math.max(0, Math.min(255, Math.round(c * 255)))
}

/**
 * Box-downscale RGBA to `size`x`size`, alpha-weighted so transparent pixels
 * contribute no colour. Nearest-neighbour would alias these icons badly at
 * this ratio; a box filter over an integer-ish ratio is enough and needs no
 * dependency.
 */
function downscale(src, width, height, size) {
  const out = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) {
    const y0 = Math.floor((y * height) / size)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / size))
    for (let x = 0; x < size; x++) {
      const x0 = Math.floor((x * width) / size)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / size))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let aw = 0
      let n = 0
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * width + sx) * 4
          const alpha = src[i + 3] / 255
          r += TO_LINEAR[src[i]] * alpha
          g += TO_LINEAR[src[i + 1]] * alpha
          b += TO_LINEAR[src[i + 2]] * alpha
          a += alpha
          aw += alpha
          n++
        }
      }
      const o = (y * size + x) * 4
      // Un-premultiply: colour is the alpha-weighted mean, not the plain one.
      out[o] = aw > 0 ? toSrgb(r / aw) : 0
      out[o + 1] = aw > 0 ? toSrgb(g / aw) : 0
      out[o + 2] = aw > 0 ? toSrgb(b / aw) : 0
      out[o + 3] = Math.round((a / n) * 255)
    }
  }
  return out
}

function main() {
  const [gameDir, tablePath, outDir] = process.argv.slice(2)
  if (!gameDir || !tablePath || !outDir) {
    console.error('usage: node tools/proto/extract-icons.cjs "<game dir>" <table.json> <outDir>')
    process.exit(2)
  }
  const table = JSON.parse(fs.readFileSync(tablePath, 'utf-8'))
  const archive = path.join(gameDir, 'ui', 'UITextureCache.bar')
  const entries = new Map()
  for (const e of readTable(archive).entries) entries.set(e.name.replace(/\\/g, '/').toLowerCase(), e)

  fs.mkdirSync(outDir, { recursive: true })
  // Only what the strip can show: units a player owns. Buildings and scenery
  // would triple the payload for something the composition row never draws.
  const wanted = table.units.filter((u) => u.icon && !u.building)
  const written = new Map() // icon path -> file name, so shared art is written once
  const taken = new Map() // file name -> icon path, so two arts never share one
  let missing = 0
  const index = {}

  /**
   * The output file for one icon path, decoding and writing it on first
   * sight. Named by the art's basename — except when a DIFFERENT art
   * already took that name: the cache holds e.g. the Atlantean Oracle
   * unit's `units/oracle_icon.dds` AND a Greek tech's
   * `technologies/oracle_icon.dds`, two unrelated pictures, and naming
   * both `oracle_icon.png` let whichever was written second overwrite the
   * first (the Oracle unit wore a temple scene for a while). The
   * latecomer takes its parent folders as a prefix instead.
   * Returns null when the cache has no such art or it fails to decode.
   */
  function iconFile(iconPath, owner) {
    const key = iconPath.replace(/\\/g, '/').toLowerCase().replace(/\.png$/, '.dds')
    const have = written.get(key)
    if (have) return have
    const entry = entries.get(key)
    if (!entry) return null
    try {
      const { width, height, rgba } = decodeDds(readEntry(archive, entry))
      const scaled = width === SIZE && height === SIZE ? rgba : downscale(rgba, width, height, SIZE)
      let file = path.basename(key).replace(/\.dds$/, '.png')
      if (taken.has(file)) {
        const parts = path.dirname(key).split('/').filter((p) => p && p !== 'resources')
        file = `${parts.join('_')}_${file}`
      }
      fs.writeFileSync(path.join(outDir, file), encodePng(SIZE, SIZE, scaled))
      written.set(key, file)
      taken.set(file, key)
      return file
    } catch (err) {
      console.error(`  ${owner}: ${err.message}`)
      return null
    }
  }

  for (const unit of wanted) {
    const file = iconFile(unit.icon, unit.name)
    if (!file) {
      missing++
      continue
    }
    index[unit.index] = file
  }

  // The upgrade techs' icons ride the same pipeline, keyed by tech NAME —
  // the overlay's upgrades panel looks its art up per tech, not per proto.
  // The relic techs join them: the relic pills draw the game's own relic
  // art, looked up the same way. And every researchable tech joins them
  // for the research queue column, which draws whatever a player has in
  // flight — a tech without art here is one the queue cannot show.
  const techIndex = {}
  let techMissing = 0
  // The age-up techs list the generic age icon, but the game's own button
  // (and so the overlay's queue) shows the MINOR GOD being chosen: the
  // tech is `<Age><God>` (ClassicalAgeOceanus) and the god's art sits at
  // `<civ>/static_color/minor_gods/<god>_icon.dds` for some civ — matched
  // by name, lowercased (Oceanus) or CamelCase split with underscores
  // (InariOkami -> inari_okami), skipping the `legacy/` duplicates. A tech
  // with no such art (a dummy) keeps the age icon.
  const godArt = new Map()
  for (const key of entries.keys()) {
    const m = /\/static_color\/minor_gods\/([a-z_]+)_icon\.dds$/.exec(key)
    if (m && !key.includes('/legacy/')) godArt.set(m[1], key)
  }
  function ageUpIcon(tech) {
    const m = /^(?:Classical|Heroic|Mythic)Age([A-Za-z]+)$/.exec(tech.name)
    if (!m) return undefined
    const god = m[1]
    return godArt.get(god.toLowerCase()) ?? godArt.get(god.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase())
  }

  for (const tech of [...(table.upgrades ?? []), ...(table.relics ?? []), ...(table.researches ?? [])]) {
    if (!tech.icon) continue
    const file = iconFile(ageUpIcon(tech) ?? tech.icon, tech.name)
    if (!file) {
      techMissing++
      continue
    }
    techIndex[tech.name] = file
  }

  // proto id -> icon file. Written beside the art so the server and the
  // renderer agree without either parsing proto.xml.
  fs.writeFileSync(
    path.join(outDir, 'index.json'),
    JSON.stringify({ size: SIZE, icons: index, techs: techIndex }, null, 1)
  )
  const bytes = [...written.values()].reduce((n, f) => n + fs.statSync(path.join(outDir, f)).size, 0)
  console.log(`${written.size} icons (${(bytes / 1024).toFixed(0)} KB) covering ${Object.keys(index).length} protos`)
  console.log(`${Object.keys(techIndex).length} tech icons (upgrades, relics, researchable techs)`)
  if (missing) console.log(`${missing} protos had an icon path with no art in the cache`)
  if (techMissing) console.log(`${techMissing} techs had an icon path with no art in the cache`)
}

main()
