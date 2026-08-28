// Extract the game's own translations of the proto table's names for every
// language the game ships, so the overlay's unit, tech and relic names can
// follow the caster's chosen language.
//
//   node tools/proto/extract-strings.cjs "<game dir>" protos/retold-current.json protos/strings
//
// The table (extract-protos.cjs) records, per unit, the string-table key its
// English label came from (`displayName`), and per tech the keys of its
// label and rollover text (`displayName`, `rolloverId`). Data.bar holds one
// `strings\<Language>\string_table.txt` per language — the same
// `ID = "KEY" ; Str = "VALUE"` format the English one has — so each
// language's names are those keys resolved in that language's table. One
// `<code>.json` per language, keyed the way the client table is (units by
// proto id, techs by name), holding ONLY the text; everything else about an
// entity stays in the table. English is written too, so a table and its
// strings can be regenerated together after a patch.
const fs = require('fs')
const path = require('path')
const { readTable, readEntry } = require('../bar/barread.cjs')

/**
 * The game's language folders and the overlay's codes for them — the same
 * list as packages/shared/src/i18n/languages.ts, which is the one the app
 * reads; a folder missing from a build is skipped with a note.
 */
const LANGUAGES = [
  ['en', 'English'],
  ['cs', 'Czech'],
  ['da', 'Danish'],
  ['de', 'German'],
  ['el', 'Greek'],
  ['es-ES', 'Spanish'],
  ['es-MX', 'SpanishMexican'],
  ['fi', 'Finnish'],
  ['fr', 'French'],
  ['hi', 'Hindi'],
  ['hu', 'Hungarian'],
  ['it', 'Italian'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['ms', 'Malay'],
  ['nb', 'Norwegian'],
  ['nl', 'Dutch'],
  ['pl', 'Polish'],
  ['pt-BR', 'PortugueseBrazil'],
  ['pt-PT', 'Portuguese'],
  ['ru', 'Russian'],
  ['sv', 'Swedish'],
  ['th', 'Thai'],
  ['tr', 'Turkish'],
  ['vi', 'Vietnamese'],
  ['zh-Hans', 'SimplifiedChinese'],
  ['zh-Hant', 'TraditionalChinese']
]

/** Parse one string table into a key → text map. */
function parseStringTable(text) {
  const map = new Map()
  for (const m of text.matchAll(/^ID\s*=\s*"([^"]+)"\s*;\s*Str\s*=\s*"([^"]*)"/gm)) map.set(m[1], m[2])
  return map
}

/**
 * Rollover text with the string table's civ-conditional runs resolved to
 * their first alternative — the same rule extract-protos.cjs applies to the
 * English description, so every language reads the same way.
 */
function resolveConditionals(raw) {
  const resolved = raw.replace(/(?:\{[A-Z]\^([^^]*)\^\})+/g, (run) => /\{[A-Z]\^([^^]*)\^\}/.exec(run)[1])
  return resolved.trim() || undefined
}

function main() {
  const [gameDir, tablePath, outDir] = process.argv.slice(2)
  if (!gameDir || !tablePath || !outDir) {
    console.error('usage: node tools/proto/extract-strings.cjs "<game dir>" <table.json> <outDir>')
    process.exit(2)
  }
  const table = JSON.parse(fs.readFileSync(tablePath, 'utf-8'))
  const archive = path.join(gameDir, 'data', 'Data.bar')
  const entries = readTable(archive).entries
  fs.mkdirSync(outDir, { recursive: true })

  const techs = [...(table.upgrades ?? []), ...(table.relics ?? []), ...(table.researches ?? [])]
  for (const [code, folder] of LANGUAGES) {
    const pattern = new RegExp(`^strings[\\\\/]${folder}[\\\\/]string_table\\.txt$`, 'i')
    const entry = entries.find((e) => pattern.test(e.name))
    if (!entry) {
      console.log(`${code}: no ${folder} string table in this build — skipped`)
      continue
    }
    const strings = parseStringTable(readEntry(archive, entry).toString('utf8'))
    const out = { language: code, units: {}, techs: {} }
    let unitHits = 0
    for (const unit of table.units) {
      const label = unit.displayName ? strings.get(unit.displayName) : undefined
      if (label) {
        out.units[String(unit.index)] = { label }
        unitHits++
      }
    }
    let techHits = 0
    for (const tech of techs) {
      const label = tech.displayName ? strings.get(tech.displayName) : undefined
      const raw = tech.rolloverId ? strings.get(tech.rolloverId) : undefined
      const description = raw ? resolveConditionals(raw) : undefined
      if (label || description) {
        out.techs[tech.name] = { ...(label ? { label } : {}), ...(description ? { description } : {}) }
        techHits++
      }
    }
    fs.writeFileSync(path.join(outDir, `${code}.json`), JSON.stringify(out))
    console.log(`${code}: ${unitHits} unit names, ${techHits} techs`)
  }
}

main()
