import { readFileSync } from 'node:fs'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Workspace packages and pure-JS deps are BUNDLED rather than externalized:
// pnpm's symlinked node_modules don't survive electron-builder's asar packing,
// so anything left external fails to resolve in the packaged app.
const bundled = ['@obelisk/shared', '@obelisk/mock-engine', 'zod', 'ws']

// One version for the whole app, taken from the ROOT package.json — the same
// file electron-builder stamps the installer and the packaged app with, so the
// number the control panel shows is the number on the download. Baked in at
// build time rather than read via app.getVersion(), because the renderer also
// runs outside Electron (the OBS browser source) where that call doesn't exist.
const version = (JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf-8')) as { version: string })
  .version

export default defineConfig(({ mode }) => ({
  main: {
    // Dev-only mock simulation: `electron-vite dev` runs in development mode
    // and includes it; `electron-vite build` (what `pnpm dist` packages) runs
    // in production mode, the flag becomes `false`, and the conditional
    // import in index.ts — and @obelisk/mock-engine with it — is
    // dead-code-eliminated from the shipped bundle.
    define: {
      __OBELISK_MOCK__: JSON.stringify(mode !== 'production'),
      __OBELISK_VERSION__: JSON.stringify(version)
    },
    plugins: [externalizeDepsPlugin({ exclude: bundled })]
  },
  preload: {
    define: { __OBELISK_VERSION__: JSON.stringify(version) },
    plugins: [externalizeDepsPlugin({ exclude: bundled })]
  },
  renderer: {
    define: { __OBELISK_VERSION__: JSON.stringify(version) },
    plugins: [react()]
  }
}))
