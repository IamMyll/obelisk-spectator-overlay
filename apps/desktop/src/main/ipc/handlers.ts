import { BrowserWindow, ipcMain, shell } from 'electron'
import { mkdirSync } from 'node:fs'
import type {
  ManualPlayerConfig,
  OverlayLayout,
  ProtoClientTable,
  ProviderId,
  SeriesState,
  StatHistoryPayload
} from '@obelisk/shared'
import type { ProviderManager } from '../providers/providerManager'
import type { MockConfig } from '../providers/mockProvider'
import type { StateBus } from '../state/stateBus'
import { getOverlayWindow, createOverlayWindow, setOverlayInteractive } from '../windows/overlayWindow'
import type { ObeliskServer } from '../server/httpServer'
import type { ProfileService } from '../profiles/profileService'
import type { SignatureLoader } from '../config/signatureLoader'
import type { ModInstaller } from '../mods/modInstaller'
import { OBELISK_VERSION } from '../../version'

export interface MemoryConfigDto {
  exeName: string
  pollHz: number
  signaturePath?: string
}

export interface MemoryControl {
  loader: SignatureLoader
  getMemoryConfig(): MemoryConfigDto
  setMemoryConfig(patch: Partial<MemoryConfigDto>): Promise<MemoryConfigDto>
  // There is deliberately NO config import. A signature config says where the
  // game's state lives, and the observer gate reads that state — so a config a
  // user can supply is a config that can point the gate at a lie. The helper
  // refuses ungated and over-permissive configs, but the honest fix is that
  // the only configs on disk are the ones this app shipped. A post-patch fix
  // is now an app update.
}

export interface PersistHooks {
  onManualPlayers(): void
  onSeries(): void
  onLayout(): void
  onMockConfig(): void
}

/**
 * The clean-spectator mod installer, plus the one-time "you don't have the
 * mod" nudge flag it drives (persisted in settings, so dismissing it sticks).
 */
export interface ModControl {
  installer: ModInstaller
  isNudgeDismissed(): boolean
  dismissNudge(): void
}

const noopPersist: PersistHooks = {
  onManualPlayers: () => {},
  onSeries: () => {},
  onLayout: () => {},
  onMockConfig: () => {}
}

export function registerIpc(
  bus: StateBus,
  providers: ProviderManager,
  getServer: () => ObeliskServer | null = () => null,
  persist: PersistHooks = noopPersist,
  profiles: ProfileService | null = null,
  memory: MemoryControl | null = null,
  portraitsDir: string | null = null,
  mods: ModControl | null = null,
  /**
   * The proto table slice for renderers — unit names and per-unit values for
   * the breakdown drawer. Fetched once per window: it is static for a game
   * build, so it must not ride along with the state at the poll rate.
   */
  getProtoTable: ((lang?: string) => ProtoClientTable | null) | null = null,
  /** The chart panel's time series; polled while a panel is open. */
  getStatHistory: (() => StatHistoryPayload) | null = null
): void {
  ipcMain.handle('app:ping', () => 'pong')
  ipcMain.handle('app:version', () => OBELISK_VERSION)

  ipcMain.handle('server:get-info', () => {
    const server = getServer()
    if (!server) return { running: false as const }
    return {
      running: true as const,
      port: server.port,
      overlayUrl: `http://127.0.0.1:${server.port}/overlay`
    }
  })

  // ---- state ----
  ipcMain.handle('state:get', () => bus.current)

  // Push every state change to all renderer windows.
  bus.subscribe((state) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('state:update', state)
    }
  })

  // ---- providers ----
  ipcMain.handle('provider:switch', async (_e, id: ProviderId | null) => {
    await providers.switchTo(id)
    if (id) bus.setProvider(id)
    return providers.activeId
  })
  ipcMain.handle('provider:get', () => ({ id: providers.activeId, status: providers.status }))

  // Mock is dev-only: production builds never inject a mock provider, and an
  // empty scenario list is how the control panel learns it is unavailable.
  ipcMain.handle('mock:list-scenarios', () => providers.mockProvider?.listScenarios() ?? [])
  ipcMain.handle('mock:configure', (_e, config: MockConfig) => {
    if (!providers.mockProvider) return null
    providers.configureMock(config)
    persist.onMockConfig()
    return providers.mockProvider.getConfig()
  })
  ipcMain.handle('mock:get-config', () => providers.mockProvider?.getConfig() ?? null)

  // ---- cast setup ----
  ipcMain.handle('cast:set-manual-players', (_e, players: ManualPlayerConfig[]) => {
    bus.setManualPlayers(players)
    persist.onManualPlayers()
  })
  ipcMain.handle('cast:get-manual-players', () => bus.getManualPlayers())
  ipcMain.handle('cast:set-series', (_e, series: SeriesState) => {
    bus.setSeries(series)
    persist.onSeries()
  })
  ipcMain.handle('cast:get-series', () => bus.getSeries())
  ipcMain.handle('cast:set-layout', (_e, layout: OverlayLayout) => {
    bus.setLayout(layout)
    persist.onLayout()
  })
  ipcMain.handle('cast:get-layout', () => bus.getLayout())

  // ---- profiles ----
  ipcMain.handle('profile:fetch', async (_e, slot: number, name: string) => {
    if (!profiles) return { profile: null, source: 'none', error: 'profile service unavailable' }
    const result = await profiles.resolve(name, { forceRefresh: true })
    if (result.profile) bus.setProfile(slot, result.profile)
    return result
  })
  ipcMain.handle('profile:clear', (_e, slot: number) => bus.setProfile(slot, null))
  ipcMain.handle('profile:refresh-aomstats', async () => {
    if (!profiles) return { ok: false, error: 'profile service unavailable' }
    return profiles.refreshAomstats()
  })
  ipcMain.handle('profile:aomstats-info', () => profiles?.aomstatsInfo ?? null)

  // ---- portraits ----
  ipcMain.handle('portraits:get-dir', () => portraitsDir)
  ipcMain.handle('portraits:open-folder', async () => {
    if (!portraitsDir) return null
    // Create on first open so Explorer has something to show.
    try {
      mkdirSync(portraitsDir, { recursive: true })
    } catch {
      // opening still worth attempting
    }
    await shell.openPath(portraitsDir)
    return portraitsDir
  })

  // ---- unit table ----
  ipcMain.handle('protos:get-table', (_e, lang?: unknown) =>
    getProtoTable?.(typeof lang === 'string' ? lang : undefined) ?? null
  )
  ipcMain.handle('history:get', () => getStatHistory?.() ?? { t: [], players: [], events: [] })

  // ---- clean-spectator mod ----
  // Installing is always an explicit click: the copy lands in the game's own
  // mods folder, where local mods are enabled on sight, so it changes what the
  // caster sees in-game and must never happen behind their back.
  ipcMain.handle('mod:status', () => mods?.installer.report() ?? null)
  ipcMain.handle('mod:install', (_e, profileIds?: string[]) =>
    mods ? mods.installer.install(profileIds) : { ok: false as const, error: 'mod installer unavailable' }
  )
  ipcMain.handle('mod:remove', (_e, profileIds?: string[]) =>
    mods ? mods.installer.remove(profileIds) : { ok: false as const, error: 'mod installer unavailable' }
  )
  ipcMain.handle('mod:open-folder', async (_e, profileId: string) => {
    const dir = mods?.installer.folderToOpen(profileId) ?? null
    if (dir) await shell.openPath(dir)
    return dir
  })
  ipcMain.handle('mod:get-nudge-dismissed', () => mods?.isNudgeDismissed() ?? true)
  ipcMain.handle('mod:dismiss-nudge', () => mods?.dismissNudge())

  // ---- memory provider / diagnostics ----
  ipcMain.handle('memory:diagnostics', () => providers.memoryProvider?.getDiagnostics() ?? null)
  // Re-runs the scan behind the diagnostics tables. They are a snapshot from
  // attach time otherwise, which misreports every world-rooted chain once the
  // game moves between a menu and a match.
  ipcMain.handle('memory:rescan', () => providers.memoryProvider?.rescan() ?? false)
  ipcMain.handle('memory:list-signatures', () => memory?.loader.listAvailable() ?? [])
  ipcMain.handle('memory:get-config', () => memory?.getMemoryConfig() ?? null)
  ipcMain.handle('memory:set-config', async (_e, patch: Partial<MemoryConfigDto>) => {
    if (!memory) return null
    return memory.setMemoryConfig(patch)
  })
  // (No `memory:import-signature` channel: config import was removed — see
  // MemoryControl. A game patch is answered with a new app build.)

  // ---- overlay window ----
  // (No snap on/off channel: the overlay always snaps to the game window.)
  ipcMain.handle('overlay:toggle-visible', () => {
    const win = getOverlayWindow()
    if (!win) {
      createOverlayWindow()
      return true
    }
    if (win.isVisible()) {
      win.hide()
      return false
    }
    win.show()
    return true
  })
  // The overlay is click-through; its renderer flips this as the pointer
  // enters/leaves an interactive control (the resource-view toggle).
  ipcMain.handle('overlay:set-interactive', (_e, interactive: boolean) => {
    setOverlayInteractive(Boolean(interactive))
  })
}
