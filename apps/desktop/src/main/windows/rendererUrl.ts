/**
 * How Electron windows are pointed at the renderer.
 *
 * The local server's port travels on the URL so the page knows the origin on
 * its FIRST render, without an IPC round-trip. Portraits and the unit icons
 * are served over http, and the overlay window is
 * destroyed and recreated every time the game leaves the foreground — a
 * recreated window draws a live match immediately, so anything resolved after
 * the first frame would spend that frame pointing at `file://` and fail.
 *
 * It is the CONFIGURED port, known before the server finishes binding, which
 * is what makes it available to the very first window too.
 */
let serverPort = 37401

export function setRendererServerPort(port: number): void {
  serverPort = port
}

export function rendererQuery(): Record<string, string> {
  return { port: String(serverPort) }
}

/** `?port=…` for the dev server URL, which takes a string. */
export function rendererSearch(): string {
  return `?port=${serverPort}`
}
