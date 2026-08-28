import type {
  GameState,
  LiveSnapshot,
  ManualPlayerConfig,
  OverlayLayout,
  PlayerProfile,
  ProviderId,
  ProviderStatusSummary,
  SeriesState
} from '@obelisk/shared'
import { DEFAULT_LAYOUT } from '@obelisk/shared'
import { mergeState } from './stateMerger'
import { LiveHold } from './liveHold'
import type { PortraitSource } from '../profiles/portraits'

export type StateListener = (state: GameState) => void

/**
 * Holds the canonical GameState inputs, re-merges on any change, and fans out
 * to listeners (window IPC, WebSocket clients) only when the state actually
 * changed (timestamp excluded from the comparison).
 */
export class StateBus {
  private live: LiveSnapshot | null = null
  private providerId: ProviderId = 'mock'
  private providerStatus: ProviderStatusSummary = { state: 'stopped' }
  private manualPlayers: ManualPlayerConfig[] = []
  private profiles: Record<number, PlayerProfile> = {}
  private portraits: Record<number, PortraitSource> = {}
  private series: SeriesState = { scores: {} }
  private layout: OverlayLayout = DEFAULT_LAYOUT

  private listeners = new Set<StateListener>()
  private lastComparable = ''
  private lastState: GameState | null = null
  /**
   * Carries values across polls that failed to read them. Without it a single
   * dropped read blanks the overlay for one tick — a visible blink at any
   * poll rate, and a constant one at high ones.
   */
  private hold = new LiveHold()

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener)
    if (this.lastState) listener(this.lastState)
    return () => this.listeners.delete(listener)
  }

  get current(): GameState {
    return this.lastState ?? this.remergeNow()
  }

  setLiveSnapshot(s: LiveSnapshot): void {
    const held = this.hold.apply(s)
    // On the postgame screen, drop the live players so hasMatch falls and
    // every client hides, rather than freezing last frame's numbers over the
    // summary: the world stays loaded behind that screen and every record
    // keeps reading, so the provider's reading of the game's own mode stack
    // is the only thing that says the numbers are a summary. The held
    // snapshot keeps accumulating regardless, so the moment the screen
    // closes the very next tick restores the overlay.
    this.live = s.onPostgameScreen ? { players: [] } : held
    this.publish()
  }

  clearLiveSnapshot(): void {
    this.live = null
    this.hold.clear()
    this.publish()
  }

  setProvider(id: ProviderId, status?: ProviderStatusSummary): void {
    this.providerId = id
    if (status) this.providerStatus = status
    this.publish()
  }

  setProviderStatus(status: ProviderStatusSummary): void {
    this.providerStatus = status
    // Losing the provider means the last snapshot is no longer trustworthy —
    // including anything the hold was carrying forward.
    if (status.state === 'stopped' || status.state === 'error') {
      this.live = null
      this.hold.clear()
    }
    this.publish()
  }

  setManualPlayers(players: ManualPlayerConfig[]): void {
    this.manualPlayers = players
    this.publish()
  }

  getManualPlayers(): ManualPlayerConfig[] {
    return this.manualPlayers
  }

  setProfile(slot: number, profile: PlayerProfile | null): void {
    if (profile) this.profiles[slot] = profile
    else delete this.profiles[slot]
    this.publish()
  }

  /** Automatically resolved portrait for a slot (folder file or avatar URL). */
  setPortrait(slot: number, source: PortraitSource | null): void {
    if (source) this.portraits[slot] = source
    else delete this.portraits[slot]
    this.publish()
  }

  /** Local file path behind `/portraits/<slot>`, for the HTTP server. */
  getPortraitFile(slot: number): string | null {
    const p = this.portraits[slot]
    return p?.kind === 'file' ? p.path : null
  }

  setSeries(series: SeriesState): void {
    this.series = series
    this.publish()
  }

  getSeries(): SeriesState {
    return this.series
  }

  setLayout(layout: OverlayLayout): void {
    // The scale is fixed by design (see DEFAULT_LAYOUT), and overlay
    // surfaces render a FOLDED copy of it — layout.scale times their own
    // canvas factor (see OverlayRoot). An overlay-side control echoing its
    // full layout back (the in-game charts toggle, a resource-box click)
    // would otherwise persist the folded value as the canonical scale and
    // compound the fold on every click.
    this.layout = { ...layout, scale: DEFAULT_LAYOUT.scale }
    this.publish()
  }

  getLayout(): OverlayLayout {
    return this.layout
  }

  private remergeNow(): GameState {
    const merged = mergeState({
      live: this.live,
      providerId: this.providerId,
      providerStatus: this.providerStatus,
      manualPlayers: this.manualPlayers,
      profiles: this.profiles,
      portraits: this.portraits,
      series: this.series,
      layout: this.layout,
      timestamp: Date.now()
    })
    return merged
  }

  private publish(): void {
    const next = this.remergeNow()
    const comparable = JSON.stringify({ ...next, timestamp: 0 })
    if (comparable === this.lastComparable) return
    this.lastComparable = comparable
    this.lastState = next
    for (const l of this.listeners) l(next)
  }
}
