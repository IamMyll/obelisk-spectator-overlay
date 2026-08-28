import React, { useEffect, useState } from 'react'
import type { GameState } from '@obelisk/shared'
import { button, colors, label, smallButton } from '../ui'
import { deepColor, panel } from '../../overlay/theme'

import { portraitSrc, usePortraitBase } from '../../transport/usePortraitBase'

/**
 * Player identity (name, god, color) reads live from game memory, and stats,
 * country and portraits resolve automatically — everything here is read-only
 * status plus the manual re-fetch escape hatch. Rows follow the players the
 * game reports; there is nothing to add or remove by hand.
 */
export function PlayersTab(): React.ReactElement {
  const [state, setState] = useState<GameState | null>(null)
  const [fetchStatus, setFetchStatus] = useState<Record<number, string>>({})
  const [dbInfo, setDbInfo] = useState<{ ingestedAt: number; rowCount: number } | null>(null)
  const [dbBusy, setDbBusy] = useState(false)
  const [portraitsDir, setPortraitsDir] = useState<string | null>(null)
  const base = usePortraitBase()

  useEffect(() => {
    let unsub: (() => void) | undefined
    if (window.obelisk) {
      void window.obelisk.getState().then(setState)
      unsub = window.obelisk.onState(setState)
      void window.obelisk.getAomstatsInfo().then(setDbInfo)
      void window.obelisk.getPortraitsDir().then(setPortraitsDir)
    }
    return () => unsub?.()
  }, [])

  const fetchStats = async (slot: number, name: string): Promise<void> => {
    setFetchStatus((s) => ({ ...s, [slot]: 'fetching…' }))
    const result = await window.obelisk!.fetchProfile(slot, name)
    setFetchStatus((s) => ({
      ...s,
      [slot]: result.profile ? `✓ via ${result.source}` : `not found (${result.error ?? result.source})`
    }))
  }

  const refreshDb = async (): Promise<void> => {
    setDbBusy(true)
    const res = await window.obelisk!.refreshAomstats()
    setDbBusy(false)
    if (res.ok) setDbInfo(await window.obelisk!.getAomstatsInfo())
    else setFetchStatus((s) => ({ ...s, 0: `DB refresh failed: ${res.error}` }))
  }

  // `hasMatch` is the gate, not the row count: between matches — a menu, a
  // lobby — the merged state still carries a two-slot frame so the layout
  // preview has something to draw, and those placeholder "Player 1"/"Player
  // 2" rows have no identity, stats or portrait to show.
  const players = state?.hasMatch ? state.players : []

  return (
    <div>
      {players.length === 0 && (
        <p style={{ opacity: 0.6 }}>
          No match in progress — rows appear when the game (or mock) reports players.
        </p>
      )}
      {players.map((p) => {
        return (
          <div
            key={p.slot}
            style={{
              display: 'flex',
              gap: 12,
              alignItems: 'flex-end',
              flexWrap: 'wrap',
              padding: 12,
              marginBottom: 10,
              background: colors.bgPanel,
              border: `1px solid ${colors.border}`,
              // The player's colour in the overlay's own register (deepColor
              // — the army bar's paint), so the panel and the stream agree
              // on what "blue" looks like.
              borderLeft: `4px solid ${deepColor(p.colorHex) ?? p.colorHex}`,
              borderRadius: 8
            }}
          >
            <div style={{ fontWeight: 800, width: 24, opacity: 0.6 }}>P{p.slot}</div>
            {/* The portrait exactly as the overlay resolves it (folder file /
                Steam avatar); initials mean nothing resolved. */}
            <div
              style={{
                width: 44,
                height: 44,
                borderRadius: 6,
                overflow: 'hidden',
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 800,
                fontSize: 14,
                // Light initials on the deep chip, as the overlay's own
                // avatar fallback draws them.
                color: panel.text,
                background: deepColor(p.colorHex) ?? p.colorHex,
                border: `1px solid ${colors.border}`
              }}
              title={p.portraitUrl ?? 'no portrait resolved (folder file or Steam avatar)'}
            >
              {portraitSrc(base, p.portraitUrl) ? (
                <img
                  src={portraitSrc(base, p.portraitUrl)}
                  alt=""
                  style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                />
              ) : (
                (p.majorGod ?? p.name).slice(0, 2)
              )}
            </div>
            <div style={{ minWidth: 180 }}>
              <span style={label}>Name · god (from game)</span>
              <div style={{ fontWeight: 700, paddingTop: 4 }}>
                {p.name}
                <span style={{ opacity: 0.6, fontWeight: 400, marginLeft: 8 }}>{p.majorGod ?? '—'}</span>
              </div>
            </div>
            <div style={{ minWidth: 150 }}>
              <span style={label}>Stats (auto)</span>
              <div style={{ paddingTop: 4, fontSize: 13 }}>
                {p.profile ? (
                  <>
                    {p.profile.elo ?? '—'}
                    {p.profile.winrate !== undefined && (
                      <span style={{ opacity: 0.6, marginLeft: 6 }}>{Math.round(p.profile.winrate * 100)}%</span>
                    )}
                    {p.profile.country && (
                      <span style={{ opacity: 0.6, marginLeft: 6 }}>{p.profile.country.toUpperCase()}</span>
                    )}
                  </>
                ) : (
                  <span style={{ opacity: 0.5 }}>not resolved</span>
                )}
              </div>
            </div>
            <div>
              <button
                style={{ ...smallButton, borderColor: colors.gold, color: colors.gold }}
                title="Force re-fetch from aomstats.io (profiles resolve automatically; this bypasses the cache) using the in-game name"
                onClick={() => void fetchStats(p.slot, p.name)}
              >
                Fetch stats
              </button>
              {fetchStatus[p.slot] && (
                <div style={{ fontSize: 11, opacity: 0.7, marginTop: 4 }}>{fetchStatus[p.slot]}</div>
              )}
            </div>
          </div>
        )
      })}

      <div style={{ marginTop: 24, paddingTop: 16, borderTop: `1px solid ${colors.border}`, fontSize: 13 }}>
        <div style={{ marginBottom: 12 }}>
          <button style={button} onClick={() => void window.obelisk?.openPortraitsFolder()}>
            Open portraits folder
          </button>
          <span style={{ marginLeft: 12, opacity: 0.6 }}>
            drop images named by in-game alias (e.g. <code>Boreas.png</code>)
            {portraitsDir ? ` — ${portraitsDir}` : ''}
          </span>
        </div>
        <button style={button} onClick={() => void refreshDb()} disabled={dbBusy}>
          {dbBusy ? 'Downloading stats DB…' : 'Refresh aomstats.io database'}
        </button>
        <span style={{ marginLeft: 12, opacity: 0.6 }}>
          {dbInfo
            ? `${dbInfo.rowCount.toLocaleString()} leaderboard entries · ingested ${new Date(dbInfo.ingestedAt).toLocaleString()}`
            : 'not downloaded yet — used as fallback when live lookup fails'}
        </span>
        {fetchStatus[0] && <div style={{ color: colors.red, marginTop: 6 }}>{fetchStatus[0]}</div>}
      </div>
    </div>
  )
}
