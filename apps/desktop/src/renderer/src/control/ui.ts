import type React from 'react'

export const colors = {
  bg: '#14161d',
  bgPanel: '#0d0f14',
  border: '#2a2f3d',
  borderLight: '#3a4051',
  control: '#232734',
  text: '#e8e6df',
  gold: '#d9a441',
  green: '#22c55e',
  yellow: '#eab308',
  red: '#ef4444'
}

export const button: React.CSSProperties = {
  background: colors.control,
  color: colors.text,
  border: `1px solid ${colors.borderLight}`,
  borderRadius: 6,
  padding: '8px 14px',
  cursor: 'pointer',
  fontSize: 13
}

export const smallButton: React.CSSProperties = { ...button, padding: '4px 10px', fontSize: 12 }

export const select: React.CSSProperties = {
  background: colors.control,
  color: colors.text,
  border: `1px solid ${colors.borderLight}`,
  borderRadius: 6,
  padding: '6px 10px',
  fontSize: 13
}

export const input: React.CSSProperties = {
  background: colors.bgPanel,
  color: colors.text,
  border: `1px solid ${colors.borderLight}`,
  borderRadius: 6,
  padding: '6px 10px',
  fontSize: 13,
  width: 140
}

/** A checkbox and its wording on one line — every toggle in the tabs. */
export const checkboxRow: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  fontSize: 13,
  cursor: 'pointer'
}

export const label: React.CSSProperties = { fontSize: 12, opacity: 0.7, display: 'block', marginBottom: 4 }

export const section: React.CSSProperties = { marginBottom: 20 }

export const h2: React.CSSProperties = {
  fontSize: 13,
  textTransform: 'uppercase',
  letterSpacing: 1,
  opacity: 0.8,
  margin: '0 0 10px 0'
}

export function tierColor(tier?: string): string {
  switch (tier) {
    case 'live-full':
      return colors.green
    case 'live-partial':
      return colors.yellow
    default:
      return colors.red
  }
}
