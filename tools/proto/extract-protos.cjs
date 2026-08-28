// Generate Obelisk's proto table from an installed copy of the game.
//
//   node tools/proto/extract-protos.cjs "<game dir>" protos/<build>.json
//
// `<game dir>` is the Steam install's `game` folder, e.g.
// C:\Program Files (x86)\Steam\steamapps\common\Age of Mythology Retold\game
//
// The table is what turns the unit registry's per-proto counts into something
// showable: a name for each entry, and the resource cost that makes an army
// value. Both come from `gameplay\proto.xml.XMB` inside `data\Data.bar`, so
// the numbers are the game's own and a patch is re-run, not re-derive.
//
// THE PROTO ID RULE, measured against live games (see tools/proto/README.md):
//
//   1. Every <unit> entry with no `orderhint` attribute, in file order.
//   2. Five ids the file cannot account for, immediately before the Japanese
//      roster — origin unknown, measured (see JAPANESE_SHIFT).
//   3. Five entries after that roster take no id, paying the shift back.
//   4. One unused id at the seam.
//   5. Then the 288 order-hinted entries, appended and sorted by hint
//      ASCENDING then file order — ids 1470..1757. The whole Aztec roster
//      lives here, plus the post-launch Greek and Norse myth units.
//
// So raw file position is wrong three different ways, and each was found by
// spawning a unit and reading the registry back rather than by reasoning:
// drift inside the first run wherever a hinted entry sits (+2 by
// VillagerGreek, +9 by VillagerAtlantean, +24 by the trees), a flat +5 across
// the Japanese roster, and hundreds for the appended block.
//
// Confirmed live on build 100.19.x:
//
//  - Greek vs Atlantean replay: VillagerGreek 54, Hoplite 58, Toxotes 59,
//    VillagerAtlantean 251, VillagerAtlanteanHero 252, Oracle 254, Boar 531,
//    Deer 537, TreeMarsh 567, TreeOak 568, TreeOlive 571.
//  - Norse vs Aztec replay: VillagerNorse, VillagerDwarf, Hersir, Berserk,
//    ThrowingAxeman; and in the appended block VillagerAztec 1527,
//    QuimichinSpy 1529, TlamanihSpearman 1530, TequihuaArcher 1531,
//    WarriorPriest 1538, Maquizcoatl 1551, LargeScorpion 1563, Calpulli 1572,
//    WarHut 1576, Tapir 1653, Turkey 1655, TreePalmMexican 1657,
//    TreeYucca 1659.
//  - Editor spawns: Hamadryad 1483 (which fixed the block's direction),
//    ChuKoNu 953, QiLin 977, VillagerJapanese 1308, Samurai 1313,
//    Onmyoji 1325, Kitsune 1327, Oni 1335.
//  - The repo's own earlier ground truth, established separately on Norse and
//    Chinese players: VillagerDwarf 179, Kuafu 945, KuafuHero 946.
//
// Each player's WHOLE inventory decodes as a coherent civilisation, which is
// the part coincidence cannot produce. The anchors are pinned in
// apps/desktop/test/protoTableLoader.test.ts, because a wrong unit name still
// looks like a name and would fail silently otherwise.
//
const fs = require('fs')
const path = require('path')
const { findEntry, readEntry } = require('../bar/barread.cjs')
const { parseXmb } = require('./xmb.cjs')

const RESOURCES = { food: 'Food', wood: 'Wood', gold: 'Gold', favor: 'Favor' }

/** unittype tags worth keeping: the taxonomy, minus the ~25 LogicalType* rules per unit. */
function taxonomy(unit) {
  return unit.kids
    .filter((k) => k.tag === 'unittype' && !k.value.startsWith('LogicalType'))
    .map((k) => k.value)
}

function costs(unit) {
  const out = {}
  for (const kid of unit.kids) {
    if (kid.tag !== 'cost') continue
    const key = Object.keys(RESOURCES).find((k) => RESOURCES[k] === kid.attrs.resourcetype)
    const value = Number(kid.value)
    if (key && Number.isFinite(value) && value !== 0) out[key] = value
  }
  return out
}

function firstNumber(unit, tag) {
  const kid = unit.kids.find((k) => k.tag === tag)
  const value = kid ? Number(kid.value) : NaN
  return Number.isFinite(value) ? value : undefined
}

/**
 * Can this proto hurt something? True when any of its protoactions is an
 * attack (RangedAttack, HandAttack, FlyingUnitAttack, …) with a damage
 * figure. For buildings this separates a town center, tower, fortress or
 * dock (all shoot) from a house, temple, wall or wonder (none do) — the
 * distinction map control draws.
 */
function attacks(unit) {
  return unit.kids.some(
    (k) =>
      k.tag === 'protoaction' &&
      /Attack$/.test(k.kids?.find((c) => c.tag === 'name')?.value ?? '') &&
      Number(k.kids?.find((c) => c.tag === 'damage')?.value) > 0
  )
}

function firstText(unit, tag) {
  const value = unit.kids.find((k) => k.tag === tag)?.value
  return value ? value : undefined
}

/**
 * A tech's rollover text — what it does, in the game's own words — with
 * the string table's civ-conditional runs resolved. A few strings carry
 * `{G^Fortress^}{E^Migdol Stronghold^}{N^Hill Fort^}…`, one alternative
 * per civ letter, for the game to pick at display time; the overlay
 * shows one civ-neutral reading, so the FIRST alternative of each run
 * stands for the run.
 */
/** The string-table key of a tech's rollover text, for the per-language
 *  strings sidecar (tools/proto/extract-strings.cjs) to resolve. */
function rolloverKey(tech) {
  return firstText(tech, 'rollovertextid')
}

function rolloverText(tech, strings) {
  const rollover = rolloverKey(tech)
  const raw = rollover ? strings.get(rollover) : undefined
  if (!raw) return undefined
  // A run is consecutive `{X^text^}` tokens; keep the first token's text.
  const resolved = raw.replace(/(?:\{[A-Z]\^([^^]*)\^\})+/g, (run) => /\{[A-Z]\^([^^]*)\^\}/.exec(run)[1])
  return resolved.trim() || undefined
}

/**
 * A unit the game numbers in the appended run rather than at its file
 * position. `orderhintinsert` is NOT one of these: it stays in place.
 */
function isAppended(unit) {
  return unit.attrs.orderhint !== undefined
}

/**
 * One id short of the in-place run's end, the appended block begins. The gap
 * is observed, not assumed: `Hamadryad` reads 1483 in a live editor session
 * against 1469 in-place entries, and the block's 14th entry is 1483 only if
 * it starts at 1470.
 */
const SEAM_GAP = 1

/**
 * The Japanese shift, measured live and not yet explained.
 *
 * The in-place run is file order everywhere up to `Qilin` (id 977, exact) and
 * everywhere the appended block was checked. Across the Japanese roster it is
 * uniformly FIVE higher: VillagerJapanese 1303→1308, Samurai 1308→1313,
 * Onmyoji 1320→1325, Kitsune 1322→1327, Oni 1330→1335. Five ids the file does
 * not account for sit immediately before the roster.
 *
 * They must be paid back before the seam, because the appended block starts at
 * 1470 and a monotonic sequence cannot shift and unshift: five entries after
 * the roster take no id. Which five is not known — `to + 1 .. to + by` is the
 * assumption, and it lands on Japanese EYECANDY (a barrel, two flags, a prop
 * sword, a miniature shrine). Nothing a player owns, so nothing the overlay
 * can get wrong; if the truth is five other entries in that tail, only
 * scenery is mislabelled.
 *
 * Every player-ownable Japanese unit is correct under this either way, which
 * is what army value depends on.
 */
const JAPANESE_SHIFT = { from: 1303, to: 1399, by: 5 }

/**
 * The game's proto order: the in-place entries in file order, then the
 * order-hinted ones appended after a one-id gap, sorted by hint ASCENDING and
 * then file order. Returns `{ id, unit }` pairs — ids are not dense, so an
 * array index would misplace everything after the seam.
 *
 * Ascending is the confirmed direction: `Hamadryad` is the 14th entry of the
 * ascending block and reads 1483 live, where descending would put it at 1729.
 */
function protoOrder(units) {
  const inPlace = units.filter((u) => !isAppended(u))
  const appended = units
    .map((u, fileIndex) => ({ u, fileIndex }))
    .filter((x) => isAppended(x.u))
    .sort((p, q) => Number(p.u.attrs.orderhint) - Number(q.u.attrs.orderhint) || p.fileIndex - q.fileIndex)
    .map((x) => x.u)

  const out = []
  const skipped = []
  let id = 0
  inPlace.forEach((unit, pos) => {
    // Five ids the file cannot account for, immediately before the roster.
    if (pos === JAPANESE_SHIFT.from) id += JAPANESE_SHIFT.by
    // ...and five entries after it that take none, paying the shift back.
    if (pos > JAPANESE_SHIFT.to && pos <= JAPANESE_SHIFT.to + JAPANESE_SHIFT.by) {
      skipped.push(unit)
      return
    }
    out.push({ id: id++, unit })
  })
  const start = out[out.length - 1].id + 1 + SEAM_GAP
  appended.forEach((unit, i) => out.push({ id: start + i, unit }))
  return { ordered: out, skipped }
}

/**
 * The tracked upgrade lines, by tech NAME. The armory lines have two
 * parallel sets: the shared Copper/Bronze/Iron set every other civilisation
 * researches, and the Aztec set (Flint/Jade/Obsidian weapons,
 * Feathered/Ceremonial/Sacred armor and shields) — same lines, same tiers,
 * same effects, different names and art (verified in the tech tree: both
 * sets carry identical Damage/ArmorVulnerability effect shapes per tier).
 * Ballistics and the three economy lines are one shared set each.
 *
 * Each entry's `index` is the game's own tech id, under THE TECH ID RULE —
 * the proto rule's simpler sibling, VERIFIED EXACTLY against the game's own
 * id-ordered tech name table read live (all 1455 ids matched, build 100.19.x):
 *
 *   1. `techtree.xml` <tech> entries with no `orderhint`, in file order
 *      (ids 0..506 on this build).
 *   2. The order-hinted entries appended, sorted by hint ASCENDING then file
 *      order (ids 507..895). The Aztec armory set lives here.
 *   3. `aotg_techtree.techtree`'s entries appended after those, same rule
 *      (ids 896..1454; none are hinted on this build). Nothing tracked lives
 *      there, so this extractor only numbers the main file.
 *
 * No seam gap and no unexplained shift — unlike protos, the two runs account
 * for every id. The status read the ids feed: per-player tech trees at
 * [world+0x250], flags byte at record+0x10 (see docs/retold-findings.md,
 * "Tech status — the accessor decoded").
 */
const UPGRADE_LINES = {
  weapons: [
    ['CopperWeapons', 'FlintWeapons'],
    ['BronzeWeapons', 'JadeWeapons'],
    ['IronWeapons', 'ObsidianWeapons'],
    // Tier 4 exists only for Thor, whose armory researches one step past
    // everyone else's Iron.
    ['DwarvenWeapons']
  ],
  armor: [
    ['CopperArmor', 'FeatheredArmor'],
    ['BronzeArmor', 'CeremonialArmor'],
    ['IronArmor', 'SacredArmor'],
    ['MeteoricIronArmor']
  ],
  shields: [
    ['CopperShields', 'FeatheredShields'],
    ['BronzeShields', 'CeremonialShields'],
    ['IronShields', 'SacredShields'],
    ['DragonscaleShields']
  ],
  ballistics: [['Ballistics']],
  pitch: [['BurningPitch']],
  towncenter: [['FortifiedTownCenter']],
  gold: [['Pickaxe'], ['ShaftMine'], ['Quarry']],
  wood: [['HandAxe'], ['BowSaw'], ['Carpenters']],
  farm: [['Plow'], ['Irrigation'], ['FloodControl']]
}

/** The tracked upgrade techs out of `gameplay\techtree.xml.XMB`, flat with line+tier. */
function readUpgrades(archive, strings) {
  const entry = findEntry(archive, /gameplay.techtree\.xml\.XMB$/i)
  const { root } = parseXmb(readEntry(archive, entry))
  if (root.tag !== 'techtree') throw new Error(`expected a <techtree> root, got <${root.tag}>`)
  const techs = root.kids.filter((k) => k.tag === 'tech')
  // The tech id rule (see UPGRADE_LINES above): no-orderhint entries in file
  // order, then the hinted ones appended sorted by hint asc + file order.
  const plain = techs.filter((t) => t.attrs.orderhint === undefined)
  const hinted = techs
    .map((t, filePos) => ({ t, filePos }))
    .filter((x) => x.t.attrs.orderhint !== undefined)
    .sort((p, q) => Number(p.t.attrs.orderhint) - Number(q.t.attrs.orderhint) || p.filePos - q.filePos)
    .map((x) => x.t)
  const byName = new Map([...plain, ...hinted].map((t, id) => [t.attrs.name, { tech: t, index: id }]))

  // God locks, derived from the data rather than hand-kept. Every tracked
  // tech defaults to UNOBTAINABLE and is switched on by other techs'
  // `TechStatus obtainable` effects; a tech is god-LOCKED only when EVERY
  // tech that switches it on belongs to one god's age ladder
  // (`<Age><God>`, e.g. ArchaicAgeThor for the Dwarven tier). A mere
  // mention is not enough — Thor's age tech also enables the regular tiers
  // he merely gets early, and Gaia's enables Plow early with discounts, but
  // those techs have OTHER unlockers too, so they stay unlocked here.
  const wanted = new Set(Object.values(UPGRADE_LINES).flatMap((tiers) => tiers.flat()))
  const unlockers = new Map() // tech name -> [unlocking tech names]
  for (const t of techs) {
    const effects = t.kids.find((k) => k.tag === 'effects')
    for (const e of effects?.kids ?? []) {
      if (e.attrs?.type !== 'TechStatus' || e.attrs?.status?.toLowerCase() !== 'obtainable') continue
      const names = [
        ...e.kids.filter((k) => k.tag === 'target').map((k) => (k.value ?? '').trim()),
        (e.value ?? '').trim()
      ]
      for (const n of names) {
        if (!wanted.has(n)) continue
        if (!unlockers.has(n)) unlockers.set(n, [])
        unlockers.get(n).push(t.attrs.name)
      }
    }
  }
  const godOf = new Map()
  for (const [name, by] of unlockers) {
    const gods = new Set(
      by.map((u) => /^(?:Archaic|Classical|Heroic|Mythic|Wonder)Age(\w+)$/.exec(u)?.[1] ?? null)
    )
    if (!gods.has(null) && gods.size === 1) godOf.set(name, [...gods][0])
  }

  const out = []
  for (const [line, tiers] of Object.entries(UPGRADE_LINES)) {
    tiers.forEach((names, i) => {
      for (const name of names) {
        const hit = byName.get(name)
        // A missing tech means a patch renamed it; a silently thinner
        // upgrades panel would be the failure nobody notices.
        if (!hit) throw new Error(`upgrade tech ${name} is not in the tech tree — renamed by a patch?`)
        const displayName = firstText(hit.tech, 'displaynameid')
        const label = displayName ? strings.get(displayName) : undefined
        const description = rolloverText(hit.tech, strings)
        const icon = firstText(hit.tech, 'icon')
        out.push({
          index: hit.index,
          name,
          line,
          tier: i + 1,
          ...(label ? { label } : {}),
          ...(displayName ? { displayName } : {}),
          ...(description ? { description } : {}),
          ...(rolloverKey(hit.tech) ? { rolloverId: rolloverKey(hit.tech) } : {}),
          ...(icon ? { icon } : {}),
          ...(godOf.has(name) ? { god: godOf.get(name) } : {})
        })
      }
    })
  }

  // The relic techs. Every relic's power is a tech named `Relic<Name>` that
  // the game researches for a player when the relic is garrisoned in their
  // temple — so a player's ACTIVE Relic* techs are exactly the relics they
  // hold, which is what the overlay's relic tooltip shows. Real relics are
  // told from same-prefixed support techs (RelicMonkeyRespawn, which
  // respawns the Skulls of the Cercopes monkeys) by their localised name:
  // every relic has a STR_RLC_TECH_* displaynameid, support techs have none.
  const relics = []
  for (const [name, { tech, index }] of byName) {
    if (!name.startsWith('Relic')) continue
    const displayName = firstText(tech, 'displaynameid')
    if (!displayName) continue
    const label = strings.get(displayName)
    // The bonus text the game shows on the relic's own rollover
    // (`STR_RLC_TECH_*_LR`, e.g. "Provides a small trickle of Favor.") —
    // what the overlay's relic tooltip displays under the name.
    const description = rolloverText(tech, strings)
    const icon = firstText(tech, 'icon')
    relics.push({
      index,
      name,
      ...(label ? { label } : {}),
      displayName,
      ...(description ? { description } : {}),
      ...(rolloverKey(tech) ? { rolloverId: rolloverKey(tech) } : {}),
      ...(icon ? { icon } : {})
    })
  }
  relics.sort((a, b) => a.index - b.index)

  // Every RESEARCHABLE tech, for the overlay's research queue: anything a
  // player can put in a building's queue and watch tick — armory and
  // economy upgrades, unit-line upgrades (Medium Infantry), god techs, the
  // age-ups (ClassicalAgeAthena, 60 research points). "Researchable" is
  // the game's own data: a positive `researchpoints` (the research time in
  // seconds at base speed), a localised name and an icon. Relic techs, god
  // powers' backing techs and the hidden system techs have no research
  // time and drop out here; the queue reads a tech in flight by id and
  // names it from this list, so a tech absent here is simply not shown.
  const researches = []
  for (const [name, { tech, index }] of byName) {
    const points = Number(firstText(tech, 'researchpoints') ?? 0)
    const displayName = firstText(tech, 'displaynameid')
    if (!(points > 0) || !displayName) continue
    // Civ-flavoured art variants (`<icon culture="norse">`) exist for a
    // few techs; the plain entry is the one every civ's queue can show.
    const iconNode = tech.kids.find((k) => k.tag === 'icon' && !k.attrs?.culture) ?? tech.kids.find((k) => k.tag === 'icon')
    const icon = iconNode?.value?.trim()
    if (!icon) continue
    const label = strings.get(displayName)
    // The game's own rollover text — what the tech does ("Hoplites +10%
    // hit points and attack.") — shown under the name in the queue's
    // tooltip, as the relics' is.
    const description = rolloverText(tech, strings)
    const cost = {}
    for (const kid of tech.kids) {
      if (kid.tag !== 'cost') continue
      const key = Object.keys(RESOURCES).find((r) => RESOURCES[r] === kid.attrs?.resourcetype)
      const n = Number(kid.value)
      if (key && n > 0) cost[key] = n
    }
    researches.push({
      index,
      name,
      ...(label ? { label } : {}),
      displayName,
      ...(description ? { description } : {}),
      ...(rolloverKey(tech) ? { rolloverId: rolloverKey(tech) } : {}),
      icon,
      researchPoints: points,
      ...(Object.keys(cost).length ? { cost } : {})
    })
  }
  researches.sort((a, b) => a.index - b.index)

  return { upgrades: out, relics, researches }
}

/**
 * The game's own localised unit names, from the English string table —
 * `strings\English\string_table.txt` inside Data.bar, a UTF-8 file of
 * `ID = "KEY" ; Str = "VALUE"` lines. Every proto's `displaynameid` is a key
 * into it, and every one the current build ships resolves.
 */
function readStringTable(archive) {
  const entry = findEntry(archive, /strings.English.string_table\.txt$/i)
  const text = readEntry(archive, entry).toString('utf8')
  const map = new Map()
  for (const m of text.matchAll(/^ID\s*=\s*"([^"]+)"\s*;\s*Str\s*=\s*"([^"]*)"/gm)) map.set(m[1], m[2])
  if (map.size === 0) throw new Error('string table parsed to nothing — has its format changed?')
  return map
}

function main() {
  const [gameDir, outFile] = process.argv.slice(2)
  if (!gameDir || !outFile) {
    console.error('usage: node tools/proto/extract-protos.cjs "<game dir>" <out.json>')
    process.exit(2)
  }
  const archive = path.join(gameDir, 'data', 'Data.bar')
  const strings = readStringTable(archive)
  const entry = findEntry(archive, /gameplay.proto\.xml\.XMB$/i)
  const { root } = parseXmb(readEntry(archive, entry))
  if (root.tag !== 'proto') throw new Error(`expected a <proto> root, got <${root.tag}>`)

  const all = root.kids.filter((k) => k.tag === 'unit')

  const describe = (unit, index) => {
    const types = taxonomy(unit)
    const cost = costs(unit)
    const pop = firstNumber(unit, 'populationcount')
    const displayName = firstText(unit, 'displaynameid')
    // The name a player would use, resolved from the string table. Kept
    // separate from `name` (the proto identifier): the identifier is what
    // anchors, docs and diagnostics all speak in.
    const label = displayName ? strings.get(displayName) : undefined
    const icon = firstText(unit, 'icon')
    // The game's own markers for units a player cannot command: summoned
    // autonomous units (Fimbulwinter and Shrine of the Hunt wolves, the
    // Serpents, Coatlicue's anaconda) wear NotCommandable, and the Asura's
    // orbiting fire balls wear NotSelectable — a unit that cannot even be
    // selected cannot be commanded either. The composition strip drops
    // these: they are army VALUE nobody spent and army the player does not
    // steer.
    const flags = unit.kids.filter((k) => k.tag === 'flag').map((k) => k.value)
    const uncontrollable = flags.includes('NotCommandable') || flags.includes('NotSelectable')
    return {
      ...(index !== null ? { index } : {}),
      name: unit.attrs.name ?? 'unnamed',
      ...(label ? { label } : {}),
      ...(Object.keys(cost).length ? { cost } : {}),
      ...(pop ? { pop } : {}),
      ...(displayName ? { displayName } : {}),
      ...(icon ? { icon } : {}),
      // `MilitaryUnit` is the game's own tag, and it is what army value sums
      // over. `CountsTowardMilitaryScore` is kept beside it because the two
      // disagree on some units and the score field we already read follows
      // the latter.
      military: types.includes('MilitaryUnit'),
      countsTowardMilitaryScore: types.includes('CountsTowardMilitaryScore'),
      building: types.includes('Building'),
      ...(uncontrollable ? { uncontrollable: true } : {}),
      ...(attacks(unit) ? { attacks: true } : {}),
      types
    }
  }

  const { ordered, skipped } = protoOrder(all)
  const units = ordered.map(({ id, unit }) => describe(unit, id))
  // Entries the numbering passes over — kept so the data is not lost and the
  // count still reconciles against the file.
  const unnumbered = skipped.map((unit) => describe(unit, null))
  const appendedFrom = units[units.length - 1].index - (all.filter(isAppended).length - 1)

  const table = {
    schemaVersion: 1,
    source: {
      archive,
      entry: entry.name,
      // Sized rather than hashed: enough to tell one patch's data from
      // another's when someone asks which dump a table came from.
      entryBytes: entry.size,
      generatedAt: new Date().toISOString()
    },
    idMapping: {
      status: 'verified',
      verifiedAgainstBuild: '100.19.x',
      appendedFrom,
      note:
        'Protos are numbered in two runs: <unit> entries with no orderhint attribute in file order, then the order-hinted entries appended after a one-id gap, sorted by orderhint ascending then file order. The in-place run gains five unexplained ids immediately before the Japanese roster and five entries after it take none (JAPANESE_SHIFT in the extractor) — measured live: Samurai 1313, Onmyoji 1325, Oni 1335. Also confirmed live: Hamadryad 1483, VillagerAztec 1527, TreePalmMexican 1657, plus the Greek/Atlantean/Norse/Chinese anchors below 1000.'
    },
    unitCount: units.length,
    units,
    unnumbered,
    // The tracked upgrade techs and the relic techs from the tech tree, for
    // the overlay's upgrades panel and relic tooltip. Indices are the game's
    // own tech ids under the verified tech id rule — see UPGRADE_LINES.
    ...readUpgrades(archive, strings)
  }

  fs.mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true })
  fs.writeFileSync(outFile, JSON.stringify(table, null, 1))

  const military = units.filter((u) => u.military)
  const priced = military.filter((u) => u.cost)
  console.log(`${units.length} protos -> ${outFile}`)
  console.log(`  military: ${military.length} (${priced.length} with a cost)`)
  console.log(
    `  localised labels: ${units.filter((u) => u.label).length} (${military.filter((u) => u.label).length} of the military)`
  )
  console.log(`  buildings: ${units.filter((u) => u.building).length} (${units.filter((u) => u.building && u.attacks).length} that attack)`)
  console.log(
    `  upgrade techs: ${table.upgrades.length} (${table.upgrades.filter((t) => t.label).length} labelled), e.g. ` +
      table.upgrades
        .filter((t) => (t.tier === 2 && t.line === 'shields') || t.line === 'ballistics' || (t.tier === 3 && t.line === 'gold'))
        .map((t) => `${t.name}=${t.index}`)
        .join(' ')
  )
  console.log(
    `  relic techs: ${table.relics.length} (${table.relics.filter((t) => t.label).length} labelled), e.g. ` +
      table.relics
        .slice(0, 2)
        .map((t) => `${t.name}=${t.index}`)
        .join(' ')
  )
  console.log(
    `  researchable techs: ${table.researches.length} (${table.researches.filter((t) => t.label).length} labelled), e.g. ` +
      table.researches
        .filter((t) => ['MediumInfantry', 'ClassicalAgeAthena', 'Husbandry'].includes(t.name))
        .map((t) => `${t.name}=${t.index}`)
        .join(' ')
  )
  console.log(`  in-place ids 0..${appendedFrom - 2}, appended ${appendedFrom}..${units[units.length - 1].index}`)
  // Spot check against the ids the live dumps confirmed. Looked up BY ID, not
  // by array position: the ids are not dense (there is a gap at the seam), so
  // indexing the array misplaces everything after it.
  const byId = new Map(units.map((u) => [u.index, u.name]))
  for (const [id, expect] of [
    [54, 'VillagerGreek'],
    [251, 'VillagerAtlantean'],
    [568, 'TreeOak'],
    [946, 'KuafuHero'],
    [977, 'QiLin'],
    [1308, 'VillagerJapanese'],
    [1313, 'Samurai'],
    [1335, 'Oni'],
    [1483, 'Hamadryad'],
    [1527, 'VillagerAztec'],
    [1657, 'TreePalmMexican']
  ]) {
    const got = byId.get(id)
    console.log(`  id ${String(id).padStart(4)}: ${got}${got === expect ? ' ✓' : `  ! expected ${expect}`}`)
  }
}

main()
