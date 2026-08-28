import type { ObeliskApi } from '../../preload/index'

declare global {
  interface Window {
    /** Present only inside Electron windows (injected by preload); absent in OBS browser sources. */
    obelisk?: ObeliskApi
  }
}

export {}
