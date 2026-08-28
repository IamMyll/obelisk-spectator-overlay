import type { Server as HttpServer } from 'node:http'
import { WebSocketServer, WebSocket } from 'ws'
import { encodeWsMsg, parseWsClientMsg } from '@obelisk/shared'
import type { OverlayLayout, WsServerMsg } from '@obelisk/shared'
import type { StateBus } from '../state/stateBus'
import { OBELISK_VERSION } from '../../version'

/** Pushes the current GameState to all connected OBS/browser clients. */
export function attachWsServer(
  http: HttpServer,
  bus: StateBus,
  /** Layout changes clicked on a browser client (the stream page's charts
   *  toggle and tabs) — a partial patch over the shared layout. */
  onLayoutPatch: ((patch: Partial<OverlayLayout>) => void) | null = null
): { wss: WebSocketServer; broadcast: (msg: WsServerMsg) => void } {
  const wss = new WebSocketServer({ server: http, path: '/ws' })

  const broadcast = (msg: WsServerMsg): void => {
    const payload = encodeWsMsg(msg)
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) client.send(payload)
    }
  }

  wss.on('connection', (socket) => {
    socket.send(encodeWsMsg({ type: 'hello', version: OBELISK_VERSION }))
    // A fresh client immediately gets a complete frame (stateless snapshots).
    socket.send(encodeWsMsg({ type: 'snapshot', state: bus.current }))
    socket.on('message', (data) => {
      const msg = parseWsClientMsg(String(data))
      if (msg?.type === 'setLayout') onLayoutPatch?.(msg.patch)
    })
  })

  bus.subscribe((state) => broadcast({ type: 'snapshot', state }))

  return { wss, broadcast }
}
