import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LiveSnapshot, ProviderStatusSummary } from '@obelisk/shared'
import { MemoryProvider } from '../src/main/providers/memoryProvider'
import { SignatureLoader } from '../src/main/config/signatureLoader'

const repoRoot = join(import.meta.dirname, '..', '..', '..')
const helperExe = join(repoRoot, 'helper', 'target', 'release', 'obelisk-helper.exe')
const testTargetExe = join(repoRoot, 'helper', 'target', 'release', 'test-target.exe')
const signaturesDir = join(repoRoot, 'signatures')

// Skip gracefully on machines without the Rust binaries built (e.g. CI w/o cargo).
const haveBinaries = existsSync(helperExe) && existsSync(testTargetExe)
const describeIf = haveBinaries ? describe : describe.skip

let target: ChildProcess | null = null

afterEach(() => {
  target?.kill()
  target = null
})

/**
 * test-target exposes the same players through both layouts, so the same
 * assertions must hold for each. The pointer case is the one that matters for
 * Retold, where player records are separate heap allocations reached through a
 * table of pointers rather than a contiguous array.
 */
const layouts = [
  { label: 'inline struct array', file: 'test-target.json', chain: 'playersBase' },
  { label: 'pointer table', file: 'test-target-ptr.json', chain: 'playerTable' }
]

describeIf('MemoryProvider ↔ helper ↔ test-target (end to end)', () => {
  it.each(layouts)('reads live, advancing values via $label', async ({ file, chain }) => {
    target = spawn(testTargetExe, [], { stdio: 'ignore' })
    await new Promise((r) => setTimeout(r, 800))

    const loader = new SignatureLoader(signaturesDir, join(import.meta.dirname, 'nonexistent-user-dir'))
    const provider = new MemoryProvider(
      {
        helperExePath: helperExe,
        exeName: 'test-target.exe',
        pollHz: 8,
        signaturePath: join(signaturesDir, file)
      },
      loader
    )

    const snapshots: LiveSnapshot[] = []
    const statuses: ProviderStatusSummary[] = []
    provider.onSnapshot((s) => snapshots.push(s))
    provider.onStatus((s) => statuses.push(s))

    await provider.start()

    // Wait for a few snapshots to accumulate.
    await new Promise((r) => setTimeout(r, 2500))
    // Snapshot diagnostics by VALUE while still attached (getDiagnostics
    // returns the live object; stop() would otherwise reset our reference).
    const diag = structuredClone(provider.getDiagnostics())
    await provider.stop()

    expect(snapshots.length).toBeGreaterThan(3)

    const first = snapshots[0]!
    expect(first.players).toHaveLength(2)
    const p1 = first.players.find((p) => p.slot === 1)!
    expect(p1.live.resources?.food).toBeGreaterThan(300)
    expect(p1.live.pop).toBeGreaterThanOrEqual(3)

    // Values advance over time (test-target mutates on a curve).
    const last = snapshots[snapshots.length - 1]!
    const lastFood = last.players.find((p) => p.slot === 1)!.live.resources!.food!
    expect(lastFood).toBeGreaterThan(p1.live.resources!.food!)
    expect(last.matchTimeSec!).toBeGreaterThan(first.matchTimeSec!)

    // Reached polling tier and resolved chains.
    expect(statuses.some((s) => s.state === 'polling')).toBe(true)
    expect(diag.attached).toBe(true)
    expect(diag.signatures['anchor']?.status).toBe('ok')
    expect(diag.chains[chain]?.status).toBe('ok')
  }, 15000)

  it('attaches when the game appears after launch (launch order is free)', async () => {
    const loader = new SignatureLoader(signaturesDir, join(import.meta.dirname, 'nonexistent-user-dir'))
    const provider = new MemoryProvider(
      {
        helperExePath: helperExe,
        exeName: 'test-target.exe',
        pollHz: 8,
        signaturePath: join(signaturesDir, 'test-target.json')
      },
      loader
    )

    const statuses: ProviderStatusSummary[] = []
    const snapshots: LiveSnapshot[] = []
    provider.onStatus((s) => statuses.push(s))
    provider.onSnapshot((s) => snapshots.push(s))

    // Start with no target process at all: the provider must report that it
    // is waiting, not an error.
    await provider.start()
    await new Promise((r) => setTimeout(r, 1200))
    expect(statuses.some((s) => s.state === 'starting' && s.detail?.includes('waiting for'))).toBe(true)
    expect(statuses.every((s) => s.state !== 'error')).toBe(true)

    // The "game" starts later; the provider's retry must attach to it and
    // reach polling without any outside help.
    target = spawn(testTargetExe, [], { stdio: 'ignore' })
    const deadline = Date.now() + 12000
    while (Date.now() < deadline && snapshots.length === 0) {
      await new Promise((r) => setTimeout(r, 200))
    }
    const attached = structuredClone(provider.getDiagnostics()).attached
    await provider.stop()

    expect(attached).toBe(true)
    expect(snapshots.length).toBeGreaterThan(0)
  }, 20000)
})
