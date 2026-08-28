import standard from './assets/cur_standard.cur?inline'

/**
 * The game's own mouse cursor (cur_standard, extracted from ArtUI.bar), as
 * a CSS cursor value. The overlay window is click-through until the pointer
 * crosses an interactive control; at that moment the OS swaps from the
 * game's hardware cursor to THIS window's CSS cursor — with the default
 * arrow that swap was a visible style flicker on stream. Using the game's
 * own .cur file makes the handoff invisible: same art, same 0,0 hotspot.
 * Chromium reads .cur natively; the explicit `0 0` satisfies the syntax and
 * matches the embedded hotspot. The bundled file carries ONLY the 32x32
 * frame — the shipped .cur pairs it with a 48px one, and Chromium
 * suppresses custom cursors larger than 32px near the viewport edge
 * (anti-spoofing), which made the cursor flicker over the edge-hugging
 * controls when it chose the large frame.
 *
 * One cursor for EVERYTHING, clickable controls included — the hyperlink
 * cursor the game ships was tried on them and dropped by preference: the
 * standard arrow everywhere reads calmer than a style switch per control.
 *
 * Declared through image-set at the window's devicePixelRatio: a bare
 * url() cursor is 32 CSS px, which display scaling multiplies into a
 * larger-than-the-game's cursor (the game draws its hardware cursor at
 * native PHYSICAL size). Pinning the density renders the same 32 physical
 * pixels the game does, whatever the monitor's scale factor. As a bonus
 * the CSS size shrinks below Chromium's 32px edge-suppression threshold
 * instead of toward it.
 */
const dpr = Math.max(1, window.devicePixelRatio || 1)
export const gameCursor = `image-set(url(${standard}) ${dpr}x) 0 0, default`
