import type { LiveSnapshot, LiveSnapshotPlayer } from '@obelisk/shared'

/** Trailing window the rate is measured over, in game seconds — the same
 *  span the chart panel's income tab uses, for the same reason: long enough
 *  to smooth walk/retask wobble, short enough to move with the game. */
const WINDOW_SEC = 60
/** Minimum span before a rate is published; below this the figure is noise. */
const MIN_SPAN_SEC = 10

interface Sample {
  time: number
  gathered: number
}

/**
 * Worker efficiency: food+wood+gold gathered per minute over the trailing
 * window, per POPULATION the economy occupies (villagers + fishing ships +
 * caravans, idle included) — so an Atlantean citizen's 3 pop is charged for
 * its double gathering, and pop-free Clay Peasants are not charged at all
 * (`economyPop`, by preference). Headcount is the fallback when the
 * registry could not be priced. An OUTCOME measure: every second a worker
 * spends walking, fleeing, garrisoned or idle earns nothing and drags the
 * figure, which is exactly the macro-quality signal (the caster supplies
 * the why).
 *
 * Favor is deliberately left out of the numerator: it gathers an order of
 * magnitude slower and by civ-specific means (Egyptian monuments earn it
 * with no workers at all), so including it would skew civs against each
 * other rather than measure their workers. For the same reason the workers
 * currently GATHERING favor — Greek villagers praying at a temple — leave
 * the denominator too: their output is not counted, so charging their pop
 * would only punish the civ that prays. The spectator HUD's own
 * per-resource gatherer count supplies the figure (`gatherers.favor`,
 * engaged workers only); a praying villager costs one pop on every civ that
 * prays, which is what is subtracted.
 *
 * Time running backward (new match, restarted replay) resets the windows,
 * same rule as the chart history and the loss tracker.
 */
export class EfficiencyTracker {
  private bySlot = new Map<number, Sample[]>()
  private lastTime: number | null = null

  apply(s: LiveSnapshot): LiveSnapshot {
    const time = s.matchTimeSec
    if (typeof time !== 'number' || !Number.isFinite(time)) return s
    if (this.lastTime !== null && time < this.lastTime - 2) this.bySlot.clear()
    this.lastTime = time

    let touched = false
    const players = s.players.map((p): LiveSnapshotPlayer => {
      const g = p.live.resourcesGathered
      if (!g) return p
      const gathered = (g.food ?? 0) + (g.wood ?? 0) + (g.gold ?? 0)

      let q = this.bySlot.get(p.slot)
      if (!q) {
        q = []
        this.bySlot.set(p.slot, q)
      }
      // One sample per game second; a paused replay refreshes the newest
      // sample in place, so the window neither grows nor drains while the
      // clock stands still.
      if (q.length === 0 || time > q[q.length - 1]!.time) q.push({ time, gathered })
      else q[q.length - 1] = { time, gathered }
      while (q.length > 0 && q[0]!.time < time - WINDOW_SEC) q.shift()

      const span = q.length >= 2 ? time - q[0]!.time : 0
      const praying = p.live.gatherers?.favor ?? 0
      const workers =
        (p.live.economyPop ?? (p.live.villagers ?? 0) + (p.live.fishingShips ?? 0) + (p.live.caravans ?? 0)) -
        praying
      if (span < MIN_SPAN_SEC || workers <= 0) return p

      const perMinute = ((gathered - q[0]!.gathered) / span) * 60
      touched = true
      return { ...p, live: { ...p.live, workerEfficiency: Math.max(0, perMinute / workers) } }
    })
    return touched ? { ...s, players } : s
  }

  clear(): void {
    this.bySlot.clear()
    this.lastTime = null
  }
}
