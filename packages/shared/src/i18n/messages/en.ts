import type { Catalog } from '../format'

/**
 * The overlay's own copy, in English — the reference catalog. Every other
 * language mirrors these keys; a key missing there falls back to this.
 *
 * Slots: `{n}` is the count a plural message is chosen by; the rest are
 * named for what they carry. Worker nouns are the game's own names for
 * each civ's workers (the labels its proto table gives them), pluralised
 * here because the game's tables carry no plurals.
 */
const en: Catalog = {
  // Connection diagnostic, shown before any state has arrived.
  'status.waiting': 'waiting for game state…',
  'status.connecting': 'connecting ({transport})…',

  // The chart panel and its edge toggle.
  'charts.show': 'show charts',
  'charts.hide': 'hide charts',
  'chart.collecting': 'collecting data…',
  'chart.tab.army': 'Army',
  'chart.tab.income': 'Income',
  'chart.tab.villagers': 'Workers',
  'chart.tab.villagerKills': 'Worker kills',
  'chart.tab.mapControl': 'Map control',
  'chart.tip.army': 'army value over time — food + wood + gold + favor×10 of living military units',
  'chart.tip.income': 'resources gathered per minute, over the last 60 seconds of game time',
  'chart.tip.villagers': 'living workers over time — villagers, fishing ships and caravans',
  'chart.tip.villagerKills': 'enemy workers killed — villagers, fishing ships and caravans',
  'chart.tip.mapControl': 'share of claimed land over time — the two players sum to 100%',

  // The player card.
  'relics.none': 'no relics captured',
  'relics.carried': '(being carried)',
  'tip.elo': 'ELO rating',
  'tip.eapm': 'effective actions per minute, match average',
  'tip.score': 'in-game score',
  'tip.mapControl': 'map control',
  'tip.workerEfficiency': 'worker efficiency — food+wood+gold gathered per minute, per pop spent on workers',

  // The power bars and pills.
  'tip.population': 'population / cap',
  'tip.militaryPop': 'military population',
  'tip.idleWorkers': { one: '{n} idle worker', other: '{n} idle workers' },
  'tip.fishingShips': { one: '{n} fishing ship', other: '{n} fishing ships' },
  'tip.caravans': { one: '{n} trade caravan', other: '{n} trade caravans' },
  'tip.townCenters': { one: '{n} town center', other: '{n} town centers' },
  'tip.villageCenters': { one: '{n} village center', other: '{n} village centers' },
  'tip.armyValue': 'army value — food + wood + gold + favor×10 of living military units',
  'tip.armyValuePartial':
    "army value — at least this much; some of this player's units are not in the unit table and could not be priced",
  'tip.armyEff': 'army value traded — {killed} killed / {died} lost',
  'tip.armyTradeBar': 'army trade — army value each player has destroyed',
  'tip.workerBar': '{lhs} vs. {rhs}',
  'tip.villagerPopulationOnly': '{pop} population of {noun}',
  'tip.workersLost': '{parts} deaths',
  'list.separator': ', ',

  // Worker nouns, plural by count. "workerLost.*" is the singular used as
  // a qualifier in the deaths readout ("5 citizen deaths").
  'worker.villager': { one: 'villager', other: 'villagers' },
  'worker.laborer': { one: 'laborer', other: 'laborers' },
  'worker.gatherer': { one: 'gatherer', other: 'gatherers' },
  'worker.citizen': { one: 'citizen', other: 'citizens' },
  'worker.peasant': { one: 'peasant', other: 'peasants' },
  'worker.commoner': { one: 'commoner', other: 'commoners' },
  'worker.settler': { one: 'settler', other: 'settlers' },
  'worker.dwarf': { one: 'dwarf', other: 'dwarves' },
  'worker.kuafu': { one: 'Kuafu', other: 'Kuafus' },
  'worker.heroCitizen': { one: 'hero citizen', other: 'hero citizens' },
  'worker.fishingShip': { one: 'fishing ship', other: 'fishing ships' },
  'worker.caravan': { one: 'caravan', other: 'caravans' },

  // The resource boxes.
  'resource.food': 'food',
  'resource.wood': 'wood',
  'resource.gold': 'gold',
  'resource.favor': 'favor',
  'resource.generic': 'resource',
  'resource.total': 'total {name}',
  'resource.clickCurrent': '{title} — click for current amount',
  'resource.clickTotal': '{title} — click for total amount',
  'resource.favorRate': '{rate} favor/min',

  // The upgrades panel.
  'upgrades.researching': 'researching {name} — {pct}%',
  'upgrades.tier': '{name} — {line} upgrade {tier}/{max}',
  'upgrades.none': 'no {line} upgrades yet',
  'upgrades.noneTownCenter': 'no fortified town center upgrade yet',
  'line.weapons': 'weapons',
  'line.armor': 'armor',
  'line.shields': 'shields',
  'line.ballistics': 'ballistics',
  'line.gold': 'gold',
  'line.wood': 'wood',
  'line.farm': 'farm',
  'line.towncenter': 'town center',
  'line.pitch': 'burning pitch',

  // The queue and the unit column.
  'queue.queued': '× {n} queued',
  'queue.training': 'training',
  'queue.researching': 'researching',
  'queue.timeLeft': 'about {s}s left',
  'unit.count': '× {n}',
  'unit.armyValue': 'army value',
  'unit.pop': '{n} pop'
}

export default en
