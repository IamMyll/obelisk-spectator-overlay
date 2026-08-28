import type { Pantheon } from './gameState'

export interface MajorGod {
  name: string
  pantheon: Pantheon
}

export const MAJOR_GODS: MajorGod[] = [
  { name: 'Zeus', pantheon: 'greek' },
  { name: 'Poseidon', pantheon: 'greek' },
  { name: 'Hades', pantheon: 'greek' },
  { name: 'Demeter', pantheon: 'greek' },
  { name: 'Ra', pantheon: 'egyptian' },
  { name: 'Isis', pantheon: 'egyptian' },
  { name: 'Set', pantheon: 'egyptian' },
  { name: 'Thor', pantheon: 'norse' },
  { name: 'Odin', pantheon: 'norse' },
  { name: 'Loki', pantheon: 'norse' },
  { name: 'Freyr', pantheon: 'norse' },
  { name: 'Kronos', pantheon: 'atlantean' },
  { name: 'Oranos', pantheon: 'atlantean' },
  { name: 'Gaia', pantheon: 'atlantean' },
  { name: 'Fuxi', pantheon: 'chinese' },
  { name: 'Nuwa', pantheon: 'chinese' },
  { name: 'Shennong', pantheon: 'chinese' },
  { name: 'Amaterasu', pantheon: 'japanese' },
  { name: 'Tsukuyomi', pantheon: 'japanese' },
  { name: 'Susanoo', pantheon: 'japanese' },
  { name: 'Huitzilopochtli', pantheon: 'aztec' },
  { name: 'Tezcatlipoca', pantheon: 'aztec' },
  { name: 'Quetzalcoatl', pantheon: 'aztec' }
]

/** Case- and diacritic-insensitive: the game's own god names carry accents
 *  ("Nüwa") while this table (and manual entry) may not. */
function normalizeGodName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

export function godPantheon(god?: string): Pantheon | undefined {
  if (!god) return undefined
  const needle = normalizeGodName(god)
  return MAJOR_GODS.find((g) => normalizeGodName(g.name) === needle)?.pantheon
}
