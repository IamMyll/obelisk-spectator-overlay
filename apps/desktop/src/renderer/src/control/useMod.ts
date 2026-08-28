import { useCallback, useEffect, useState } from 'react'
import type { ModReportDto } from '../../../preload/index'

export interface ModControls {
  /** Null until the first status read lands, or when the installer is unavailable. */
  report: ModReportDto | null
  busy: boolean
  error: string | null
  notice: string | null
  refresh: () => void
  install: (profileIds?: string[]) => Promise<void>
  remove: (profileIds?: string[]) => Promise<void>
}

/**
 * Clean-spectator mod state for the control panel. Status is re-read after
 * every action so the row reflects the folder on disk, not what we hoped the
 * action did.
 */
export function useMod(): ModControls {
  const [report, setReport] = useState<ModReportDto | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const refresh = useCallback(() => {
    void window.obelisk?.getModStatus().then(setReport)
  }, [])

  useEffect(() => refresh(), [refresh])

  const run = useCallback(
    async (action: 'install' | 'remove', profileIds?: string[]): Promise<void> => {
      if (!window.obelisk) return
      setBusy(true)
      setError(null)
      setNotice(null)
      const result =
        action === 'install'
          ? await window.obelisk.installMod(profileIds)
          : await window.obelisk.removeMod(profileIds)
      if (result.ok) {
        setNotice(
          action === 'install'
            ? 'Installed. Restart Age of Mythology: Retold to load it.'
            : 'Removed. Restart the game for the stock spectator UI.'
        )
      } else {
        setError(result.error)
      }
      setBusy(false)
      refresh()
    },
    [refresh]
  )

  return {
    report,
    busy,
    error,
    notice,
    refresh,
    install: (profileIds) => run('install', profileIds),
    remove: (profileIds) => run('remove', profileIds)
  }
}
