import { app, BrowserWindow, globalShortcut, session } from 'electron'
import { basename, join } from 'node:path'
import { createControlWindow, getControlWindow } from './windows/controlWindow'
import { setRendererServerPort } from './windows/rendererUrl'
import {
  createOverlayWindow,
  getOverlayWindow,
  onOverlayCursorShare,
  setGameWindowReport,
  setOverlayMatchLive,
  startOverlayCursorFeed,
  stopOverlayCursorFeed
} from './windows/overlayWindow'
import { ProviderManager } from './providers/providerManager'
import { MemoryProvider } from './providers/memoryProvider'
import { StateBus } from './state/stateBus'
import { SettingsStore } from './config/settingsStore'
import { SignatureLoader } from './config/signatureLoader'
import { ProtoTableLoader } from './config/protoTableLoader'
import { ProfileCache } from './profiles/cache'
import { ProfileService } from './profiles/profileService'
import { PortraitResolver } from './profiles/portraits'
import { ModInstaller, MOD_FOLDER_NAME } from './mods/modInstaller'
import {
  applyUpgrades,
  deriveLosses,
  priceArmies,
  resolveEconomyTwins,
  tallyHoldings,
  tallyVillagerKills
} from './state/armyValue'
import { StatHistory } from './state/statHistory'
import { LossTracker } from './state/lossTracker'
import { EfficiencyTracker } from './state/efficiencyTracker'
import { applyMapControl } from './state/mapControl'
import { registerIpc } from './ipc/handlers'
import { startServer, type ObeliskServer } from './server/httpServer'
import { OBELISK_VERSION } from '../version'

/**
 * Build-time flag (electron.vite.config.ts): true in dev, false in production
 * builds. The `false` branch below is dead-code-eliminated, so the mock
 * simulation never ships in packaged builds — it is a development tool only.
 */
declare const __OBELISK_MOCK__: boolean

/** Resolve helper exe + signature/proto/mod dirs for dev vs packaged layouts. */
function resolvePaths(): {
  helperExe: string
  bundledSignatures: string
  bundledProtos: string
  modSource: string
} {
  if (app.isPackaged) {
    return {
      helperExe: join(process.resourcesPath, 'helper', 'obelisk-helper.exe'),
      bundledSignatures: join(process.resourcesPath, 'signatures'),
      bundledProtos: join(process.resourcesPath, 'protos'),
      modSource: join(process.resourcesPath, 'mod', MOD_FOLDER_NAME)
    }
  }
  // Dev: repo root is two levels up from apps/desktop (cwd).
  const repoRoot = join(process.cwd(), '..', '..')
  return {
    helperExe: join(repoRoot, 'helper', 'target', 'release', 'obelisk-helper.exe'),
    bundledSignatures: join(repoRoot, 'signatures'),
    bundledProtos: join(repoRoot, 'protos'),
    modSource: join(repoRoot, 'mod', MOD_FOLDER_NAME)
  }
}

/**
 * Where Retold keeps its per-Steam-account profile folders — one `mods\local`
 * each. Not the Steam install directory: local mods live in the user profile.
 */
function gameProfilesDir(): string {
  return join(app.getPath('home'), 'Games', 'Age of Mythology Retold')
}

// Chromium's Windows occlusion tracker treats a fullscreen window on a
// display as covering every other window on it — the game, from the
// overlay's point of view — and an "occluded" window has its rendering
// throttled to bursts. The overlay is always on top and always visible, so
// the heuristic is simply wrong for it; off, together with the overlay
// window's backgroundThrottling: false (see overlayWindow.ts). Must be set
// before the app is ready.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  let server: ObeliskServer | null = null

  app.on('second-instance', () => {
    const win = getControlWindow()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(async () => {
    console.log(`[obelisk] v${OBELISK_VERSION}`)
    // Builds before this one served the unit icons with a day-long
    // max-age, so a renderer that ran one may still hold stale pictures
    // under names that now carry different art. One clear at startup
    // retires them; from here on the icons revalidate per load (see
    // httpServer's /unit-icons), so this costs a few MB once per launch.
    await session.defaultSession.clearCache()
    const settings = new SettingsStore(join(app.getPath('userData'), 'settings.json'))
    const bus = new StateBus()
    const providers = new ProviderManager()

    const profileService = new ProfileService({
      cache: new ProfileCache(join(app.getPath('userData'), 'profile-cache.json')),
      now: () => Date.now()
    })
    const portraits = new PortraitResolver({ dir: join(app.getPath('userData'), 'portraits') })

    // The game's unit table (names + costs): what turns the unit registry's
    // per-proto counts into a named breakdown and an army value. Missing is a
    // supported state — every other stat is unaffected — so this logs rather
    // than throws.
    const bundledPaths = resolvePaths()
    const protos = new ProtoTableLoader(bundledPaths.bundledProtos, join(app.getPath('userData'), 'protos'))
    const protoTable = protos.load()
    console.log(
      protoTable
        ? `[protos] ${protoTable.table.units.length} units from ${protoTable.path} (ids ${protoTable.table.idMapping.status})`
        : '[protos] no unit table found — no army value, no unit names'
    )

    // The chart panel's time series (army/eco value over game time), fed
    // below and served whole at /history.
    const history = new StatHistory()
    // Registry-delta deaths (gaia-inclusive LOST pills), fed the enriched
    // snapshot after the kills mirror it floors against.
    const losses = new LossTracker()
    // Trailing gather rate per worker (the EFF pill).
    const efficiency = new EfficiencyTracker()

    // Profiles and portraits resolve automatically: whenever live data
    // introduces a player name, look it up (in-memory aomstats index +
    // cache — no per-lookup network beyond the Steam avatar fallback). One
    // attempt per (slot, name); the map clears when the index ingests so
    // names seen before the download finished get a second chance.
    const autoResolved = new Map<number, string>()
    // The overlay window's visibility follows "any players reported", but a
    // single torn poll tick (a helper re-sweep, the game mid-write) can
    // report zero players once and recover on the next tick — hiding the
    // window for that blinks the whole HUD. The falling edge waits out a
    // short grace; a real match end stays empty far longer. Mirrors the
    // renderer's own hold-last-good on the bar (OverlayRoot's BAR_GRACE_MS),
    // which a hidden window would otherwise override.
    const MATCH_DROP_GRACE_MS = 1000
    let matchDropTimer: NodeJS.Timeout | null = null
    // Tracks the debounced state so entering a game is a detectable edge.
    let matchLive = false
    const setMatchLiveDebounced = (live: boolean): void => {
      if (live) {
        if (matchDropTimer) {
          clearTimeout(matchDropTimer)
          matchDropTimer = null
        }
        // Entering a game (including the first after launch): the in-match
        // toggles go back to their defaults, whatever the last match left
        // behind — the resource row to current stockpiles (match totals only
        // mean anything once there's history to total), the chart panel
        // hidden and on its first tab (a chart has no history yet either),
        // and the sides un-swapped — a swap corrects ONE match's seating
        // against the game's panels, and carrying it into the next match
        // mirrors that one instead.
        if (!matchLive) {
          matchLive = true
          const layout = bus.getLayout()
          if (
            layout.resourceView !== 'current' ||
            layout.showCharts !== false ||
            layout.chartTab !== 'army' ||
            layout.swapSides ||
            layout.panelScroll !== undefined
          ) {
            bus.setLayout({
              ...layout,
              resourceView: 'current',
              showCharts: false,
              chartTab: 'army',
              swapSides: false,
              // The scrolling panels back to the top: a scroll belongs to
              // the list it was scrolled on.
              panelScroll: undefined
            })
            settings.update({ layout: bus.getLayout() })
          }
        }
        setOverlayMatchLive(true)
      } else if (!matchDropTimer) {
        matchDropTimer = setTimeout(() => {
          matchDropTimer = null
          matchLive = false
          setOverlayMatchLive(false)
        }, MATCH_DROP_GRACE_MS)
      }
    }
    providers.onSnapshot((rawSnapshot) => {
      // One place prices an army, tallies villager kills, counts what each
      // player holds (town centers, relics), attributes ambiguous economy
      // records and derives the upgrades panel, for every provider (see
      // state/armyValue.ts). Twins resolve first: the villager and gatherer
      // fields they fill are ordinary live stats to everything after.
      const s = applyMapControl(efficiency.apply(
        applyUpgrades(
          losses.apply(
            deriveLosses(
              tallyHoldings(
                tallyVillagerKills(priceArmies(resolveEconomyTwins(rawSnapshot, protos.byId), protos.byId), protos.byId),
                protos.byId
              ),
              protos.byId
            ),
            protos.byId
          ),
          protoTable?.table.upgrades ?? [],
          protoTable?.table.relics ?? [],
          protoTable?.table.researches ?? []
        )
      ), protos.byId)
      bus.setLiveSnapshot(s)
      // The chart panel's time series, sampled on the game clock from the
      // same enriched snapshot every client renders.
      history.sample(s)
      // A live provider reporting zero players means the game is up with no
      // match running — a menu — and the overlay comes down rather than
      // painting an empty scoreboard over it. Any players at all bring it
      // back. The helper only reports players once a player object proves
      // itself live (vtable present and its player number matching its table
      // slot), so a torn-down world does not keep this true. Debounced: one
      // empty tick is noise, a sustained empty is a menu.
      setMatchLiveDebounced(s.players.length > 0)
      for (const p of s.players) {
        const name = p.nameFromGame?.trim()
        if (!name || autoResolved.get(p.slot) === name) continue
        autoResolved.set(p.slot, name)
        void (async () => {
          const r = await profileService.resolve(name)
          if (r.profile) bus.setProfile(p.slot, r.profile)
          const steamId = profileService.steamIdFor(name) ?? r.profile?.steamId
          bus.setPortrait(p.slot, await portraits.resolve(name, steamId))
        })()
      }
    })
    providers.onStatus((s) => bus.setProviderStatus(s))

    // The aomstats leaderboard dump ingests on startup without caster action,
    // retrying while offline. The control panel button remains as a manual
    // force-refresh.
    const ingestAomstats = (): void => {
      void profileService.refreshAomstats().then((r) => {
        if (r.ok) autoResolved.clear()
      })
    }
    ingestAomstats()
    const aomstatsRetry = setInterval(() => {
      if (!profileService.aomstatsInfo) ingestAomstats()
    }, 10 * 60 * 1000)

    // Hydrate persisted cast setup into the state bus.
    const persisted = settings.current
    bus.setManualPlayers(persisted.manualPlayers)
    bus.setSeries(normalizeSeries(persisted.series))
    bus.setLayout(persisted.layout)

    if (__OBELISK_MOCK__) {
      const { MockProvider } = await import('./providers/mockProvider')
      const byName = new Map(protoTable?.table.units.map((u) => [u.name, u.index]) ?? [])
      providers.setMockProvider(new MockProvider(persisted.mock, (name) => byName.get(name)))
    }

    // Persist changes flowing back from IPC/hotkeys.
    const persist = {
      onManualPlayers: () => settings.update({ manualPlayers: bus.getManualPlayers() }),
      onSeries: () => settings.update({ series: denormalizeSeries(bus.getSeries()) }),
      onLayout: () => settings.update({ layout: bus.getLayout() }),
      onMockConfig: () => {
        const mock = providers.mockProvider?.getConfig()
        if (mock) settings.update({ mock })
      }
    }
    // Flips which side each player is shown on — the Series tab's swap
    // button and the Alt+T chord the helper watches for.
    const toggleSwapSides = (): void => {
      const layout = bus.getLayout()
      bus.setLayout({ ...layout, swapSides: !layout.swapSides })
      persist.onLayout()
    }

    // Memory provider (real live data). Rebuilt when its config changes so it
    // picks up a new exeName / signature path / poll rate.
    const paths = bundledPaths
    const userSignatures = join(app.getPath('userData'), 'signatures')
    const loader = new SignatureLoader(paths.bundledSignatures, userSignatures)
    const buildMemoryProvider = (): void => {
      const mem = settings.current.memory
      // A stored signature path can go stale: the portable build unpacks its
      // resources into a FRESH temp dir every launch, so last run's absolute
      // path points into a dead — or worse, a LINGERING — extract dir. The
      // lingering case matters: an old run's copy still exists and parses,
      // silently pinning the app to an outdated config (this shipped once:
      // fishing ships never appeared because the helper kept loading a
      // pre-unitCounts copy out of a stale portable temp dir). So the test
      // is membership, not existence: any stored path that is not one of the
      // signature files visible NOW re-anchors by file name; if nothing
      // matches, drop the explicit path and let the loader fall back.
      let signaturePath = mem.signaturePath
      const available = loader.listAvailable()
      if (signaturePath && !available.some((a) => a.path === signaturePath)) {
        const name = basename(signaturePath).toLowerCase()
        signaturePath = available.find((a) => basename(a.path).toLowerCase() === name)?.path
        settings.update({
          memory: {
            exeName: mem.exeName,
            pollHz: mem.pollHz,
            ...(signaturePath ? { signaturePath } : {})
          }
        })
      }
      console.log('[memory] signature config:', signaturePath ?? '(auto by build)')
      const provider = new MemoryProvider(
        {
          helperExePath: paths.helperExe,
          exeName: mem.exeName,
          pollHz: mem.pollHz,
          ...(signaturePath ? { signaturePath } : {})
        },
        loader
      )
      // Overlay docking: the helper is the only component that can see the
      // game's window, so its reports drive the overlay canvas.
      provider.onGameWindow((r) => setGameWindowReport(r))
      // Alt+T swaps sides. Watched by the helper rather than registered as
      // a system hotkey (see the helper's hotkeys.rs): a registered chord
      // is taken away from every other program on the machine, and Alt+T is
      // too plain a chord to claim. Only reaches here while the helper runs.
      provider.onHotkey((name) => {
        if (name === 'swapSides') toggleSwapSides()
      })
      providers.setMemoryProvider(provider)
    }
    buildMemoryProvider()

    // Follow the game window. Polling only runs while the memory provider is
    // active and attached; the mock provider has no window to follow.
    const windowFollow = setInterval(() => {
      if (providers.activeId === 'memory') providers.memoryProvider?.queryGameWindow()
    }, 500)

    registerIpc(
      bus,
      providers,
      () => server,
      persist,
      profileService,
      {
        loader,
        getMemoryConfig: () => settings.current.memory,
        setMemoryConfig: async (patch) => {
          const merged = { ...settings.current.memory, ...patch }
          // An empty signaturePath is the "auto" choice: no pin is stored and
          // the loader matches a config to the build the helper detects on
          // attach. (undefined cannot travel over IPC, hence the sentinel.)
          if (merged.signaturePath === '') delete merged.signaturePath
          settings.update({ memory: merged })
          buildMemoryProvider()
          if (providers.activeId === 'memory') await providers.switchTo('memory')
          return merged
        },
        // Config import was REMOVED. It was the post-patch escape hatch, and
        // it was also a way to hand the app a config that points the observer
        // gate wherever the author likes — the gate reads a state whose
        // address the config supplies. A game patch is answered with a new
        // build instead.
      },
      join(app.getPath('userData'), 'portraits'),
      {
        installer: new ModInstaller(paths.modSource, gameProfilesDir(), OBELISK_VERSION),
        isNudgeDismissed: () => settings.current.modNudgeDismissed,
        dismissNudge: () => settings.update({ modNudgeDismissed: true })
      },
      (lang) => protos.clientTableFor(lang),
      () => history.payload()
    )
    // Windows carry the server port on their URL, so the renderer knows the
    // origin for portraits and unit icons on its first frame. Set before any
    // window is created — including the overlay's later recreations.
    setRendererServerPort(persisted.serverPort)
    createControlWindow()
    createOverlayWindow()
    // The canvas receives no mouse events of its own (see overlayWindow.ts),
    // so everything hover-driven on it runs off a polled cursor position.
    startOverlayCursorFeed()
    // Mirror the caster's overlay cursor to browser clients, so the tooltips and
    // crosshairs the caster hovers in game show on the stream too.
    onOverlayCursorShare((point) => server?.broadcastCursor(point))

    try {
      server = await startServer(
        bus,
        join(import.meta.dirname, '../renderer'),
        persisted.serverPort,
        (lang) => protos.clientTableFor(lang),
        () => protos.iconsDir,
        () => history.payload(),
        // Stream-page controls (the charts toggle/tabs on a browser client)
        // land on the same shared layout the desktop toggle drives.
        (patch) => {
          bus.setLayout({ ...bus.getLayout(), ...patch })
          persist.onLayout()
        },
        // From source, browser clients get the live dev renderer, not the
        // stale build under out/renderer (see startServer).
        process.env['ELECTRON_RENDERER_URL'] ?? null
      )
    } catch (err) {
      console.error('OBS server failed to start:', err)
    }

    // Dev default: mock runs out of the box, OBELISK_PROVIDER can override.
    // Production builds have no mock provider and always read the game.
    const requested = process.env['OBELISK_PROVIDER'] as 'mock' | 'memory' | undefined
    const startProvider = providers.mockProvider ? (requested ?? 'mock') : 'memory'
    bus.setProvider(startProvider)
    await providers.switchTo(startProvider)

    registerHotkeys(bus, persist.onSeries)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createControlWindow()
        createOverlayWindow()
      }
    })

    app.on('will-quit', () => {
      stopOverlayCursorFeed()
      clearInterval(windowFollow)
      clearInterval(aomstatsRetry)
      globalShortcut.unregisterAll()
      settings.flush()
      // Stop the active provider so the helper child gets its shutdown
      // command — otherwise it outlives the app as an orphaned process.
      void providers.switchTo(null)
    })
  })

  app.on('window-all-closed', () => {
    server?.close()
    app.quit()
  })
}

function registerHotkeys(bus: StateBus, persistSeries: () => void): void {
  const bumpScore = (slot: number): void => {
    const series = bus.getSeries()
    bus.setSeries({ ...series, scores: { ...series.scores, [slot]: (series.scores[slot] ?? 0) + 1 } })
    persistSeries()
  }
  globalShortcut.register('Control+Alt+1', () => bumpScore(1))
  globalShortcut.register('Control+Alt+2', () => bumpScore(2))
  globalShortcut.register('Control+Alt+0', () => {
    bus.setSeries({ ...bus.getSeries(), scores: {} })
    persistSeries()
  })
  // (Swap sides is Alt+T, watched by the helper rather than registered
  // here — see buildMemoryProvider.)
  globalShortcut.register('Control+Alt+H', () => {
    const win = getOverlayWindow()
    if (!win) createOverlayWindow()
    // Opacity, not hide()/show() — see the surface-death note in
    // overlayWindow.ts (applyDock).
    else if (win.getOpacity() > 0) win.setOpacity(0)
    else win.setOpacity(1)
  })
}

/** settings.json stores score keys as strings; the bus uses numeric slots. */
function normalizeSeries(s: { title?: string; scores: Record<string, number>; bestOf?: number }): {
  title?: string
  scores: Record<number, number>
  bestOf?: number
} {
  const scores: Record<number, number> = {}
  for (const [k, v] of Object.entries(s.scores)) scores[Number(k)] = v
  return { ...(s.title !== undefined ? { title: s.title } : {}), scores, ...(s.bestOf !== undefined ? { bestOf: s.bestOf } : {}) }
}

function denormalizeSeries(s: { title?: string; scores: Record<number, number>; bestOf?: number }): {
  title?: string
  scores: Record<string, number>
  bestOf?: number
} {
  const scores: Record<string, number> = {}
  for (const [k, v] of Object.entries(s.scores)) scores[String(k)] = v
  return { ...(s.title !== undefined ? { title: s.title } : {}), scores, ...(s.bestOf !== undefined ? { bestOf: s.bestOf } : {}) }
}
