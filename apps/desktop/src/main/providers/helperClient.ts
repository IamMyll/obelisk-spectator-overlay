import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface, type Interface } from 'node:readline'
import { EventEmitter } from 'node:events'
import { encodeCmd, parseEvt, type HelperCmd, type HelperEvt, type SignatureFile } from '@obelisk/shared'

export interface HelperClientEvents {
  event: (evt: HelperEvt) => void
  exit: (code: number | null) => void
  spawnError: (message: string) => void
}

/**
 * Supervises the obelisk-helper.exe child process: spawns it, frames NDJSON in
 * both directions, and respawns with backoff on crash. All memory access is in
 * the child, so a crash here degrades the app instead of taking it down.
 */
export class HelperClient extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null
  private rl: Interface | null = null
  private stopped = false
  private restarts = 0
  private restartTimer: NodeJS.Timeout | null = null

  constructor(private readonly exePath: string) {
    super()
  }

  get running(): boolean {
    return this.child !== null
  }

  get restartCount(): number {
    return this.restarts
  }

  start(): void {
    this.stopped = false
    this.spawnChild()
  }

  private spawnChild(): void {
    if (this.stopped) return
    try {
      this.child = spawn(this.exePath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (err) {
      this.emit('spawnError', err instanceof Error ? err.message : String(err))
      this.scheduleRestart()
      return
    }

    this.child.on('error', (err) => {
      this.emit('spawnError', err.message)
    })

    this.rl = createInterface({ input: this.child.stdout })
    this.rl.on('line', (line) => {
      const evt = parseEvt(line)
      if (evt) this.emit('event', evt)
    })

    this.child.stderr.on('data', (d: Buffer) => {
      // Helper diagnostics on stderr are surfaced as non-fatal errors.
      this.emit('event', { evt: 'error', fatal: false, message: `[helper] ${d.toString().trim()}` })
    })

    this.child.on('exit', (code) => {
      this.emit('exit', code)
      this.child = null
      this.rl?.close()
      this.rl = null
      if (!this.stopped) this.scheduleRestart()
    })
  }

  private scheduleRestart(): void {
    if (this.stopped) return
    this.restarts++
    const delay = Math.min(5000, 250 * 2 ** Math.min(this.restarts, 4))
    this.restartTimer = setTimeout(() => this.spawnChild(), delay)
  }

  send(cmd: HelperCmd): void {
    if (!this.child) return
    this.child.stdin.write(encodeCmd(cmd))
  }

  attach(exeName: string): void {
    this.send({ cmd: 'attach', exeName })
  }
  loadConfig(config: SignatureFile): void {
    this.send({ cmd: 'loadConfig', config })
  }
  scan(): void {
    this.send({ cmd: 'scan' })
  }
  poll(hz: number): void {
    this.send({ cmd: 'poll', hz })
  }
  stopPoll(): void {
    this.send({ cmd: 'stopPoll' })
  }
  queryWindow(): void {
    this.send({ cmd: 'queryWindow' })
  }

  stop(): void {
    this.stopped = true
    if (this.restartTimer) clearTimeout(this.restartTimer)
    if (this.child) {
      this.send({ cmd: 'shutdown' })
      const child = this.child
      setTimeout(() => {
        if (!child.killed) child.kill()
      }, 500)
    }
  }
}
