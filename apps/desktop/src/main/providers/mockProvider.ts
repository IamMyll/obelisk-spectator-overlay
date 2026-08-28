import type { DataProvider, LiveSnapshot, Pantheon, ProviderStatusSummary } from '@obelisk/shared'
import { godPantheon } from '@obelisk/shared'
import { MatchSimulation, getScenario, SCENARIOS, type MockScenario } from '@obelisk/mock-engine'

export interface MockConfig {
  scenarioId: string
  /** Simulation speed multiplier (1 = real time). */
  speed: number
  seed: number
}

export const DEFAULT_MOCK_CONFIG: MockConfig = { scenarioId: 'standard-1v1', speed: 4, seed: 1337 }

const POLL_HZ = 4

/** The mock opens ~25 minutes in, by preference: the interesting overlay is
 *  the late-game one — big armies, fat stockpiles, trade and fishing. */
const MOCK_START_AT_SEC = 1500

/**
 * Units the mock spreads a simulated army across, by proto NAME — resolved to
 * ids against the installed proto table so the drawer shows real names and
 * the army value uses real prices. Names rather than ids because ids move
 * between game builds and this is a development fixture, not calibration.
 */
const MOCK_ARMY_COMPOSITION = [
  'Hoplite',
  'Toxotes',
  'Hippeus',
  'Militia',
  'Myrmidon',
  'Peltast',
  'Hypaspist',
  'Prodromos',
  'Katapeltes',
  'Petrobolos',
  'Helepolis',
  'Cheiroballista',
  'Pentekonter',
  'Trireme',
  'Juggernaut',
  'Cyclops',
  'Minotaur',
  'Centaur',
  'Hydra',
  'Medusa',
  'Manticore',
  'Colossus',
  'Chimera',
  'Carcinos',
  'NemeanLion',
  'Scylla',
  'Jason',
  'Heracles',
  'Achilles',
  'Odysseus',
  'Theseus',
  'Hippolyta',
  'Atalanta',
  'Bellerophon',
  'Perseus',
  'Polyphemus'
] as const

/** Share of the army each composition slot gets; trailing entries are
 *  dropped when unresolved. Deliberately MANY small shares: a late-game
 *  roster this wide overflows the screen-height unit columns, which is
 *  what exercises their vertical scrollbar. */
const MOCK_ARMY_WEIGHTS = [
  0.06, 0.05, 0.045, 0.04, 0.03,
  ...Array.from({ length: 31 }, () => 0.025)
]

/**
 * Victims the mock's simulated raids kill, by proto name — villager protos
 * (a plain villager and a dwarf, so the AbstractVillager classification is
 * exercised on a special worker too) plus one soldier, so the villager
 * tally must FILTER rather than just sum.
 */
const MOCK_KILL_VICTIMS = ['VillagerNorse', 'VillagerDwarf', 'Hoplite'] as const
const MOCK_KILL_WEIGHTS = [0.5, 0.1, 0.4]

/**
 * Each civ's worker, trade and fishing protos, so the mock's registry
 * carries the whole economy and not just the army. The derived stats need
 * this: villagerPop, the eco value and the caravan pill all read the
 * REGISTRY — a mock registry without workers made the villager pill show
 * a confident 0.
 */
const MOCK_CIV_PROTOS: Partial<
  Record<Pantheon, { villager: string; special?: string; caravan: string; fishing: string }>
> = {
  greek: { villager: 'VillagerGreek', caravan: 'CaravanGreek', fishing: 'FishingShipGreek' },
  egyptian: { villager: 'VillagerEgyptian', caravan: 'CaravanEgyptian', fishing: 'FishingShipEgyptian' },
  norse: { villager: 'VillagerNorse', special: 'VillagerDwarf', caravan: 'CaravanNorse', fishing: 'FishingShipNorse' },
  atlantean: {
    villager: 'VillagerAtlantean',
    special: 'VillagerAtlanteanHero',
    caravan: 'CaravanAtlantean',
    fishing: 'FishingShipAtlantean'
  },
  chinese: { villager: 'VillagerChinese', special: 'Kuafu', caravan: 'CaravanChinese', fishing: 'FishingShipChinese' }
}

type MockUpgrades = Partial<
  Record<'weapons' | 'armor' | 'shields' | 'ballistics' | 'gold' | 'wood' | 'farm', string>
>

/**
 * Upgrade deltas the mock applies cumulatively, one step per interval, so
 * the upgrades panel visibly progresses through every line of a mock match.
 * Player 2 runs one step behind, so the two panels differ.
 */
const MOCK_UPGRADE_DELTAS: MockUpgrades[] = [
  {},
  { weapons: 'CopperWeapons', gold: 'Pickaxe' },
  { armor: 'CopperArmor', wood: 'HandAxe' },
  { shields: 'CopperShields', farm: 'Plow' },
  { weapons: 'BronzeWeapons', ballistics: 'Ballistics' },
  { armor: 'BronzeArmor', gold: 'ShaftMine' },
  { shields: 'BronzeShields', wood: 'BowSaw' },
  { weapons: 'IronWeapons', farm: 'Irrigation' },
  { armor: 'IronArmor', gold: 'Quarry' },
  { shields: 'IronShields', wood: 'Carpenters' },
  { farm: 'FloodControl' },
  // The Thor-only fourth armory tier, so the 4/4 display is exercised.
  { weapons: 'DwarvenWeapons', armor: 'MeteoricIronArmor', shields: 'DragonscaleShields' }
]
/** The cumulative states: step N is every delta up to N merged. */
const MOCK_UPGRADE_STEPS: MockUpgrades[] = MOCK_UPGRADE_DELTAS.map((_, i) =>
  Object.assign({}, ...MOCK_UPGRADE_DELTAS.slice(0, i + 1))
)
const MOCK_UPGRADE_STEP_SEC = 25

/**
 * Relics the mock "captures" over the match, one every interval, so the
 * relic pills and their tooltips are exercisable without the game. Real
 * relic TECH names — the identifiers the real provider derives from active
 * Relic* techs; the renderer resolves labels, bonus text and icons from
 * the client proto table exactly as it does live.
 *
 * Chosen for DISTINCT art (statue, ankh, hare): the game ships ~43 relic
 * icons shared by category across its 114 relics — Head of Orpheus and
 * Pygmalion's Statue genuinely wear the same statue icon, in the game's
 * own UI too — so a demo picking two statue relics looked like a bug.
 * When live captures collide on art the same way, the tooltip's name is
 * what tells them apart.
 */
const MOCK_RELIC_NAMES = ['RelicHeadOfOrpheus', 'RelicAnkhofRa', 'RelicJadeHare']
const MOCK_RELIC_STEP_SEC = 90

/**
 * Drives the deterministic mock simulation at poll rate, applying the
 * scenario's degradation behavior (dropped fields, attach flapping,
 * stats-only) so every tier and status path is exercisable without the game.
 */
export class MockProvider implements DataProvider {
  readonly id = 'mock' as const

  private sim: MatchSimulation | null = null
  private scenario: MockScenario | null = null
  private timer: NodeJS.Timeout | null = null
  private accumulator = 0
  private flapAttached = true
  private lastFlapSwitch = 0
  private snapshotCb: ((s: LiveSnapshot) => void) | null = null
  private statusCb: ((s: ProviderStatusSummary) => void) | null = null

  constructor(
    private config: MockConfig = DEFAULT_MOCK_CONFIG,
    /**
     * Proto id lookup by unit name, from the installed table. Without it the
     * mock simply reports no unit counts — the same shape as a game whose
     * registry has not been swept yet, which is worth being able to see too.
     */
    private readonly protoIdByName: (name: string) => number | undefined = () => undefined
  ) {}

  configure(config: MockConfig): void {
    this.config = config
    if (this.timer) {
      void this.stop()
      void this.start()
    }
  }

  getConfig(): MockConfig {
    return this.config
  }

  /** Scenario catalog, exposed here so nothing outside this module needs to
   *  import @obelisk/mock-engine — the whole simulation stays behind the
   *  dev-only conditional import of this file. */
  listScenarios(): Array<{ id: string; label: string; degraded: boolean }> {
    return SCENARIOS.map((s) => ({ id: s.id, label: s.label, degraded: Boolean(s.degradation) }))
  }

  async start(): Promise<void> {
    this.scenario = getScenario(this.config.scenarioId)
    this.sim = new MatchSimulation(this.scenario, this.config.seed, MOCK_START_AT_SEC)
    this.accumulator = 0
    this.flapAttached = true
    this.lastFlapSwitch = 0

    this.emitStatus({ state: 'starting', detail: `mock scenario "${this.scenario.label}"`, gameBuild: 'mock' })

    this.timer = setInterval(() => this.tick(), 1000 / POLL_HZ)
    this.emitStatus(this.pollingStatus())
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.sim = null
    this.emitStatus({ state: 'stopped' })
  }

  onSnapshot(cb: (s: LiveSnapshot) => void): void {
    this.snapshotCb = cb
  }

  onStatus(cb: (s: ProviderStatusSummary) => void): void {
    this.statusCb = cb
  }

  private tick(): void {
    if (!this.sim || !this.scenario) return
    const degradation = this.scenario.degradation

    if (degradation?.statsOnly) {
      this.emitStatus({
        state: 'degraded',
        detail: 'no live data (stats-only scenario)',
        gameBuild: 'mock'
      })
      return
    }

    // Attach flapping: alternate between polling and detached states.
    if (degradation?.flapIntervalSec) {
      const elapsed = this.sim.elapsedSec
      if (elapsed - this.lastFlapSwitch >= degradation.flapIntervalSec) {
        this.flapAttached = !this.flapAttached
        this.lastFlapSwitch = elapsed
        this.emitStatus(
          this.flapAttached
            ? this.pollingStatus()
            : { state: 'error', detail: 'game process lost (simulated flap)', gameBuild: 'mock' }
        )
      }
    }

    this.accumulator += (this.config.speed * 1) / POLL_HZ
    while (this.accumulator >= 1) {
      this.accumulator -= 1
      this.sim.step(1)
    }

    if (!this.flapAttached) return

    let snapshot = this.sim.snapshot()
    snapshot = this.withUnitCounts(snapshot)
    if (degradation?.droppedFields?.length) {
      snapshot = dropFields(snapshot, degradation.droppedFields)
    }
    this.snapshotCb?.(snapshot)
  }

  /**
   * Spread each player's simulated military population across a few real
   * protos, so the unit drawer and the army value have something to draw
   * without the game running. Deterministic: the split is a fixed weighting
   * of a value the simulation already produced, with a per-slot rotation so
   * the two players don't look identical.
   */
  private withUnitCounts(snapshot: LiveSnapshot): LiveSnapshot {
    const ids = MOCK_ARMY_COMPOSITION.map((n) => this.protoIdByName(n))
    const resolved = ids.map((id, i) => ({ id, weight: MOCK_ARMY_WEIGHTS[i] ?? 0 })).filter((e) => e.id !== undefined)
    if (resolved.length === 0) return snapshot
    return {
      ...snapshot,
      players: snapshot.players.map((p) => {
        // Upgrade progression off the match clock, one step behind for P2.
        // Attached BEFORE the troops gate: the upgrades panel exists from
        // the first tick (all-dim slots), not only once an army stands.
        const stepRaw = (snapshot.matchTimeSec ?? 0) / MOCK_UPGRADE_STEP_SEC - (p.slot === 1 ? 0 : 1)
        const step = Math.max(0, Math.min(MOCK_UPGRADE_STEPS.length - 1, Math.floor(stepRaw)))
        const upgrades = MOCK_UPGRADE_STEPS[step]!
        // The NEXT step's first delta line reads as mid-research through the
        // back half of the current interval, so the radial wipe is visible
        // in every mock match without the game. Front half stays quiet —
        // research doesn't start the instant the previous tech lands.
        const frac = Math.max(0, stepRaw - step)
        const nextDelta = MOCK_UPGRADE_DELTAS[step + 1]
        let researching: NonNullable<LiveSnapshot['players'][number]['live']['researching']> | undefined
        if (nextDelta && frac > 0.5) {
          const [line, name] = Object.entries(nextDelta)[0] as [keyof MockUpgrades, string]
          researching = { [line]: { name, pct: Math.min(99, (frac - 0.5) * 2 * 100) } }
        }
        // militaryPop is unit-weighted, so it overstates headcount; halving
        // it lands the mock in a believable range rather than an exact one.
        // The simulation fields no army until Classical, which is minutes of
        // sim time — so a time-ramped FLOOR fields a token army within
        // seconds. This is display fixture, not simulation: the point of the
        // mock is showing the overlay's features without waiting.
        const t = snapshot.matchTimeSec ?? 0
        const troops = Math.max(Math.floor((p.live.militaryPop ?? 0) / 2), Math.min(20, Math.floor(t / 5)))
        // Town centers and relics as REGISTRY counts (the tallyHoldings
        // derivation turns them into the pills), plus the relic names the
        // tooltip shows — p2 a step behind on both, like the upgrades.
        const behind = p.slot === 1 ? 0 : 1
        const tcId = this.protoIdByName('TownCenter')
        const relicId = this.protoIdByName('Relic')
        const relicNames = MOCK_RELIC_NAMES.slice(
          0,
          Math.max(0, Math.min(MOCK_RELIC_NAMES.length, Math.floor(t / MOCK_RELIC_STEP_SEC) - behind))
        )
        const holdings: Record<number, number> = {}
        if (tcId !== undefined) holdings[tcId] = Math.max(1, Math.min(3, 1 + Math.floor(t / 240) - behind))
        if (relicId !== undefined && relicNames.length > 0) holdings[relicId] = relicNames.length
        // The workforce, trade and fleet in the registry too (see
        // MOCK_CIV_PROTOS), split by the civ's own protos so the derived
        // stats price and classify them like the real thing.
        const pantheon = godPantheon(p.godFromGame)
        const civ = pantheon ? MOCK_CIV_PROTOS[pantheon] : undefined
        if (civ) {
          const special = p.live.specialWorkers ?? 0
          const addProto = (name: string | undefined, n: number): void => {
            if (!name || n <= 0) return
            const id = this.protoIdByName(name)
            if (id !== undefined) holdings[id] = (holdings[id] ?? 0) + n
          }
          addProto(civ.villager, Math.max(0, (p.live.villagers ?? 0) - special))
          addProto(civ.special, special)
          addProto(civ.caravan, p.live.caravans ?? 0)
          addProto(civ.fishing, p.live.fishingShips ?? 0)
        }
        // The queue column's two halves. Research: the tech the upgrades
        // panel shows in flight, plus a unit-line upgrade a little further
        // along, so the column always has two rungs to order. Training: the
        // civ's villager and the first two army protos, counts and progress
        // sliding on the clock — a fixture, like the rest of the mock, so
        // the column can be laid out without the game.
        const researchQueue = researching
          ? [
              ...Object.values(researching).map((r) => ({ name: r.name, pct: r.pct })),
              { name: 'MediumInfantry', pct: Math.min(99, 20 + ((t * 3) % 80)) }
            ].sort((a, b) => b.pct - a.pct)
          : []
        const trainQueue: Array<{ proto: number; count: number; pct: number }> = []
        const villagerId = civ ? this.protoIdByName(civ.villager) : undefined
        if (villagerId !== undefined) trainQueue.push({ proto: villagerId, count: 1 + (Math.floor(t / 7) % 4), pct: (t * 5) % 100 })
        resolved.slice(0, 2).forEach((entry, i) => {
          if (troops <= 0) return
          trainQueue.push({
            proto: entry.id!,
            count: 1 + ((Math.floor(t / 11) + i + p.slot) % 5),
            pct: (t * (7 + 4 * i) + p.slot * 30) % 100
          })
        })
        const upgradeState = {
          upgrades,
          ...(researching ? { researching } : {}),
          ...(relicNames.length ? { relicNames } : {}),
          researchQueue,
          trainQueue
        }
        if (troops <= 0) {
          return {
            ...p,
            live: {
              ...p.live,
              ...upgradeState,
              ...(Object.keys(holdings).length ? { unitCounts: holdings } : {})
            }
          }
        }
        const unitCounts: Record<number, number> = { ...holdings }
        resolved.forEach((entry, i) => {
          // Rotate the weights by slot so players differ from each other.
          // At least ONE of each proto: the roster's breadth (not just its
          // headcount) is a fixture — it keeps the composition columns
          // overflowing so their scrollbar stays exercised.
          const weight = resolved[(i + p.slot) % resolved.length]!.weight
          const n = Math.max(1, Math.floor(troops * weight))
          unitCounts[entry.id!] = n
        })
        // Simulated raids: kills scale with the army the player fields, so
        // the figure grows over the match like the real one. The victims mix
        // villagers with a soldier, so the derived villagersKilled must
        // classify, not just sum.
        const victims = MOCK_KILL_VICTIMS.map((n) => this.protoIdByName(n))
        const unitKills: Record<number, number> = {}
        victims.forEach((id, i) => {
          if (id === undefined) return
          const n = Math.floor(troops * (MOCK_KILL_WEIGHTS[i] ?? 0) * (p.slot === 1 ? 1 : 0.6))
          if (n > 0) unitKills[id] = n
        })
        const hasCounts = Object.keys(unitCounts).length > 0
        const hasKills = Object.keys(unitKills).length > 0
        if (!hasCounts && !hasKills) return { ...p, live: { ...p.live, ...upgradeState } }
        // The mock's total is just its map summed; the real provider reads
        // the game's own counter instead.
        const unitsKilled = Object.values(unitKills).reduce((a, b) => a + b, 0)
        return {
          ...p,
          live: {
            ...p.live,
            ...upgradeState,
            ...(hasCounts ? { unitCounts } : {}),
            ...(hasKills ? { unitKills, unitsKilled } : {})
          }
        }
      })
    }
  }

  private pollingStatus(): ProviderStatusSummary {
    return {
      state: 'polling',
      detail: `mock "${this.scenario?.label ?? '?'}" @ ${this.config.speed}x`,
      gameBuild: 'mock'
    }
  }

  private emitStatus(s: ProviderStatusSummary): void {
    this.statusCb?.(s)
  }
}

function dropFields(snapshot: LiveSnapshot, dropped: string[]): LiveSnapshot {
  return {
    ...snapshot,
    players: snapshot.players.map((p) => {
      const live = { ...p.live, resources: p.live.resources ? { ...p.live.resources } : undefined }
      for (const field of dropped) {
        switch (field) {
          case 'player.resources.food':
            delete live.resources?.food
            break
          case 'player.resources.wood':
            delete live.resources?.wood
            break
          case 'player.resources.gold':
            delete live.resources?.gold
            break
          case 'player.resources.favor':
            delete live.resources?.favor
            break
          case 'player.villagers':
            delete live.villagers
            // The special-worker and idle counts are the same concept — a
            // scenario that drops villagers drops them too.
            delete live.specialWorkers
            delete live.idleWorkers
            break
          case 'player.pop':
            delete live.pop
            break
          case 'player.popCap':
            delete live.popCap
            break
          case 'player.militaryPop':
            delete live.militaryPop
            break
          case 'player.age':
            delete live.age
            break
          case 'player.score':
            delete live.score
            break
        }
      }
      if (live.resources && Object.keys(live.resources).length === 0) delete live.resources
      return { ...p, live }
    })
  }
}
