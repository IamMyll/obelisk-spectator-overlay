import { app, BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { rendererQuery, rendererSearch } from './rendererUrl'

/**
 * The overlay is a full-canvas transparent window: it covers the game's whole
 * client area (or the primary display when no game window is available) and
 * individual widgets position themselves inside it. Widget placement is
 * renderer-side layout state; this module only decides where the CANVAS is.
 */

/** What the helper reports about the game window (physical pixels). */
export interface GameWindowReport {
  found: boolean
  minimized: boolean
  /** Whether the game is the foreground window. */
  focused: boolean
  x: number
  y: number
  width: number
  height: number
}

let overlayWindow: BrowserWindow | null = null
let lastReport: GameWindowReport | null = null
/** True when the dock destroyed the window (game away) — as opposed to the user closing it. */
let dockHidden = false

/** Handed the polled cursor as canvas FRACTIONS (null = off-canvas), so the
 *  server can mirror the caster's hovers to browser clients — and so the
 *  stream can draw the pointer itself. */
let cursorShareListener:
  | ((point: { fx: number; fy: number; size: number } | null) => void)
  | null = null

export function onOverlayCursorShare(
  fn: (point: { fx: number; fy: number; size: number } | null) => void
): void {
  cursorShareListener = fn
}

/**
 * The game draws its hardware cursor at 32 PHYSICAL pixels whatever the
 * display's scale factor — the same assumption the overlay's own CSS
 * cursor pins with `image-set` (see gameCursor.ts).
 */
const CURSOR_PHYSICAL_PX = 32

/**
 * The cursor's width as a fraction of the canvas width.
 *
 * A browser client knows its canvas is the game's client area but not how
 * many physical pixels that was, and the answer decides how big a drawn
 * cursor should be: 32 physical px is a third of the width of a 1920-wide
 * OBS source when the game ran at 1080p, and half that at 4K. Sending the
 * fraction lets the client reproduce the size the caster saw without
 * knowing anything about their monitor.
 */
let sizeFractionCache: { key: string; value: number } | null = null

function cursorSizeFraction(bounds: Electron.Rectangle): number {
  if (!(bounds.width > 0)) return 0
  // Memoized on the canvas: this runs on every sample of a moving pointer,
  // and the answer only changes when the game window moves, resizes, or
  // crosses to a display with a different scale factor.
  const key = `${bounds.x}:${bounds.y}:${bounds.width}`
  if (sizeFractionCache?.key === key) return sizeFractionCache.value
  const scaleFactor = screen.getDisplayMatching(bounds).scaleFactor || 1
  const value = CURSOR_PHYSICAL_PX / (bounds.width * scaleFactor)
  sizeFractionCache = { key, value }
  return value
}

export function createOverlayWindow(): BrowserWindow {
  const bounds = fallbackBounds()

  overlayWindow = new BrowserWindow({
    ...bounds,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    focusable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      sandbox: false,
      // The overlay is never focused and sits over a fullscreen game, so
      // Chromium's background heuristics apply to it all match long:
      // with throttling on, its timers and paints ran in bursts and the
      // queue's progress read as frozen for seconds, then jumping — while
      // the helper and the main process were verified delivering smooth
      // 8-25 Hz state the whole time.
      backgroundThrottling: false
    }
  })

  overlayWindow.setAlwaysOnTop(true, 'screen-saver')
  // No `forward` — see setOverlayInteractive. A fresh window starts
  // click-through, so the transition tracker resets with it.
  overlayInteractive = false
  overlayWindow.setIgnoreMouseEvents(true)

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void overlayWindow.loadURL(`${devUrl}${rendererSearch()}#/overlay`)
  } else {
    void overlayWindow.loadFile(join(import.meta.dirname, '../renderer/index.html'), {
      hash: '/overlay',
      query: rendererQuery()
    })
  }

  // The overlay is click-through and non-focusable, so it can never open
  // devtools of its own. In dev its console is the only way to see what the
  // canvas is doing, so route it to the main process log.
  if (!app.isPackaged) {
    overlayWindow.webContents.on('console-message', (_e, _level, message) => {
      console.log(`[overlay] ${message}`)
    })
  }

  overlayWindow.once('ready-to-show', () => {
    applyDock()
    overlayWindow?.show()
  })
  overlayWindow.on('closed', () => {
    overlayWindow = null
  })

  return overlayWindow
}

export function getOverlayWindow(): BrowserWindow | null {
  return overlayWindow
}

/**
 * Whether a screen point sits over another Obelisk window that is actually
 * IN FRONT under the pointer — the case where the overlay must not take
 * the mouse (its topmost window would eat the control panel's clicks and
 * paint its cursor over it).
 *
 * A bare rectangle test is NOT that: window bounds have no notion of
 * z-order, and the control window is an ordinary window — never topmost —
 * so a control panel left open BEHIND the game matched every pointer
 * position inside its rectangle even though the game covered it
 * completely. Over that slab of screen the overlay refused the mouse: the
 * chart's tabs could not be clicked, no tooltip lit, and the crosshair
 * never appeared — and which tabs died depended only on where the caster
 * had left the window, which is why it looked arbitrary. (An earlier
 * `ownWindowsCanBeInFront` heuristic tried to patch this from the game's
 * foreground flag and still left focused-elsewhere states vetoing.)
 *
 * FOCUS is the honest proxy: an Obelisk window can only be the thing
 * visually under the pointer when the caster has put it in front, and on
 * Windows raising is what focusing does — while an UNFOCUSED ordinary
 * window is by that very fact behind whatever the caster is working in.
 * The overlay itself can never satisfy the test: it is `focusable: false`,
 * so clicking its furniture never takes focus from the game.
 *
 * One coordinate convention, deliberately: getCursorScreenPoint and window
 * bounds both speak DIPs here (pollCursor has always compared them
 * directly and hovers land where the pointer is). A "converted" candidate
 * was tried while hunting the ghost-cursor bug and it FALSELY matched the
 * control window from unrelated screen positions.
 */
function overAnyOwnWindow(win: BrowserWindow | null, point: { x: number; y: number }): boolean {
  return BrowserWindow.getAllWindows().some((w) => {
    if (w === win || w.isDestroyed() || !w.isVisible() || w.isMinimized()) return false
    if (!w.isFocused()) return false
    const b = w.getBounds()
    return point.x >= b.x && point.x < b.x + b.width && point.y >= b.y && point.y < b.y + b.height
  })
}

/**
 * Whether the overlay currently accepts mouse input. Tracked so the
 * ignore-mouse state is only ever TOUCHED on a real transition: repeated
 * setIgnoreMouseEvents calls are not free (with `forward` they reinstall a
 * SYSTEM-WIDE low-level mouse hook), and hammering them at the poll rate
 * showed up as a ghost arrow trailing the cursor over the control window.
 */
let overlayInteractive = false

/**
 * Momentarily accept mouse input (the overlay is click-through by default).
 * Driven by the renderer as the pointer enters/leaves an interactive
 * control. NO `forward: true`: forwarding never delivered a single event to
 * the click-through canvas (hovers ride the 20Hz poll instead — see
 * pollCursor), but it does install a system-wide WH_MOUSE_LL hook in this
 * busy main process, which delays cursor updates for every app on the
 * machine and reads as ghosting/flicker.
 *
 * The GRANT is guarded here in main, not just in the feed: whatever a
 * (possibly stale or mis-mapped) renderer hover believes, the overlay never
 * takes the mouse while the pointer is actually over another Obelisk
 * window — the one invariant that keeps its cursor from ever painting over
 * the control panel's.
 */
export function setOverlayInteractive(interactive: boolean): void {
  const win = overlayWindow
  if (!win || win.isDestroyed()) return
  if (interactive && overAnyOwnWindow(win, screen.getCursorScreenPoint())) return
  if (interactive === overlayInteractive) return
  overlayInteractive = interactive
  win.setIgnoreMouseEvents(!interactive)
}

/**
 * Where the pointer is, in the overlay canvas's own coordinates — or null when
 * it is outside.
 *
 * The canvas is click-through, and Windows does not deliver mouse events to it
 * even with `forward: true`: sweeping the cursor across the whole canvas
 * produces exactly zero `mousemove` events in the renderer. So anything
 * hover-driven — the composition tooltips, the resource-view toggle — cannot
 * be built on DOM events, and main polls the cursor instead.
 *
 * Sampled fast, delivered at two rates. The STREAM's drawn pointer
 * (StreamCursor.tsx) is composited into the recording frame by frame, so a
 * 20Hz position steps visibly — three frames of stillness then a jump, at
 * 60fps. It gets every sample. The HOVER feed to the overlay renderer stays
 * at 20Hz: it drives `elementFromPoint` hit-testing and React state on the
 * caster's machine while a game is running, and a tooltip gains nothing
 * from six times the work.
 *
 * Nothing is sent on either path unless the position actually changed, so a
 * still pointer costs one GetCursorPos per tick and no more.
 */
const CURSOR_SAMPLE_MS = 8
const HOVER_FEED_MS = 50

let cursorTimer: NodeJS.Timeout | null = null
/** Last position sent to the overlay renderer (the throttled hover feed). */
let lastCursor: { x: number; y: number } | null = null
let lastHoverSentAt = 0
/** Last position mirrored to browser clients (every sample). */
let lastShared: { x: number; y: number } | null = null

function samePoint(a: { x: number; y: number } | null, b: { x: number; y: number } | null): boolean {
  if (a === null || b === null) return a === b
  return a.x === b.x && a.y === b.y
}

/**
 * The canvas the cursor is reported against: the overlay window's own
 * content box when it exists, and the game's client area when it does not.
 *
 * The window is DESTROYED between matches and whenever the game is not the
 * foreground app (see applyDock), but the stream's drawn pointer
 * (StreamCursor.tsx) is the only pointer in the recording once OBS's own
 * Capture Cursor is off — so it has to keep working through menus and
 * lobbies, where there is no overlay window to measure. Null when there is
 * nothing sensible to measure against: no game window, or a minimized one,
 * whose reported bounds are the Windows off-screen parking coordinates.
 */
function cursorCanvas(win: BrowserWindow | null): Electron.Rectangle | null {
  if (win) return win.getContentBounds()
  const report = lastReport
  if (!report?.found || report.minimized || !(report.width > 0) || !(report.height > 0)) return null
  // Helper coordinates are physical pixels; Electron works in DIPs.
  return screen.screenToDipRect(null, {
    x: report.x,
    y: report.y,
    width: report.width,
    height: report.height
  })
}

function pollCursor(): void {
  const live = overlayWindow
  const win = live && !live.isDestroyed() && live.isVisible() ? live : null
  const bounds = cursorCanvas(win)
  if (!bounds) {
    if (lastCursor !== null || lastShared !== null) {
      lastCursor = null
      lastShared = null
      // Nothing to measure against, but browser clients may still be
      // showing a hover or a drawn pointer — clear it.
      cursorShareListener?.(null)
    }
    return
  }
  const point = screen.getCursorScreenPoint()
  const inside =
    point.x >= bounds.x &&
    point.x < bounds.x + bounds.width &&
    point.y >= bounds.y &&
    point.y < bounds.y + bounds.height
  const onCanvas = inside ? { x: point.x - bounds.x, y: point.y - bounds.y } : null
  // Another Obelisk window under the pointer (the control window parked
  // over the game, say) OWNS the mouse: the overlay must not light hovers
  // there, and above all must not flip itself interactive — the interactive
  // overlay is a topmost full-canvas window, so it would steal that
  // window's clicks and paint the game-style cursor over its system one
  // (seen as cursor flicker while using the control window's tabs).
  //
  // This gates the LOCAL feed only (and only over a FOCUSED own window —
  // see overAnyOwnWindow). What the caster's pointer is
  // over on THEIR desktop is not the broadcast's business: it is over the
  // game, which is all the stream renders, and OBS's own cursor capture
  // drew it there too. Suppressing the mirror as well punched a hole in the
  // broadcast — over that rectangle the drawn pointer vanished and no hover
  // it drives (tooltips, the chart crosshair) could fire.
  const overOwnWindow = inside && overAnyOwnWindow(win, point)
  const next = overOwnWindow ? null : onCanvas

  // Hard release from MAIN whenever the pointer is not on the canvas (off
  // it, or over another Obelisk window): the renderer's own release rides
  // a feed round-trip, and if it is late for any reason the interactive
  // topmost overlay keeps painting its cursor over the window that should
  // own the mouse. Edge-triggered — only an actually-interactive window is
  // touched, never a repeat call per tick.
  if (next === null && overlayInteractive && win) {
    overlayInteractive = false
    win.setIgnoreMouseEvents(true)
  }

  // The stream's pointer: every sample, so the recording gets a fresh
  // position in each of its frames. Fed from the raw canvas position, not
  // the own-window-gated one — see above.
  if (!samePoint(onCanvas, lastShared)) {
    lastShared = onCanvas
    cursorShareListener?.(
      onCanvas && bounds.width > 0 && bounds.height > 0
        ? {
            fx: onCanvas.x / bounds.width,
            fy: onCanvas.y / bounds.height,
            size: cursorSizeFraction(bounds)
          }
        : null
    )
  }

  // The overlay renderer's hover feed: throttled, EXCEPT when the pointer
  // arrives on or leaves the canvas. Those two edges gate interactivity and
  // must not wait out the throttle — a late release leaves the topmost
  // overlay holding the mouse over whatever is underneath it.
  if (!samePoint(next, lastCursor)) {
    const edge = (next === null) !== (lastCursor === null)
    const now = Date.now()
    if (edge || now - lastHoverSentAt >= HOVER_FEED_MS) {
      lastCursor = next
      lastHoverSentAt = now
      win?.webContents.send('overlay:cursor', next)
    }
  }
}

export function startOverlayCursorFeed(intervalMs = CURSOR_SAMPLE_MS): void {
  if (cursorTimer) clearInterval(cursorTimer)
  cursorTimer = setInterval(pollCursor, intervalMs)
}

export function stopOverlayCursorFeed(): void {
  if (cursorTimer) clearInterval(cursorTimer)
  cursorTimer = null
}

/** Canvas when there is no game window to dock to: the whole primary work area. */
function fallbackBounds(): { x: number; y: number; width: number; height: number } {
  // The display's FULL bounds, not the workArea: the fallback carries the
  // canvas whenever no game-window report exists — the mock provider all
  // the time — and the workArea excludes the taskbar, which made the mock
  // canvas ~48 DIP shorter than the borderless-fullscreen game behind it.
  // Every design-grid position and the fit scale shifted with it, so the
  // overlay visibly jumped between mock and live. Full bounds equal the
  // fullscreen game's client area, so the two modes now render
  // identically; the window is click-through, so lying over the taskbar
  // steals nothing from it.
  const b = screen.getPrimaryDisplay().bounds
  return { x: b.x, y: b.y, width: b.width, height: b.height }
}

/**
 * Feed the latest game-window report into the dock. Call with `null` when the
 * source of reports goes away (provider stopped) so the canvas falls back.
 */
export function setGameWindowReport(report: GameWindowReport | null): void {
  lastReport = report
  applyDock()
}

/**
 * Whether a match is actually in progress.
 *
 * Defaults to true so the overlay still works when nothing is asserting
 * otherwise — manual players, the mock provider, a stopped memory provider.
 * Only a live provider reporting zero players turns it off, which is the one
 * case that means "the game is up but no match is running", i.e. a menu.
 */
let matchLive = true

export function setOverlayMatchLive(live: boolean): void {
  if (matchLive === live) return
  matchLive = live
  applyDock()
}

function applyDock(): void {
  // Always snapped to the game window — there is no off switch: an unsnapped
  // overlay floats over whatever the user switches to, which is never right.
  const report = lastReport

  // The overlay floats over the GAME, nothing else. When the game window is
  // minimized or merely in the background, showing the overlay would paint
  // stale data over whatever the user switched to. One exemption keeps the
  // tool usable: an Obelisk window being the thing focused (adjusting the
  // control panel while looking at the result).
  const obeliskFocused = BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isFocused())
  const gameAway = report?.found && (report.minimized || (!report.focused && !obeliskFocused))

  // "Hiding" DESTROYS the window; "showing" recreates it. Never reuse a
  // window across a hidden period: shell transitions (Start menu → another
  // app → back to the game) can permanently kill a transparent window's
  // composition surface — window still visible+topmost with the renderer
  // drawing, yet zero pixels on screen, and nothing recovers it
  // (invalidate, resize, hide/show cycles, opacity toggles, layered-style
  // toggles and page reloads were all tried against a reproduced dead
  // surface; only a NEW window — app restart — ever came back). It dies
  // even if the window merely sits unhidden underneath those transitions,
  // so the only safe overlay is one whose window was created after the
  // game came back to the foreground.
  // A menu is not a match. Treated exactly like the game being away — same
  // destroy-and-recreate, for the same composition-surface reason — because
  // the alternative is painting an empty or stale scoreboard over the menu.
  if (gameAway || !matchLive) {
    const win = overlayWindow
    if (win) {
      dockHidden = true
      overlayWindow = null
      win.destroy()
    }
    return
  }
  if (!overlayWindow) {
    if (dockHidden) {
      dockHidden = false
      createOverlayWindow()
    }
    return
  }
  const win = overlayWindow

  const target =
    report?.found && report.width > 0 && report.height > 0
      ? // Helper coordinates are physical pixels; Electron works in DIPs.
        screen.screenToDipRect(win, {
          x: report.x,
          y: report.y,
          width: report.width,
          height: report.height
        })
      : fallbackBounds()

  const now = win.getBounds()
  if (now.x !== target.x || now.y !== target.y || now.width !== target.width || now.height !== target.height) {
    win.setBounds(target)
    // Transparent windows on Windows can come out of a resize with stale or
    // entirely blank content (long-standing Chromium/Electron quirk). It
    // only bites when the game runs in a WINDOWED mode smaller than the
    // screen — borderless fullscreen never resizes the canvas — which made
    // it easy to miss: the overlay was docked, visible and topmost, yet
    // painted nothing. An explicit invalidate forces a fresh frame.
    win.webContents.invalidate()
  }
}

