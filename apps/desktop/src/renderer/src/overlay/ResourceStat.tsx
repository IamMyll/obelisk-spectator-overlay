import React, { useRef } from 'react'
import { formatNumber, iconSrcSet, panel, type IconSet } from './theme'
import { PortalTooltip } from './PortalTooltip'
import { useIsOver } from '../transport/useOverlayCursor'
import { useWindowInteractive } from '../transport/useWindowInteractive'
import { useTips } from './tooltips'
import { useT } from './i18n'
import { gameCursor } from './gameCursor'

/**
 * The readout cell's width. Every resource takes it — the food/wood and
 * gold/favor columns only line up because all four are the same size — and
 * the player panel measures the resource block with it to know where its
 * dividing rule falls. Sized for the widest realistic line: icon, the
 * gatherer box, and a six-character total ("100.0k" of food gathered).
 */
export const RESOURCE_BOX_WIDTH = 100

/** Half the weight of theme's shared iconOutline: sub-pixel cardinal
 *  shadows render as a faint edge rather than a solid ring, which is all
 *  the game's own resource rows give their icons. */
const thinOutline =
  'drop-shadow(0.5px 0 0 #000) drop-shadow(-0.5px 0 0 #000) drop-shadow(0 0.5px 0 #000) drop-shadow(0 -0.5px 0 #000)'

/**
 * One resource readout, drawn the way Retold's own spectator panel draws
 * its rows: the resource icon, then the gatherer count in the game's dark
 * gold-framed button, then the amount in plain white beside it. One line —
 * the game's reading order, kept so the overlay's row and the stock HUD
 * speak the same visual language.
 */
export function ResourceStat(props: {
  /** The resource icon (Retold's own HUD art) at its available densities. */
  icon: IconSet
  value: number | undefined
  title?: string
  /** Workers currently gathering this resource; omitted → no count shown. */
  gatherers?: number
  /** Which way the hover tooltip opens (the player panel's side). */
  align: 'left' | 'right'
  /** Clicking the cell toggles current stockpiles ↔ match totals (the old
   *  edge tab's job). Desktop-only — the OBS client has no layout bridge
   *  and simply doesn't receive the handler. */
  onToggle?: () => void
  /** Which view is on now — the tooltip's click hint names the OTHER one. */
  showingTotals?: boolean
  /** Cell width; the default fits the widest realistic line. */
  width?: number
  /** Number formatting, when the default k-suffix rule doesn't suit (favor). */
  format?: (value: number) => string
  /** An extra tooltip line under the click hint (favor's income rate). */
  extraTip?: string
}): React.ReactElement {
  const { icon, value, title, gatherers, align, onToggle, showingTotals, format } = props
  const t = useT()
  const tips = useTips()
  const ref = useRef<HTMLDivElement>(null)
  // Cursor-driven, never `title`: the click-through overlay window gets no
  // real mouse events, so native tooltips only fired "sometimes" (whenever
  // a caster control happened to hold the window interactive).
  const hover = useIsOver(ref)
  // A clickable cell must make the window interactive under the cursor, the
  // way the edge tabs do — the canvas is click-through otherwise.
  useWindowInteractive(hover && Boolean(onToggle))

  if (value === undefined) return <></>

  return (
    // Icon pinned to the LEFT edge, then the gatherer box, then the amount.
    // The OUTER cell is fixed-width and every resource takes the same one,
    // so the two stacked columns line up and digit changes never resize the
    // panel or move the icon. The whole cell stays the click target — the
    // game makes only its gatherer button clickable, but a 20px box is a
    // poor target on a stream overlay and the toggle is cell-wide anyway.
    <div
      ref={ref}
      onClick={onToggle}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 4,
        width: props.width ?? RESOURCE_BOX_WIDTH,
        padding: '1px 0',
        borderRadius: 4,
        lineHeight: 1.15,
        cursor: onToggle ? gameCursor : undefined,
        background: hover && onToggle ? 'rgba(255,255,255,0.08)' : undefined
      }}
    >
      {/* Near the 1x asset's native 32px — Retold's own panels draw the
          icons at this ratio to the text; smaller and they wash out. A
          half-weight outline rather than the shared iconOutline: the game
          draws these icons with only a whisper of an edge, and the full
          1px ring read as a thick black band around them. */}
      <img
        src={icon.src}
        srcSet={iconSrcSet(icon)}
        alt={title ?? ''}
        style={{ width: 22, height: 22, flexShrink: 0, objectFit: 'contain', filter: thinOutline }}
      />
      {/* The gatherer count in the game's own button dress: a near-black
          plate in a thin warm-gold frame, the number white and centered.
          minWidth keeps one- and two-digit counts in identical boxes, so
          the amounts beside them stand in a column; a rare three-digit
          count widens its box rather than clipping. */}
      {gatherers !== undefined && (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            boxSizing: 'border-box',
            minWidth: 24,
            height: 20,
            padding: '0 4px',
            flexShrink: 0,
            // The game's plate is a dark GREY, not black — against the
            // panel art a black box punched a hole where the original
            // merely sits on it.
            background: 'rgba(40, 40, 40, 0.92)',
            border: '1px solid #8a6a3a',
            // The frame's dark outer seam, as the game draws it — a hairline
            // of black between the gold edge and whatever sits behind.
            boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.65)',
            borderRadius: 2,
            color: '#f3efe6',
            fontSize: 12,
            fontWeight: 700,
            fontVariantNumeric: 'tabular-nums'
          }}
        >
          {gatherers}
        </span>
      )}
      {/* The amount, bare and white like the game's — the icon already
          names the resource, so the number carries no colour of its own. */}
      <span
        style={{
          color: panel.text,
          fontVariantNumeric: 'tabular-nums',
          fontWeight: 600,
          fontSize: 13,
          whiteSpace: 'nowrap'
        }}
      >
        {(format ?? formatNumber)(value)}
      </span>
      {hover && ref.current && (
        <PortalTooltip anchor={ref.current} align={align}>
          {tips.resource(title ?? t('resource.generic'), Boolean(showingTotals))}
          {props.extraTip && <div style={{ opacity: 0.75 }}>{props.extraTip}</div>}
        </PortalTooltip>
      )}
    </div>
  )
}
