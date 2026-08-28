import type { Pantheon } from '@obelisk/shared'
import type { Translate } from '@obelisk/shared'
import { formatValue } from './theme'
import { useT } from './i18n'

/**
 * Every piece of tooltip copy the overlay bar speaks, in one place so the
 * wording can be edited without hunting through components — and, since
 * the overlay is localised, every piece is a catalog key
 * (packages/shared/src/i18n/messages) rather than a string here. Static
 * entries are looked up; the dynamic ones are small functions taking
 * exactly the numbers they speak. Components decide WHEN a tooltip shows
 * — this module only decides what it says. Build one with `useTips()`.
 */
export type Tips = ReturnType<typeof makeTips>

/** The catalog key of the civ's ordinary workers' noun. */
function ordinaryWorkerKey(pantheon: Pantheon | undefined): string {
  switch (pantheon) {
    case 'egyptian':
      return 'worker.laborer'
    case 'norse':
      return 'worker.gatherer'
    case 'atlantean':
      return 'worker.citizen'
    case 'chinese':
      return 'worker.peasant'
    case 'japanese':
      return 'worker.commoner'
    case 'aztec':
      return 'worker.settler'
    default:
      return 'worker.villager'
  }
}

/** The catalog key of the civ's special workers' noun. */
function specialWorkerKey(pantheon: Pantheon | undefined): string {
  if (pantheon === 'norse') return 'worker.dwarf'
  if (pantheon === 'chinese') return 'worker.kuafu'
  return 'worker.heroCitizen'
}

export function makeTips(t: Translate) {
  /** The civ's own name for its ordinary workers, pluralised to a count. */
  const ordinaryWorkerNoun = (pantheon: Pantheon | undefined, n: number): string =>
    t(ordinaryWorkerKey(pantheon), { n })
  /** The civ's own name for its special workers, pluralised to a count. */
  const specialWorkerNoun = (pantheon: Pantheon | undefined, n: number): string =>
    t(specialWorkerKey(pantheon), { n })
  const sep = t('list.separator')

  const villagerCounts = (ordinary: number, special: number | null, pantheon: Pantheon | undefined): string =>
    `${ordinary} ${ordinaryWorkerNoun(pantheon, ordinary)}${
      special === null ? '' : `${sep}${special} ${specialWorkerNoun(pantheon, special)}`
    }`

  return {
    ordinaryWorkerNoun,
    specialWorkerNoun,

    /** The idle, fishing and caravan pills speak their own count — "8 idle
     *  workers" — because each pill's number is the only thing on it besides
     *  an icon, and a bare noun made the reader supply the figure they were
     *  already looking at. */
    idleWorkers: (n: number): string => t('tip.idleWorkers', { n }),
    fishingShips: (n: number): string => t('tip.fishingShips', { n }),
    caravans: (n: number): string => t('tip.caravans', { n }),
    /** The settlement pill: "3 town centers", splitting out the Chinese
     *  variant when present — "2 town centers, 1 village center". */
    settlements: (total: number, villageCenters: number): string => {
      if (villageCenters <= 0) return t('tip.townCenters', { n: total })
      const tc = total - villageCenters
      const parts: string[] = []
      if (tc > 0) parts.push(t('tip.townCenters', { n: tc }))
      parts.push(t('tip.villageCenters', { n: villageCenters }))
      return parts.join(sep)
    },
    population: t('tip.population'),

    /** The ELO figure on the identity row: it names its source, because it
     *  is not the game's own number (see the aomstats lookup). */
    elo: (_rank: number | undefined, _games: number | undefined): string => t('tip.elo'),
    eapm: t('tip.eapm'),
    eapmPending: t('tip.eapm'),
    score: t('tip.score'),
    militaryPop: t('tip.militaryPop'),
    workerEfficiency: t('tip.workerEfficiency'),
    mapControl: t('tip.mapControl'),

    /** The chart panel's tabs: what each line plots. */
    chartTab: {
      army: t('chart.tip.army'),
      income: t('chart.tip.income'),
      villagers: t('chart.tip.villagers'),
      villagerKills: t('chart.tip.villagerKills'),
      mapControl: t('chart.tip.mapControl')
    } as const,
    armyValue: t('tip.armyValue'),

    /** The TRADE pill: the raw values behind the killed/lost ratio — value,
     *  not bodies. */
    armyEff: (killed: number, died: number): string =>
      t('tip.armyEff', { killed: formatValue(killed), died: formatValue(died) }),
    armyValuePartial: t('tip.armyValuePartial'),

    /** The worker power bar: both players' headcounts in one line. */
    workerBar: (lhs: string, rhs: string): string => t('tip.workerBar', { lhs, rhs }),
    armyTradeBar: t('tip.armyTradeBar'),

    /** The villager pill: "45 villagers, 5 Kuafus" — BODIES. */
    villagerCount: (ordinary: number, special: number | null, pantheon: Pantheon | undefined): string =>
      villagerCounts(ordinary, special, pantheon),

    /** The same pill without a readable unit registry: population rather
     *  than a miscounted headcount. */
    villagerPopulationOnly: (pop: number, pantheon: Pantheon | undefined): string =>
      t('tip.villagerPopulationOnly', { pop, noun: ordinaryWorkerNoun(pantheon, 2) }),

    /** The workers-lost readout: every class as a deaths phrase. Fishing
     *  ships and caravans at zero are left unsaid. */
    workersLost: (
      ordinary: number,
      special: number | null,
      pantheon: Pantheon | undefined,
      fishingShips: number,
      caravans: number
    ): string => {
      const parts = [`${ordinary} ${ordinaryWorkerNoun(pantheon, 1)}`]
      if (special !== null) parts.push(`${special} ${specialWorkerNoun(pantheon, 1)}`)
      if (fishingShips > 0) parts.push(`${fishingShips} ${t('worker.fishingShip', { n: 1 })}`)
      if (caravans > 0) parts.push(`${caravans} ${t('worker.caravan', { n: 1 })}`)
      return t('tip.workersLost', { parts: parts.join(sep) })
    },

    /** The resource boxes: "gold — click for total amount". Spoken on every
     *  surface, so the stream reads what the caster reads. */
    resource: (title: string, showingTotals: boolean): string =>
      t(showingTotals ? 'resource.clickCurrent' : 'resource.clickTotal', { title }),
    /** The resource's own name, for a box's title. */
    resourceName: (key: 'food' | 'wood' | 'gold' | 'favor'): string => t(`resource.${key}`),
    /** Resource box title while the gathered-totals view is on. */
    resourceGathered: (key: 'food' | 'wood' | 'gold' | 'favor'): string =>
      t('resource.total', { name: t(`resource.${key}`) }),
    /** The favor cell's second line: the trickle as a per-minute rate. */
    favorRate: (perMin: number): string =>
      t('resource.favorRate', { rate: perMin < 10 ? perMin.toFixed(1) : Math.round(perMin) })
  }
}

/** The tooltip copy in the overlay's current language. */
export function useTips(): Tips {
  return makeTips(useT())
}
