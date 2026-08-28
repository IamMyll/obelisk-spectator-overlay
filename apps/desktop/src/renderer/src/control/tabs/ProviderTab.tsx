import React, { useEffect, useState } from 'react'
import type { GameState, ProviderId } from '@obelisk/shared'
import type { MockScenarioInfo } from '../../../../preload/index'
import { select, tierColor, label, section, h2 } from '../ui'

export function ProviderTab(props: { state: GameState | null }): React.ReactElement {
  const { state } = props
  const [scenarios, setScenarios] = useState<MockScenarioInfo[]>([])
  const [scenarioId, setScenarioId] = useState('standard-1v1')
  const [speed, setSpeed] = useState(4)
  const [providerId, setProviderId] = useState<ProviderId | null>(null)
  // An empty scenario list means this build has no mock provider (production
  // builds ship without the simulation) — hide every mock control then.
  const mockAvailable = scenarios.length > 0

  useEffect(() => {
    if (!window.obelisk) return
    void window.obelisk.listMockScenarios().then(setScenarios)
    void window.obelisk.getMockConfig().then((c) => {
      if (!c) return
      setScenarioId(c.scenarioId)
      setSpeed(c.speed)
    })
    void window.obelisk.getProvider().then((p) => setProviderId(p.id))
  }, [])

  const applyMock = async (nextScenario: string, nextSpeed: number): Promise<void> => {
    setScenarioId(nextScenario)
    setSpeed(nextSpeed)
    await window.obelisk?.configureMock({ scenarioId: nextScenario, speed: nextSpeed, seed: 1337 })
  }

  return (
    <div>
      <section style={section}>
        <h2 style={h2}>Active provider</h2>
        <div style={{ display: 'flex', gap: 14, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div>
            <span style={label}>Provider</span>
            <select
              style={select}
              value={providerId ?? 'off'}
              onChange={async (e) => {
                const id = e.target.value === 'off' ? null : (e.target.value as ProviderId)
                setProviderId((await window.obelisk?.switchProvider(id)) ?? null)
              }}
            >
              {mockAvailable && <option value="mock">Mock simulation</option>}
              <option value="memory">Game memory (AoMRT_s.exe)</option>
              <option value="off">Off</option>
            </select>
          </div>
          {mockAvailable && (
            <div>
              <span style={label}>Mock scenario</span>
              <select style={select} value={scenarioId} onChange={(e) => void applyMock(e.target.value, speed)}>
                {scenarios.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          )}
          {mockAvailable && (
            <div>
              <span style={label}>Speed</span>
              <select style={select} value={speed} onChange={(e) => void applyMock(scenarioId, Number(e.target.value))}>
                {[1, 4, 16].map((x) => (
                  <option key={x} value={x}>
                    {x}×
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </section>

      <section style={section}>
        <h2 style={h2}>Status</h2>
        <div style={{ fontSize: 14, lineHeight: 1.9 }}>
          <div>
            data tier: <b style={{ color: tierColor(state?.tier) }}>{state?.tier ?? '—'}</b>
          </div>
          <div>
            provider state: <b>{state?.provider.status.state ?? '—'}</b>{' '}
            <span style={{ opacity: 0.6 }}>{state?.provider.status.detail ?? ''}</span>
          </div>
          <div>
            game build: <b>{state?.provider.status.gameBuild ?? '—'}</b>
          </div>
          <div>
            match time: <b>{state?.matchTimeSec ?? '—'}</b>
          </div>
        </div>
      </section>
    </div>
  )
}
