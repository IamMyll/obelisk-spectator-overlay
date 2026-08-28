import React, { useEffect, useRef, useState } from 'react'
import { panel } from './theme'
import { PortalTooltip } from './PortalTooltip'
import { useIsOver } from '../transport/useOverlayCursor'
import { useLanguage } from './i18n'

/**
 * Small country flag for the identity row. Flag PNGs live in public/flags/
 * (ISO alpha-2 filenames) and are served from the renderer root in both the
 * Electron window and the OBS browser source — `base` follows the same
 * origin-resolution rule as portraits (absolute in Electron, relative in
 * OBS). Unknown codes fall back to the old text chip via onError.
 *
 * Both forms name the country in FULL on hover. The tooltip is the portaled,
 * cursor-driven kind the rest of the bar uses rather than a native `title`:
 * the overlay window is click-through and gets no real mouse events, so a
 * `title` only appeared in whatever moments some other control happened to
 * hold the window interactive.
 */
export function CountryFlag(props: {
  code: string
  base: string
  /** Which way the tooltip opens — the player panel's side. */
  align: 'left' | 'right'
}): React.ReactElement {
  const { code, base, align } = props
  const [failed, setFailed] = useState(false)
  const lang = useLanguage()
  // The country's name in full, in the overlay's language: Chromium's own
  // ISO 3166 region table via Intl.DisplayNames, so there is no list to
  // keep and no country to forget; an unknown code is shown as itself.
  const name = countryName(lang, code)
  // One ref per form, with the hover watching whichever is on screen: only
  // one of the two ever renders, and swapping the ref re-subscribes.
  const imgRef = useRef<HTMLImageElement>(null)
  const chipRef = useRef<HTMLSpanElement>(null)
  const ref = failed ? chipRef : imgRef
  const hover = useIsOver(ref)
  // In Electron windows `base` starts '' and resolves async; a flag that
  // 404'd against the unresolved origin must retry once base arrives
  // (matches PlayerPortrait's reset-on-src-change).
  useEffect(() => setFailed(false), [base, code])

  // Portaled to the body, so rendering it as a sibling of the chip costs the
  // identity row no layout box.
  const tip = hover && ref.current && (
    <PortalTooltip anchor={ref.current} align={align}>
      {name}
    </PortalTooltip>
  )

  if (failed) {
    return (
      <>
        <span
          ref={chipRef}
          style={{
            fontSize: 9,
            fontWeight: 800,
            letterSpacing: 0.5,
            color: panel.textDim,
            border: `1px solid ${panel.border}`,
            borderRadius: 3,
            padding: '1px 3px',
            lineHeight: 1.2,
            flexShrink: 0
          }}
        >
          {code.toUpperCase()}
        </span>
        {tip}
      </>
    )
  }

  return (
    <>
      <img
        ref={imgRef}
        src={`${base}/flags/${code.toLowerCase()}.png`}
        // The full name, not the code: this is what a screen reader speaks
        // and what shows if the art never loads.
        alt={name}
        onError={() => setFailed(true)}
        style={{
          // w40 flags vary slightly in aspect; crop to a uniform 4:3 chip so
          // the identity row height never depends on which country it is.
          width: 16,
          height: 12,
          objectFit: 'cover',
          borderRadius: 2,
          border: `1px solid ${panel.border}`,
          boxSizing: 'content-box',
          flexShrink: 0
        }}
      />
      {tip}
    </>
  )
}

function countryName(lang: string, code: string): string {
  const upper = code.toUpperCase()
  try {
    return new Intl.DisplayNames([lang], { type: 'region' }).of(upper) ?? upper
  } catch {
    return upper
  }
}
