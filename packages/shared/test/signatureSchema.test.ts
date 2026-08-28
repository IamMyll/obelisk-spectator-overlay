import { describe, expect, it } from 'vitest'
import { prettyProtoName } from '../src/protoTable'

describe('prettyProtoName', () => {
  it('splits CamelCase proto names into words', () => {
    expect(prettyProtoName('YumiHorseArcher')).toBe('Yumi Horse Archer')
    expect(prettyProtoName('VillagerAtlanteanHero')).toBe('Villager Atlantean Hero')
    expect(prettyProtoName('ChuKoNu')).toBe('Chu Ko Nu')
    expect(prettyProtoName('QiLin')).toBe('Qi Lin')
    expect(prettyProtoName('Hoplite')).toBe('Hoplite')
  })

  it('keeps capital runs together and separates digits', () => {
    expect(prettyProtoName('ProjectileUFOLazer')).toBe('Projectile UFO Lazer')
    expect(prettyProtoName('MineGoldMidas099')).toBe('Mine Gold Midas 099')
  })
})
import { parseSignatureFile } from '../src'
import retoldDraft from '../../../signatures/retold-draft.json'

const validFile = {
  schemaVersion: 1,
  game: { exeName: 'AoMRT_s.exe', buildVersion: '17.5.121' },
  signatures: {
    worldBase: {
      pattern: '48 8B 05 ?? ?? ?? ?? 48 8B 4C 24 20',
      resolve: { kind: 'rip-relative', dispOffset: 3, instrLen: 7 }
    },
    scoreTable: {
      pattern: 'DE AD BE EF',
      resolve: { kind: 'match' }
    }
  },
  chains: {
    playerArray: { base: 'worldBase', offsets: ['0x8', '0x110'] },
    matchTime: { base: 'worldBase', offsets: ['0x40'] }
  },
  structs: {
    player: {
      stride: '0x1000',
      fields: {
        food: { offset: '0x50', type: 'f32' },
        wood: { offset: '0x54', type: 'f32' },
        gold: { offset: '0x58', type: 'f32' },
        favor: { offset: '0x5c', type: 'f32' },
        pop: { offset: '0x70', type: 'u32' },
        popCap: { offset: '0x74', type: 'u32' },
        age: { offset: '0x80', type: 'u32' },
        name: { offset: '0x100', type: 'utf16', maxLen: 32 }
      }
    }
  },
  bindings: {
    playerArray: { chain: 'playerArray', struct: 'player', maxPlayers: 8 },
    matchTime: { chain: 'matchTime', type: 'f64' }
  }
}

describe('signatureFileSchema', () => {
  it('accepts a valid file and applies defaults', () => {
    const parsed = parseSignatureFile(validFile)
    expect(parsed.signatures['worldBase']!.expectUnique).toBe(true)
    expect(parsed.bindings.playerArray.skipGaia).toBe(true)
    expect(parsed.chains['playerArray']!.finalIsAddress).toBe(true)
    // Configs that predate pointer-table support must stay inline.
    expect(parsed.bindings.playerArray.element).toBe('inline')
    expect(parsed.bindings.playerArray.slotStride).toBe('0x8')
    expect(parsed.bindings.playerArray.recordOffset).toBe('0x0')
  })

  it('accepts a pointer-table player array', () => {
    const file = structuredClone(validFile)
    Object.assign(file.bindings.playerArray, {
      element: 'pointer',
      slotStride: '0x10',
      recordOffset: '0x20'
    })
    const parsed = parseSignatureFile(file)
    expect(parsed.bindings.playerArray.element).toBe('pointer')
    expect(parsed.bindings.playerArray.slotStride).toBe('0x10')
    expect(parsed.bindings.playerArray.recordOffset).toBe('0x20')
  })

  it('rejects malformed AOB patterns', () => {
    const bad = structuredClone(validFile) as Record<string, unknown>
    ;(bad as typeof validFile).signatures.worldBase.pattern = '48 8B ZZ'
    expect(() => parseSignatureFile(bad)).toThrow()
  })

  it('rejects non-hex chain offsets', () => {
    const bad = structuredClone(validFile) as typeof validFile
    bad.chains.playerArray.offsets = ['8']
    expect(() => parseSignatureFile(bad)).toThrow()
  })

  it('rejects unknown schema versions', () => {
    const bad = { ...structuredClone(validFile), schemaVersion: 2 }
    expect(() => parseSignatureFile(bad)).toThrow()
  })

  it('round-trips through JSON', () => {
    const parsed = parseSignatureFile(validFile)
    expect(parseSignatureFile(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed)
  })

  it('accepts a module-offset signature with no pattern', () => {
    const file = structuredClone(validFile) as Record<string, unknown>
    ;(file as typeof validFile).signatures = {
      worldBase: { resolve: { kind: 'module-offset', offset: '0x36010' } }
    } as never
    const parsed = parseSignatureFile(file)
    expect(parsed.signatures['worldBase']!.resolve).toEqual({ kind: 'module-offset', offset: '0x36010' })
  })

  it('requires a pattern for every scanning resolve kind', () => {
    const file = structuredClone(validFile) as Record<string, unknown>
    ;(file as typeof validFile).signatures = {
      worldBase: { resolve: { kind: 'match' } }
    } as never
    expect(() => parseSignatureFile(file)).toThrow()
  })

  it('carries offset provenance', () => {
    const file = structuredClone(validFile)
    Object.assign(file.signatures.worldBase, { discoveredBy: 'manual', confidence: 0.9 })
    const parsed = parseSignatureFile(file)
    expect(parsed.signatures['worldBase']!.discoveredBy).toBe('manual')
    expect(parsed.signatures['worldBase']!.confidence).toBe(0.9)
  })

  it('rejects a join or slotField outside a vtable-scan binding', () => {
    // Only the vtable-scan path can locate a second class, so allowing these
    // elsewhere would let a config silently drop half its fields.
    const file = structuredClone(validFile) as Record<string, unknown>
    const bindings = file.bindings as { playerArray: Record<string, unknown> }
    bindings.playerArray.join = { struct: 'hud', vtable: 'v', on: ['pop'] }
    expect(() => parseSignatureFile(file)).toThrow()
  })

  it('validates the shipped Retold config, ages included', () => {
    // The real config is the thing that actually has to load; a fixture
    // passing while it fails would be the wrong test.
    const parsed = parseSignatureFile(retoldDraft)
    const binding = parsed.bindings.playerArray
    // Rows are the game's own player numbers, not address order.
    expect(binding.slotField).toBe('playerNumber')
    expect(binding.skipGaia).toBe(true)
    // Both join keys are required: sharing a population is ordinary, sharing
    // a population and a cap is what identifies a player.
    expect(binding.join?.on).toEqual(['pop', 'popCap'])
    expect(parsed.structs['player']!.fields['age']!.offset).toBe('0x20')
    // Every field the join promises must exist on both sides of it.
    for (const key of binding.join!.on) {
      expect(parsed.structs['player']!.fields[key]).toBeDefined()
      expect(parsed.structs[binding.join!.struct]!.fields[key]).toBeDefined()
    }
    // The kill-counts route must survive the parse (zod strips unknown keys,
    // and a stripped binding silently reads no kills at all) and point at a
    // signature the file actually declares.
    const kills = parsed.bindings.killCounts!
    expect(kills).toBeDefined()
    expect(parsed.signatures[kills.registry]).toBeDefined()
    expect(kills.entries).toBeGreaterThanOrEqual(1758)
    // The observer gate must survive the parse: zod strips unknown keys, and
    // a stripped gate does not fail loudly — it silently removes the only
    // thing keeping this tool from showing a player the opponent's economy.
    const gate = parsed.bindings.observerGate!
    expect(gate).toBeDefined()
    expect(parsed.chains[gate.chain]).toBeDefined()
    // Observing (10) and replay (11) only; the three playing states never.
    expect(gate.allowStates).toEqual([10, 11])
    for (const playing of [7, 8, 9]) {
      expect(gate.allowStates).not.toContain(playing)
    }
    // The tech-status route likewise: it must survive the parse, point at a
    // declared chain, and carry all 33 tracked techs — the ids verified
    // 1455/1455 against the game's own name table (tools/proto/README.md).
    const techs = parsed.bindings.techStatus!
    expect(techs).toBeDefined()
    expect(parsed.chains[techs.chain]).toBeDefined()
    // 33 tracked upgrade techs plus the 114 relic techs (the relic tooltip).
    expect(techs.techIds).toHaveLength(147)
    expect(techs.expectedCount).toBe(1455)
    for (const anchor of [208, 349, 352, 380, 389, 390, 833, 841]) {
      expect(techs.techIds).toContain(anchor)
    }
    // Relic anchors: the first (Ankh of Ra) and last (Treasure of
    // Mexicaltzingo) relic tech ids on this build.
    for (const anchor of [402, 874]) {
      expect(techs.techIds).toContain(anchor)
    }
    // Research progress must survive the parse too — zod strips unknown keys,
    // so an undeclared progressOffset would silently kill the radial wipe.
    expect(techs.progressOffset).toBe('0x5C')
  })

  it('still accepts the legacy autocalibrate provenance value', () => {
    // The automatic discovery tool is gone, but configs it produced must keep
    // loading rather than failing validation.
    const file = structuredClone(validFile)
    Object.assign(file.signatures.worldBase, { discoveredBy: 'autocalibrate', confidence: 0.8 })
    expect(parseSignatureFile(file).signatures['worldBase']!.discoveredBy).toBe('autocalibrate')
  })
})
