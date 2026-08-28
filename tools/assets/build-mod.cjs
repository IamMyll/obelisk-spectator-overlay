#!/usr/bin/env node
'use strict'
/**
 * Build the clean-spectator mod from the local game install.
 *
 * The mod is three of the game's own XAML files with a few dozen edited
 * lines each (see mod/obelisk-clean-spectator/README.md). The stock files
 * are Microsoft's, so the repository holds only the EDITS — unified diffs in
 * `mod/obelisk-clean-spectator/patches/` — and this tool pulls the stock
 * files out of the builder's own `ui\UI.bar` and applies them, writing the
 * mod's `game/` tree (gitignored). Runs as part of `pnpm extract:assets`.
 *
 *   node tools/assets/build-mod.cjs "<game dir>"               # apply patches → game/
 *   node tools/assets/build-mod.cjs "<game dir>" --make-patches # game/ → patches/
 *
 * `--make-patches` is the authoring direction: edit the generated files
 * under `game/`, then run it to regenerate the diffs (needs `git`, for
 * `git diff --no-index`). Applying needs nothing but node.
 *
 * Line endings: the stock files are CRLF (one carries a UTF-8 BOM). Patches
 * are stored LF-only so they diff cleanly in git; applying strips CR, works
 * on lines, and writes CRLF back when the stock file used it. The BOM rides
 * along in the first line's text.
 */
const fs = require('fs')
const path = require('path')
const { spawnSync } = require('child_process')
const { readTable, readEntry } = require('../bar/barread.cjs')

const ROOT = path.resolve(__dirname, '..', '..')
const MOD_DIR = path.join(ROOT, 'mod', 'obelisk-clean-spectator')
const PATCHES_DIR = path.join(MOD_DIR, 'patches')
/** Where the game's loose-file override tree starts; entries in UI.bar are relative to it. */
const OUT_DIR = path.join(MOD_DIR, 'game', 'ui_myth')

/** Every patch file, as its UI.bar entry path (`Content/InGame/X.xaml`). */
function patchedEntries() {
  const out = []
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full)
      else if (e.name.endsWith('.patch')) {
        out.push(path.relative(PATCHES_DIR, full).replace(/\\/g, '/').replace(/\.patch$/, ''))
      }
    }
  }
  walk(PATCHES_DIR)
  return out.sort()
}

function stockFile(gameDir, entryPath) {
  const archive = path.join(gameDir, 'ui', 'UI.bar')
  const want = entryPath.replace(/\//g, '\\').toLowerCase()
  const entry = readTable(archive).entries.find((e) => e.name.toLowerCase() === want)
  if (!entry) throw new Error(`UI.bar has no entry ${entryPath}`)
  return readEntry(archive, entry).toString('utf-8')
}

/** Parse a unified diff into hunks of {oldStart, lines:[[' '|'-'|'+', text]]}. */
function parsePatch(text) {
  const hunks = []
  let cur = null
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (line.startsWith('---') || line.startsWith('+++')) continue
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (m) {
      cur = { oldStart: Number(m[1]), lines: [] }
      hunks.push(cur)
      continue
    }
    if (!cur) continue
    if (line === '' && raw === '') continue // trailing newline of the file
    if (line.startsWith('\\')) continue // "\ No newline at end of file"
    cur.lines.push([line[0], line.slice(1)])
  }
  return hunks
}

/**
 * Apply hunks to `lines`, in place. Each hunk's context and removed lines
 * must match exactly; a hunk is tried at its recorded position first, then
 * at growing offsets either way, so a game patch that shifts a file still
 * applies when the edited passage itself is intact — and fails loudly when
 * it is not.
 */
function applyHunks(lines, hunks, label) {
  let drift = 0
  for (const [i, hunk] of hunks.entries()) {
    const expect = hunk.lines.filter(([op]) => op !== '+').map(([, t]) => t)
    const matchesAt = (at) => at >= 0 && at + expect.length <= lines.length && expect.every((t, k) => lines[at + k] === t)
    const want = hunk.oldStart - 1 + drift
    let at = -1
    for (let off = 0; off <= lines.length && at < 0; off++) {
      if (matchesAt(want + off)) at = want + off
      else if (off && matchesAt(want - off)) at = want - off
    }
    if (at < 0) throw new Error(`${label}: hunk ${i + 1} (@@ -${hunk.oldStart}) does not match the stock file`)
    const replacement = hunk.lines.filter(([op]) => op !== '-').map(([, t]) => t)
    lines.splice(at, expect.length, ...replacement)
    drift += at - (hunk.oldStart - 1) + (replacement.length - expect.length)
  }
  return lines
}

/** Apply every patch; returns the files written. */
function buildMod(gameDir) {
  const written = []
  for (const entry of patchedEntries()) {
    const stock = stockFile(gameDir, entry)
    const crlf = stock.includes('\r\n')
    const lines = stock.replace(/\r\n/g, '\n').split('\n')
    const patch = fs.readFileSync(path.join(PATCHES_DIR, `${entry}.patch`), 'utf-8')
    applyHunks(lines, parsePatch(patch), entry)
    const out = path.join(OUT_DIR, entry)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, lines.join(crlf ? '\r\n' : '\n'))
    written.push(out)
  }
  return written
}

/** Regenerate every patch from the current game/ tree (authoring direction). */
function makePatches(gameDir) {
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'obelisk-mod-'))
  try {
    for (const entry of patchedEntries()) {
      const edited = path.join(OUT_DIR, entry)
      if (!fs.existsSync(edited)) throw new Error(`${edited} missing — nothing to diff`)
      const a = path.join(tmp, 'a.xaml')
      const b = path.join(tmp, 'b.xaml')
      fs.writeFileSync(a, stockFile(gameDir, entry).replace(/\r\n/g, '\n'))
      fs.writeFileSync(b, fs.readFileSync(edited, 'utf-8').replace(/\r\n/g, '\n'))
      const r = spawnSync(
        'git',
        ['diff', '--no-index', '--text', `--src-prefix=a/${entry}`, `--dst-prefix=b/${entry}`, '--', a, b],
        { encoding: 'utf-8' }
      )
      if (r.error) throw new Error(`git is needed for --make-patches: ${r.error.message}`)
      // git diff --no-index exits 1 when the files differ; anything else is a failure.
      if (r.status !== 0 && r.status !== 1) throw new Error(`git diff failed: ${r.stderr}`)
      // Drop the `diff --git`/`index` header lines: plain unified diff.
      const body = r.stdout.split('\n').filter((l) => !/^(diff --git|index )/.test(l)).join('\n')
      // Label the files by entry rather than by the temp paths.
      const labelled = body
        .replace(/^--- .*$/m, `--- a/${entry}`)
        .replace(/^\+\+\+ .*$/m, `+++ b/${entry}`)
      fs.writeFileSync(path.join(PATCHES_DIR, `${entry}.patch`), labelled)
      console.log(`${entry}.patch: ${(labelled.match(/^@@/gm) || []).length} hunks`)
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

module.exports = { buildMod, makePatches, patchedEntries, applyHunks, parsePatch }

if (require.main === module) {
  const args = process.argv.slice(2)
  const gameDir = args.find((a) => !a.startsWith('--'))
  if (!gameDir) {
    console.error('usage: node tools/assets/build-mod.cjs "<game dir>" [--make-patches]')
    process.exit(2)
  }
  if (args.includes('--make-patches')) {
    makePatches(gameDir)
  } else {
    const files = buildMod(gameDir)
    console.log(`${files.length} mod files -> ${path.relative(ROOT, OUT_DIR)}`)
  }
}
