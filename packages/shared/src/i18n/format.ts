/**
 * The overlay's message catalogs and the one formatter that reads them.
 *
 * A message is a plain string with `{name}` slots, or a set of plural
 * forms keyed by CLDR category (`one`, `few`, `many`, `other`, …) chosen
 * for the `n` slot by the language's own plural rules — so "1 worker /
 * 2 workers" in English, three forms in Russian, one in Japanese, without
 * any per-language code. Formatting never throws: a missing key falls
 * back to English, and a missing English key comes back as the key
 * itself, which is what makes a gap visible on screen rather than fatal.
 */
export interface PluralForms {
  zero?: string
  one?: string
  two?: string
  few?: string
  many?: string
  other: string
}

export type Message = string | PluralForms

export type Catalog = Readonly<Record<string, Message>>

export type MessageVars = Readonly<Record<string, string | number>>

const rulesCache = new Map<string, Intl.PluralRules | null>()

function pluralRules(lang: string): Intl.PluralRules | null {
  let rules = rulesCache.get(lang)
  if (rules === undefined) {
    try {
      rules = new Intl.PluralRules(lang)
    } catch {
      rules = null
    }
    rulesCache.set(lang, rules)
  }
  return rules
}

function pick(lang: string, message: Message, vars: MessageVars | undefined): string {
  if (typeof message === 'string') return message
  const n = vars?.['n']
  const count = typeof n === 'number' ? n : Number(n)
  const category = Number.isFinite(count) ? (pluralRules(lang)?.select(count) ?? 'other') : 'other'
  return message[category as keyof PluralForms] ?? message.other
}

function substitute(template: string, vars: MessageVars | undefined): string {
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const v = vars[name]
    return v === undefined ? whole : String(v)
  })
}

/**
 * Format `key` for `lang` out of `catalog`, falling back to `fallback`
 * (English) for a key the catalog lacks.
 */
export function formatMessage(
  lang: string,
  catalog: Catalog | undefined,
  fallback: Catalog,
  key: string,
  vars?: MessageVars
): string {
  const message = catalog?.[key] ?? fallback[key]
  if (message === undefined) return key
  return substitute(pick(lang, message, vars), vars)
}
