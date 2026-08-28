import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ModInstaller, MOD_FOLDER_NAME, MOD_MANIFEST_NAME } from '../src/main/mods/modInstaller'

let root: string
let source: string
let profiles: string

const STEAM_ID = '76561198000000002'
const OTHER_ID = '76561198000000001'

/** The shipped mod tree, in miniature. */
function writeSource(): void {
  mkdirSync(join(source, 'game', 'ui_myth', 'Content', 'InGame'), { recursive: true })
  writeFileSync(join(source, 'game', 'ui_myth', 'Content', 'InGame', 'HUD_Spectator1v1.xaml'), '<xaml v1/>')
  writeFileSync(join(source, 'README.md'), 'mod readme')
}

function makeProfile(id: string): string {
  const dir = join(profiles, id, 'mods', 'local')
  mkdirSync(dir, { recursive: true })
  return dir
}

function installer(): ModInstaller {
  return new ModInstaller(source, profiles, '1.2.3', () => new Date('2026-01-02T03:04:05.000Z'))
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'obelisk-mod-'))
  source = join(root, 'source')
  profiles = join(root, 'Games', 'Age of Mythology Retold')
  mkdirSync(source, { recursive: true })
  mkdirSync(profiles, { recursive: true })
  writeSource()
})

afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('ModInstaller.report', () => {
  it('reports no profiles before the game has ever run', () => {
    const report = new ModInstaller(source, join(root, 'nowhere'), '1.2.3').report()
    expect(report.gameProfilesDirExists).toBe(false)
    expect(report.profiles).toEqual([])
    expect(report.sourceAvailable).toBe(true)
  })

  it('reports the mod files missing when the build did not ship them', () => {
    const report = new ModInstaller(join(root, 'no-source'), profiles, '1.2.3').report()
    expect(report.sourceAvailable).toBe(false)
  })

  it('finds Steam-ID profile folders and ignores the game bookkeeping beside them', () => {
    makeProfile(STEAM_ID)
    mkdirSync(join(profiles, 'temp'), { recursive: true })
    writeFileSync(join(profiles, '_rundata_quit.bin'), '')

    const report = installer().report()
    expect(report.profiles.map((p) => p.id)).toEqual([STEAM_ID])
    expect(report.profiles[0]!.status).toBe('not-installed')
  })

  it('lists every account on the machine', () => {
    makeProfile(STEAM_ID)
    makeProfile(OTHER_ID)
    expect(installer().report().profiles.map((p) => p.id)).toEqual([OTHER_ID, STEAM_ID])
  })
})

describe('ModInstaller.install', () => {
  it('copies the tree in, stamps the version, and reports it installed', () => {
    const local = makeProfile(STEAM_ID)
    const result = installer().install()
    expect(result).toEqual({ ok: true, profiles: [STEAM_ID] })

    const modDir = join(local, MOD_FOLDER_NAME)
    expect(readFileSync(join(modDir, 'game', 'ui_myth', 'Content', 'InGame', 'HUD_Spectator1v1.xaml'), 'utf-8')).toBe(
      '<xaml v1/>'
    )

    const profile = installer().report().profiles[0]!
    expect(profile.status).toBe('installed')
    expect(profile.installedVersion).toBe('1.2.3')
    expect(profile.installedAt).toBe('2026-01-02T03:04:05.000Z')
  })

  it('creates mods\\local for an account that has never had a local mod', () => {
    mkdirSync(join(profiles, STEAM_ID), { recursive: true })
    expect(installer().install().ok).toBe(true)
    expect(existsSync(join(profiles, STEAM_ID, 'mods', 'local', MOD_FOLDER_NAME, 'README.md'))).toBe(true)
  })

  it('installs into every account when no ids are given, and only the named one otherwise', () => {
    makeProfile(STEAM_ID)
    makeProfile(OTHER_ID)

    expect(installer().install([STEAM_ID])).toEqual({ ok: true, profiles: [STEAM_ID] })
    const after = installer().report().profiles
    expect(after.find((p) => p.id === STEAM_ID)!.status).toBe('installed')
    expect(after.find((p) => p.id === OTHER_ID)!.status).toBe('not-installed')

    expect(installer().install()).toEqual({ ok: true, profiles: [OTHER_ID, STEAM_ID] })
    expect(installer().report().profiles.every((p) => p.status === 'installed')).toBe(true)
  })

  it('rejects an unknown profile id rather than building a path from it', () => {
    makeProfile(STEAM_ID)
    expect(installer().install(['..'])).toEqual({ ok: false, error: 'unknown game profile' })
    expect(existsSync(join(profiles, STEAM_ID, 'mods', 'local', MOD_FOLDER_NAME))).toBe(false)
  })

  it('explains itself when there is no profile to install into', () => {
    const result = installer().install()
    expect(result.ok).toBe(false)
    expect(result.ok === false && result.error).toMatch(/launch the game once/)
  })
})

describe('ModInstaller status drift', () => {
  it('goes out of date when the shipped mod changes, and back after an update', () => {
    makeProfile(STEAM_ID)
    installer().install()
    expect(installer().report().profiles[0]!.status).toBe('installed')

    // A game patch: the repo's copy is re-extracted and re-edited.
    writeFileSync(join(source, 'game', 'ui_myth', 'Content', 'InGame', 'HUD_Spectator1v1.xaml'), '<xaml v2/>')
    expect(installer().report().profiles[0]!.status).toBe('outdated')

    installer().install()
    expect(installer().report().profiles[0]!.status).toBe('installed')
  })

  it('notices a hand-edited copy in the game folder', () => {
    const local = makeProfile(STEAM_ID)
    installer().install()
    writeFileSync(join(local, MOD_FOLDER_NAME, 'game', 'ui_myth', 'Content', 'InGame', 'HUD_Spectator1v1.xaml'), 'edited')
    expect(installer().report().profiles[0]!.status).toBe('outdated')
  })

  it('reports an installed copy with no manifest, without claiming a version for it', () => {
    const local = makeProfile(STEAM_ID)
    installer().install()
    rmSync(join(local, MOD_FOLDER_NAME, MOD_MANIFEST_NAME))
    const profile = installer().report().profiles[0]!
    // The manifest is excluded from the comparison, so deleting it does not
    // make a current copy look stale — it only costs us the version label.
    expect(profile.status).toBe('installed')
    expect(profile.installedVersion).toBeUndefined()
  })

  it('drops files an older version shipped instead of leaving the game to load them', () => {
    const local = makeProfile(STEAM_ID)
    writeFileSync(join(source, 'game', 'ui_myth', 'Content', 'InGame', 'HUD_MouseResources.xaml'), '<old/>')
    installer().install()
    const stale = join(local, MOD_FOLDER_NAME, 'game', 'ui_myth', 'Content', 'InGame', 'HUD_MouseResources.xaml')
    expect(existsSync(stale)).toBe(true)

    rmSync(join(source, 'game', 'ui_myth', 'Content', 'InGame', 'HUD_MouseResources.xaml'))
    installer().install()
    expect(existsSync(stale)).toBe(false)
    expect(installer().report().profiles[0]!.status).toBe('installed')
  })
})

describe('ModInstaller.remove', () => {
  it('deletes the mod folder and leaves the rest of mods\\local alone', () => {
    const local = makeProfile(STEAM_ID)
    writeFileSync(join(local, 'someone-elses-mod.txt'), 'keep me')
    installer().install()

    expect(installer().remove([STEAM_ID])).toEqual({ ok: true, profiles: [STEAM_ID] })
    expect(existsSync(join(local, MOD_FOLDER_NAME))).toBe(false)
    expect(existsSync(join(local, 'someone-elses-mod.txt'))).toBe(true)
    expect(installer().report().profiles[0]!.status).toBe('not-installed')
  })

  it('is harmless when nothing is installed', () => {
    makeProfile(STEAM_ID)
    expect(installer().remove()).toEqual({ ok: true, profiles: [STEAM_ID] })
  })
})

describe('ModInstaller.folderToOpen', () => {
  it('opens the mod folder once installed, and mods\\local before that', () => {
    const local = makeProfile(STEAM_ID)
    expect(installer().folderToOpen(STEAM_ID)).toBe(local)
    installer().install()
    expect(installer().folderToOpen(STEAM_ID)).toBe(join(local, MOD_FOLDER_NAME))
    expect(installer().folderToOpen('nope')).toBeNull()
  })
})
