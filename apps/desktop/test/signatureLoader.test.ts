import { mkdtempSync, rmSync, writeFileSync, mkdirSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SignatureLoader } from '../src/main/config/signatureLoader'

let bundled: string
let user: string

function writeConfig(dir: string, name: string, exeName: string, buildVersion: string): void {
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, name),
    JSON.stringify({
      schemaVersion: 1,
      game: { exeName, buildVersion },
      signatures: { a: { pattern: 'AB CD', resolve: { kind: 'match' } } },
      chains: { c: { base: 'a', offsets: ['0x8'] } },
      structs: { player: { stride: '0x40', fields: { food: { offset: '0x0', type: 'f32' } } } },
      bindings: { playerArray: { chain: 'c', struct: 'player', maxPlayers: 2 } }
    }),
    'utf-8'
  )
}

/** Pin a file's mtime, so freshness ordering is deterministic in tests. */
function ageFile(dir: string, name: string, secondsAgo: number): void {
  const t = new Date(Date.now() - secondsAgo * 1000)
  utimesSync(join(dir, name), t, t)
}

beforeEach(() => {
  bundled = mkdtempSync(join(tmpdir(), 'obelisk-sig-bundled-'))
  user = mkdtempSync(join(tmpdir(), 'obelisk-sig-user-'))
})
afterEach(() => {
  rmSync(bundled, { recursive: true, force: true })
  rmSync(user, { recursive: true, force: true })
})

describe('SignatureLoader', () => {
  it('never selects a config belonging to a different exe', () => {
    writeConfig(bundled, 'test-target.json', 'test-target.exe', '0.1.0')
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadForBuild('17.5.121', 'AoMRT_s.exe')
    expect(res.file).toBeNull()
    expect(res.error).toContain('no signature config for AoMRT_s.exe')
  })

  it('never auto-selects an *.example.json template', () => {
    writeConfig(bundled, 'retold.example.json', 'AoMRT_s.exe', 'REPLACE-ME')
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadForBuild('17.5.121', 'AoMRT_s.exe')
    expect(res.file).toBeNull()
    // …but it is still listed, so calibrators can find it.
    expect(res.available.some((a) => a.isExample)).toBe(true)
  })

  it('prefers an exact build match', () => {
    writeConfig(bundled, 'old.json', 'AoMRT_s.exe', '17.4.0')
    writeConfig(bundled, 'current.json', 'AoMRT_s.exe', '17.5.121')
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadForBuild('17.5.121', 'AoMRT_s.exe')
    expect(res.file?.game.buildVersion).toBe('17.5.121')
    expect(res.error).toBeUndefined()
  })

  it('falls back to another config for the same exe and flags the mismatch', () => {
    writeConfig(bundled, 'old.json', 'AoMRT_s.exe', '17.4.0')
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadForBuild('17.9.999', 'AoMRT_s.exe')
    expect(res.file?.game.buildVersion).toBe('17.4.0')
    expect(res.error).toContain('no exact config')
  })

  it('the newest copy wins among equal build matches: a fresh drop-in beats the bundle', () => {
    writeConfig(bundled, 'b.json', 'AoMRT_s.exe', '17.5.121')
    writeConfig(user, 'u.json', 'AoMRT_s.exe', '17.5.121')
    ageFile(bundled, 'b.json', 3600)
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadForBuild('17.5.121', 'AoMRT_s.exe')
    expect(res.path).toContain(user)
  })

  it('an updated bundle beats a forgotten old drop-in for the same build', () => {
    writeConfig(bundled, 'b.json', 'AoMRT_s.exe', '17.5.121')
    writeConfig(user, 'u.json', 'AoMRT_s.exe', '17.5.121')
    ageFile(user, 'u.json', 3600)
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadForBuild('17.5.121', 'AoMRT_s.exe')
    expect(res.path).toContain(bundled)
  })

  it('build matching still outranks freshness: a newer config for the wrong build loses', () => {
    writeConfig(bundled, 'right.json', 'AoMRT_s.exe', '17.5.121')
    writeConfig(user, 'wrong.json', 'AoMRT_s.exe', '17.4.0')
    ageFile(bundled, 'right.json', 3600)
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadForBuild('17.5.121', 'AoMRT_s.exe')
    expect(res.file?.game.buildVersion).toBe('17.5.121')
  })

  it('loadPath serves the freshest same-named copy, not the literal path', () => {
    writeConfig(bundled, 'retold-draft.json', 'AoMRT_s.exe', '17.5.121')
    writeConfig(user, 'retold-draft.json', 'AoMRT_s.exe', '17.5.121')
    ageFile(user, 'retold-draft.json', 3600)
    const loader = new SignatureLoader(bundled, user)
    // The settings-pinned path is the stale user copy; the load must follow
    // the newer bundled one and report the path it actually used.
    const res = loader.loadPath(join(user, 'retold-draft.json'))
    expect(res.path).toBe(join(bundled, 'retold-draft.json'))
    expect(res.file).not.toBeNull()
  })

  it('loadPath keeps the explicit path when it is the newest copy', () => {
    writeConfig(bundled, 'retold-draft.json', 'AoMRT_s.exe', '17.5.121')
    writeConfig(user, 'retold-draft.json', 'AoMRT_s.exe', '17.5.121')
    ageFile(bundled, 'retold-draft.json', 3600)
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadPath(join(user, 'retold-draft.json'))
    expect(res.path).toBe(join(user, 'retold-draft.json'))
  })

  it('loadPath recovers a missing pinned file through a same-named copy elsewhere', () => {
    writeConfig(bundled, 'retold-draft.json', 'AoMRT_s.exe', '17.5.121')
    const loader = new SignatureLoader(bundled, user)
    const res = loader.loadPath(join(user, 'retold-draft.json'))
    expect(res.path).toBe(join(bundled, 'retold-draft.json'))
    expect(res.file).not.toBeNull()
  })

  it('ignores unparsable files instead of throwing', () => {
    mkdirSync(bundled, { recursive: true })
    writeFileSync(join(bundled, 'broken.json'), '{not json', 'utf-8')
    writeConfig(bundled, 'good.json', 'AoMRT_s.exe', '17.5.121')
    const loader = new SignatureLoader(bundled, user)
    expect(loader.listAvailable()).toHaveLength(1)
    expect(loader.loadForBuild('17.5.121', 'AoMRT_s.exe').file).not.toBeNull()
  })
})

describe('the shipped config', () => {
  it('is the plain JSON in signatures/, and loads as shipped', async () => {
    // The repo's own retold-draft.json is what electron-builder copies into
    // the install: this guards the file the build ships, not a fixture.
    const { SignatureLoader } = await import('../src/main/config/signatureLoader')
    const dir = join(__dirname, '..', '..', '..', 'signatures')
    const loader = new SignatureLoader(dir, join(dir, 'nonexistent'))
    const shipped = loader.listAvailable().filter((a) => !a.isExample && a.exeName === 'AoMRT_s.exe')
    expect(shipped.length).toBeGreaterThan(0)
    const loaded = loader.loadForBuild(shipped[0]!.buildVersion, 'AoMRT_s.exe')
    expect(loaded.error).toBeUndefined()
    expect(loaded.file?.game.exeName).toBe('AoMRT_s.exe')
  })
})
