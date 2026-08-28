import { describe, expect, it } from 'vitest'
import {
  CATALOGS,
  LANGUAGES,
  formatMessage,
  resolveLanguage,
  toClientTable,
  translator,
  parseProtoTable,
  type ProtoStrings
} from '../src'
import en from '../src/i18n/messages/en'

describe('resolveLanguage', () => {
  it('takes an explicit known setting over the system locales', () => {
    expect(resolveLanguage('de', ['fr-FR'])).toBe('de')
  })
  it('follows the first preferred locale it can serve when auto', () => {
    expect(resolveLanguage('auto', ['xx-YY', 'ja-JP', 'en'])).toBe('ja')
  })
  it('resolves regional variants the way a player expects', () => {
    expect(resolveLanguage('auto', ['pt-BR'])).toBe('pt-BR')
    expect(resolveLanguage('auto', ['pt'])).toBe('pt-PT')
    expect(resolveLanguage('auto', ['zh-TW'])).toBe('zh-Hant')
    expect(resolveLanguage('auto', ['zh-CN'])).toBe('zh-Hans')
    expect(resolveLanguage('auto', ['es-419'])).toBe('es-MX')
    expect(resolveLanguage('auto', ['es'])).toBe('es-ES')
    expect(resolveLanguage('auto', ['nn-NO'])).toBe('nb')
  })
  it('falls back to English for an unknown setting and unknown locales', () => {
    expect(resolveLanguage('klingon', ['tlh'])).toBe('en')
    expect(resolveLanguage(undefined, [])).toBe('en')
  })
})

describe('formatMessage', () => {
  it('substitutes slots and picks plural forms by the language rules', () => {
    const t = translator('en')
    expect(t('tip.idleWorkers', { n: 1 })).toBe('1 idle worker')
    expect(t('tip.idleWorkers', { n: 0 })).toBe('0 idle workers')
    const ru = translator('ru')
    expect(ru('tip.fishingShips', { n: 1 })).toBe('1 рыбацкая лодка')
    expect(ru('tip.fishingShips', { n: 3 })).toBe('3 рыбацкие лодки')
    expect(ru('tip.fishingShips', { n: 5 })).toBe('5 рыбацких лодок')
  })
  it('falls back to English for a key a catalog lacks, and to the key itself past that', () => {
    expect(formatMessage('de', { hello: 'hallo' }, en, 'hello')).toBe('hallo')
    expect(formatMessage('de', { hello: 'hallo' }, en, 'tip.score')).toBe('in-game score')
    expect(formatMessage('de', {}, en, 'no.such.key')).toBe('no.such.key')
  })
})

describe('catalogs', () => {
  it('exist for every language the overlay lists, with exactly the English keys', () => {
    const keys = Object.keys(en).sort()
    for (const lang of LANGUAGES) {
      const catalog = CATALOGS[lang.code]
      expect(catalog, lang.code).toBeDefined()
      expect(Object.keys(catalog!).sort(), lang.code).toEqual(keys)
    }
  })
  it('every plural message has an "other" form', () => {
    for (const [code, catalog] of Object.entries(CATALOGS)) {
      for (const [key, message] of Object.entries(catalog)) {
        if (typeof message !== 'string') expect(message.other, `${code} ${key}`).toBeTypeOf('string')
      }
    }
  })
})

describe('toClientTable with a language', () => {
  const table = parseProtoTable({
    schemaVersion: 1,
    idMapping: { status: 'verified' },
    units: [{ index: 254, name: 'Oracle', label: 'Oracle', cost: { food: 40, gold: 60 } }],
    upgrades: [{ index: 380, name: 'CopperWeapons', line: 'weapons', tier: 1, label: 'Copper Weapons', description: 'More attack.' }],
    relics: [{ index: 402, name: 'RelicAnkhofRa', label: 'Ankh of Ra', description: 'Favor trickle.' }],
    researches: [{ index: 42, name: 'ClassicalAgeAthena', label: 'Athena', description: 'Wisdom.', researchPoints: 60 }]
  })
  const strings: ProtoStrings = {
    language: 'de',
    units: { '254': { label: 'Orakel' } },
    techs: {
      CopperWeapons: { label: 'Kupferwaffen', description: 'Mehr Angriff.' },
      ClassicalAgeAthena: { label: 'Athene' }
    }
  }
  it('merges the language\'s names over the English, keeping English where the language is silent', () => {
    const client = toClientTable(table, {}, {}, strings)
    expect(client.units['254']?.label).toBe('Orakel')
    expect(client.upgrades[0]).toMatchObject({ label: 'Kupferwaffen', description: 'Mehr Angriff.' })
    expect(client.researches?.ClassicalAgeAthena).toMatchObject({ label: 'Athene', description: 'Wisdom.' })
    expect(client.relics.RelicAnkhofRa).toMatchObject({ label: 'Ankh of Ra', description: 'Favor trickle.' })
  })
  it('is the plain English table without strings', () => {
    expect(toClientTable(table).units['254']?.label).toBe('Oracle')
  })
})
