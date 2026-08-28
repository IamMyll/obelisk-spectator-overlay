import type { SignatureFile } from './signatureSchema'

/**
 * NDJSON stdio protocol between the Electron main process and
 * obelisk-helper.exe (Rust). One JSON message per line, both directions.
 * The Rust side mirrors these types in protocol.rs.
 */

/**
 * Where the helper should read memory from.
 * - `native` — a process on this machine, via ReadProcessMemory.
 * - `vmm` — a process inside a VM guest, read from the host via MemProcFS
 *   (legacy; the game is read natively).
 */
export type HelperSource = 'native' | 'vmm'

export type HelperCmd =
  | {
      cmd: 'attach'
      exeName: string
      /** Defaults to 'native' when omitted. */
      source?: HelperSource
      /** LeechCore device string, e.g. 'hvmm' or 'hvmm://id=3'. `vmm` only. */
      device?: string
      /** Explicit path to vmm.dll when it is not on PATH. `vmm` only. */
      vmmDll?: string
    }
  | { cmd: 'loadConfig'; config: SignatureFile }
  | { cmd: 'scan' }
  | { cmd: 'poll'; hz: number }
  | { cmd: 'stopPoll' }
  | { cmd: 'readProbe'; address: string; type: string }
  /** Ask where the attached game's window client area is (→ `windowRect`). */
  | { cmd: 'queryWindow' }
  | { cmd: 'shutdown' }

export type SigResolveStatus = 'ok' | 'not-found' | 'ambiguous' | 'deref-failed'

export interface ScanResultEntry {
  status: SigResolveStatus
  /** Resolved address (hex) when ok. */
  address?: string
  matchCount?: number
  /** For chains: which step failed (0-based), and what was read. */
  failedStep?: number
  detail?: string
}

/** Raw per-binding values read in one poll tick. */
export interface RawPlayerData {
  slot: number
  values: Record<string, number | string | null>
  errors: Record<string, string>
  /**
   * The player's whole unit registry as `protoId → count`, nonzero entries
   * only — sent when `bindings.unitCounts.reportAll` is set. A player holds
   * on the order of a hundred distinct protos, so this is small even though
   * the registry has thousands of slots, and it costs the helper one bulk
   * read rather than one read per named proto.
   */
  units?: Record<string, number>
  /**
   * Units this player has KILLED as `victimProtoId → kills`, nonzero entries
   * only — sent when `bindings.killCounts` is configured and the player's
   * kill-statistics object resolves. Same compact shape as `units`, read as
   * one bulk read of the game's per-proto kills array.
   */
  kills?: Record<string, number>
  /**
   * Upgrade-tech statuses as `techId → status` (0 unobtainable, 1 obtainable,
   * 2 active/researched — the game's own cTechStatus encoding), for the ids
   * `bindings.techStatus.techIds` names. Sent only when the player's tech
   * tree resolved AND its tech count matched the config's `expectedCount`;
   * absence means "could not read", never "nothing researched". Ids whose
   * per-player record is unallocated are simply left out (the game lazily
   * allocates them; an untouched tech has no status worth reporting).
   */
  techs?: Record<string, number>
  /**
   * The relic TECH id of every relic unit this player owns, garrisoned or
   * carried, from the game's relic manager. Absent when it could not be
   * read — never "no relics".
   */
  relics?: number[]
  /**
   * [protoId, x, z] of every building this player owns (bindings.mapControl)
   * — the proto so map control can weight a town center above a house.
   */
  buildings?: [number, number, number][]
  /**
   * [protoId, x, z] of every living military unit this player owns
   * (bindings.mapControl.armyProtos) — the army-presence input to map
   * control. Absent when it could not be read — never "no army".
   */
  army?: [number, number, number][]
  /**
   * Research progress for techs currently mid-research, `techId → percent`
   * strictly between 0 and 100 (the game's own kbTechGetPercentComplete
   * scale; researched techs read exactly 100 and are left out). Sent only
   * when `techStatus.progressOffset` is configured and the tech tree
   * resolved; an empty map is a real "nothing in progress".
   */
  techProgress?: Record<string, number>
  /**
   * What the player is training, one entry per proto: items queued across
   * their buildings and the percent complete of the furthest-along one.
   * Sent when `trainQueue` is configured and the world and the player's
   * registries read cleanly; an empty list is a real "nothing training".
   */
  trainQueue?: Array<{ proto: number; count: number; pct: number }>
  /**
   * The distinct economy-record value-sets that all matched this player's
   * join keys while the keys were ambiguous (every player at the same pop) —
   * sent exactly then. The helper cannot tell them apart; the app can, by
   * checking each candidate's `military` figure against the military
   * population the player's identity-keyed unit registry implies (see
   * state/armyValue.ts's resolveEconomyTwins). Absence means the join
   * resolved or found nothing.
   */
  joinCandidates?: Array<Record<string, number | string | null>>
  /**
   * Match-average **effective** actions per minute, read from the recording
   * the game is writing rather than from memory — commands live in memory for
   * under a microsecond, so no poll can count them, while the recording keeps
   * every one with its owner.
   *
   * Absent means "no figure yet": no recording found, the match too young for
   * the number to mean anything, or the walk desynchronised. Zero is a real
   * reading — a player who has issued nothing.
   */
  eapm?: number
  /**
   * Cumulative effective actions this match — the counter `eapm` averages,
   * sent so the chart can differentiate it into a trailing rate rather than
   * plotting an average that flattens.
   */
  actions?: number
}

export interface RawSnapshot {
  matchTimeSec?: number | null
  /** Map dimensions in game units, [x, z] (bindings.mapControl). */
  mapSize?: [number, number] | null
  /**
   * The postgame report is on screen, read from the game's mode manager.
   * Absent when the config has no `postgameScreen` binding or the probe
   * could not read — "unknown", never "no".
   */
  onPostgameScreen?: boolean | null
  players: RawPlayerData[]
}

export type HelperEvt =
  | { evt: 'ready'; version: string }
  | { evt: 'attached'; pid: number; moduleBase: string; buildVersion: string }
  | { evt: 'detached'; reason: string }
  | { evt: 'configLoaded'; buildVersion: string }
  | { evt: 'scanResult'; signatures: Record<string, ScanResultEntry>; chains: Record<string, ScanResultEntry> }
  | { evt: 'snapshot'; raw: RawSnapshot }
  /**
   * The match clock jumped backward: the world is being torn down and
   * rebuilt — a match is loading (or a replay restarted/seeked). Arrives
   * during the loading screen, before any records are sweepable.
   */
  | { evt: 'worldRebuilt' }
  | { evt: 'probeResult'; address: string; value: number | string | null; error?: string }
  /**
   * The game window's client area in PHYSICAL screen pixels (convert with
   * Electron's `screen.screenToDipRect` before positioning windows). `found`
   * false = no visible window; `minimized` means the coordinates are
   * meaningless and must not be applied; `focused` reports whether the game
   * is the foreground window.
   */
  | { evt: 'windowRect'; found: boolean; minimized: boolean; focused: boolean; x: number; y: number; width: number; height: number }
  /**
   * A caster hotkey chord went by. The helper WATCHES the keyboard rather
   * than registering a system hotkey, so the chord still reaches whatever
   * program has focus; `name` is the action ("swapSides"), not the keys.
   */
  | { evt: 'hotkey'; name: string }
  | { evt: 'error'; fatal: boolean; message: string }

export function encodeCmd(cmd: HelperCmd): string {
  return JSON.stringify(cmd) + '\n'
}

export function parseEvt(line: string): HelperEvt | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    const obj = JSON.parse(trimmed) as HelperEvt
    if (typeof obj === 'object' && obj !== null && 'evt' in obj) return obj
    return null
  } catch {
    return null
  }
}
