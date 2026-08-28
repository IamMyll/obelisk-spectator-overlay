import { HISTORY_METRICS } from '@obelisk/shared'
import type { Age, HistoryMetric, LiveSnapshot, StatHistoryPayload } from '@obelisk/shared'

/** Game-seconds between samples. 2s keeps an hour of match at 1800 columns —
 *  small enough to serve whole on every fetch, fine enough for the curves. */
const SAMPLE_INTERVAL_SEC = 2

/** Hard cap on stored columns (~3h of match). Past it the OLDEST half is
 *  dropped in one splice — an amortised trim instead of a per-sample shift. */
const MAX_SAMPLES = 5400

type Row = Record<HistoryMetric, Array<number | null>>

const emptyRow = (): Row => {
  const row = {} as Row
  for (const m of HISTORY_METRICS) row[m] = []
  return row
}

/** One player's chartable numbers at this instant, by metric. */
function metricValues(live: LiveSnapshot['players'][number]['live']): Record<HistoryMetric, number | null> {
  const g = live.resourcesGathered
  return {
    army: live.armyValue ?? null,
    eco: live.economyValue ?? null,
    // Every living worker: villagers plus fishing ships and caravans (by
    // preference). The boats and caravans are registry reads that may lag a
    // tick behind the villager count; absent, they add nothing.
    villagers: live.villagers !== undefined ? live.villagers + (live.fishingShips ?? 0) + (live.caravans ?? 0) : null,
    kills: live.unitsKilled ?? null,
    // Villagers, fishing ships and caravans together (by preference: a raid
    // on the docks is villager damage too). Falls back to the villager-only
    // count for a provider that supplies only that.
    villagerKills: live.workersKilled ?? live.villagersKilled ?? null,
    // Cumulative, like `gathered`: the chart differentiates it into a
    // trailing eAPM rate rather than plotting an average that flattens.
    actions: live.actions ?? null,
    // Share of claimed land, already a percentage that sums to 100 across
    // the players (see state/mapControl.ts); charts directly on a 0..100 axis.
    mapControl: live.mapControlPct ?? null,
    // Face-value sum: the income chart differentiates this, and a rate in
    // plain resources/minute is the number casters speak in.
    gathered: g ? (g.food ?? 0) + (g.wood ?? 0) + (g.gold ?? 0) + (g.favor ?? 0) : null,
    // Trade efficiency: army value killed ÷ army value lost. Null until
    // both sides are nonzero (0/0 and ∞ chart nothing useful) and capped
    // at 10 so one early snipe cannot flatten the whole plot.
    armyEff:
      live.armyValueKilled !== undefined &&
      live.armyValueDied !== undefined &&
      live.armyValueKilled > 0 &&
      live.armyValueDied > 0
        ? Math.round(Math.min(live.armyValueKilled / live.armyValueDied, 10) * 100) / 100
        : null
  }
}

/**
 * The time series behind the chart panel: army value, eco value, villager
 * count, kills, villager kills, resources gathered and age-up events per
 * player, sampled on the GAME clock.
 *
 * Fed every enriched snapshot; it decides for itself which ones become
 * samples. Keyed to `matchTimeSec` because playback speed must not bend the
 * x-axis: a replay watched at 8x yields the same curves as one watched at
 * 1x. Match time is monotonic within a match — replays cannot seek, only
 * pause and change speed — so time moving BACKWARD is the reliable sign of
 * a new match (or a restarted replay, which is a new world too) and clears
 * the buffer. History begins when Obelisk begins watching; there is nothing
 * to reconstruct before that.
 */
export class StatHistory {
  private t: number[] = []
  private series = new Map<number, Row>()
  private events: Array<{ t: number; slot: number; age: Age }> = []
  /** Last age seen per slot — the edge detector behind the event markers. */
  private ages = new Map<number, Age>()

  /** Consider one enriched snapshot for sampling. */
  sample(s: LiveSnapshot): void {
    const time = s.matchTimeSec
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0) return
    if (s.players.length === 0) return

    const last = this.t[this.t.length - 1]
    // Time ran backward: a new match or a restarted replay. (Small jitter is
    // tolerated — a torn clock read must not wipe a half-hour of series.)
    if (last !== undefined && time < last - SAMPLE_INTERVAL_SEC) this.clear()
    else if (last !== undefined && time - last < SAMPLE_INTERVAL_SEC) return

    // Age-up events are edge-triggered OUTSIDE the sample columns, but only
    // recorded here alongside them so events and series share a clock.
    for (const p of s.players) {
      const age = p.live.age
      if (!age) continue
      const prev = this.ages.get(p.slot)
      this.ages.set(p.slot, age)
      // The first age seen is a baseline, not an advancement.
      if (prev !== undefined && age !== prev) {
        this.events.push({ t: time, slot: p.slot, age })
      }
    }

    const n = this.t.length
    this.t.push(time)
    for (const p of s.players) {
      let row = this.series.get(p.slot)
      if (!row) {
        row = emptyRow()
        this.series.set(p.slot, row)
      }
      const values = metricValues(p.live)
      for (const m of HISTORY_METRICS) {
        // A player first seen mid-series (late join of the reader, not of
        // the player) back-fills with nulls so columns stay aligned.
        while (row[m].length < n) row[m].push(null)
        row[m].push(values[m])
      }
    }
    // Players absent from THIS snapshot pad too, for the same alignment.
    for (const row of this.series.values()) {
      for (const m of HISTORY_METRICS) {
        while (row[m].length < n + 1) row[m].push(null)
      }
    }

    if (this.t.length > MAX_SAMPLES) {
      const drop = Math.floor(MAX_SAMPLES / 2)
      this.t.splice(0, drop)
      for (const row of this.series.values()) {
        for (const m of HISTORY_METRICS) row[m].splice(0, drop)
      }
      const cutoff = this.t[0]!
      this.events = this.events.filter((e) => e.t >= cutoff)
    }
  }

  clear(): void {
    this.t = []
    this.series.clear()
    this.events = []
    this.ages.clear()
  }

  payload(): StatHistoryPayload {
    return {
      t: this.t,
      players: [...this.series.entries()]
        .sort(([a], [b]) => a - b)
        .map(([slot, row]) => ({ slot, ...row })),
      events: this.events
    }
  }
}
