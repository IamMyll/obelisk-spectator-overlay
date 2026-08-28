import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ProtoTableLoader } from '../src/main/config/protoTableLoader'

let root: string
let bundled: string
let user: string

const table = (name: string, index: number, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    schemaVersion: 1,
    units: [{ index, name, cost: { food: 50, gold: 40 }, military: true }],
    ...extra
  })

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'obelisk-protos-'))
  bundled = join(root, 'bundled')
  user = join(root, 'user')
  mkdirSync(bundled, { recursive: true })
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('ProtoTableLoader', () => {
  it('reports nothing when no table is installed', () => {
    const loader = new ProtoTableLoader(join(root, 'missing'), join(root, 'also-missing'))
    expect(loader.load()).toBeNull()
    expect(loader.clientTable).toBeNull()
    expect(loader.byId.size).toBe(0)
  })

  it('loads a bundled table and indexes it by proto id', () => {
    writeFileSync(join(bundled, 'retold.json'), table('Hoplite', 10))
    const loader = new ProtoTableLoader(bundled, user)
    expect(loader.byId.get(10)?.name).toBe('Hoplite')
    expect(loader.clientTable?.units['10']?.value).toBe(90)
  })

  it('lets a user-dir table win, so a post-patch fix needs no reinstall', () => {
    writeFileSync(join(bundled, 'retold.json'), table('Hoplite', 10))
    mkdirSync(user, { recursive: true })
    writeFileSync(join(user, 'retold.json'), table('Hoplite', 42))
    const loader = new ProtoTableLoader(bundled, user)
    expect(loader.byId.has(42)).toBe(true)
    expect(loader.byId.has(10)).toBe(false)
  })

  it('falls through a corrupt table to a valid one instead of failing outright', () => {
    mkdirSync(user, { recursive: true })
    writeFileSync(join(user, 'broken.json'), '{ not json')
    writeFileSync(join(bundled, 'retold.json'), table('Hoplite', 10))
    const loader = new ProtoTableLoader(bundled, user)
    expect(loader.byId.get(10)?.name).toBe('Hoplite')
  })

  it('defaults the id mapping to provisional when the file does not say', () => {
    writeFileSync(join(bundled, 'retold.json'), table('Hoplite', 10))
    expect(new ProtoTableLoader(bundled, user).clientTable?.idMapping.status).toBe('provisional')
  })

  it('carries a verified mapping through when one is declared', () => {
    writeFileSync(
      join(bundled, 'retold.json'),
      table('Hoplite', 10, { idMapping: { status: 'verified', verifiedAgainstBuild: '100.19.17020.0' } })
    )
    const mapping = new ProtoTableLoader(bundled, user).clientTable?.idMapping
    expect(mapping?.status).toBe('verified')
    expect(mapping?.verifiedAgainstBuild).toBe('100.19.17020.0')
  })

  it('lists every discovered table for the diagnostics view', () => {
    writeFileSync(join(bundled, 'retold.json'), table('Hoplite', 10))
    mkdirSync(user, { recursive: true })
    writeFileSync(join(user, 'patched.json'), table('Hoplite', 42))
    const listed = new ProtoTableLoader(bundled, user).listAvailable()
    expect(listed.map((l) => l.source)).toEqual(['user', 'bundled'])
    expect(listed.every((l) => l.unitCount === 1)).toBe(true)
  })
})

// The table is not in the repository: `pnpm extract:assets` regenerates it
// from the local game install (tools/assets/extract-all.cjs). Without the
// game these checks have nothing to check and skip, like the Rust
// end-to-end test does without its binaries.
const shippedTable = new URL('../../../protos/retold-current.json', import.meta.url)
const haveTable = existsSync(shippedTable)

describe.skipIf(!haveTable)('the shipped table', () => {
  it('parses, and prices a known unit', async () => {
    // Guards the real data file against a regeneration that changes shape.
    const { parseProtoTable, unitValue } = await import('@obelisk/shared')
    const raw = (await import('../../../protos/retold-current.json')).default
    const parsed = parseProtoTable(raw)
    expect(parsed.units.length).toBeGreaterThan(1000)
    const hoplite = parsed.units.find((u) => u.name === 'Hoplite')
    expect(hoplite?.military).toBe(true)
    expect(unitValue(hoplite!)).toBeGreaterThan(0)
    // Labels come from the game's own string table, not from splitting the
    // identifier — which is visible where the two disagree.
    expect(parsed.units.find((u) => u.name === 'YumiHorseArcher')?.label).toBe('Yumi Horse Archer')
    expect(parsed.units.find((u) => u.name === 'NezhaYouth')?.label).toBe('Nezha (Hero)')
    expect(parsed.units.find((u) => u.name === 'VillagerAtlantean')?.label).toBe('Citizen')
    // Buildings must be classified, or the drawer fills with houses.
    expect(parsed.units.some((u) => u.building)).toBe(true)
  })

  /**
   * Ground truth from paused replays on build 100.19.x: these proto ids were
   * read out of live unit registries and identified by decoding whole player
   * inventories — a Greek, an Atlantean, a Norse and an Aztec army, plus the
   * Gaia nature of two maps. If a regeneration moves any of them the id rule
   * has changed, and every unit name and army value on the overlay is wrong.
   * That is worth failing a build over: it is a silent failure otherwise,
   * since wrong names still look like names.
   */
  it('keeps the proto ids confirmed against the live game', async () => {
    const { parseProtoTable } = await import('@obelisk/shared')
    const parsed = parseProtoTable((await import('../../../protos/retold-current.json')).default)
    const byId = new Map(parsed.units.map((u) => [u.index, u.name]))
    const anchors: Record<number, string> = {
      // --- the in-place run ---
      54: 'VillagerGreek',
      58: 'Hoplite',
      59: 'Toxotes',
      179: 'VillagerDwarf', // ground-truthed separately, on a Norse player
      251: 'VillagerAtlantean',
      252: 'VillagerAtlanteanHero',
      254: 'Oracle',
      531: 'Boar',
      537: 'Deer',
      567: 'TreeMarsh',
      568: 'TreeOak',
      571: 'TreeOlive',
      945: 'Kuafu', // ground-truthed separately, on a Chinese player
      946: 'KuafuHero',
      953: 'ChuKoNu', // editor spawn: the in-place run is still exact here
      977: 'QiLin',
      // --- the Japanese roster, uniformly five higher than file order ---
      1308: 'VillagerJapanese',
      1313: 'Samurai',
      1325: 'Onmyoji',
      1327: 'Kitsune',
      1335: 'Oni',
      // --- the appended run: the whole Aztec roster lives here ---
      1483: 'Hamadryad', // spawned in the editor: fixes the block's direction
      1527: 'VillagerAztec',
      1529: 'QuimichinSpy',
      1530: 'TlamanihSpearman',
      1531: 'TequihuaArcher',
      1538: 'WarriorPriest',
      1551: 'Maquizcoatl',
      1563: 'LargeScorpion',
      1572: 'Calpulli',
      1576: 'WarHut',
      1653: 'Tapir',
      1655: 'Turkey',
      1657: 'TreePalmMexican',
      1659: 'TreeYucca'
    }
    for (const [id, name] of Object.entries(anchors)) expect([id, byId.get(Number(id))]).toEqual([id, name])
    expect(parsed.idMapping.status).toBe('verified')
  })

  it('leaves exactly the ids the live game leaves unused', async () => {
    const { parseProtoTable } = await import('@obelisk/shared')
    const parsed = parseProtoTable((await import('../../../protos/retold-current.json')).default)
    const ids = new Set(parsed.units.map((u) => u.index))
    expect(ids.size).toBe(parsed.units.length) // no id used twice
    const missing: number[] = []
    for (let i = 0; i < Math.max(...ids); i++) if (!ids.has(i)) missing.push(i)
    // 1303..1307: five ids the game has and proto.xml cannot account for,
    // sitting immediately before the Japanese roster — measured, not chosen.
    // 1469: the seam. Hamadryad reads 1483 live, and the appended block's
    // 14th entry is 1483 only if the block starts one past the run's end.
    expect(missing).toEqual([1303, 1304, 1305, 1306, 1307, 1469])
    // Five entries pay that shift back and take no id; they are Japanese
    // scenery, so nothing a player can own is affected.
    expect(parsed.unnumbered).toHaveLength(5)
  })

  it('carries the upgrade lines: armory (both sets), ballistics, the economy and the town center', async () => {
    const { parseProtoTable } = await import('@obelisk/shared')
    const parsed = parseProtoTable((await import('../../../protos/retold-current.json')).default)
    // Armory: three lines × (three tiers × two sets + Thor's fourth tier),
    // plus Ballistics, plus three economy lines of three shared tiers, plus
    // Burning Pitch and Fortified Town Center. A patch renaming a tech
    // makes the extractor throw rather than thin this out silently, so a
    // shorter list here means a hand-edited table.
    expect(parsed.upgrades).toHaveLength(33)
    for (const line of ['weapons', 'armor', 'shields'] as const) {
      expect(parsed.upgrades.filter((t) => t.line === line)).toHaveLength(7)
    }
    for (const line of ['gold', 'wood', 'farm'] as const) {
      expect(parsed.upgrades.filter((t) => t.line === line)).toHaveLength(3)
    }
    expect(parsed.upgrades.filter((t) => t.line === 'ballistics')).toHaveLength(1)
    expect(parsed.upgrades.filter((t) => t.line === 'towncenter')).toHaveLength(1)
    expect(parsed.upgrades.filter((t) => t.line === 'pitch')).toHaveLength(1)
    const bronzeShields = parsed.upgrades.find((t) => t.name === 'BronzeShields')!
    expect(bronzeShields.line).toBe('shields')
    expect(bronzeShields.tier).toBe(2)
    expect(bronzeShields.label).toBe('Bronze Shields')
    // Tech id anchors, ground-truthed against the game's own id-ordered tech
    // name table read from a live process (all 1455 ids matched exactly).
    // A regeneration that moves any of these has broken the tech id rule.
    for (const [name, id] of [
      ['DwarvenWeapons', 208],
      ['DragonscaleShields', 210],
      ['FortifiedTownCenter', 349],
      ['Plow', 352],
      ['BurningPitch', 389],
      ['Quarry', 360],
      ['CopperWeapons', 380],
      ['IronShields', 388],
      ['Ballistics', 390],
      ['FlintWeapons', 833],
      ['SacredShields', 841]
    ] as const) {
      expect(parsed.upgrades.find((t) => t.name === name)?.index).toBe(id)
    }
    // The relic techs, which the relic tooltip reads a player's active
    // Relic* techs back through. All real relics carry the game's localised
    // name; the same-prefixed support tech (RelicMonkeyRespawn) has none
    // and must be excluded, or a phantom "relic" appears in tooltips.
    expect(parsed.relics).toHaveLength(114)
    expect(parsed.relics.every((r) => r.label)).toBe(true)
    expect(parsed.relics.find((r) => r.name === 'RelicAnkhofRa')).toMatchObject({
      index: 402,
      label: 'Ankh of Ra',
      // The game's own rollover text — the relic pill's tooltip body.
      description: 'Provides a small trickle of Favor.'
    })
    expect(parsed.relics.find((r) => r.name === 'RelicTreasureOfMexicaltzingo')?.index).toBe(874)
    expect(parsed.relics.find((r) => r.name === 'RelicMonkeyRespawn')).toBeUndefined()
    // Every relic must carry its bonus text and art path: a tooltip with a
    // name but no body reads as a broken feature on stream.
    expect(parsed.relics.every((r) => r.description && r.icon)).toBe(true)
    // The Aztec set parallels the shared one tier for tier.
    expect(parsed.upgrades.find((t) => t.name === 'SacredShields')?.tier).toBe(3)
    expect(parsed.upgrades.find((t) => t.name === 'FlintWeapons')?.tier).toBe(1)
    // Thor's armory alone goes one tier past Iron, and the extractor derives
    // the lock from the tech tree (only Thor's age ladder unlocks these), so
    // the overlay can show every other civ a /3 denominator.
    expect(parsed.upgrades.find((t) => t.name === 'DwarvenWeapons')).toMatchObject({ line: 'weapons', tier: 4, god: 'Thor' })
    expect(parsed.upgrades.find((t) => t.name === 'MeteoricIronArmor')).toMatchObject({ line: 'armor', tier: 4, god: 'Thor' })
    expect(parsed.upgrades.find((t) => t.name === 'DragonscaleShields')).toMatchObject({ line: 'shields', tier: 4, god: 'Thor' })
    // The Aztec variant set is likewise derived as Aztec-only; the shared
    // set carries no lock at all.
    expect(parsed.upgrades.find((t) => t.name === 'FlintWeapons')?.god).toBe('Aztec')
    expect(parsed.upgrades.find((t) => t.name === 'CopperWeapons')?.god).toBeUndefined()
    expect(parsed.upgrades.find((t) => t.name === 'Pickaxe')?.god).toBeUndefined()
  })

  it('carries every researchable tech for the queue column, under the same ids', async () => {
    const { parseProtoTable } = await import('@obelisk/shared')
    const parsed = parseProtoTable((await import('../../../protos/retold-current.json')).default)
    // The game's own rule: a positive research time, a localised name and
    // an icon. 516 on this build; a big swing on regeneration means the
    // rule stopped matching the data, not that the game changed that much.
    expect(parsed.researches).toHaveLength(516)
    expect(parsed.researches.every((t) => t.label && t.icon && (t.researchPoints ?? 0) > 0)).toBe(true)
    // Same id space as the upgrades — the memory read is keyed by it.
    expect(parsed.researches.find((t) => t.name === 'CopperWeapons')?.index).toBe(380)
    expect(parsed.researches.find((t) => t.name === 'Ballistics')?.index).toBe(390)
    // The queue's reason to exist: techs the upgrades panel never shows.
    expect(parsed.researches.find((t) => t.name === 'MediumInfantry')).toMatchObject({
      index: 391,
      label: 'Medium Infantry',
      researchPoints: 20,
      cost: { food: 150, gold: 150 }
    })
    expect(parsed.researches.find((t) => t.name === 'ClassicalAgeAthena')).toMatchObject({ index: 42, researchPoints: 60 })
    // Relic techs and god powers have no research time and stay out.
    expect(parsed.researches.find((t) => t.name === 'RelicAnkhofRa')).toBeUndefined()
    // Sorted by id, so the client map is built in a stable order.
    expect(parsed.researches.map((t) => t.index)).toEqual([...parsed.researches.map((t) => t.index)].sort((a, b) => a - b))
    // The economy lines pin their game names and order.
    expect(parsed.upgrades.find((t) => t.name === 'Quarry')).toMatchObject({ line: 'gold', tier: 3, label: 'Quarry' })
    expect(parsed.upgrades.find((t) => t.name === 'HandAxe')).toMatchObject({ line: 'wood', tier: 1, label: 'Hand Axe' })
    expect(parsed.upgrades.find((t) => t.name === 'FloodControl')).toMatchObject({ line: 'farm', tier: 3 })
    expect(parsed.upgrades.find((t) => t.name === 'Ballistics')).toMatchObject({ line: 'ballistics', tier: 1 })
  })

  it('prices an Aztec army, which it could not before the appended run was found', async () => {
    const { parseProtoTable, indexProtoTable, valueArmy } = await import('@obelisk/shared')
    const parsed = parseProtoTable((await import('../../../protos/retold-current.json')).default)
    const byId = indexProtoTable(parsed)
    // The Aztec player's actual army from the replay: 3 spearmen, 1 archer.
    const { value, unknownUnits } = valueArmy({ 1530: 3, 1531: 1 }, byId)
    expect(unknownUnits).toBe(0)
    expect(value).toBeGreaterThan(0)
  })
})
