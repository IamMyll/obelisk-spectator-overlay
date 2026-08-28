import React from 'react'
import { createRoot } from 'react-dom/client'
import { OverlayRoot } from './overlay/OverlayRoot'
import { ControlRoot } from './control/ControlRoot'

function route(): React.ReactElement {
  const hash = window.location.hash.replace(/^#/, '')
  // Electron windows route by hash; OBS browser sources by pathname.
  if (hash.startsWith('/overlay') || window.location.pathname.startsWith('/overlay')) return <OverlayRoot />
  return <ControlRoot />
}

const root = createRoot(document.getElementById('root')!)
root.render(<React.StrictMode>{route()}</React.StrictMode>)
