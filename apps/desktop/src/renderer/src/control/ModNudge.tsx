import React, { useEffect, useState } from 'react'
import { colors, smallButton } from './ui'
import { useMod } from './useMod'

/**
 * One-time prompt to install the clean-spectator mod, shown only when the
 * game is present, the mod is not, and the caster hasn't waved it away.
 * Deliberately a dismissible strip rather than a modal — it must never stand
 * between a caster and the overlay minutes before a broadcast.
 */
export function ModNudge(): React.ReactElement | null {
  const { report, busy, error, notice, install } = useMod()
  // Assume dismissed until settings say otherwise, so the strip never flashes
  // on launch for someone who already dismissed it.
  const [dismissed, setDismissed] = useState(true)

  useEffect(() => {
    void window.obelisk?.isModNudgeDismissed().then(setDismissed)
  }, [])

  const missing =
    report?.sourceAvailable === true &&
    report.profiles.length > 0 &&
    report.profiles.every((p) => p.status === 'not-installed')

  if (dismissed || (!missing && !notice && !error)) return null

  const dismiss = (): void => {
    setDismissed(true)
    void window.obelisk?.dismissModNudge()
  }

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
        margin: '10px 24px 0 24px',
        padding: '10px 14px',
        background: 'rgba(217,164,65,0.08)',
        border: `1px solid ${notice ? colors.green : error ? colors.red : colors.gold}`,
        borderRadius: 8,
        fontSize: 13
      }}
    >
      <span style={{ flex: 1, minWidth: 320 }}>
        {notice ?? error ?? (
          <>
            Obelisk works best with the <b>clean spectator mod</b> — it hides Retold's own spectator header so the
            overlay isn't drawing over duplicate numbers. Optional, reversible, and it goes in the game's local
            mods folder.
          </>
        )}
      </span>
      {!notice && (
        <button style={smallButton} disabled={busy} onClick={() => void install()}>
          {busy ? 'Installing…' : 'Install mod'}
        </button>
      )}
      <button style={smallButton} onClick={dismiss} title="Don't show this again">
        ✕
      </button>
    </div>
  )
}
