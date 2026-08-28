/**
 * The overlay's languages: exactly the set the game ships string tables
 * for (`strings\<Folder>\string_table.txt` inside Data.bar), so every
 * unit, tech and relic name the overlay shows can follow the game's own
 * translation. `code` is the BCP 47 tag the overlay uses everywhere —
 * settings, catalogs, the strings sidecar files — and `game` is the
 * folder name the extractor reads.
 */
export interface OverlayLanguage {
  code: string
  game: string
  /** The language's own name for itself, for the picker. */
  name: string
}

export const LANGUAGES: readonly OverlayLanguage[] = [
  { code: 'en', game: 'English', name: 'English' },
  { code: 'cs', game: 'Czech', name: 'Čeština' },
  { code: 'da', game: 'Danish', name: 'Dansk' },
  { code: 'de', game: 'German', name: 'Deutsch' },
  { code: 'el', game: 'Greek', name: 'Ελληνικά' },
  { code: 'es-ES', game: 'Spanish', name: 'Español' },
  { code: 'es-MX', game: 'SpanishMexican', name: 'Español (México)' },
  { code: 'fi', game: 'Finnish', name: 'Suomi' },
  { code: 'fr', game: 'French', name: 'Français' },
  { code: 'hi', game: 'Hindi', name: 'हिन्दी' },
  { code: 'hu', game: 'Hungarian', name: 'Magyar' },
  { code: 'it', game: 'Italian', name: 'Italiano' },
  { code: 'ja', game: 'Japanese', name: '日本語' },
  { code: 'ko', game: 'Korean', name: '한국어' },
  { code: 'ms', game: 'Malay', name: 'Bahasa Melayu' },
  { code: 'nb', game: 'Norwegian', name: 'Norsk' },
  { code: 'nl', game: 'Dutch', name: 'Nederlands' },
  { code: 'pl', game: 'Polish', name: 'Polski' },
  { code: 'pt-BR', game: 'PortugueseBrazil', name: 'Português (Brasil)' },
  { code: 'pt-PT', game: 'Portuguese', name: 'Português' },
  { code: 'ru', game: 'Russian', name: 'Русский' },
  { code: 'sv', game: 'Swedish', name: 'Svenska' },
  { code: 'th', game: 'Thai', name: 'ไทย' },
  { code: 'tr', game: 'Turkish', name: 'Türkçe' },
  { code: 'vi', game: 'Vietnamese', name: 'Tiếng Việt' },
  { code: 'zh-Hans', game: 'SimplifiedChinese', name: '简体中文' },
  { code: 'zh-Hant', game: 'TraditionalChinese', name: '繁體中文' }
]

export const DEFAULT_LANGUAGE = 'en'

/** The setting's "follow the system" value. */
export const LANGUAGE_AUTO = 'auto'

export function isLanguageCode(code: string): boolean {
  return LANGUAGES.some((l) => l.code === code)
}

/**
 * The overlay language for a setting and the user's preferred locales
 * (`navigator.languages` on a renderer): an explicit, known setting wins;
 * `auto` takes the first preferred locale the overlay can serve. Region
 * variants resolve the way a player would expect — `pt-BR` and plain `pt`
 * to Brazilian Portuguese only when Brazil is named, `zh-TW`/`zh-HK` and
 * `Hant` to Traditional Chinese, `es-419` and the Americas to Mexican
 * Spanish, `no`/`nn` to Norwegian Bokmål — and everything else to English.
 */
export function resolveLanguage(setting: string | undefined, preferred: readonly string[]): string {
  if (setting && setting !== LANGUAGE_AUTO && isLanguageCode(setting)) return setting
  for (const tag of preferred) {
    const match = matchLocale(tag)
    if (match) return match
  }
  return DEFAULT_LANGUAGE
}

const LATIN_AMERICA = new Set([
  '419', 'MX', 'AR', 'BO', 'CL', 'CO', 'CR', 'CU', 'DO', 'EC', 'GT', 'HN', 'NI', 'PA', 'PE', 'PR', 'PY', 'SV', 'UY', 'VE', 'US'
])

function matchLocale(tag: string): string | null {
  const parts = tag.split(/[-_]/)
  const primary = parts[0]?.toLowerCase()
  if (!primary) return null
  const rest = parts.slice(1).map((p) => p.toUpperCase())
  const has = (s: string): boolean => rest.includes(s.toUpperCase())
  switch (primary) {
    case 'pt':
      return has('BR') ? 'pt-BR' : 'pt-PT'
    case 'zh':
      return has('HANT') || has('TW') || has('HK') || has('MO') ? 'zh-Hant' : 'zh-Hans'
    case 'es':
      return rest.some((r) => LATIN_AMERICA.has(r)) ? 'es-MX' : 'es-ES'
    case 'no':
    case 'nn':
    case 'nb':
      return 'nb'
    default: {
      const exact = LANGUAGES.find((l) => l.code.toLowerCase() === tag.toLowerCase())
      if (exact) return exact.code
      const byPrimary = LANGUAGES.find((l) => l.code.toLowerCase() === primary)
      return byPrimary ? byPrimary.code : null
    }
  }
}
