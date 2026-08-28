import type { DataProvider, LiveSnapshot, ProviderId, ProviderStatusSummary } from '@obelisk/shared'
import type { MockProvider, MockConfig } from './mockProvider'
import type { MemoryProvider } from './memoryProvider'

export type ProviderFactory = (id: ProviderId) => DataProvider | null

/**
 * Owns the active data provider. Snapshots/status from a provider only flow
 * while it is the active one (guards against late async events after a switch).
 *
 * Providers are injected, not constructed here. The mock provider in
 * particular is dev-only — production builds never inject one (the simulation
 * is compiled out of the bundle entirely), and every mock touchpoint below
 * tolerates its absence.
 */
export class ProviderManager {
  private active: DataProvider | null = null
  private snapshotCb: ((s: LiveSnapshot) => void) | null = null
  private statusCb: ((s: ProviderStatusSummary) => void) | null = null
  private lastStatus: ProviderStatusSummary = { state: 'stopped' }

  mockProvider: MockProvider | null = null
  memoryProvider: MemoryProvider | null = null

  constructor(private readonly extraFactory: ProviderFactory = () => null) {}

  setMemoryProvider(provider: MemoryProvider): void {
    this.memoryProvider = provider
  }

  setMockProvider(provider: MockProvider): void {
    this.mockProvider = provider
  }

  get activeId(): ProviderId | null {
    return this.active?.id ?? null
  }

  get status(): ProviderStatusSummary {
    return this.lastStatus
  }

  onSnapshot(cb: (s: LiveSnapshot) => void): void {
    this.snapshotCb = cb
  }

  onStatus(cb: (s: ProviderStatusSummary) => void): void {
    this.statusCb = cb
  }

  async switchTo(id: ProviderId | null): Promise<void> {
    if (this.active) {
      const old = this.active
      this.active = null
      await old.stop()
    }
    this.lastStatus = { state: 'stopped' }
    this.statusCb?.(this.lastStatus)

    if (id === null) return

    const provider =
      id === 'mock' ? this.mockProvider : id === 'memory' ? this.memoryProvider : this.extraFactory(id)
    if (!provider) throw new Error(`Provider not available: ${id}`)

    provider.onSnapshot((s) => {
      if (this.active === provider) this.snapshotCb?.(s)
    })
    provider.onStatus((s) => {
      if (this.active === provider) {
        this.lastStatus = s
        this.statusCb?.(s)
      }
    })

    this.active = provider
    await provider.start()
  }

  configureMock(config: MockConfig): void {
    this.mockProvider?.configure(config)
  }
}
