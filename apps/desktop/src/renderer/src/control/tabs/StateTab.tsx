import React from 'react'
import type { GameState } from '@obelisk/shared'
import { colors } from '../ui'

export function StateTab(props: { state: GameState | null; status: string }): React.ReactElement {
  return (
    <div>
      <div style={{ opacity: 0.6, marginBottom: 8, fontSize: 13 }}>transport: {props.status}</div>
      <pre
        style={{
          background: colors.bgPanel,
          border: `1px solid ${colors.border}`,
          borderRadius: 8,
          padding: 16,
          maxHeight: 520,
          overflow: 'auto',
          fontSize: 12,
          lineHeight: 1.5,
          margin: 0
        }}
      >
        {props.state ? JSON.stringify(props.state, null, 2) : 'waiting for state…'}
      </pre>
    </div>
  )
}
