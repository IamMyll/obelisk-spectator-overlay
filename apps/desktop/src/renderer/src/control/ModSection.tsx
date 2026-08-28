import React from 'react'
import type { ModProfileDto } from '../../../preload/index'
import { button, colors, h2, section, smallButton } from './ui'
import { useMod } from './useMod'

const STATUS: Record<ModProfileDto['status'], { text: string; color: string }> = {
  installed: { text: 'installed', color: colors.green },
  outdated: { text: 'out of date', color: colors.yellow },
  'not-installed': { text: 'not installed', color: 'rgba(232,230,223,0.45)' }
}

const pathStyle: React.CSSProperties = {
  background: colors.bgPanel,
  border: `1px solid ${colors.border}`,
  borderRadius: 6,
  padding: '6px 10px',
  fontSize: 12,
  display: 'inline-block',
  wordBreak: 'break-all'
}

/**
 * Install / update / remove the in-game clean-spectator mod, per Steam
 * account. Nothing here happens without a click — see the note on
 * ModInstaller for why this is not part of Obelisk's own installer.
 */
export function ModSection(): React.ReactElement {
  const { report, busy, error, notice, refresh, install, remove } = useMod()

  return (
    <section style={section}>
      <h2 style={h2}>Clean spectator mod (in-game)</h2>
      <p style={{ opacity: 0.6, fontSize: 12, marginTop: 0, maxWidth: 720 }}>
        A local UI mod that hides Retold's own spectator header — its resource rows, power bars and pop totals —
        so Obelisk's bar isn't drawn over duplicate numbers. It's optional: Obelisk works without it. The files go
        into the game's per-account <code>mods\local</code> folder (not the Steam install), where local mods are
        enabled by default.
      </p>

      {!report && <p style={{ opacity: 0.5, fontSize: 13 }}>checking…</p>}

      {report && !report.sourceAvailable && (
        <p style={{ color: colors.red, fontSize: 13 }}>
          The mod files are missing from this build — expected them at <code>{report.sourceDir}</code>.
        </p>
      )}

      {report?.sourceAvailable && report.profiles.length === 0 && (
        <div style={{ fontSize: 13 }}>
          <p style={{ marginTop: 0 }}>
            No Age of Mythology: Retold profile found. Launch the game once so it creates one, then re-check.
          </p>
          <div style={pathStyle}>{report.gameProfilesDir}</div>
          <div style={{ marginTop: 10 }}>
            <button style={button} onClick={refresh}>
              Re-check
            </button>
          </div>
        </div>
      )}

      {report?.sourceAvailable &&
        report.profiles.map((p) => (
          <div
            key={p.id}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              padding: '10px 0',
              borderTop: `1px solid ${colors.border}`
            }}
          >
            <div style={{ minWidth: 210 }}>
              {/* The Steam ID is the only name the folder gives us; it is
                  what distinguishes two accounts on one machine. */}
              <div style={{ fontSize: 13 }}>Steam ID {p.id}</div>
              <div style={{ fontSize: 12, color: STATUS[p.status].color }}>
                {STATUS[p.status].text}
                {p.installedVersion && p.status !== 'not-installed' && (
                  <span style={{ opacity: 0.65 }}> · written by Obelisk v{p.installedVersion}</span>
                )}
              </div>
            </div>
            <button style={button} disabled={busy} onClick={() => void install([p.id])}>
              {p.status === 'not-installed' ? 'Install' : p.status === 'outdated' ? 'Update' : 'Reinstall'}
            </button>
            {p.status !== 'not-installed' && (
              <button style={button} disabled={busy} onClick={() => void remove([p.id])}>
                Remove
              </button>
            )}
            <button style={smallButton} onClick={() => void window.obelisk?.openModFolder(p.id)}>
              Open folder
            </button>
          </div>
        ))}

      {notice && <p style={{ color: colors.green, fontSize: 13 }}>{notice}</p>}
      {error && <p style={{ color: colors.red, fontSize: 13 }}>{error}</p>}

      {report?.sourceAvailable && report.profiles.length > 0 && (
        <p style={{ opacity: 0.55, fontSize: 12 }}>
          Restart the game after installing. It appears in <b>Mods → Mod Manager</b>, where it can be disabled
          without removing it here. "Out of date" means the copy in the game folder differs from the one this
          build ships — after a game patch, update it.
        </p>
      )}
    </section>
  )
}
