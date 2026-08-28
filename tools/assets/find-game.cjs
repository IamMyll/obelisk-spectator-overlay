#!/usr/bin/env node
'use strict'
/**
 * Locate the local Age of Mythology: Retold install — the `game` folder the
 * extraction tools read `.bar` archives from.
 *
 *   node tools/assets/find-game.cjs            # prints the path, exit 1 if none
 *
 * Resolution order:
 *   1. `OBELISK_GAME_DIR` — the `game` folder, or the install root above it.
 *   2. Every Steam library in `libraryfolders.vdf`, found through the Steam
 *      registry keys (HKCU\Software\Valve\Steam\SteamPath, then the 32-bit
 *      HKLM InstallPath), plus the default `C:\Program Files (x86)\Steam`.
 *
 * A candidate counts only if it holds the archives every extraction needs
 * (`data\Data.bar`, `ui\UITextureCache.bar`, `art\ArtUI.bar`) — a
 * half-installed or wrong-branch folder fails here rather than halfway
 * through an extraction.
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const APP_FOLDER = path.join('steamapps', 'common', 'Age of Mythology Retold')
const REQUIRED = [
  path.join('data', 'Data.bar'),
  path.join('ui', 'UITextureCache.bar'),
  path.join('ui', 'UITextureCache4K.bar'),
  path.join('ui', 'UI.bar'),
  path.join('art', 'ArtUI.bar')
]

function isGameDir(dir) {
  return Boolean(dir) && REQUIRED.every((rel) => fs.existsSync(path.join(dir, rel)))
}

/** The `game` folder for a path that may be it or the install root above it. */
function asGameDir(dir) {
  if (!dir) return null
  if (isGameDir(dir)) return dir
  const nested = path.join(dir, 'game')
  return isGameDir(nested) ? nested : null
}

function regQuery(key, value) {
  if (process.platform !== 'win32') return null
  try {
    const out = execFileSync('reg', ['query', key, '/v', value], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const m = new RegExp(`${value}\\s+REG_SZ\\s+(.+)`).exec(out)
    return m ? m[1].trim() : null
  } catch {
    return null
  }
}

function steamRoots() {
  const roots = [
    regQuery('HKCU\\Software\\Valve\\Steam', 'SteamPath'),
    regQuery('HKLM\\SOFTWARE\\WOW6432Node\\Valve\\Steam', 'InstallPath'),
    'C:\\Program Files (x86)\\Steam'
  ]
  return [...new Set(roots.filter(Boolean).map((r) => path.resolve(r)))]
}

/** Every library path listed in a Steam root's libraryfolders.vdf, root included. */
function steamLibraries(root) {
  const libs = [root]
  const vdf = path.join(root, 'steamapps', 'libraryfolders.vdf')
  try {
    const text = fs.readFileSync(vdf, 'utf-8')
    // VDF escapes backslashes: "C:\\Program Files (x86)\\Steam".
    for (const m of text.matchAll(/"path"\s+"([^"]+)"/g)) libs.push(m[1].replace(/\\\\/g, '\\'))
  } catch {
    // no vdf: the root alone
  }
  return [...new Set(libs.map((l) => path.resolve(l)))]
}

/**
 * The `game` folder of the installed game, or null. Every location checked
 * is appended to `tried`, for the error message.
 */
function findGameDir(tried = []) {
  const env = process.env.OBELISK_GAME_DIR
  if (env) {
    tried.push(`OBELISK_GAME_DIR=${env}`)
    const dir = asGameDir(env)
    if (dir) return dir
  }
  for (const root of steamRoots()) {
    for (const lib of steamLibraries(root)) {
      const candidate = path.join(lib, APP_FOLDER, 'game')
      tried.push(candidate)
      if (isGameDir(candidate)) return candidate
    }
  }
  return null
}

module.exports = { findGameDir, isGameDir, asGameDir }

if (require.main === module) {
  const tried = []
  const dir = findGameDir(tried)
  if (dir) {
    console.log(dir)
  } else {
    console.error('Age of Mythology: Retold not found. Looked in:\n  ' + tried.join('\n  '))
    console.error("Set OBELISK_GAME_DIR to the install's `game` folder.")
    process.exit(1)
  }
}
