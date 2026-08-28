import React, { useEffect, useState } from 'react'
import type { GameState, SeriesState } from '@obelisk/shared'
import { checkboxRow, colors, label, select, smallButton } from '../ui'
import { deepColor } from '../../overlay/theme'

export function SeriesTab(props: { state: GameState | null }): React.ReactElement {
  const [series, setSeries] = useState<SeriesState>({ scores: {} })

  useEffect(() => {
    void window.obelisk?.getSeries().then(setSeries)
  }, [])

  const apply = (next: SeriesState): void => {
    setSeries(next)
    void window.obelisk?.setSeries(next)
  }

  // Between matches the merged state still carries a two-slot frame so the
  // layout preview has something to draw, but those rows are placeholders
  // ("Player 1"/"Player 2") — scoring against them is meaningless, so the
  // rows only appear once there is a match.
  const players = props.state?.hasMatch ? props.state.players : []

  // Which side each player is shown on, overlay-wide: the merge reverses
  // the player order on this flag, so the rows above reorder with it and
  // always read in on-screen left-to-right order.
  const layout = props.state?.layout
  const swapSides = (): void => {
    if (!layout) return
    void window.obelisk?.setLayout({ ...layout, swapSides: !layout.swapSides })
  }

  // Hidden by default: a series score only means something once the caster is
  // actually tracking one. The scores are still kept and still bump on the
  // hotkeys — this only controls whether the overlay draws them.
  const hideScores = !layout?.showSeriesScore
  const toggleScores = (): void => {
    if (!layout) return
    void window.obelisk?.setLayout({ ...layout, showSeriesScore: hideScores })
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 16 }}>
        <div>
          <span style={label}>Best of</span>
          <select
            style={select}
            value={series.bestOf ?? ''}
            onChange={(e) => apply({ ...series, bestOf: e.target.value === '' ? undefined : Number(e.target.value) })}
          >
            <option value="">—</option>
            {[1, 3, 5, 7, 9].map((n) => (
              <option key={n} value={n}>
                Bo{n}
              </option>
            ))}
          </select>
        </div>

        <label style={{ ...checkboxRow, opacity: layout ? 1 : 0.5, paddingBottom: 6 }}>
          <input type="checkbox" checked={hideScores} disabled={!layout} onChange={toggleScores} />
          Hide scores on the overlay
        </label>
      </div>

      {players.length === 0 && (
        <p style={{ opacity: 0.6 }}>
          No match in progress — score rows appear when the game reports players. The hotkeys below bump slot 1 / slot
          2 either way, so a series score can still be corrected between games.
        </p>
      )}
      {players.length > 1 && (
        <button style={{ ...smallButton, marginBottom: 12 }} onClick={swapSides}>
          ⇄ Swap sides
        </button>
      )}
      {players.map((p) => (
        <div
          key={p.slot}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 12,
            padding: '10px 14px',
            marginBottom: 8,
            background: colors.bgPanel,
            border: `1px solid ${colors.border}`,
            // The overlay's own register for the player colour (deepColor),
            // as the Players tab paints it.
            borderLeft: `4px solid ${deepColor(p.colorHex) ?? p.colorHex}`,
            borderRadius: 8
          }}
        >
          <span style={{ flex: 1, fontWeight: 700 }}>{p.name}</span>
          <span style={{ fontSize: 22, fontWeight: 800, fontVariantNumeric: 'tabular-nums', minWidth: 28, textAlign: 'center' }}>
            {series.scores[p.slot] ?? 0}
          </span>
          <button
            style={smallButton}
            onClick={() =>
              apply({ ...series, scores: { ...series.scores, [p.slot]: Math.max(0, (series.scores[p.slot] ?? 0) - 1) } })
            }
          >
            −1
          </button>
          <button
            style={smallButton}
            onClick={() => apply({ ...series, scores: { ...series.scores, [p.slot]: (series.scores[p.slot] ?? 0) + 1 } })}
          >
            +1
          </button>
        </div>
      ))}
      <button style={smallButton} onClick={() => apply({ ...series, scores: {} })}>
        Reset scores
      </button>
      <p style={{ opacity: 0.55, fontSize: 12, marginTop: 14 }}>
        Hotkeys: Ctrl+Alt+1 / Ctrl+Alt+2 add a win · Ctrl+Alt+0 reset · Alt+T swap sides (live provider only; the key still reaches other programs) · Ctrl+Alt+H show/hide
        overlay
      </p>
    </div>
  )
}
