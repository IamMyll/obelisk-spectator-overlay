import { createServer, type Server } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { extname, join, normalize } from 'node:path'
import type { OverlayLayout, ProtoClientTable, StatHistoryPayload } from '@obelisk/shared'
import type { StateBus } from '../state/stateBus'
import { attachWsServer } from './wsServer'
import { OBELISK_VERSION } from '../../version'

export const DEFAULT_SERVER_PORT = 37401

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
}

/**
 * The origin to echo in `access-control-allow-origin`, or null to send
 * none: any http(s) origin on the loopback host, whatever its port (the
 * Vite dev server picks its own), and nothing else.
 */
export function corsOrigin(origin: string | string[] | undefined): string | null {
  const value = Array.isArray(origin) ? origin[0] : origin
  if (!value) return null
  try {
    const u = new URL(value)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const host = u.hostname.toLowerCase()
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1' ? value : null
  } catch {
    return null
  }
}

export interface ObeliskServer {
  port: number
  /** Mirror the caster's overlay cursor to browser clients (see wsProtocol). */
  broadcastCursor(point: { fx: number; fy: number; size?: number } | null): void
  close(): void
}

/**
 * Serves the built renderer over loopback so OBS browser sources can load
 * the overlay (`/overlay`), and hosts the `/ws` state feed.
 */
export function startServer(
  bus: StateBus,
  rendererDir: string,
  port = DEFAULT_SERVER_PORT,
  /** Unit names/values for the breakdown drawer; OBS clients fetch it once. */
  getProtoTable: ((lang?: string) => ProtoClientTable | null) | null = null,
  /** Directory holding the unit icon PNGs, served at `/unit-icons/<file>`. */
  getIconsDir: (() => string | null) | null = null,
  /** The chart panel's time series; clients poll it while the panel is open. */
  getHistory: (() => StatHistoryPayload) | null = null,
  /** Layout changes clicked on a browser client (stream-page controls). */
  onLayoutPatch: ((patch: Partial<OverlayLayout>) => void) | null = null,
  /**
   * The Vite dev server origin (electron-vite's ELECTRON_RENDERER_URL) when
   * running from source. `rendererDir` is a BUILD output that dev never
   * refreshes, so a browser pointed at this server would get whatever the
   * last `build` wrote — days stale while the windows show live code. In
   * dev the page entry points redirect there instead, carrying `?port=` so
   * the page still finds this server for its state feed and assets.
   */
  devRendererUrl: string | null = null
): Promise<ObeliskServer> {
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
    let pathname = decodeURIComponent(url.pathname)

    // A page served from ANOTHER loopback origin — the Vite dev server,
    // which /overlay redirects to in development — fetches /history and
    // /protos cross-origin, and without this header the browser discards
    // the responses: the chart sat on "collecting data…" on the OBS page
    // for the whole of a dev-mode recording. Loopback origins only; the
    // server never listens beyond 127.0.0.1 and nothing else should read
    // it. (setHeader, so every writeHead below carries it.)
    const allowed = corsOrigin(req.headers.origin)
    if (allowed) {
      res.setHeader('access-control-allow-origin', allowed)
      res.setHeader('vary', 'origin')
    }

    if (devRendererUrl && (pathname === '/' || pathname === '/overlay' || pathname === '/control')) {
      const target = new URL(pathname, devRendererUrl)
      target.search = url.search
      target.searchParams.set('port', String(port))
      res.writeHead(302, { location: target.toString(), 'cache-control': 'no-store' })
      res.end()
      return
    }

    if (pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          ok: true,
          version: OBELISK_VERSION,
          tier: bus.current.tier,
          players: bus.current.players.length
        })
      )
      return
    }

    // The unit table: static for a game build, so it is a plain cacheable
    // fetch rather than something riding the state feed at the poll rate.
    if (pathname === '/protos') {
      const table = getProtoTable?.(url.searchParams.get('lang') ?? undefined) ?? null
      if (!table) {
        res.writeHead(404, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'no unit table installed' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(table))
      return
    }

    // The chart panel's time series. Polled (~2s) only while a panel is
    // open, so this stays a plain fetch rather than riding the state feed
    // at the poll rate.
    if (pathname === '/history') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(getHistory?.() ?? { t: [], players: [], events: [] }))
      return
    }

    // Unit icons for the army composition strip. Served rather than bundled
    // into the renderer because they belong to the proto table, which is a
    // per-build data file a user can replace after a patch.
    const iconMatch = /^\/unit-icons\/([\w.-]+\.png)$/.exec(pathname)
    if (iconMatch) {
      const dir = getIconsDir?.() ?? null
      // The name comes from our own table, but it still reaches the path
      // through a URL: keep it to one path segment and confirm the resolved
      // file really sits in the icons directory.
      const file = dir ? normalize(join(dir, iconMatch[1]!)) : null
      const stat = dir && file && file.startsWith(normalize(dir)) && existsSync(file) ? statSync(file) : null
      if (!stat?.isFile()) {
        res.writeHead(404)
        res.end('no icon')
        return
      }
      // Revalidated on every load rather than cached for a day: an icon
      // FILE can change under the same name (a re-extraction after a patch,
      // or a fixed picture — the Oracle wore a stale temple scene for a
      // day once), and a day-long max-age let the overlay keep showing the
      // old bytes. The ETag is size + mtime, so an unchanged file costs a
      // 304 on localhost and nothing more.
      const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag, 'cache-control': 'no-cache' })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-cache', etag })
      createReadStream(file!).pipe(res)
      return
    }

    // Auto-resolved portrait files (the portraits folder), served so http
    // pages (overlay + OBS browser source) can display local images. Avatar
    // URLs never hit this route — the merger passes them straight through.
    const portraitMatch = /^\/portraits\/(\d+)$/.exec(pathname)
    if (portraitMatch) {
      const portrait = bus.getPortraitFile(Number(portraitMatch[1]))
      if (!portrait || !existsSync(portrait) || !statSync(portrait).isFile()) {
        res.writeHead(404)
        res.end('no portrait')
        return
      }
      res.writeHead(200, {
        'content-type': MIME[extname(portrait).toLowerCase()] ?? 'application/octet-stream',
        'cache-control': 'no-store'
      })
      createReadStream(portrait).pipe(res)
      return
    }

    // SPA entry points — the renderer routes by pathname in browser mode.
    if (pathname === '/' || pathname === '/overlay' || pathname === '/control') pathname = '/index.html'

    const filePath = normalize(join(rendererDir, pathname))
    if (!filePath.startsWith(normalize(rendererDir))) {
      res.writeHead(403)
      res.end()
      return
    }
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      res.writeHead(404)
      res.end('not found')
      return
    }

    res.writeHead(200, {
      'content-type': MIME[extname(filePath)] ?? 'application/octet-stream',
      'cache-control': 'no-store'
    })
    createReadStream(filePath).pipe(res)
  })

  const { broadcast } = attachWsServer(server, bus, onLayoutPatch)

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port,
        broadcastCursor: (point) => broadcast({ type: 'cursor', point }),
        close: () => server.close()
      })
    })
  })
}
