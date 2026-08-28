import React, { useEffect, useState } from 'react'
import type { GameState } from '@obelisk/shared'
import { DEFAULT_LAYOUT, LANGUAGES, LANGUAGE_AUTO } from '@obelisk/shared'
import type { ServerInfo } from '../../../../preload/index'
import { button, checkboxRow, colors, section, h2, select } from '../ui'
import { ModSection } from '../ModSection'

export function LayoutTab(props: { state: GameState | null }): React.ReactElement {
  const [serverInfo, setServerInfo] = useState<ServerInfo>({ running: false })
  const [copied, setCopied] = useState(false)

  // The pointer drawn on the stream: 1 is the game's own cursor size, which
  // reads larger in a recording than it does at the desk.
  const layout = props.state?.layout
  const cursorScale = layout?.cursorScale ?? DEFAULT_LAYOUT.cursorScale ?? 1
  const setCursorScale = (value: number): void => {
    if (!layout) return
    void window.obelisk?.setLayout({ ...layout, cursorScale: value })
  }

  useEffect(() => {
    void window.obelisk?.getServerInfo().then(setServerInfo)
  }, [])

  return (
    <div>
      <section style={section}>
        <h2 style={h2}>Overlay window</h2>
        <button style={button} onClick={() => void window.obelisk?.toggleOverlayVisible()}>
          Show / hide overlay
        </button>
        <p style={{ opacity: 0.55, fontSize: 12 }}>
          The overlay snaps to the game window: it follows it as it moves and hides while the game is minimized
          or in the background. The game must run in windowed or borderless mode for the in-game overlay window —
          the OBS browser source below works regardless. The overlay lays itself out: widgets sit along the top,
          spread apart as the scale grows, and stay centered horizontally.
        </p>
      </section>

      <ModSection />

      <section style={section}>
        <h2 style={h2}>Language</h2>
        <select
          style={select}
          value={layout?.language ?? DEFAULT_LAYOUT.language ?? LANGUAGE_AUTO}
          disabled={!layout}
          onChange={(e) => {
            if (layout) void window.obelisk?.setLayout({ ...layout, language: e.target.value })
          }}
        >
          <option value={LANGUAGE_AUTO}>System language</option>
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
        <p style={{ opacity: 0.55, fontSize: 12 }}>
          The overlay&apos;s language, in game and on the OBS browser source alike: its own tooltips and labels, and
          the unit, technology and relic names, which follow the game&apos;s own translation. &quot;System language&quot;
          follows Windows (and the browser, for OBS), falling back to English.
        </p>
      </section>

      <section style={section}>
        <h2 style={h2}>Stream cursor</h2>
        <label style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <input
            type="range"
            min={0.25}
            max={2}
            step={0.05}
            value={cursorScale}
            disabled={!layout}
            onChange={(e) => setCursorScale(Number(e.target.value))}
            style={{ width: 220 }}
          />
          <span style={{ minWidth: 48 }}>{Math.round(cursorScale * 100)}%</span>
          <button style={button} disabled={!layout || cursorScale === (DEFAULT_LAYOUT.cursorScale ?? 1)} onClick={() => setCursorScale(DEFAULT_LAYOUT.cursorScale ?? 1)}>
            Reset
          </button>
        </label>
        <p style={{ opacity: 0.55, fontSize: 12 }}>
          Size of the pointer drawn on the OBS browser source, relative to the game&apos;s own cursor. It only
          affects the stream — the pointer you see at the desk is the game&apos;s.
        </p>
      </section>

      <section style={section}>
        <h2 style={h2}>OBS browser source</h2>
        {serverInfo.running ? (
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
            <code
              style={{
                background: colors.bgPanel,
                border: `1px solid ${colors.border}`,
                borderRadius: 6,
                padding: '8px 12px'
              }}
            >
              {serverInfo.overlayUrl}
            </code>
            <button
              style={button}
              onClick={() => {
                void navigator.clipboard.writeText(serverInfo.overlayUrl)
                setCopied(true)
                setTimeout(() => setCopied(false), 1500)
              }}
            >
              {copied ? 'Copied ✓' : 'Copy URL'}
            </button>
          </div>
        ) : (
          <span style={{ color: colors.red }}>local server not running</span>
        )}
        {serverInfo.running && (
          <ul style={{ opacity: 0.6, fontSize: 13, margin: '12px 0 0', paddingLeft: 18, lineHeight: 1.55 }}>
            <li>
              Size the browser source to match your OBS <em>canvas</em> (Settings → Video → Base resolution) — e.g.
              3840×2160 on a 4K canvas — and place it at 0,0 covering the whole canvas. A source smaller than the
              canvas gets stretched and turns the overlay text soft.
            </li>
            <li>
              After changing the source's width/height, right-click it → Transform → <em>Reset Transform</em>{' '}
              (Ctrl+R) — OBS keeps the old stretch otherwise and the overlay renders oversized.
            </li>
            <li>
              A canvas larger than your output (e.g. 4K canvas → 1080p stream/recording) supersamples the overlay —
              set Settings → Video → Downscale Filter to <em>Lanczos</em> to keep text crisp.
            </li>
            <li>
              The charts toggle and chart tabs work from the stream page too: right-click the source →{' '}
              <em>Interact</em>, or open the URL in a normal browser tab.
            </li>
          </ul>
        )}
      </section>
    </div>
  )
}
