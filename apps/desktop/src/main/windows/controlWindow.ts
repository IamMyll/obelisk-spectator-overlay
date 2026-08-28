import { app, BrowserWindow, screen } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { rendererQuery, rendererSearch } from './rendererUrl'

let controlWindow: BrowserWindow | null = null

/**
 * Window icon for DEV only. A packaged build takes its taskbar and title-bar
 * icon from the exe, which electron-builder stamps from the same build/icon.ico
 * — but `electron-vite dev` runs Electron's own binary, so without this the
 * development window wears the default Electron atom.
 */
function devIcon(): string | undefined {
  if (app.isPackaged) return undefined
  const icon = join(process.cwd(), '..', '..', 'build', 'icon.png')
  return existsSync(icon) ? icon : undefined
}

export function createControlWindow(): BrowserWindow {
  const icon = devIcon()
  // Sized off the DISPLAY rather than fixed: the old 980×720 was a small
  // box on a 1440p desktop, and the tabs (players, diagnostics, state dump)
  // are all list-shaped — they use every row they are given. Capped so a
  // large monitor gets a big window, not a full-screen one, and floored so
  // a small laptop still gets the old size.
  const work = screen.getPrimaryDisplay().workAreaSize
  const width = Math.max(980, Math.min(1600, Math.round(work.width * 0.7)))
  const height = Math.max(720, Math.min(1100, Math.round(work.height * 0.8)))
  controlWindow = new BrowserWindow({
    width,
    height,
    minWidth: 720,
    minHeight: 480,
    title: 'Obelisk Control',
    ...(icon ? { icon } : {}),
    show: false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.mjs'),
      contextIsolation: true,
      sandbox: false
    }
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void controlWindow.loadURL(`${devUrl}${rendererSearch()}#/control`)
  } else {
    void controlWindow.loadFile(join(import.meta.dirname, '../renderer/index.html'), {
      hash: '/control',
      query: rendererQuery()
    })
  }

  controlWindow.once('ready-to-show', () => controlWindow?.show())
  controlWindow.on('closed', () => {
    controlWindow = null
    // The control panel is the app: the overlay is click-through and can
    // never be closed by hand, so without this, closing the panel left the
    // app running with an unkillable overlay floating over the game.
    app.quit()
  })

  return controlWindow
}

export function getControlWindow(): BrowserWindow | null {
  return controlWindow
}
