import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsStore } from '../src/main/config/settingsStore'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'obelisk-settings-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('SettingsStore', () => {
  it('starts with defaults when no file exists', () => {
    const store = new SettingsStore(join(dir, 'settings.json'))
    expect(store.current.layout.scale).toBe(1.6)
    expect(store.current.serverPort).toBe(37401)
    expect(store.current.manualPlayers).toEqual([])
  })

  it('persists updates and reloads them', () => {
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.update({
      manualPlayers: [{ slot: 1, note: 'crowd favorite' }],
      series: { title: 'Grand Final', scores: { '1': 2 }, bestOf: 5 }
    })
    store.flush()

    const reloaded = new SettingsStore(file)
    expect(reloaded.current.manualPlayers[0]?.note).toBe('crowd favorite')
    expect(reloaded.current.series.scores['1']).toBe(2)
    expect(reloaded.current.series.bestOf).toBe(5)
  })

  it('strips removed fields from settings written before their removal', () => {
    // Old files carry manual identity (name/god/color) and manual stat
    // overrides (elo/winrate/portrait). They must load with those keys
    // stripped, so stale manual data can never shadow live-read or
    // auto-resolved values.
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        manualPlayers: [
          { slot: 1, name: 'Stale', majorGod: 'Zeus', colorHex: '#ff0000', elo: 1700, winrate: 0.5, portrait: 'x.png', note: 'kept' }
        ]
      }),
      'utf-8'
    )
    const store = new SettingsStore(file)
    const p = store.current.manualPlayers[0] as Record<string, unknown>
    expect(p['note']).toBe('kept')
    expect(p['elo']).toBeUndefined()
    expect(p['winrate']).toBeUndefined()
    expect(p['portrait']).toBeUndefined()
    expect(p['name']).toBeUndefined()
    expect(p['majorGod']).toBeUndefined()
    expect(p['colorHex']).toBeUndefined()
  })

  it('falls back to defaults on corrupt file', () => {
    const file = join(dir, 'settings.json')
    writeFileSync(file, '{not json', 'utf-8')
    const store = new SettingsStore(file)
    expect(store.current.layout.showResources).toBe(true)
  })

  it('rejects invalid patches (schema enforced)', () => {
    // (Scale can no longer be invalid — it is pinned by the schema — so an
    // out-of-enum chart tab stands in as the malformed layout patch.)
    const store = new SettingsStore(join(dir, 'settings.json'))
    expect(() =>
      store.update({ layout: { ...store.current.layout, chartTab: 'bogus' as never } })
    ).toThrow()
  })

  it('fills widget visibility into settings written before widgets existed', () => {
    // A pre-widget settings.json has a layout with no `widgets` key at all.
    // It must load with everything visible, not fail validation.
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        layout: { scale: 1.2, showResources: false, showVillagers: true, showPop: true, showMilitary: true, showProfile: true, showSeries: true }
      }),
      'utf-8'
    )
    const store = new SettingsStore(file)
    // A legacy scale never survives the load: the value is pinned.
    expect(store.current.layout.scale).toBe(1.6)
    expect(store.current.layout.showResources).toBe(false)
    // The series score toggle was added as `showSeriesScore` precisely so a
    // file carrying the old `showSeries: true` lands on the new default —
    // hidden — instead of forcing the score back on.
    expect(store.current.layout.showSeriesScore).toBe(false)
    expect(store.current.layout.widgets.center).toEqual({ visible: true })
    expect(store.current.layout.widgets.p1.visible).toBe(true)
  })

  it('persists widget visibility and strips the removed x/y positions and the legacy clock key', () => {
    // Position editing was removed; settings that still carry x/y (written by
    // the drag-era build) must load with the keys stripped. The center widget
    // was named `clock` before the match clock was removed: that key is
    // stripped too, and `center` falls back to visible.
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({
        schemaVersion: 1,
        layout: {
          scale: 1,
          showResources: true,
          showVillagers: true,
          showPop: true,
          showMilitary: true,
          showProfile: true,
          showSeries: true,
          widgets: { p1: { visible: true, x: 0.2, y: 0.9 }, clock: { visible: false, x: 0.5, y: 0.1 }, p2: { visible: true, x: 0.8, y: 0.9 } }
        },
        overlaySnapToGame: false
      }),
      'utf-8'
    )
    const store = new SettingsStore(file)
    expect(store.current.layout.widgets.center).toEqual({ visible: true })
    expect((store.current.layout.widgets as Record<string, unknown>)['clock']).toBeUndefined()
    expect(store.current.layout.widgets.p1).toEqual({ visible: true })
    // The snap on/off setting was removed (the overlay always snaps); a
    // legacy value in the file is stripped rather than kept around.
    expect((store.current as Record<string, unknown>)['overlaySnapToGame']).toBeUndefined()

    store.flush()
    const reloaded = new SettingsStore(file)
    expect(reloaded.current.layout.widgets.center).toEqual({ visible: true })
  })

  it('writes valid JSON to disk', () => {
    const file = join(dir, 'settings.json')
    const store = new SettingsStore(file)
    store.update({ layout: { ...store.current.layout, showVillagers: false } })
    store.flush()
    const raw = JSON.parse(readFileSync(file, 'utf-8'))
    expect(raw.layout.scale).toBe(1.6)
    expect(raw.layout.showVillagers).toBe(false)
  })

  it('drops a layout key the schema no longer has', () => {
    // `showMilitary` was removed when the military-population pill was: the
    // composition strip and the army value replaced it. Settings files
    // written before that still load, and the stale key is stripped rather
    // than carried forward forever.
    const file = join(dir, 'settings.json')
    writeFileSync(
      file,
      JSON.stringify({ schemaVersion: 1, layout: { scale: 1.1, showMilitary: true } }),
      'utf-8'
    )
    const store = new SettingsStore(file)
    expect(store.current.layout.scale).toBe(1.6)
    expect('showMilitary' in store.current.layout).toBe(false)
  })
})
