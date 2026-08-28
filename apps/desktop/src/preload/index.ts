import { contextBridge, ipcRenderer } from 'electron'
import type {
  GameState,
  ManualPlayerConfig,
  OverlayLayout,
  ProtoClientTable,
  ProviderId,
  ProviderStatusSummary,
  SeriesState,
  StatHistoryPayload
} from '@obelisk/shared'

export interface MockScenarioInfo {
  id: string
  label: string
  degraded: boolean
}

export interface MockConfigDto {
  scenarioId: string
  speed: number
  seed: number
}

export type ServerInfo = { running: false } | { running: true; port: number; overlayUrl: string }

export interface ProfileFetchResultDto {
  profile: unknown
  source: 'aomgg' | 'aomstats' | 'cache' | 'cache-stale' | 'none'
  error?: string
}

export interface ModProfileDto {
  /** Steam ID folder name under `%USERPROFILE%\Games\Age of Mythology Retold`. */
  id: string
  localModsDir: string
  modDir: string
  status: 'installed' | 'outdated' | 'not-installed'
  /** Obelisk version that wrote the installed copy; absent for a hand-copied one. */
  installedVersion?: string
  installedAt?: string
}

export interface ModReportDto {
  sourceAvailable: boolean
  sourceDir: string
  gameProfilesDir: string
  gameProfilesDirExists: boolean
  profiles: ModProfileDto[]
}

export type ModActionResultDto = { ok: true; profiles: string[] } | { ok: false; error: string }

export interface ObeliskApi {
  ping(): Promise<string>
  /** Obelisk's version — the same number on the installer. */
  getVersion(): Promise<string>
  getServerInfo(): Promise<ServerInfo>

  fetchProfile(slot: number, name: string): Promise<ProfileFetchResultDto>
  clearProfile(slot: number): Promise<void>
  refreshAomstats(): Promise<{ ok: boolean; rowCount?: number; error?: string }>
  getAomstatsInfo(): Promise<{ ingestedAt: number; rowCount: number } | null>
  getPortraitsDir(): Promise<string | null>
  openPortraitsFolder(): Promise<string | null>

  /**
   * Unit names and per-unit values, for the breakdown drawer. Static for a
   * game build — fetch once, not per frame. Null when no table is installed.
   */
  getProtoTable(lang?: string): Promise<ProtoClientTable | null>

  /**
   * The chart panel's time series (army/eco value over game time). Polled
   * (~2s) only while a panel is open; the OBS browser source fetches
   * `/history` from the local server instead.
   */
  getStatHistory(): Promise<StatHistoryPayload>

  /**
   * Clean-spectator mod: state of the game's per-account `mods\local`
   * folders, and install/remove into them. Null when the installer is
   * unavailable. Installing is always user-initiated — nothing here runs on
   * its own.
   */
  getModStatus(): Promise<ModReportDto | null>
  /** Omit the ids to act on every detected game profile. */
  installMod(profileIds?: string[]): Promise<ModActionResultDto>
  removeMod(profileIds?: string[]): Promise<ModActionResultDto>
  openModFolder(profileId: string): Promise<string | null>
  isModNudgeDismissed(): Promise<boolean>
  dismissModNudge(): Promise<void>

  getMemoryDiagnostics(): Promise<unknown>
  /** Re-scan signatures and chains; false when no game is attached. */
  rescanMemory(): Promise<boolean>
  listSignatures(): Promise<Array<{ buildVersion: string; path: string; source: 'bundled' | 'user' }>>
  getMemoryConfig(): Promise<{ exeName: string; pollHz: number; signaturePath?: string } | null>
  setMemoryConfig(patch: Partial<{ exeName: string; pollHz: number; signaturePath?: string }>): Promise<unknown>
  getState(): Promise<GameState>
  onState(cb: (state: GameState) => void): () => void

  /**
   * Pointer position in the overlay canvas's coordinates, or null when it is
   * outside. Polled by the main process: the canvas is click-through, and
   * Windows delivers it no mouse events even with forwarding on, so this is
   * the only way the overlay can know where the pointer is.
   */
  onOverlayCursor(cb: (point: { x: number; y: number } | null) => void): () => void

  switchProvider(id: ProviderId | null): Promise<ProviderId | null>
  getProvider(): Promise<{ id: ProviderId | null; status: ProviderStatusSummary }>
  listMockScenarios(): Promise<MockScenarioInfo[]>
  /** Both resolve null when mock is unavailable (production builds). */
  configureMock(config: MockConfigDto): Promise<MockConfigDto | null>
  getMockConfig(): Promise<MockConfigDto | null>

  setManualPlayers(players: ManualPlayerConfig[]): Promise<void>
  getManualPlayers(): Promise<ManualPlayerConfig[]>
  setSeries(series: SeriesState): Promise<void>
  getSeries(): Promise<SeriesState>
  setLayout(layout: OverlayLayout): Promise<void>
  getLayout(): Promise<OverlayLayout>

  toggleOverlayVisible(): Promise<boolean>
  /**
   * Flip the overlay window's click-through off/on. Called by the overlay
   * renderer as the pointer enters/leaves an interactive control, so the
   * window stays transparent to the game everywhere else.
   */
  setOverlayInteractive(interactive: boolean): Promise<void>
}

const api: ObeliskApi = {
  ping: () => ipcRenderer.invoke('app:ping'),
  getVersion: () => ipcRenderer.invoke('app:version'),
  getServerInfo: () => ipcRenderer.invoke('server:get-info'),

  fetchProfile: (slot, name) => ipcRenderer.invoke('profile:fetch', slot, name),
  clearProfile: (slot) => ipcRenderer.invoke('profile:clear', slot),
  refreshAomstats: () => ipcRenderer.invoke('profile:refresh-aomstats'),
  getAomstatsInfo: () => ipcRenderer.invoke('profile:aomstats-info'),
  getPortraitsDir: () => ipcRenderer.invoke('portraits:get-dir'),
  openPortraitsFolder: () => ipcRenderer.invoke('portraits:open-folder'),


  getProtoTable: (lang?: string) => ipcRenderer.invoke('protos:get-table', lang),
  getStatHistory: () => ipcRenderer.invoke('history:get'),

  getModStatus: () => ipcRenderer.invoke('mod:status'),
  installMod: (profileIds) => ipcRenderer.invoke('mod:install', profileIds),
  removeMod: (profileIds) => ipcRenderer.invoke('mod:remove', profileIds),
  openModFolder: (profileId) => ipcRenderer.invoke('mod:open-folder', profileId),
  isModNudgeDismissed: () => ipcRenderer.invoke('mod:get-nudge-dismissed'),
  dismissModNudge: () => ipcRenderer.invoke('mod:dismiss-nudge'),

  getMemoryDiagnostics: () => ipcRenderer.invoke('memory:diagnostics'),
  rescanMemory: () => ipcRenderer.invoke('memory:rescan'),
  listSignatures: () => ipcRenderer.invoke('memory:list-signatures'),
  getMemoryConfig: () => ipcRenderer.invoke('memory:get-config'),
  setMemoryConfig: (patch) => ipcRenderer.invoke('memory:set-config', patch),

  getState: () => ipcRenderer.invoke('state:get'),
  onState: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, state: GameState): void => cb(state)
    ipcRenderer.on('state:update', listener)
    return () => ipcRenderer.removeListener('state:update', listener)
  },

  onOverlayCursor: (cb) => {
    const listener = (_e: Electron.IpcRendererEvent, point: { x: number; y: number } | null): void => cb(point)
    ipcRenderer.on('overlay:cursor', listener)
    return () => ipcRenderer.removeListener('overlay:cursor', listener)
  },

  switchProvider: (id) => ipcRenderer.invoke('provider:switch', id),
  getProvider: () => ipcRenderer.invoke('provider:get'),
  listMockScenarios: () => ipcRenderer.invoke('mock:list-scenarios'),
  configureMock: (config) => ipcRenderer.invoke('mock:configure', config),
  getMockConfig: () => ipcRenderer.invoke('mock:get-config'),

  setManualPlayers: (players) => ipcRenderer.invoke('cast:set-manual-players', players),
  getManualPlayers: () => ipcRenderer.invoke('cast:get-manual-players'),
  setSeries: (series) => ipcRenderer.invoke('cast:set-series', series),
  getSeries: () => ipcRenderer.invoke('cast:get-series'),
  setLayout: (layout) => ipcRenderer.invoke('cast:set-layout', layout),
  getLayout: () => ipcRenderer.invoke('cast:get-layout'),

  toggleOverlayVisible: () => ipcRenderer.invoke('overlay:toggle-visible'),
  setOverlayInteractive: (interactive) => ipcRenderer.invoke('overlay:set-interactive', interactive)
}

contextBridge.exposeInMainWorld('obelisk', api)
