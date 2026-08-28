import type { LiveSnapshot, LiveSnapshotPlayer } from '@obelisk/shared'

/**
 * Carries the last real reading of every live value forward across polls that
 * did not deliver it.
 *
 * A poll is a set of independent memory reads, and any of them can come back
 * empty for a tick without the match having changed: a player record is
 * re-matched, a value is caught mid-write, the vtable sweep is between
 * refreshes. The overlay treats a missing value as "not detected" and hides
 * the bar, so a single such tick blanked the whole strip and the next tick
 * brought it back — at 30 Hz, a blink.
 *
 * Holding is deliberately *per value*, not per player or per snapshot: a
 * field that genuinely stops resolving must age out on its own schedule
 * rather than being kept alive by its neighbours still arriving.
 *
 * The hold is time-boxed, and it is cleared outright when the world is known
 * to have been rebuilt. Both matter for the same reason: last match's numbers
 * must never appear over the next match's loading screen.
 */

/**
 * How long a value may be reused after the last poll that really read it.
 *
 * Long enough to cover a run of dropped ticks at any supported poll rate
 * (60 ticks at 30 Hz, 2 at the 1 Hz floor); short enough that the tail of
 * stale numbers after a match ends is a blink of its own rather than a
 * lingering display. In practice the explicit clears below usually fire
 * first.
 */
export const HOLD_MS = 2000

/**
 * Backward clock movement beyond this is a world teardown — a new match, a
 * reloaded replay, or a seek — rather than read jitter on the match clock.
 * Mirrors the helper's own watchdog, which is what makes both agree about
 * when cached state stops being trustworthy.
 */
const CLOCK_RESET_TOLERANCE_SEC = 2

interface HeldValue {
  value: unknown
  /** When a poll last really delivered this value. */
  at: number
}

/** Flatten a nested value object to dotted paths, dropping absent entries. */
function flatten(obj: Record<string, unknown>, prefix = ''): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const [key, value] of Object.entries(obj)) {
    if (value === undefined) continue
    const path = prefix ? `${prefix}.${key}` : key
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [k, v] of flatten(value as Record<string, unknown>, path)) out.set(k, v)
    } else {
      out.set(path, value)
    }
  }
  return out
}

function unflatten(fields: Iterable<[string, unknown]>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [path, value] of fields) {
    const parts = path.split('.')
    let cursor = out
    for (const part of parts.slice(0, -1)) {
      const next = cursor[part]
      cursor = (next && typeof next === 'object' ? next : (cursor[part] = {})) as Record<string, unknown>
    }
    cursor[parts[parts.length - 1]!] = value
  }
  return out
}

export class LiveHold {
  private held = new Map<number, Map<string, HeldValue>>()
  private matchTime: HeldValue | null = null
  /** Last clock value a poll really delivered, for teardown detection. */
  private lastClockSec: number | null = null

  /** Forget everything. Used when the provider stops or the world is rebuilt. */
  clear(): void {
    this.held.clear()
    this.matchTime = null
    this.lastClockSec = null
  }

  /**
   * Merge `snapshot` over what is held and return the result: every value the
   * poll delivered, plus the most recent reading of anything it did not, up
   * to [`HOLD_MS`] old.
   */
  apply(snapshot: LiveSnapshot, now: number = Date.now()): LiveSnapshot {
    // A world being rebuilt invalidates everything: values from the previous
    // match must not survive into the next one.
    const clock = snapshot.matchTimeSec
    const wentBackwards =
      clock !== undefined &&
      this.lastClockSec !== null &&
      clock < this.lastClockSec - CLOCK_RESET_TOLERANCE_SEC
    if (snapshot.matchLoading || wentBackwards) this.clear()
    if (clock !== undefined) this.lastClockSec = clock

    for (const player of snapshot.players) {
      const fields = this.held.get(player.slot) ?? new Map<string, HeldValue>()
      const { slot: _slot, ...rest } = player
      for (const [path, value] of flatten(rest as Record<string, unknown>)) {
        fields.set(path, { value, at: now })
      }
      this.held.set(player.slot, fields)
    }
    if (clock !== undefined) this.matchTime = { value: clock, at: now }

    const cutoff = now - HOLD_MS
    const players: LiveSnapshotPlayer[] = []
    for (const [slot, fields] of this.held) {
      for (const [path, held] of fields) {
        if (held.at < cutoff) fields.delete(path)
      }
      if (fields.size === 0) {
        this.held.delete(slot)
        continue
      }
      const rebuilt = unflatten([...fields].map(([path, held]) => [path, held.value]))
      // `live` is required on the wire even when every field inside it aged
      // out, so downstream can read it without a guard.
      players.push({ slot, live: {}, ...rebuilt } as LiveSnapshotPlayer)
    }
    players.sort((a, b) => a.slot - b.slot)

    if (this.matchTime && this.matchTime.at < cutoff) this.matchTime = null

    return {
      ...(this.matchTime ? { matchTimeSec: this.matchTime.value as number } : {}),
      ...(snapshot.matchLoading ? { matchLoading: true } : {}),
      players
    }
  }
}
