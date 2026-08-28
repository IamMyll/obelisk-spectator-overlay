import { describe, expect, it } from 'vitest'
import { fitWidgets, FIT_GAP, FIT_MARGIN, type FitItem } from '../src/renderer/src/overlay/fitLayout'

// The overlay's real shape: three cards along the top of a 1920×1080 canvas.
const trio = (w: number): FitItem[] => [
  { id: 'p1', centerX: 0.31 * 1920, top: 16, w, h: 64 },
  { id: 'center', centerX: 0.5 * 1920, top: 16, w: 140, h: 64 },
  { id: 'p2', centerX: 0.69 * 1920, top: 16, w, h: 64 }
]

describe('fitWidgets', () => {
  it('leaves widgets alone when they already fit', () => {
    const { items: fit, rows } = fitWidgets(1920, 1080, trio(400))
    expect(fit.get('p1')!.centerX).toBeCloseTo(0.31 * 1920)
    expect(fit.get('center')!.centerX).toBeCloseTo(960)
    expect(fit.get('p2')!.centerX).toBeCloseTo(0.69 * 1920)
  })

  it('spreads an overlapping row apart with the minimum gap, keeping order', () => {
    // 800px-wide panels at the default anchors collide with the center block.
    const { items: fit, rows } = fitWidgets(1920, 1080, trio(800))
    const p1 = fit.get('p1')!
    const center = fit.get('center')!
    const p2 = fit.get('p2')!
    expect(p1.centerX).toBeLessThan(center.centerX)
    expect(center.centerX).toBeLessThan(p2.centerX)
    // No overlaps: neighbouring edges at least FIT_GAP apart.
    expect(center.centerX - 70).toBeGreaterThanOrEqual(p1.centerX + 400 + FIT_GAP - 0.01)
    expect(p2.centerX - 400).toBeGreaterThanOrEqual(center.centerX + 70 + FIT_GAP - 0.01)
    // Everything still on the canvas.
    expect(p1.centerX - 400).toBeGreaterThanOrEqual(FIT_MARGIN - 0.01)
    expect(p2.centerX + 400).toBeLessThanOrEqual(1920 - FIT_MARGIN + 0.01)
  })

  it('lets a widget sit flush against the top edge', () => {
    // The overlay bar is anchored at y=0 with no gap: the vertical clamp
    // must not push it down to FIT_MARGIN.
    const { items: fit } = fitWidgets(1920, 1080, [{ id: 'x', centerX: 960, top: 0, w: 400, h: 56 }])
    expect(fit.get('x')!.top).toBe(0)
  })

  it('centers a lone widget horizontally and clamps it vertically', () => {
    // "The overlay is always centered": even a single visible widget slides
    // to the horizontal center; only its vertical position is the user's.
    const { items: fit, rows } = fitWidgets(1920, 1080, [{ id: 'x', centerX: 30, top: 2000, w: 400, h: 64 }])
    const x = fit.get('x')!
    expect(x.centerX).toBeCloseTo(960)
    expect(x.top).toBe(1080 - 64 - FIT_MARGIN)
  })

  it('centers an asymmetric row as a group, preserving its internal gaps', () => {
    // Both widgets dragged toward the left: the pair slides right until the
    // ensemble is centered, keeping the gap between them.
    const { items: fit, rows } = fitWidgets(1920, 1080, [
      { id: 'a', centerX: 300, top: 16, w: 400, h: 64 },
      { id: 'b', centerX: 800, top: 16, w: 400, h: 64 }
    ])
    const a = fit.get('a')!
    const b = fit.get('b')!
    expect(b.centerX - a.centerX).toBeCloseTo(500) // gap preserved
    expect((a.centerX + b.centerX) / 2).toBeCloseTo(960) // group centered
  })

  it('treats vertically separated widgets as independent rows', () => {
    const { items: fit, rows } = fitWidgets(1920, 1080, [
      { id: 'top', centerX: 960, top: 16, w: 800, h: 64 },
      { id: 'bottom', centerX: 960, top: 900, w: 800, h: 64 }
    ])
    // Same centerX would collide in one row; different rows keep both centered.
    expect(fit.get('top')!.centerX).toBeCloseTo(960)
    expect(fit.get('bottom')!.centerX).toBeCloseTo(960)
    expect(rows).toHaveLength(2)
  })

  it('reports each row bounding box spanning widgets and gaps', () => {
    const { items: fit, rows } = fitWidgets(1920, 1080, trio(400))
    expect(rows).toHaveLength(1)
    const r = rows[0]!
    // The strip spans from the left edge of p1 to the right edge of p2.
    expect(r.left).toBeCloseTo(fit.get('p1')!.centerX - 200)
    expect(r.right).toBeCloseTo(fit.get('p2')!.centerX + 200)
    expect(r.top).toBe(16)
    expect(r.bottom).toBe(16 + 64)
  })
})
