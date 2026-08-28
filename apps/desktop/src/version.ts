/**
 * Build-time constant (electron.vite.config.ts) holding the root
 * package.json version — the same number electron-builder stamps on the
 * installer. Imported by main, preload and renderer alike, so every surface
 * reports one version and none of them can drift.
 *
 * The fallback covers running the sources outside a vite build (vitest), where
 * no define is applied.
 */
declare const __OBELISK_VERSION__: string

export const OBELISK_VERSION: string =
  typeof __OBELISK_VERSION__ === 'string' ? __OBELISK_VERSION__ : '0.0.0-dev'
