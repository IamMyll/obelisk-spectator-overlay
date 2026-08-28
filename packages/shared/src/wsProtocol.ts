import type { GameState, OverlayLayout } from './gameState'

/** Messages pushed to WebSocket clients (OBS browser sources). */
export type WsServerMsg =
  | { type: 'snapshot'; state: GameState }
  | { type: 'hello'; version: string }
  /**
   * The caster's pointer on the DESKTOP overlay canvas, as fractions of its
   * size (null = off-canvas). Browser clients map it onto their own canvas
   * and drive the same hover affordances — the stream shows the tooltips
   * and crosshairs the caster is looking at — and DRAW the pointer itself,
   * which is the only way it can appear above the overlay in a recording
   * (see StreamCursor.tsx).
   *
   * `size` is the cursor's on-screen width as a fraction of canvas width,
   * so a client scales it to its own canvas and reproduces the size the
   * game drew. Optional only for a stale client that predates it.
   */
  | { type: 'cursor'; point: { fx: number; fy: number; size?: number } | null }

/**
 * Messages browser clients send BACK — control taps made on the stream page
 * (the charts toggle, chart tab picks). A PATCH rather than a whole layout:
 * a client's own layout copy has its surface scale factor folded into
 * `scale` and can be a tick stale, so it must never overwrite fields it is
 * not deliberately changing.
 */
export type WsClientMsg = { type: 'setLayout'; patch: Partial<OverlayLayout> }

export function encodeWsMsg(msg: WsServerMsg): string {
  return JSON.stringify(msg)
}

export function parseWsMsg(data: string): WsServerMsg | null {
  try {
    const obj = JSON.parse(data) as WsServerMsg
    if (typeof obj === 'object' && obj !== null && 'type' in obj) return obj
    return null
  } catch {
    return null
  }
}

export function encodeWsClientMsg(msg: WsClientMsg): string {
  return JSON.stringify(msg)
}

export function parseWsClientMsg(data: string): WsClientMsg | null {
  try {
    const obj = JSON.parse(data) as WsClientMsg
    if (
      typeof obj === 'object' &&
      obj !== null &&
      obj.type === 'setLayout' &&
      typeof obj.patch === 'object' &&
      obj.patch !== null
    ) {
      return obj
    }
    return null
  } catch {
    return null
  }
}
