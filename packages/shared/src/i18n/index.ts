import type { Catalog } from './format'
import { formatMessage, type MessageVars } from './format'
import { DEFAULT_LANGUAGE } from './languages'
import en from './messages/en'
import cs from './messages/cs'
import da from './messages/da'
import de from './messages/de'
import el from './messages/el'
import esES from './messages/es-ES'
import esMX from './messages/es-MX'
import fi from './messages/fi'
import fr from './messages/fr'
import hi from './messages/hi'
import hu from './messages/hu'
import it from './messages/it'
import ja from './messages/ja'
import ko from './messages/ko'
import ms from './messages/ms'
import nb from './messages/nb'
import nl from './messages/nl'
import pl from './messages/pl'
import ptBR from './messages/pt-BR'
import ptPT from './messages/pt-PT'
import ru from './messages/ru'
import sv from './messages/sv'
import th from './messages/th'
import tr from './messages/tr'
import vi from './messages/vi'
import zhHans from './messages/zh-Hans'
import zhHant from './messages/zh-Hant'

export * from './languages'
export * from './format'

/** Every catalog by language code — the 27 the game ships. */
export const CATALOGS: Readonly<Record<string, Catalog>> = {
  en,
  cs,
  da,
  de,
  el,
  'es-ES': esES,
  'es-MX': esMX,
  fi,
  fr,
  hi,
  hu,
  it,
  ja,
  ko,
  ms,
  nb,
  nl,
  pl,
  'pt-BR': ptBR,
  'pt-PT': ptPT,
  ru,
  sv,
  th,
  tr,
  vi,
  'zh-Hans': zhHans,
  'zh-Hant': zhHant
}

/** A translator bound to one language: `t(key, vars)`. */
export type Translate = (key: string, vars?: MessageVars) => string

export function translator(lang: string): Translate {
  const catalog = CATALOGS[lang]
  const fallback = CATALOGS[DEFAULT_LANGUAGE] ?? en
  return (key, vars) => formatMessage(lang, catalog, fallback, key, vars)
}
