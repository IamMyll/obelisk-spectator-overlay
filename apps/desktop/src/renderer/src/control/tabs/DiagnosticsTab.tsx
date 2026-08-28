import React, { useEffect, useState } from 'react'
import type { GameState } from '@obelisk/shared'
import { button, colors, input, label, section, h2, smallButton } from '../ui'
import { OBELISK_VERSION } from '../../../../version'

interface ScanEntry {
  status: string
  address?: string
  matchCount?: number
  failedStep?: number
  detail?: string
}

interface Diagnostics {
  attached: boolean
  pid?: number
  moduleBase?: string
  gameBuild?: string
  signaturePath: string | null
  signatureError?: string
  available: Array<{ buildVersion: string; path: string; source: string }>
  signatures: Record<string, ScanEntry>
  chains: Record<string, ScanEntry>
  fields: Record<string, string>
  helperVersion?: string
  helperRestarts: number
  scannedAt?: number
  lastError?: string
}

const statusColor = (s: string): string =>
  s === 'ok' ? colors.green : s === 'ambiguous' ? colors.yellow : colors.red

export function DiagnosticsTab(props: { state: GameState | null }): React.ReactElement {
  const [diag, setDiag] = useState<Diagnostics | null>(null)
  const [cfg, setCfg] = useState<{ exeName: string; pollHz: number; signaturePath?: string } | null>(null)
  const [sigs, setSigs] = useState<Array<{ buildVersion: string; path: string; source: string }>>([])

  useEffect(() => {
    const tick = async (): Promise<void> => {
      setDiag((await window.obelisk?.getMemoryDiagnostics()) as Diagnostics | null)
    }
    void tick()
    void window.obelisk?.getMemoryConfig().then(setCfg)
    void window.obelisk?.listSignatures().then(setSigs)
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [])

  const applyCfg = async (patch: Partial<{ exeName: string; pollHz: number; signaturePath?: string }>): Promise<void> => {
    const next = (await window.obelisk?.setMemoryConfig(patch)) as typeof cfg
    if (next) setCfg(next)
  }

  const rescan = async (): Promise<void> => {
    await window.obelisk?.rescanMemory()
    setDiag((await window.obelisk?.getMemoryDiagnostics()) as Diagnostics | null)
  }

  const chainsFailing = Object.values(diag?.chains ?? {}).some((c) => c.status !== 'ok')

  const copyReport = (): void => {
    const report = {
      obeliskVersion: OBELISK_VERSION,
      config: cfg,
      diagnostics: diag,
      tier: props.state?.tier,
      at: new Date().toISOString()
    }
    void navigator.clipboard.writeText(JSON.stringify(report, null, 2))
  }

  const tierWhy = (): string => {
    if (!props.state) return '—'
    if (props.state.tier === 'live-full') return 'all core fields resolved'
    const missing = Object.entries(diag?.fields ?? {})
      .filter(([, v]) => v !== 'ok')
      .map(([k]) => k)
    return missing.length ? `missing: ${missing.join(', ')}` : 'no live data yet'
  }

  return (
    <div>
      <section style={section}>
        <h2 style={h2}>Memory provider config</h2>
        <div style={{ display: 'flex', gap: 16, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div>
            <span style={label}>Game process</span>
            <input
              style={input}
              defaultValue={cfg?.exeName ?? 'AoMRT_s.exe'}
              onBlur={(e) => void applyCfg({ exeName: e.target.value })}
            />
          </div>
          <div>
            <span style={label}>Poll rate (Hz)</span>
            <input
              style={{ ...input, width: 70 }}
              type="number"
              min={1}
              max={30}
              defaultValue={cfg?.pollHz ?? 8}
              onBlur={(e) => void applyCfg({ pollHz: Number(e.target.value) })}
            />
          </div>
          <div>
            <span style={label}>Signature file</span>
            {/* Default is auto: the helper reads the game exe's PE version on
                attach and the loader picks the config for that build. Pinning
                a specific file remains as the manual override (e.g. for the
                test target), stored only when explicitly chosen here. */}
            <select
              style={{ ...input, width: 320 }}
              value={cfg?.signaturePath ?? ''}
              onChange={(e) => void applyCfg({ signaturePath: e.target.value })}
            >
              <option value="">auto — match the game&apos;s build{diag?.gameBuild ? ` (${diag.gameBuild})` : ''}</option>
              {sigs.map((s) => (
                <option key={s.path} value={s.path}>
                  {s.buildVersion} ({s.source}) — {s.path.split(/[\\/]/).pop()}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p style={{ opacity: 0.5, fontSize: 12 }}>
          Auto mode picks the config matching the running game&apos;s build. After a game patch, a new Obelisk build
          carries the updated config — configs cannot be imported, because one supplies the address the
          player-vs-observer check reads.
        </p>
        <p style={{ opacity: 0.5, fontSize: 12 }}>
          Tip: set the process to <code>test-target.exe</code> and the signature to the test-target build to verify the
          pipeline without the game.
        </p>
      </section>

      <section style={section}>
        <h2 style={h2}>Attach status</h2>
        <div style={{ fontSize: 14, lineHeight: 1.9 }}>
          <div>
            process: <b style={{ color: diag?.attached ? colors.green : colors.red }}>{diag?.attached ? 'attached' : 'not attached'}</b>
            {diag?.pid ? ` · pid ${diag.pid}` : ''}
          </div>
          <div>
            versions: Obelisk <b>v{OBELISK_VERSION}</b> · helper{' '}
            <b>{diag?.helperVersion ? `v${diag.helperVersion}` : '—'}</b>
          </div>
          <div>game build: <b>{diag?.gameBuild ?? '—'}</b></div>
          <div>
            signature file: <b>{diag?.signaturePath?.split(/[\\/]/).pop() ?? 'none'}</b>{' '}
            {diag?.signatureError && <span style={{ color: colors.yellow }}>({diag.signatureError})</span>}
          </div>
          <div>helper restarts: <b>{diag?.helperRestarts ?? 0}</b></div>
          <div>data tier: <b>{props.state?.tier ?? '—'}</b> <span style={{ opacity: 0.6 }}>— {tierWhy()}</span></div>
          {diag?.lastError && <div style={{ color: colors.red }}>last error: {diag.lastError}</div>}
        </div>
      </section>

      <section style={section}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap' }}>
          <h2 style={h2}>Signatures</h2>
          <span style={{ opacity: 0.55, fontSize: 12 }}>
            {diag?.scannedAt
              ? `scanned ${new Date(diag.scannedAt).toLocaleTimeString()} — a snapshot, not a live view`
              : 'not scanned yet'}
          </span>
          <button style={{ ...smallButton, marginLeft: 'auto' }} onClick={() => void rescan()} disabled={!diag?.attached}>
            Rescan
          </button>
        </div>
        <ScanTable entries={diag?.signatures ?? {}} />
        <h2 style={{ ...h2, marginTop: 16 }}>Pointer chains</h2>
        <ScanTable entries={diag?.chains ?? {}} />
        {/* World-rooted chains are null outside a match, and the scan that
            filled this table may well have run at a menu. Saying so beats
            leaving three red rows to read as broken signatures. */}
        {chainsFailing && (
          <p style={{ opacity: 0.6, fontSize: 12, marginTop: 8 }}>
            <b>deref-failed at step 0</b> means the chain&apos;s base pointer was null when this scan ran — what a menu
            or a between-matches lobby looks like, not a bad signature. Rescan during a match to see them resolve.
            Polling does not depend on this table: it re-resolves the chains it needs every tick.
          </p>
        )}
      </section>

      <section style={section}>
        <h2 style={h2}>Field availability</h2>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {Object.keys(diag?.fields ?? {}).length === 0 && <span style={{ opacity: 0.5 }}>no fields read yet</span>}
          {Object.entries(diag?.fields ?? {}).map(([k, v]) => (
            <span
              key={k}
              style={{
                fontSize: 12,
                padding: '3px 8px',
                borderRadius: 10,
                background: colors.bgPanel,
                border: `1px solid ${v === 'ok' ? colors.green : colors.red}`,
                color: v === 'ok' ? colors.green : colors.red
              }}
            >
              {k.replace('player.', '')}
            </span>
          ))}
        </div>
      </section>

      <button style={button} onClick={copyReport}>
        Copy diagnostic report
      </button>
    </div>
  )
}

function ScanTable({ entries }: { entries: Record<string, ScanEntry> }): React.ReactElement {
  const keys = Object.keys(entries)
  if (keys.length === 0) return <span style={{ opacity: 0.5, fontSize: 13 }}>— run a scan (switch provider to Game memory) —</span>
  return (
    <table style={{ borderCollapse: 'collapse', fontSize: 13, width: '100%', maxWidth: 640 }}>
      <tbody>
        {keys.map((k) => {
          const e = entries[k]!
          return (
            <tr key={k} style={{ borderBottom: `1px solid ${colors.border}` }}>
              <td style={{ padding: '4px 10px', fontFamily: 'monospace' }}>{k}</td>
              <td style={{ padding: '4px 10px', color: statusColor(e.status), fontWeight: 700 }}>{e.status}</td>
              {/* No addresses here: they stay in the copyable report, but hex
                  on screen is noise for casters and a screenshot away from
                  leaking memory layout. The detail is scrubbed for the same
                  reason — chain failures embed the address they stopped at. */}
              <td style={{ padding: '4px 10px', fontFamily: 'monospace', opacity: 0.8 }}>
                {e.address === undefined && e.matchCount !== undefined ? `${e.matchCount} matches` : ''}
                {e.failedStep !== undefined ? ` step ${e.failedStep}` : ''}
                {e.detail ? ` ${e.detail.replace(/\s*(at\s+)?0x[0-9A-Fa-f]+/g, '')}` : ''}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
