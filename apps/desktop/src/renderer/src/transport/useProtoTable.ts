import { serverOriginFromUrl } from './usePortraitBase'
import { useEffect, useState } from 'react'
import type { ProtoClientTable } from '@obelisk/shared'
import { useLanguage } from '../overlay/i18n'

/**
 * The unit table (proto id → name and value), fetched once per page and
 * language and shared by every component that needs it. It is static for a
 * game build, so it must never ride along with the state at the poll rate.
 *
 * Both surfaces are served: Electron windows go over IPC, and the OBS browser
 * source fetches `/protos` from the local server it was loaded from. The
 * table's names follow the overlay's language (see LanguageProvider): one
 * table is cached per language, so switching back and forth costs nothing
 * after the first fetch of each.
 */
const cached = new Map<string, ProtoClientTable>()
const inFlight = new Map<string, Promise<ProtoClientTable | null>>()

function load(lang: string): Promise<ProtoClientTable | null> {
  // Only a real table is remembered. Caching a failure would pin the page to
  // "no unit table" for its whole life on one bad fetch — and the overlay
  // window is recreated on every hide/show, so a single unlucky first frame
  // would cost that window its icons entirely.
  const have = cached.get(lang)
  if (have) return Promise.resolve(have)
  const pending = inFlight.get(lang)
  if (pending) return pending
  const p = (window.obelisk
    ? window.obelisk.getProtoTable(lang)
    : fetch(`${serverOriginFromUrl()}/protos?lang=${encodeURIComponent(lang)}`)
        .then((r) => (r.ok ? (r.json() as Promise<ProtoClientTable>) : null))
        .catch(() => null)
  )
    .then((table) => {
      if (table) cached.set(lang, table)
      return table
    })
    .finally(() => {
      inFlight.delete(lang)
    })
  inFlight.set(lang, p)
  return p
}

export function useProtoTable(): ProtoClientTable | null {
  const lang = useLanguage()
  const [table, setTable] = useState<ProtoClientTable | null>(cached.get(lang) ?? null)
  useEffect(() => {
    let alive = true
    // The previous language's table stays on screen until the new one lands,
    // so a switch never blanks the icons for a frame.
    void load(lang).then((t) => {
      if (alive && t) setTable(t)
    })
    return () => {
      alive = false
    }
  }, [lang])
  return table
}

/** Display name for a proto id — the raw id when the table cannot name it. */
export function protoName(table: ProtoClientTable | null, id: number): string {
  return table?.units[String(id)]?.name ?? `proto ${id}`
}
