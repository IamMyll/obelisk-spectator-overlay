import {
  godPantheon,
  isEphemeralProto,
  isFishingShipProto,
  isSpecialWorkerProto,
  isTradeUnitProto,
  isVillagerProto,
  NATURE_TYPE
} from '@obelisk/shared'
import type { LiveSnapshot, LiveSnapshotPlayer, ProtoUnit } from '@obelisk/shared'

/** Class totals a player's registry sums to at one instant. */
interface ClassTotals {
  villagers: number
  /** The villager class weighed by pop — an Atlantean citizen 2, a Kuafu 3. */
  villagerPop: number
  /** The special-worker subset of the villager class (dwarves / hero citizens / Kuafu). */
  specials: number
  /** The pop-FREE villager subset (the Chinese Clay Peasant) — the workers
   *  whose deaths move the headcount but not the population, which is what
   *  lets the LOST tooltip explain a pill reading below its own headcount. */
  clay: number
  /** Fishing ships afloat, headcount and the pop they occupy — workers on
   *  the LOST pill alongside the villager class, tracked in their own
   *  totals so the tooltip can name them. */
  fishers: number
  fisherPop: number
  /** Trade caravans, headcount and pop — the same, including the Chinese
   *  PiXiu, which wears the game's TradeUnit tag. */
  caravans: number
  caravanPop: number
  units: number
}

const ZERO: ClassTotals = {
  villagers: 0,
  villagerPop: 0,
  specials: 0,
  clay: 0,
  fishers: 0,
  fisherPop: 0,
  caravans: 0,
  caravanPop: 0,
  units: 0
}

/**
 * How long a HUD-seen death may wait for its registry confirmation before
 * it is written off as a phantom. The observed corpse lag is ~5-6 game
 * seconds; anything the registry has not confirmed well past that was not
 * a death (the HUD count dipped for some other reason).
 */
const PENDING_EXPIRY_SEC = 15

interface Tracked {
  /** Deaths before tracking began, best known: the kills mirror at init. */
  base: ClassTotals
  /** The previous tick's class totals; null until the first registry read. */
  prev: ClassTotals | null
  /** Accumulated class-total drops since tracking began. */
  drops: ClassTotals
  /** The previous tick's HUD villager headcount; null until first seen. */
  prevHud: number | null
  /** The previous tick's clay-kills mirror, for same-tick attribution of
   *  HUD drops to pop-free deaths. */
  prevClayMirror: number | null
  /** HUD-seen deaths the registry has not confirmed yet, with when the HUD
   *  saw them and the pop they are estimated to have occupied. */
  pending: Array<{ time: number; n: number; pop: number }>
  /** Registry-confirmed deaths the HUD has not reflected yet (the reverse lead). */
  credit: number
}

/**
 * Deaths from the unit registry itself: a unit that disappears from a
 * player's identity-keyed registry DIED, whoever killed it — the opponent,
 * a boar, a wolf, tower fire, a temple sacrifice, or the delete key. This
 * is what makes the LOST pill gaia-inclusive, which the kills mirror
 * (deriveLosses) can never be.
 *
 * Drops are computed on CLASS TOTALS (all units; villagers, their pop
 * weight, and their special-worker subset; fishing ships and trade
 * caravans, the other two worker classes the LOST pill speaks), not per
 * proto, so a conversion
 * that swaps one proto for another inside the same class — an Atlantean
 * citizen promoted to hero citizen stays a villager at the same pop, and
 * only ever moves INTO the special subset — moves no total down and counts
 * no death. The known cost: Ragnarok, which converts villagers OUT of the
 * villager class wholesale, reads as villager deaths. (Those villagers are
 * in fact gone as villagers, so the number is arguably still the story.)
 *
 * TIMING: the registry keeps a dead unit counted until its corpse is
 * cleaned up, ~5-6 game seconds after the death a viewer sees. The HUD
 * economy record's villager headcount has no such lag, so drops of that
 * count are taken as deaths IMMEDIATELY and held "pending" until the
 * registry confirms them (which keeps the two sources from counting the
 * same death twice). A pending death the registry never confirms within
 * PENDING_EXPIRY_SEC is written off — armor against the HUD count dipping
 * for a reason that is not a death. A registry drop with nothing pending
 * (the HUD masked or trailed it) counts directly and leaves a credit that
 * absorbs the HUD's late echo. Pending deaths weigh the civ's ordinary
 * villager pop (2 for Atlanteans, else 1) until confirmation reweighs
 * them.
 *
 * Fishing ships and caravans have no HUD counterpart to lead with — the
 * economy record counts villagers only — so their deaths surface on the
 * registry's own schedule, a corpse-lag behind the villagers'. Nothing
 * double-counts them for the same reason: only one source sees them.
 *
 * Two guards keep the headcount honest:
 * - the opponent-kills mirror (already on the snapshot from deriveLosses)
 *   seeds the baseline when tracking starts mid-match and stays a FLOOR
 *   afterward — same-tick train-and-lose can mask a drop in both live
 *   sources, and the mirror never misses an opponent kill; the pop and
 *   clay figures seed and floor from their own proto-derived mirrors
 *   (deriveLosses reads WHICH protos died from the kill array), falling
 *   back to headcount at one pop apiece when those are absent;
 * - match time running backward (a new match or restarted replay) resets
 *   everything, same rule as the chart history.
 */
export class LossTracker {
  private bySlot = new Map<number, Tracked>()
  private lastTime: number | null = null

  apply(s: LiveSnapshot, byId: Map<number, ProtoUnit>): LiveSnapshot {
    const time = s.matchTimeSec
    if (typeof time === 'number' && Number.isFinite(time)) {
      if (this.lastTime !== null && time < this.lastTime - 2) this.bySlot.clear()
      this.lastTime = time
    }
    if (s.players.length === 0 || byId.size === 0) return s

    let touched = false
    const players = s.players.map((p): LiveSnapshotPlayer => {
      const counts = p.live.unitCounts
      if (!counts) return p

      const now: ClassTotals = { ...ZERO }
      for (const [id, n] of Object.entries(counts)) {
        const unit = byId.get(Number(id))
        // Registry transients — projectiles, decor, fog revealers — appear
        // and vanish by the second around any fight; counting them turns
        // every hunting volley into phantom unit deaths (observed live:
        // arrows and AttackRevealers flapping the unit total 6→8→6).
        if (!unit || unit.building || unit.types.includes(NATURE_TYPE) || isEphemeralProto(unit)) continue
        now.units += n
        if (isVillagerProto(unit)) {
          now.villagers += n
          now.villagerPop += (unit.pop ?? 0) * n
          if (isSpecialWorkerProto(unit)) now.specials += n
          if ((unit.pop ?? 0) === 0) now.clay += n
        } else if (isFishingShipProto(unit)) {
          now.fishers += n
          now.fisherPop += (unit.pop ?? 0) * n
        } else if (isTradeUnitProto(unit)) {
          now.caravans += n
          now.caravanPop += (unit.pop ?? 0) * n
        }
      }

      let t = this.bySlot.get(p.slot)
      if (!t) {
        const mirror = p.live.villagersLost ?? 0
        t = {
          base: {
            villagers: mirror,
            // The kill array remembers which protos died, so the pop and
            // clay mirrors seed exactly when available; headcount at one
            // pop apiece stays the fallback.
            villagerPop: p.live.villagersLostPop ?? mirror,
            specials: 0,
            clay: p.live.clayWorkersLost ?? 0,
            // Every fishing ship and caravan proto in the table costs
            // exactly one pop, so their mirrored headcount IS their pop —
            // no fallback assumption in it.
            fishers: p.live.fishingShipsLost ?? 0,
            fisherPop: p.live.fishingShipsLost ?? 0,
            caravans: p.live.caravansLost ?? 0,
            caravanPop: p.live.caravansLost ?? 0,
            units: p.live.unitsLost ?? 0
          },
          prev: null,
          drops: { ...ZERO },
          prevHud: null,
          prevClayMirror: p.live.clayWorkersLost ?? null,
          pending: [],
          credit: 0
        }
        this.bySlot.set(p.slot, t)
      }
      const registryDropTick = t.prev ? Math.max(0, t.prev.villagers - now.villagers) : 0
      if (t.prev) {
        for (const k of Object.keys(ZERO) as Array<keyof ClassTotals>) {
          t.drops[k] += Math.max(0, t.prev[k] - now[k])
        }
      }
      t.prev = now

      // The instant signal: the HUD headcount. A drop first cancels any
      // registry credit (the registry led — that death is already counted),
      // and the remainder becomes a pending death, counted NOW. Each event
      // carries its own POP weight: normally the civ's ordinary villager,
      // but the portion covered by a same-tick rise of the CLAY mirror
      // weighs 0 — the kill array just said the dead were clay peasants,
      // and weighing them anyway pushed the pill one over its tooltip
      // (observed live on a paused replay, frozen inside the corpse lag).
      const clayMirror = p.live.clayWorkersLost
      const clayRise =
        typeof clayMirror === 'number' && t.prevClayMirror !== null ? Math.max(0, clayMirror - t.prevClayMirror) : 0
      if (typeof clayMirror === 'number') t.prevClayMirror = clayMirror
      const hud = p.live.villagers
      let hudDropTick = 0
      if (typeof hud === 'number') {
        if (t.prevHud !== null) hudDropTick = Math.max(0, t.prevHud - hud)
        t.prevHud = hud
      }
      const stamp = typeof time === 'number' ? time : (this.lastTime ?? 0)
      const cancelled = Math.min(hudDropTick, t.credit)
      t.credit -= cancelled
      const pend = hudDropTick - cancelled
      if (pend > 0) {
        const estPop = godPantheon(p.godFromGame) === 'atlantean' ? 2 : 1
        const clayCovered = Math.min(pend, clayRise)
        t.pending.push({ time: stamp, n: pend, pop: (pend - clayCovered) * estPop })
      }
      // Registry drops confirm pending deaths oldest-first (their pop
      // shrinking proportionally); any excess is a registry-led death,
      // already in `drops`, whose HUD echo may follow.
      let confirm = registryDropTick
      while (confirm > 0 && t.pending.length) {
        const head = t.pending[0]!
        const take = Math.min(confirm, head.n)
        head.pop -= (head.pop * take) / head.n
        head.n -= take
        confirm -= take
        if (head.n === 0) t.pending.shift()
      }
      t.credit += confirm
      t.pending = t.pending.filter((e) => stamp - e.time <= PENDING_EXPIRY_SEC)
      const pendingN = t.pending.reduce((a, e) => a + e.n, 0)
      const pendingPop = t.pending.reduce((a, e) => a + e.pop, 0)

      // The pop and clay mirrors are proto-derived (deriveLosses), so they
      // are true floors the same way the headcount mirror is.
      const villagersLostPop = Math.max(
        t.base.villagerPop + t.drops.villagerPop + pendingPop,
        p.live.villagersLostPop ?? 0
      )
      const fishingShipsLost = Math.max(t.base.fishers + t.drops.fishers, p.live.fishingShipsLost ?? 0)
      const caravansLost = Math.max(t.base.caravans + t.drops.caravans, p.live.caravansLost ?? 0)

      touched = true
      return {
        ...p,
        live: {
          ...p.live,
          villagersLost: Math.max(t.base.villagers + t.drops.villagers + pendingN, p.live.villagersLost ?? 0),
          villagersLostPop,
          specialWorkersLost: t.base.specials + t.drops.specials,
          clayWorkersLost: Math.max(t.base.clay + t.drops.clay, p.live.clayWorkersLost ?? 0),
          fishingShipsLost,
          caravansLost,
          // The pill's own figure: every worker's pop together. Floored by
          // the kills mirror like its parts, so a mid-match start still
          // shows the boats and caravans the opponent already took.
          workersLostPop: Math.max(
            villagersLostPop + t.base.fisherPop + t.drops.fisherPop + t.base.caravanPop + t.drops.caravanPop,
            p.live.workersLostPop ?? 0
          ),
          unitsLost: Math.max(t.base.units + t.drops.units, p.live.unitsLost ?? 0)
        }
      }
    })
    return touched ? { ...s, players } : s
  }

  clear(): void {
    this.bySlot.clear()
    this.lastTime = null
  }
}
