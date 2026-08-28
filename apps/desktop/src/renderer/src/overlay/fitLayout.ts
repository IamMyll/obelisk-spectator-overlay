/**
 * Automatic widget fitting. Stored placements are the user's *intent*
 * (fractional anchors); actual rendered positions adapt so that widgets never
 * overlap each other or leave the canvas — which otherwise happens the moment
 * the scale slider grows them into each other.
 *
 * Pure math over measured pixel sizes:
 *  1. widgets whose vertical extents overlap form a row,
 *  2. each row is de-overlapped horizontally with a minimum gap, moving
 *     widgets as little as possible while keeping their left-to-right order,
 *  3. each row is then CENTERED on the canvas as a group — the overlay is
 *     always horizontally symmetric; dragging controls order and relative
 *     spacing within a row, plus the vertical position,
 *  4. everything clamps into the canvas.
 */

export interface FitItem {
  id: string
  /** Anchor: horizontal center and top edge, canvas px. */
  centerX: number
  top: number
  /** Measured rendered size (already includes scale). */
  w: number
  h: number
}

export interface FitResult {
  centerX: number
  top: number
}

/** Bounding box of one row of widgets, canvas px — for the backdrop strip. */
export interface RowBounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface FitOutput {
  items: Map<string, FitResult>
  rows: RowBounds[]
}

/** Minimum horizontal breathing room between row-mates, px. */
export const FIT_GAP = 10
/** Canvas edge margin, px. */
export const FIT_MARGIN = 8

export function fitWidgets(canvasW: number, canvasH: number, items: FitItem[]): FitOutput {
  const out = new Map<string, FitResult>()
  const rowBounds: RowBounds[] = []
  if (items.length === 0) return { items: out, rows: rowBounds }

  // Vertical: clamp only. Sideways is where collisions actually happen for a
  // bar of cards. The top edge clamps to 0, not FIT_MARGIN — the bar sits
  // flush against the top of the screen by design.
  const clampedTop = (it: FitItem): number =>
    Math.min(Math.max(it.top, 0), Math.max(0, canvasH - it.h - FIT_MARGIN))

  // Group into rows by vertical overlap (using clamped tops).
  const withTop = items.map((it) => ({ it, top: clampedTop(it) }))
  const rows: Array<Array<{ it: FitItem; top: number }>> = []
  for (const entry of withTop) {
    const row = rows.find((r) =>
      r.some((e) => entry.top < e.top + e.it.h && e.top < entry.top + entry.it.h)
    )
    if (row) row.push(entry)
    else rows.push([entry])
  }

  for (const row of rows) {
    // Work in center coordinates, sorted left-to-right by desired position.
    const sorted = [...row].sort((a, b) => a.it.centerX - b.it.centerX)
    const centers = sorted.map((e) => e.it.centerX)
    const half = sorted.map((e) => e.it.w / 2)
    const lo = FIT_MARGIN
    const hi = Math.max(FIT_MARGIN, canvasW - FIT_MARGIN)

    // De-overlap in anchor order with minimal movement: a forward sweep
    // pushes right, a backward sweep pushes left, then edge clamps.
    const sweepRight = (from: number, to: number): void => {
      for (let i = from; i <= to; i++) {
        const minCenter = i === 0 ? lo + half[i]! : centers[i - 1]! + half[i - 1]! + FIT_GAP + half[i]!
        if (centers[i]! < minCenter) centers[i] = minCenter
      }
    }
    const sweepLeft = (from: number, to: number): void => {
      for (let i = from; i >= to; i--) {
        const maxCenter =
          i === sorted.length - 1 ? hi - half[i]! : centers[i + 1]! - half[i + 1]! - FIT_GAP - half[i]!
        if (centers[i]! > maxCenter) centers[i] = maxCenter
      }
    }

    // Forward then backward: the backward pass fixes right-edge overflow the
    // forward pass may have created; the final forward pass restores the
    // left edge if the row is simply wider than the canvas.
    sweepRight(0, sorted.length - 1)
    sweepLeft(sorted.length - 1, 0)
    sweepRight(0, sorted.length - 1)

    // Center the row as a group. Relative gaps are preserved; only the
    // ensemble slides. A row wider than the canvas stays left-clamped —
    // centering it would push both ends off-screen.
    const leftEdge = Math.min(...centers.map((c, i) => c - half[i]!))
    const rightEdge = Math.max(...centers.map((c, i) => c + half[i]!))
    if (rightEdge - leftEdge <= hi - lo) {
      const shift = (lo + hi) / 2 - (leftEdge + rightEdge) / 2
      for (let i = 0; i < centers.length; i++) centers[i]! += shift
    }

    sorted.forEach((e, i) => {
      out.set(e.it.id, {
        centerX: centers[i]!,
        top: withTop.find((w) => w.it.id === e.it.id)!.top
      })
    })

    // The row's bounding box, so a backdrop strip can span the widgets and
    // the gaps between them.
    rowBounds.push({
      left: Math.min(...sorted.map((e, i) => centers[i]! - half[i]!)),
      right: Math.max(...sorted.map((e, i) => centers[i]! + half[i]!)),
      top: Math.min(...sorted.map((e) => withTop.find((w) => w.it.id === e.it.id)!.top)),
      bottom: Math.max(...sorted.map((e) => withTop.find((w) => w.it.id === e.it.id)!.top + e.it.h))
    })
  }

  return { items: out, rows: rowBounds }
}
