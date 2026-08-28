import {
  ABSTRACT_PROTO_BASE,
  AGES,
  SPECIAL_WORKER_KEYS,
  type Age,
  type DataProvider,
  type FieldAvailability,
  type LiveSnapshot,
  type LiveSnapshotPlayer,
  type ProviderStatusSummary,
  type RawSnapshot,
  type ScanResultEntry,
  type SignatureFile,
  type UnitCounts
} from '@obelisk/shared'
import { HelperClient } from './helperClient'
import type { SignatureEntry, SignatureLoader } from '../config/signatureLoader'

export interface MemoryConfig {
  helperExePath: string
  /** Game process to attach to. Overridable for testing (e.g. test-target.exe). */
  exeName: string
  pollHz: number
  /** Force a specific signature file instead of build matching. */
  signaturePath?: string
}

/** Game window client area as the helper reports it (physical pixels). */
export interface GameWindowReport {
  found: boolean
  minimized: boolean
  /** Whether the game is the foreground window. */
  focused: boolean
  x: number
  y: number
  width: number
  height: number
}

export interface MemoryDiagnostics {
  attached: boolean
  pid?: number
  moduleBase?: string
  gameBuild?: string
  signaturePath: string | null
  signatureError?: string
  available: SignatureEntry[]
  signatures: Record<string, ScanResultEntry>
  chains: Record<string, ScanResultEntry>
  fields: FieldAvailability
  /** Version the helper binary reports on startup — it ships beside the app but versions itself. */
  helperVersion?: string
  helperRestarts: number
  /**
   * Epoch ms of the scan behind `signatures` and `chains`. Both tables are
   * point-in-time results of one scan — issued on attach, and again on
   * request — never a live view, so the panel showing them has to say when
   * they were taken. Chains especially: a chain that reads null at a menu is
   * `deref-failed` forever in this table even once a match makes it resolve.
   */
  scannedAt?: number
  /**
   * Last error the helper reported, cleared once the condition it described
   * is demonstrably over (a successful attach). Errors here are not all
   * fatal — "process not found" is the ordinary state of waiting for the
   * game to launch — so this is history, not a verdict on the current run.
   */
  lastError?: string
}

// How often to re-try attaching while the game process doesn't exist yet.
const ATTACH_RETRY_MS = 3000

// How long snapshots stay flagged `matchLoading` after the helper reports a
// world rebuild, unless the load completes first. Generous: while it is set
// the live hold is suppressed rather than the bar delayed, and the flag
// drops the moment every player's resources resolve.
const MATCH_LOADING_MS = 60_000

// Plausibility bounds — out-of-range reads become field errors rather than
// garbage on stream (a misresolved pointer yields wild values).
const CLAMP = {
  resource: [0, 200000] as const,
  pop: [0, 400] as const,
  villagers: [0, 400] as const,
  score: [0, 10_000_000] as const,
  // Registry counts are not population-bounded: they cover buildings, and
  // abstract-type entries tally the same unit under several lists.
  unitCount: [0, 100_000] as const,
  // Per-proto kills in one match. Deliberately tight: the kills array's true
  // length is unknown, so a read past its end is heap garbage, and garbage
  // is far likelier to be huge than to be a plausible battle figure.
  killCount: [0, 5000] as const
}

function inRange(v: number, [lo, hi]: readonly [number, number]): boolean {
  return Number.isFinite(v) && v >= lo && v <= hi
}

export class MemoryProvider implements DataProvider {
  readonly id = 'memory' as const

  private client: HelperClient | null = null
  private config: SignatureFile | null = null
  /** Epoch ms until which snapshots carry `matchLoading` (0 = not loading). */
  private loadingUntil = 0
  private snapshotCb: ((s: LiveSnapshot) => void) | null = null
  private statusCb: ((s: ProviderStatusSummary) => void) | null = null
  private gameWindowCb: ((r: GameWindowReport | null) => void) | null = null
  private hotkeyCb: ((name: string) => void) | null = null
  private attachRetryTimer: NodeJS.Timeout | null = null

  private diag: MemoryDiagnostics = {
    attached: false,
    signaturePath: null,
    available: [],
    signatures: {},
    chains: {},
    fields: {},
    helperRestarts: 0
  }

  constructor(
    private readonly cfg: MemoryConfig,
    private readonly loader: SignatureLoader
  ) {}

  getDiagnostics(): MemoryDiagnostics {
    // Return a shallow copy so callers can't observe later mutations through
    // the shared reference (e.g. stop() flipping `attached`).
    return { ...this.diag }
  }

  onSnapshot(cb: (s: LiveSnapshot) => void): void {
    this.snapshotCb = cb
  }
  onStatus(cb: (s: ProviderStatusSummary) => void): void {
    this.statusCb = cb
  }
  /** Overlay docking: game-window reports, `null` when the source goes away. */
  onGameWindow(cb: (r: GameWindowReport | null) => void): void {
    this.gameWindowCb = cb
  }
  /** Caster hotkey chords the helper watched go by, by action name. */
  onHotkey(cb: (name: string) => void): void {
    this.hotkeyCb = cb
  }

  /** Ask the helper where the game window is; the answer arrives via onGameWindow. */
  queryGameWindow(): void {
    if (this.diag.attached) this.client?.queryWindow()
  }

  /**
   * Re-run the signature and chain scan. The scan on attach is the only one
   * otherwise, so its chain results describe whatever the game happened to
   * be showing then — at a menu, every world-rooted chain is null and reads
   * `deref-failed`, and it stays that way in the panel through the match that
   * follows. Polling is unaffected either way: it re-resolves the chains it
   * needs every tick.
   */
  rescan(): boolean {
    if (!this.diag.attached || !this.client) return false
    this.client.scan()
    return true
  }

  async start(): Promise<void> {
    this.emitStatus({ state: 'starting', detail: `launching helper for ${this.cfg.exeName}` })
    const client = new HelperClient(this.cfg.helperExePath)
    this.client = client

    client.on('spawnError', (msg: string) => {
      this.diag.lastError = msg
      this.emitStatus({ state: 'error', detail: `helper spawn failed: ${msg}` })
    })
    client.on('exit', () => {
      this.diag.helperRestarts = client.restartCount
    })
    client.on('event', (evt) => this.onHelperEvent(evt))

    client.start()
  }

  async stop(): Promise<void> {
    if (this.attachRetryTimer) {
      clearTimeout(this.attachRetryTimer)
      this.attachRetryTimer = null
    }
    this.client?.stop()
    this.client = null
    this.diag.attached = false
    this.gameWindowCb?.(null)
    this.emitStatus({ state: 'stopped' })
  }

  /**
   * Keep trying to attach until the game exists, so launch order doesn't
   * matter: people start Obelisk and the game in whichever order and the
   * overlay connects when both are up. Also re-arms after a detach, which is
   * what the game exiting (and later relaunching) looks like.
   */
  private scheduleAttachRetry(): void {
    if (this.attachRetryTimer || !this.client) return
    this.attachRetryTimer = setTimeout(() => {
      this.attachRetryTimer = null
      this.client?.attach(this.cfg.exeName)
    }, ATTACH_RETRY_MS)
  }

  private onHelperEvent(evt: import('@obelisk/shared').HelperEvt): void {
    switch (evt.evt) {
      case 'ready':
        this.diag.helperVersion = evt.version
        this.client?.attach(this.cfg.exeName)
        this.emitStatus({ state: 'starting', detail: `attaching to ${this.cfg.exeName}` })
        break

      case 'attached': {
        if (this.attachRetryTimer) {
          clearTimeout(this.attachRetryTimer)
          this.attachRetryTimer = null
        }
        this.diag.attached = true
        this.diag.pid = evt.pid
        this.diag.moduleBase = evt.moduleBase
        this.diag.gameBuild = evt.buildVersion
        // Attaching settles every error that could have been reported while
        // waiting for the game — "process not found" above all, which is what
        // the wait looks like. Left standing it reads as a live fault in the
        // diagnostics panel for the whole session.
        delete this.diag.lastError

        const load = this.cfg.signaturePath
          ? this.loader.loadPath(this.cfg.signaturePath)
          : this.loader.loadForBuild(evt.buildVersion, this.cfg.exeName)
        this.diag.signaturePath = load.path
        this.diag.available = load.available
        if (load.error) this.diag.signatureError = load.error

        if (!load.file) {
          this.emitStatus({
            state: 'degraded',
            detail: load.error ?? 'no signature file',
            gameBuild: evt.buildVersion
          })
          return
        }
        this.config = load.file
        this.client?.loadConfig(load.file)
        this.client?.scan()
        this.emitStatus({ state: 'attached', detail: 'scanning signatures', gameBuild: evt.buildVersion })
        break
      }

      case 'worldRebuilt':
        // The loading screen, as the helper sees it: the match clock reset,
        // so a world is being built and full data is seconds away. Flag the
        // snapshots so the live hold stops carrying values forward from here.
        this.loadingUntil = Date.now() + MATCH_LOADING_MS
        break

      case 'detached':
        this.diag.attached = false
        this.loadingUntil = 0
        this.gameWindowCb?.(null)
        this.emitStatus({ state: 'starting', detail: `detached: ${evt.reason}; waiting for ${this.cfg.exeName}` })
        this.scheduleAttachRetry()
        break

      case 'windowRect':
        this.gameWindowCb?.({
          found: evt.found,
          minimized: evt.minimized,
          focused: evt.focused,
          x: evt.x,
          y: evt.y,
          width: evt.width,
          height: evt.height
        })
        break

      case 'hotkey':
        this.hotkeyCb?.(evt.name)
        break

      case 'scanResult': {
        this.diag.signatures = evt.signatures
        this.diag.chains = evt.chains
        this.diag.scannedAt = Date.now()
        // Polling needs whatever the player-array binding actually depends
        // on. A vtable-scan binding needs only its vtable signature — chains
        // are diagnostics for it, and requiring one here kept a healthy scan
        // stuck in `degraded` whenever the diagnostic chain failed to resolve.
        const binding = this.config?.bindings.playerArray
        const vtableOk =
          binding?.element === 'vtable-scan' &&
          binding.vtable !== undefined &&
          evt.signatures[binding.vtable]?.status === 'ok'
        const chainOk = Object.values(evt.chains).some((c) => c.status === 'ok')
        if (chainOk || vtableOk) {
          this.client?.poll(this.cfg.pollHz)
          this.emitStatus({ state: 'polling', detail: this.scanSummary(), gameBuild: this.diag.gameBuild })
        } else {
          this.emitStatus({
            state: 'degraded',
            detail: `nothing the binding needs resolved (${this.scanSummary()})`,
            gameBuild: this.diag.gameBuild
          })
        }
        break
      }

      case 'snapshot': {
        const { snapshot, fields } = this.translate(evt.raw)
        this.diag.fields = fields
        this.snapshotCb?.(snapshot)
        this.emitStatus({
          state: 'polling',
          detail: this.scanSummary(),
          fields,
          gameBuild: this.diag.gameBuild
        })
        break
      }

      case 'error':
        this.diag.lastError = evt.message
        // "process not found" just means the game isn't up yet — wait for it
        // rather than surfacing an error state.
        if (!this.diag.attached && evt.message.includes('process not found')) {
          this.emitStatus({ state: 'starting', detail: `waiting for ${this.cfg.exeName}` })
          this.scheduleAttachRetry()
        } else if (evt.fatal) {
          this.emitStatus({ state: 'error', detail: evt.message })
        }
        break
    }
  }

  private scanSummary(): string {
    const sigs = Object.values(this.diag.signatures)
    const ok = sigs.filter((s) => s.status === 'ok').length
    return `${ok}/${sigs.length} signatures resolved`
  }

  /** RawSnapshot → LiveSnapshot with clamps, plus per-field availability. */
  private translate(raw: RawSnapshot): { snapshot: LiveSnapshot; fields: FieldAvailability } {
    const fields: FieldAvailability = {}
    const mark = (key: string, ok: boolean): void => {
      if (!ok) {
        fields[key] = 'error'
      } else if (fields[key] !== 'error') {
        fields[key] = 'ok'
      }
    }

    const players: LiveSnapshotPlayer[] = raw.players.map((p) => {
      const num = (k: string): number | undefined => {
        const v = p.values[k]
        return typeof v === 'number' ? v : undefined
      }
      const clamped = (k: string, bounds: readonly [number, number]): number | undefined => {
        const v = num(k)
        if (v === undefined) {
          if (p.errors[k]) mark(`player.${k}`, false)
          return undefined
        }
        const ok = inRange(v, bounds)
        mark(`player.${k}`, ok)
        return ok ? v : undefined
      }

      const resources: Record<string, number> = {}
      const gatherers: Record<string, number> = {}
      const gathered: Record<string, number> = {}
      for (const r of ['food', 'wood', 'gold', 'favor'] as const) {
        const v = num(r)
        const ok = v !== undefined && inRange(v, CLAMP.resource)
        mark(`player.resources.${r}`, v !== undefined ? ok : !p.errors[r] ? true : false)
        if (ok) resources[r] = Math.round(v!)
        // Gatherer counts ride along when the config declares them; absent
        // fields simply leave the count off rather than erroring.
        const g = num(`${r}Gatherers`)
        if (g !== undefined && inRange(g, CLAMP.villagers)) gatherers[r] = Math.round(g)
        // Match totals gathered (the stats tracker) ride along the same way.
        const t = num(`${r}Gathered`)
        if (t !== undefined && inRange(t, CLAMP.score)) gathered[r] = Math.round(t)
      }

      const live: LiveSnapshotPlayer['live'] = {}
      if (Object.keys(resources).length) live.resources = resources
      if (Object.keys(gatherers).length) live.gatherers = gatherers
      if (Object.keys(gathered).length) live.resourcesGathered = gathered
      // APM arrives already computed, from the recording rather than memory,
      // so there is nothing to clamp or validate against a range — the helper
      // sends a figure only when it has one. Zero is kept: a player who has
      // done nothing is a real reading, and dropping it would blank the cell
      // exactly when it is most worth seeing.
      if (typeof p.eapm === 'number' && Number.isFinite(p.eapm)) live.eapm = p.eapm
      if (typeof p.actions === 'number' && Number.isFinite(p.actions)) live.actions = p.actions
      const vills = clamped('villagers', CLAMP.villagers)
      if (vills !== undefined) live.villagers = vills
      // Idle workers ride along when the config declares the field; like
      // the gatherer counts, absence just leaves the stat off the overlay.
      const idle = num('idleVillagers')
      if (idle !== undefined && inRange(idle, CLAMP.villagers)) live.idleWorkers = Math.round(idle)
      // Unit counts from the proto registries ride along when the config
      // declares them; absent means the manager sweep has not found the
      // player's registry (yet), and the stat simply stays off the overlay.
      const fish = num('fishingShips')
      if (fish !== undefined && inRange(fish, CLAMP.villagers)) live.fishingShips = Math.round(fish)
      // Special-worker headcount: at most one key is nonzero per player
      // (registries carry a 0 slot for foreign civs' protos), so the sum IS
      // the civ's special count. Summing also tolerates a config that only
      // declares some of the keys.
      let special: number | undefined
      for (const k of SPECIAL_WORKER_KEYS) {
        const v = num(k)
        if (v !== undefined && inRange(v, CLAMP.villagers)) special = (special ?? 0) + Math.round(v)
      }
      if (special !== undefined) live.specialWorkers = special
      const pop = clamped('pop', CLAMP.pop)
      if (pop !== undefined) live.pop = pop
      const popCap = clamped('popCap', CLAMP.pop)
      if (popCap !== undefined) live.popCap = popCap
      const mil = clamped('military', CLAMP.villagers)
      if (mil !== undefined) live.militaryPop = mil

      // The whole unit registry, when the config asks the helper for it.
      // Counts arrive keyed by proto id as strings (JSON has no numeric
      // keys); zero and negative entries are dropped rather than carried, so
      // a client can treat presence as "owns some".
      if (p.units) {
        const counts: UnitCounts = {}
        for (const [id, n] of Object.entries(p.units)) {
          const proto = Number(id)
          // The 5000+ zone is the abstract-type lists, where a unit is
          // tallied again under every category it belongs to. Including them
          // would double-count the army several times over.
          if (proto >= ABSTRACT_PROTO_BASE) continue
          if (Number.isInteger(proto) && typeof n === 'number' && n > 0 && inRange(n, CLAMP.unitCount)) {
            counts[proto] = Math.round(n)
          }
        }
        // Pricing happens once for every provider on the way into the state
        // bus (state/armyValue.ts), not here — the mock provider's armies
        // deserve the same number, and the proto table has no business being
        // a dependency of the memory reader.
        if (Object.keys(counts).length) live.unitCounts = counts
      }
      // Kills by victim proto ride the same shape — except that an EMPTY map
      // is kept, unlike unitCounts. The helper only sends the key when the
      // kills array was actually read, so {} means "read fine, no kills yet",
      // which is a real answer the pill should show as 0; absence still means
      // "could not read" and keeps the pill off.
      if (p.kills) {
        const kills: UnitCounts = {}
        for (const [id, n] of Object.entries(p.kills)) {
          const proto = Number(id)
          if (Number.isInteger(proto) && typeof n === 'number' && n > 0 && inRange(n, CLAMP.killCount)) {
            kills[proto] = Math.round(n)
          }
        }
        // {} is a real answer (no kills yet) — unlike unitCounts, where an
        // empty registry read means the sweep has not found the player.
        live.unitKills = kills
      }
      // The game's own total-kills counter (M_UnitsKilled), preferred over
      // summing the per-proto map — the array is read over a bounded span,
      // so its sum can undercount.
      const unitsKilled = num('unitsKilled')
      if (unitsKilled !== undefined && inRange(unitsKilled, CLAMP.unitCount)) {
        live.unitsKilled = Math.round(unitsKilled)
      }
      const score = clamped('score', CLAMP.score)
      if (score !== undefined) live.score = score

      const ageNum = num('age')
      if (ageNum !== undefined && ageNum >= 0 && ageNum < AGES.length) {
        live.age = AGES[Math.floor(ageNum)] as Age
        mark('player.age', true)
      } else if (ageNum !== undefined) {
        mark('player.age', false)
      }

      // Raw tech statuses ride at the provider level, not in `live`: the
      // state pipeline derives `live.upgrades` from them against the proto
      // table (state/armyValue.ts), where the mock's panel gets its shape
      // from too. Only the game's own 0/1/2 encoding is credible; anything
      // else is a misread and drops the whole map rather than one entry —
      // a partial panel would read as "not researched" on stream.
      let techStatuses: Record<number, number> | undefined
      if (p.techs) {
        const parsed: Record<number, number> = {}
        let valid = true
        for (const [id, status] of Object.entries(p.techs)) {
          const techId = Number(id)
          if (!Number.isInteger(techId) || typeof status !== 'number' || ![0, 1, 2].includes(status)) {
            valid = false
            break
          }
          parsed[techId] = status
        }
        mark('player.upgrades', valid)
        if (valid) techStatuses = parsed
      }
      // Relic identities: every relic unit the player owns, as relic tech
      // ids. Any non-integer means a misread of the manager, and the whole
      // list drops rather than naming a relic that is not there.
      let relicTechs: number[] | undefined
      if (Array.isArray(p.relics)) {
        const ids = p.relics.filter((t): t is number => Number.isInteger(t) && t >= 0)
        if (ids.length === p.relics.length) relicTechs = ids
      }
      // The training queue, straight onto the live state: one entry per
      // proto with a count and a percent. A malformed entry means a misread
      // action and drops the whole list — a queue missing an item reads as
      // a player training less than they are.
      if (Array.isArray(p.trainQueue)) {
        const items = p.trainQueue.filter(
          (q): q is { proto: number; count: number; pct: number } =>
            !!q &&
            Number.isInteger(q.proto) &&
            q.proto >= 0 &&
            Number.isInteger(q.count) &&
            q.count > 0 &&
            typeof q.pct === 'number' &&
            Number.isFinite(q.pct)
        )
        if (items.length === p.trainQueue.length) {
          live.trainQueue = items.map((q) => ({ proto: q.proto, count: q.count, pct: Math.max(0, Math.min(100, q.pct)) }))
        }
      }
      // Building positions: an input for the territory derivation. A single
      // malformed pair means a misread registry and drops the list.
      let buildingPositions: [number, number, number][] | undefined
      if (Array.isArray(p.buildings)) {
        const pts = p.buildings.filter(
          (b): b is [number, number, number] =>
            Array.isArray(b) && b.length === 3 && Number.isInteger(b[0]) && Number.isFinite(b[1]) && Number.isFinite(b[2])
        )
        if (pts.length === p.buildings.length) buildingPositions = pts
      }
      // Army positions: the other input to the derivation, same rule.
      let armyPositions: [number, number, number][] | undefined
      if (Array.isArray(p.army)) {
        const pts = p.army.filter(
          (u): u is [number, number, number] =>
            Array.isArray(u) && u.length === 3 && Number.isInteger(u[0]) && Number.isFinite(u[1]) && Number.isFinite(u[2])
        )
        if (pts.length === p.army.length) armyPositions = pts
      }
      // Research progress rides only alongside credible statuses — progress
      // for a tech tree that failed the status check is the same misread.
      // Individual out-of-range entries are dropped rather than the map: a
      // missing radial is cosmetic, unlike a wrong "researched" tier.
      let techProgress: Record<number, number> | undefined
      if (p.techProgress && techStatuses) {
        const parsed: Record<number, number> = {}
        let any = false
        for (const [id, pct] of Object.entries(p.techProgress)) {
          const techId = Number(id)
          if (Number.isInteger(techId) && typeof pct === 'number' && pct > 0 && pct < 100) {
            parsed[techId] = pct
            any = true
          }
        }
        if (any) techProgress = parsed
      }

      // Ambiguous economy-join candidates ride at the provider level like
      // techStatuses: an input for the state pipeline (which attributes one
      // by the unit registry against the proto table — resolveEconomyTwins),
      // not a stat. Numeric fields only; the attribution compares
      // populations and counts, so strings have no business in it.
      let economyCandidates: Array<Record<string, number>> | undefined
      if (p.joinCandidates?.length) {
        economyCandidates = p.joinCandidates.map((c) => {
          const out: Record<string, number> = {}
          for (const [k, v] of Object.entries(c)) {
            if (typeof v === 'number' && Number.isFinite(v)) out[k] = v
          }
          return out
        })
      }

      const name = typeof p.values['name'] === 'string' ? (p.values['name'] as string) : undefined
      const god = typeof p.values['god'] === 'string' ? (p.values['god'] as string) : undefined
      // The game stores colors as ARGB; the overlay wants '#rrggbb'.
      const colorNum = num('color')
      const color =
        colorNum !== undefined && Number.isInteger(colorNum)
          ? `#${(colorNum & 0xffffff).toString(16).padStart(6, '0')}`
          : undefined
      // Team number: a small non-negative integer; anything else is a
      // misread (freed world, wrong record) and the sides fall back to slot.
      const teamNum = num('team')
      const team =
        teamNum !== undefined && Number.isInteger(teamNum) && teamNum >= 0 && teamNum < 16 ? teamNum : undefined
      return {
        slot: p.slot,
        live,
        ...(name ? { nameFromGame: name } : {}),
        ...(god ? { godFromGame: god } : {}),
        ...(color ? { colorFromGame: color } : {}),
        ...(team !== undefined ? { teamFromGame: team } : {}),
        ...(techStatuses ? { techStatuses } : {}),
        ...(techProgress ? { techProgress } : {}),
        ...(relicTechs ? { relicTechs } : {}),
        ...(buildingPositions ? { buildingPositions } : {}),
        ...(armyPositions ? { armyPositions } : {}),
        ...(economyCandidates ? { economyCandidates } : {})
      }
    })

    const snapshot: LiveSnapshot = { players }
    if (typeof raw.matchTimeSec === 'number' && Number.isFinite(raw.matchTimeSec)) {
      snapshot.matchTimeSec = Math.max(0, Math.floor(raw.matchTimeSec))
    }
    // Surfaced in the availability map so the control panel and /ws show
    // whether the helper is answering the postgame question at all: 'ok'
    // when it reads either way, 'unresolved' when the config has no
    // postgameScreen binding or the mode stack could not be walked.
    if (typeof raw.onPostgameScreen === 'boolean') {
      snapshot.onPostgameScreen = raw.onPostgameScreen
      fields['postgameScreen'] = 'ok'
    } else {
      fields['postgameScreen'] = 'unresolved'
    }
    if (
      Array.isArray(raw.mapSize) &&
      raw.mapSize.length === 2 &&
      raw.mapSize.every((v) => Number.isFinite(v) && v > 0)
    ) {
      snapshot.mapSize = [raw.mapSize[0]!, raw.mapSize[1]!]
    }
    // The loading flag ends the moment the load visibly completed — every
    // player's economy resolved — or on its own timeout (a load that never
    // completes must not suppress the hold forever).
    const loadComplete =
      players.length > 0 &&
      players.every((p) =>
        (['food', 'wood', 'gold', 'favor'] as const).every((r) => p.live.resources?.[r] !== undefined)
      )
    if (loadComplete) {
      this.loadingUntil = 0
    } else if (Date.now() < this.loadingUntil) {
      snapshot.matchLoading = true
    }
    return { snapshot, fields }
  }

  private emitStatus(s: ProviderStatusSummary): void {
    this.statusCb?.(s)
  }
}
