import React, { createContext, useContext, useMemo } from 'react'
import type { OverlayLayout } from '@obelisk/shared'
import { LANGUAGE_AUTO, resolveLanguage, translator, type Translate } from '@obelisk/shared'

/**
 * The overlay's language, resolved once per render tree from the shared
 * layout's `language` setting ('auto' follows the browser's preferred
 * locales — the OS language in the Electron windows, the OBS browser's in
 * a browser source) and handed down as a translator, so every component
 * speaks the same language and re-renders together when the caster
 * changes it.
 */
interface I18n {
  lang: string
  t: Translate
}

const I18nContext = createContext<I18n>({ lang: 'en', t: translator('en') })

export function LanguageProvider(props: { layout: OverlayLayout; children: React.ReactNode }): React.ReactElement {
  const setting = props.layout.language ?? LANGUAGE_AUTO
  const preferred = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : []
  const lang = resolveLanguage(setting, preferred)
  const value = useMemo<I18n>(() => ({ lang, t: translator(lang) }), [lang])
  return <I18nContext.Provider value={value}>{props.children}</I18nContext.Provider>
}

/** The resolved language code (a LANGUAGES code). */
export function useLanguage(): string {
  return useContext(I18nContext).lang
}

/** `t(key, vars)` for the overlay's own copy (packages/shared/src/i18n). */
export function useT(): Translate {
  return useContext(I18nContext).t
}
