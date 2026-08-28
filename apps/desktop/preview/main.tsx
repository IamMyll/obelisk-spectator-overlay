/**
 * A standalone page that renders the overlay bar's real components against
 * a made-up game state, so a layout or type change can be LOOKED at without
 * launching Electron and joining a match. Run it with
 * `pnpm --filter @obelisk/desktop preview` and open http://localhost:5177,
 * or screenshot it headlessly:
 *
 *   msedge --headless=new --disable-gpu --window-size=1500,420  *     --virtual-time-budget=8000 --screenshot=bar.png http://localhost:5177/
 *
 * It imports the components directly — nothing here re-implements them — so
 * what it draws is what the overlay draws. Nothing in the app imports this
 * directory; edit the state below freely to stage whatever case is being
 * checked (the current one is the Atlantean villager pill: 20 bodies at 2
 * pop each, with the pointer parked on the pill so its tooltip renders).
 */
import React from 'react'
import { createRoot } from 'react-dom/client'
import { PlayerPanel } from '../src/renderer/src/overlay/PlayerPanel'
import { CenterWidget } from '../src/renderer/src/overlay/CenterWidget'
import { ChartPanel } from '../src/renderer/src/overlay/ChartPanel'
import { DEFAULT_LAYOUT } from '@obelisk/shared'

const base = {
  resources: { food: 1240, wood: 860, gold: 2310, favor: 100 },
  resourcesGathered: { food: 12400, wood: 8600, gold: 23100, favor: 1240 },
  gatherers: { food: 12, wood: 8, gold: 6, favor: 2 },
  villagers: 44,
  villagerPop: 44,
  villagerHeads: 44,
  idleWorkers: 3,
  fishingShips: 4,
  pop: 88,
  popCap: 110,
  score: 12840,
  armyValue: 3200,
  militaryPop: 24,
  villagersLost: 7,
  villagersLostPop: 8,
  fishingShipsLost: 2,
  caravansLost: 1,
  workersLostPop: 11,
  settlements: 2,
  armyValueKilled: 1200,
  armyValueDied: 900,
  workerEfficiency: 62
}

// Gaia's Atlanteans: 18 citizens + 2 hero citizens = 20 bodies, 40 pop.
const atlantean = {
  ...base,
  villagers: 40,
  villagerPop: 40,
  villagerHeads: 20,
  specialWorkers: 2
}

const mk = (slot: number, name: string, colorHex: string, majorGod: string, live: any) => ({
  slot,
  name,
  colorHex,
  majorGod,
  live,
  profile: { elo: 1842, country: 'us', winrate: 0.57 }
})

const layout = { ...DEFAULT_LAYOUT }
const players = [mk(1, 'Gaia player', '#1f3fd0', 'Gaia', atlantean), mk(2, 'PlayerTwo', '#7b2fbe', 'Zeus', base)]
const state = {
  tier: 'live-full',
  hasMatch: true,
  matchTimeSec: 754,
  players,
  series: { scores: { 1: 2, 2: 1 }, bestOf: 5 },
  layout
}

// Logo shapes the center stage has to cope with, as data URIs so the page
// needs no server: a tiny mark that must scale UP to the stage, and a wide
// banner that must keep its aspect ratio rather than squashing to a square.
const svg = (w: number, h: number, fill: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="${fill}"/><text x="50%" y="55%" text-anchor="middle" dominant-baseline="middle" font-family="sans-serif" font-size="${Math.min(w, h) * 0.5}" fill="#0c101c">${w}x${h}</text></svg>`
  )}`

const LOGO_CASES = [
  { title: 'no logo — the bundled mark', logoUrl: undefined },
  { title: 'tiny upload — scales up', logoUrl: svg(24, 16, '#d9a441') },
  { title: 'wide banner — keeps aspect', logoUrl: svg(300, 60, '#67e8f9') }
]

// The chart polls /history; feed it a made-up curve so the panel can be
// looked at without a match running.
const T = Array.from({ length: 40 }, (_, i) => i * 30)
const curve = (a: number, b: number): Array<number | null> =>
  T.map((_, i) => Math.round(a + b * i + Math.sin(i / 3) * a * 0.15))
const HISTORY = {
  t: T,
  players: players.map((p, i) => ({
    slot: p.slot,
    army: curve(200 * (i + 1), 60),
    eco: curve(400, 90),
    income: curve(120, 8),
    villagers: curve(20, 1),
    kills: curve(0, 40),
    villagerKills: curve(0, 3),
    armyEff: curve(1, 0),
    mapControl: curve(i === 0 ? 40 : 60, 0)
  })),
  events: [
    { t: 240, slot: 1, age: 'classical' },
    { t: 600, slot: 2, age: 'classical' },
    { t: 900, slot: 1, age: 'heroic' }
  ]
}
const realFetch = window.fetch.bind(window)
window.fetch = ((input: any, init?: any) =>
  String(input).includes('/history')
    ? Promise.resolve(new Response(JSON.stringify(HISTORY), { headers: { 'content-type': 'application/json' } }))
    : realFetch(input, init)) as typeof window.fetch

createRoot(document.getElementById('root')!).render(
  <div style={{ transform: 'scale(2)', transformOrigin: 'top left', width: 960, padding: 12 }}>
    {[layout].map((l, i) => (
      <div key={i} style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 7, opacity: 0.7, marginBottom: 3 }}>
          {'both panels read outward-in'}
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-start', background: 'rgba(4,6,11,0.96)', width: 'fit-content' }}>
          <PlayerPanel player={players[0] as any} align="left" layout={l} fishingActive />
          <CenterWidget state={{ ...state, layout: l } as any} />
          <PlayerPanel player={players[1] as any} align="right" layout={l} fishingActive />
        </div>
      </div>
    ))}
    {/* The chart panel docks to the right edge in the overlay; here it just
        sits in flow at its natural size. */}
    <div style={{ position: 'relative', height: 420, marginBottom: 12 }}>
      <ChartPanel view={state as any} layout={layout} scale={1} />
    </div>
    <div style={{ display: 'flex', gap: 16, marginTop: 16 }}>
      {LOGO_CASES.map((c) => (
        <div key={c.title}>
          <div style={{ fontSize: 7, opacity: 0.7, marginBottom: 3 }}>{c.title}</div>
          <div style={{ background: 'rgba(4,6,11,0.96)', width: 'fit-content' }}>
            <CenterWidget
              state={{ ...state, logoUrl: c.logoUrl, layout: { ...layout, showSeriesScore: true } } as any}
            />
          </div>
        </div>
      ))}
    </div>
  </div>
)

// Park the pointer on the Atlantean panel's villager pill so the tooltip
// renders in a screenshot (hover rides mousemove — see useOverlayCursor).
setTimeout(() => {
  const icons = Array.from(document.querySelectorAll('img')).filter((i) => i.src.includes('villagers'))
  const pill = icons[0]?.parentElement
  if (!pill) return
  const r = pill.getBoundingClientRect()
  window.dispatchEvent(
    new MouseEvent('mousemove', { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })
  )
}, 800)
