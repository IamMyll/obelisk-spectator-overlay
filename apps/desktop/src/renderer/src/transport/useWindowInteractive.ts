import { useEffect, useState } from 'react'

/**
 * How many controls currently want the overlay window interactive. A
 * per-control boolean raced when two controls were hovered in sequence:
 * crossing from one to the other could run "A hovered → true" before "B
 * unhovered → false" and end click-through while the pointer sat on a
 * control. Counting makes the order irrelevant.
 */
let interactiveWants = 0
const wantListeners = new Set<(on: boolean) => void>()

function bumpWants(delta: number): void {
  const before = interactiveWants > 0
  interactiveWants += delta
  const after = interactiveWants > 0
  if (after !== before) for (const l of wantListeners) l(after)
}

/**
 * Ask the overlay window to accept mouse input while `active` is true —
 * the overlay is click-through by default, so a control that wants clicks
 * flips interactivity for exactly as long as the pointer is over it, and
 * gives it back the moment it leaves (or unmounts), or the game under the
 * overlay would lose its clicks. A no-op outside the Electron window (the
 * OBS browser source has no `window.obelisk` and needs no flipping).
 */
export function useWindowInteractive(active: boolean): void {
  useEffect(() => {
    if (!active) return
    bumpWants(1)
    void window.obelisk?.setOverlayInteractive(true)
    return () => {
      bumpWants(-1)
      if (interactiveWants <= 0) void window.obelisk?.setOverlayInteractive(false)
    }
  }, [active])
}

/**
 * Whether ANY control currently holds the window interactive. The overlay
 * root gates its game-style cursor on this: the cursor art must exist only
 * while the overlay legitimately owns the mouse — outside those moments the
 * window must present the stock arrow, so that whatever cursor authority a
 * topmost click-through window retains can never flash the game cursor
 * over other windows (the control panel) sitting under it.
 */
export function useWindowInteractiveState(): boolean {
  const [on, setOn] = useState(interactiveWants > 0)
  useEffect(() => {
    const fn = (v: boolean): void => setOn(v)
    wantListeners.add(fn)
    setOn(interactiveWants > 0)
    return () => {
      wantListeners.delete(fn)
    }
  }, [])
  return on
}
