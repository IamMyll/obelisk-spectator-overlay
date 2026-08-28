import React, { useState } from 'react'
import { useGameState } from '../transport/useGameState'
import { PlayersTab } from './tabs/PlayersTab'
import { SeriesTab } from './tabs/SeriesTab'
import { LayoutTab } from './tabs/LayoutTab'
import { ProviderTab } from './tabs/ProviderTab'
import { DiagnosticsTab } from './tabs/DiagnosticsTab'
import { StateTab } from './tabs/StateTab'
import { ModNudge } from './ModNudge'
import { colors, tierColor } from './ui'
import { OBELISK_VERSION } from '../../../version'

type TabId = 'players' | 'series' | 'layout' | 'provider' | 'diagnostics' | 'state'

const TABS: Array<{ id: TabId; title: string }> = [
  { id: 'players', title: 'Players' },
  { id: 'series', title: 'Series' },
  { id: 'layout', title: 'Layout' },
  { id: 'provider', title: 'Provider' },
  { id: 'diagnostics', title: 'Diagnostics' },
  { id: 'state', title: 'State' }
]

export function ControlRoot(): React.ReactElement {
  const { state, status } = useGameState()
  const [tab, setTab] = useState<TabId>('players')

  return (
    <div
      style={{
        background: colors.bg,
        color: colors.text,
        height: '100vh',
        fontSize: 14,
        display: 'flex',
        flexDirection: 'column'
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 16,
          padding: '14px 24px',
          borderBottom: `1px solid ${colors.border}`
        }}
      >
        <span style={{ color: colors.gold, fontWeight: 800, letterSpacing: 3, fontSize: 16 }}>OBELISK</span>
        {/* The build number a caster can read back when reporting a bug. */}
        <span style={{ opacity: 0.45, fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>v{OBELISK_VERSION}</span>
        <span style={{ opacity: 0.5, fontSize: 12 }}>
          AoM: Retold spectator overlay
          {/* Trademark attribution: the name and the in-game art the overlay
              draws are Microsoft's; Obelisk is an unaffiliated community tool. */}
          <span style={{ opacity: 0.7, marginLeft: 8 }} title="Age of Mythology: Retold is a trademark of Microsoft Corporation. Obelisk is an unofficial community tool, not affiliated with or endorsed by Microsoft, Xbox Game Studios, World's Edge or Forgotten Empires.">
            · Age of Mythology: Retold™ © Microsoft — unofficial
          </span>
        </span>
        <span style={{ marginLeft: 'auto', fontSize: 12 }}>
          tier <b style={{ color: tierColor(state?.tier) }}>{state?.tier ?? '—'}</b>
          <span style={{ opacity: 0.5, marginLeft: 12 }}>
            {state?.provider.status.state ?? ''} {state?.provider.status.detail ?? ''}
          </span>
        </span>
      </header>

      <ModNudge />

      {/* The hand cursor sits on the ROW **and** the buttons: the row's
          covers the gaps between tabs so dragging across the strip never
          flips arrow/hand — but it cannot cover the buttons by inheritance
          (the browser's own stylesheet pins form controls to the arrow), so
          each button declares it again. */}
      <nav style={{ display: 'flex', gap: 4, padding: '10px 24px 0 24px', cursor: 'pointer' }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            style={{
              background: tab === t.id ? colors.control : 'transparent',
              color: tab === t.id ? colors.text : 'rgba(232,230,223,0.6)',
              // Longhand only: mixing the `border` shorthand with
              // `borderBottom` makes React clear-and-reset the border on
              // every rerender, which spams warnings at the state rate.
              borderTop: `1px solid ${tab === t.id ? colors.borderLight : 'transparent'}`,
              borderLeft: `1px solid ${tab === t.id ? colors.borderLight : 'transparent'}`,
              borderRight: `1px solid ${tab === t.id ? colors.borderLight : 'transparent'}`,
              borderBottom: 'none',
              borderRadius: '8px 8px 0 0',
              padding: '8px 18px',
              cursor: 'pointer',
              fontSize: 13,
              fontWeight: tab === t.id ? 700 : 400
            }}
          >
            {t.title}
          </button>
        ))}
      </nav>

      <main
        style={{
          flex: 1,
          // The body is overflow:hidden globally (the overlay must never
          // scroll); the tab content is the scroll container instead.
          minHeight: 0,
          overflowY: 'auto',
          margin: '0 24px 24px 24px',
          padding: 20,
          background: 'rgba(255,255,255,0.02)',
          border: `1px solid ${colors.border}`,
          borderRadius: '0 8px 8px 8px'
        }}
      >
        {tab === 'players' && <PlayersTab />}
        {tab === 'series' && <SeriesTab state={state} />}
        {tab === 'layout' && <LayoutTab state={state} />}
        {tab === 'provider' && <ProviderTab state={state} />}
        {tab === 'diagnostics' && <DiagnosticsTab state={state} />}
        {tab === 'state' && <StateTab state={state} status={status} />}
      </main>
    </div>
  )
}
