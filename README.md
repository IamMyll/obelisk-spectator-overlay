# Obelisk

A CaptureAge-style live spectator overlay for **Age of Mythology: Retold** —
per-player resources, population, age, and villager counts on a broadcast top
bar, rendered either as a transparent in-game overlay or as an OBS browser
source.

> Unofficial community tool. Obelisk **only reads** game memory (no writes, no
> injection, no modification) and is intended for casters and observers: the
> helper refuses to read unless the game is in observer/replay mode. Reading a
> running game's memory may nonetheless be restricted by the game's terms of
> use — using Obelisk is your own responsibility. The memory map it relies on
> (`signatures/`) is published here in full.

## Why memory reading

Retold exposes no sanctioned live-data channel: XS scripting has no file I/O,
there's no local telemetry API, and the built-in observer UI publishes nothing
externally. Live data therefore comes from external, read-only
`ReadProcessMemory` against `AoMRT_s.exe`.

Because game patches move addresses, all offsets live in versioned **data
files** (`signatures/<build>.json`) resolved by AOB signature scanning. Fixing
Obelisk after a patch means editing one JSON file — no rebuild, no reinstall.

Offsets are found and confirmed **by hand**: you read a number off the game's
own UI and decide what each address means, while the helper does the
mechanical half — sifting memory for that value, narrowing it as the value
changes, walking pointers back to a stable static, and turning that into a
patch-resilient byte pattern:

```powershell
# food reads 237 on the HUD; gather a bit; now it reads 402
obelisk-helper.exe --scan-value 237 --type f32 --session cal.json
obelisk-helper.exe --scan-next 402 --session cal.json
```

All of it is read-only and **no debugger is attached to the game**.

The full walkthrough is [docs/calibration.md](docs/calibration.md).

## Architecture

```
                  ┌──────────────────────────────────────┐
   AoMRT_s.exe ◄──┤ obelisk-helper.exe (Rust)            │  read-only
                  │  AOB scan → pointer chains → poll    │  separate process
                  └───────────────┬──────────────────────┘  = crash isolation
                                  │ NDJSON over stdio
                  ┌───────────────▼──────────────────────┐
                  │ Electron main                        │
                  │  providers ─► StateBus ─► merge      │◄── aom.gg / aomstats
                  └───────┬──────────────────┬───────────┘    (ELO, winrate)
                     IPC  │                  │ WebSocket
                  ┌───────▼───────┐   ┌──────▼──────────┐
                  │ overlay window│   │ OBS browser src │
                  │ control panel │   │ 127.0.0.1:37401 │
                  └───────────────┘   └─────────────────┘
```

Both surfaces render the *same* React components through one `useGameState()`
hook — only the transport differs — so the OBS view can't drift from the
in-game overlay.

**Providers** are hot-swappable behind one interface:

- `memory` — real live data via the Rust helper.
- `mock` — a deterministic simulated match (economy curves, age-ups, battles)
  so the whole app is developable and demoable with no game running. Includes
  scenarios that deliberately exercise degradation paths. **Dev builds only**:
  production bundles compile the simulation out entirely (see
  `__OBELISK_MOCK__` in `electron.vite.config.ts`), so packaged builds always
  read the game.
- `replay` — not implemented; the architecture leaves room for it.

**Degradation tiers**: `live-full` → `live-partial` (some signatures failed,
those readouts collapse) → `stats-only` (names/gods/ELO/series still render, so
a broadcast survives).

## Quick start

```bash
pnpm install
pnpm build:helper      # requires Rust; builds obelisk-helper + test-target
pnpm build             # first extracts game data + art from your AoM: Retold install
pnpm dev
```

Building needs **Age of Mythology: Retold installed**: the unit table and every
in-game icon the overlay draws are extracted from your own copy rather than
shipped in the repository (see [tools/assets/README.md](tools/assets/README.md)).
The Steam install is found automatically; otherwise set `OBELISK_GAME_DIR`.

The mock provider runs by default, so the overlay is alive immediately.

### Running against the real game

```bash
OBELISK_PROVIDER=memory pnpm dev
```

Launch order doesn't matter: if the game isn't running yet, Obelisk waits and
attaches when `AoMRT_s.exe` appears. `SignatureLoader` picks the config in
`signatures/` matching that exe, the signature scan runs (a few seconds — a
parallel sweep of the game's memory), and the overlay streams live values.
Entering a match or replay after the scan is picked up within a few seconds. Check it without
looking at the window:

```bash
curl http://127.0.0.1:37401/healthz
# {"ok":true,"version":"0.1.0","tier":"live-full","players":2}
```

One version number runs through the whole app — the root `package.json`, baked
into every bundle at build time (`__OBELISK_VERSION__`), so the control panel
header, `/healthz`, the diagnostics report and the installer artifact all agree.
The Rust helper versions itself; diagnostics shows both.

Every player is reported, found by scanning for a class vtable rather than by a
pointer chain. Slot numbers are the **game's own player numbers**, read from the
record itself, so names and colours assigned to a slot mean the same thing in
every match. Gaia is dropped by number.

Player profiles (ELO, winrate, country) resolve automatically from the
aomstats.io leaderboard dump, which downloads itself at startup. Portraits
resolve automatically too: drop images named by in-game alias (`Boreas.png`)
into `%APPDATA%\obelisk\portraits\` — a tournament ships that folder once and
the streamer configures nothing per match. Players without a folder image fall
back to their Steam avatar (via the Steam link aomstats publishes), then to an
initials placeholder.

Age, resources, population, population cap and the villager figure are all live.
Age is read per player — not just for whoever the observer is currently
viewing — and the hunt for it, which needed a replay climbing all five ages, is
written up in [docs/retold-findings.md](docs/retold-findings.md).

The economy lives in a different class from the age, and that one carries no
player identity, so the two are joined on `(pop, popCap)`. A row whose join
finds no partner reports its age without an economy rather than borrowing
another player's numbers — worth knowing if the overlay ever shows a player with
blank resources.

### The overlay window

The overlay is a transparent, click-through canvas that **snaps to the game
window's client area and follows it** as it moves or resizes (the helper
reports the window rect; works in windowed and borderless modes). It hides
while the game is minimized or not the foreground window and comes back when
the game is — so it never floats over whatever you alt-tabbed to. The Obelisk
windows themselves are exempt, so tweaking the control panel doesn't hide what
you're adjusting. Turn snapping off in the control panel's Layout tab to pin
the canvas to the primary display instead — the OBS browser source is
unaffected either way.

Everything on the overlay is a widget — the two player panels and the
clock/series block — each with a visibility toggle in the Layout tab. Widget
positions are not configurable: the overlay lays itself out, with fixed
anchors along the top, panels spreading apart as the scale grows, and every
row always centered horizontally — identically over the game window and in
the OBS browser source.

> **`ELECTRON_RUN_AS_NODE` must not be set.** If it is, `electron.exe` runs as
> plain Node and the main process dies with
> `The requested module 'electron' does not provide an export named 'BrowserWindow'`,
> which looks like an ESM misconfiguration but is not. `unset
> ELECTRON_RUN_AS_NODE` and relaunch. Some editor and agent terminals set it.

To exercise the *real* memory pipeline without the game, run `test-target.exe`
(a dummy process with a known layout) and point the memory provider at it —
details in [docs/calibration.md](docs/calibration.md#practising-without-the-game).

### Army value and the unit breakdown

Each player's whole unit registry is read every poll — one bulk read per
player, giving a living count for every unit type the game has, not a chosen
few. Two things are built on it:

- **Army value** on the bar: food + wood + gold + favor×10 of that player's
  living military units — what was spent to field the army, where the
  composition strip below says what it actually is. Favor is weighted because
  it is generated rather than gathered and arrives an order of magnitude
  slower, so its face value would undercount myth units.
- **Army composition strips** hung under each player's panel — every unit that
  player owns, drawn with the game's own icons and counts, so the two sides are
  never told apart by colour alone. On by default; they show in OBS as well as
  over the game, and the Layout tab turns them off.

Names and prices come from the game's own data: `tools/proto` extracts
`proto.xml` from `Data.bar` into `protos/<name>.json` (1468 numbered protos
with costs, population, and the `MilitaryUnit` tag that decides what counts as
army). It is a data file like the signature configs —
`%APPDATA%\obelisk\protos` overrides the bundled one, so a patch is a
dropped-in JSON.

Unit **icons** come from the same place — `tools/proto/extract-icons.cjs` pulls
them out of the UI texture cache and the local server hands them to both
surfaces at `/unit-icons/<file>`.

**None of that game data or art is in this repository.** The unit table, the
unit icons, the localised names and the overlay's own HUD icons (resource,
age and stat glyphs, the game cursor) are all extracted from the **builder's
own installed copy of the game** by `pnpm extract:assets`, which `pnpm build`
and `pnpm dev` run first. The game is found through Steam's library list, or
`OBELISK_GAME_DIR` points at the install's `game` folder. Details and the full
provenance table: [tools/assets/README.md](tools/assets/README.md).

Working out the game's proto ids took four sessions and is written up in
`tools/proto/README.md`: raw file position is wrong three different ways, and
each was found by spawning a unit in the editor and reading the registry back
rather than by reasoning about the data files. Twenty-six anchors across five
civilisations are pinned in a test, since a wrong unit name still looks like a
name and would fail silently otherwise.

All eight civilisations are named and priced. Where a table still cannot price
something, the overlay says so rather than lying: a partly priceable army shows
its value with a trailing `+`, and one that cannot be priced at all shows no
army value instead of a confident zero.

### The clean spectator mod

Retold's own spectator header shows the same resources Obelisk does, so the two
stack up. The bundled
[clean-spectator mod](mod/obelisk-clean-spectator/README.md) hides it. Install
it from **Layout & OBS → Clean spectator mod**: Obelisk finds each Steam
account under `%USERPROFILE%\Games\Age of Mythology Retold`, copies the mod into
that account's `mods\local`, and stamps it with the version that wrote it — so
the panel can later report the copy as *out of date* and offer the update. A
one-time banner offers the install if the game is present and the mod isn't.

Deliberately **not** part of Obelisk's installer: the destination contains a
Steam ID that only exists after the game has run, local mods are enabled on
sight (so a silent copy would change the caster's HUD unannounced), and an
installer-planted copy could never report itself stale after a game patch.
Nothing here is written without a click; the overlay itself remains read-only
against the game process.

## Testing

```bash
pnpm test        # sim determinism, state merge/tiers, schemas, settings,
                 # profile sources, signature selection, + a live end-to-end
                 # memory read
pnpm test:rust   # AOB matching, RIP-relative math, chain walking, chunked
                 # memory sweeps, and guest VAD decoding
```

The end-to-end test spawns `test-target.exe`, drives the real helper through
`MemoryProvider`, and asserts that values read from that separate process
advance over time. It skips itself if the Rust binaries aren't built.

## Packaging

```bash
pnpm dist        # NSIS installer + portable, into release/
```

The helper binary and the `signatures/` config ship as resources — the same
plain JSON as in this repository — so users can drop in an updated offset
config without reinstalling. `protos/` (unit table, icons,
strings) ships as a resource too — regenerated from the installed game by the
build, never committed.

## Layout

| Path | Contents |
| --- | --- |
| `apps/desktop` | Electron main / preload / React renderer |
| `packages/shared` | Types, zod schemas, wire protocols |
| `packages/mock-engine` | Deterministic match simulation |
| `helper/obelisk-helper` | Rust memory helper (scan, chains, poll) |
| `helper/test-target` | Dummy process for testing the memory pipeline |
| `signatures/` | Per-build offset configs |
| `protos/` | Per-build unit table (names, costs), unit icons and localised names behind army value — generated by the build, gitignored |
| `tools/assets` | Locates the installed game and runs every extraction before a build (`pnpm extract:assets`) |
| `tools/proto` | Extracts that table, its icons and strings from the installed game |
| `build/` | App icon (`icon.ico`/`icon.png`) and the art it is generated from |
| `tools/icon` | Regenerates the icon set from that art |
| `mod/obelisk-clean-spectator` | In-game UI mod that hides Retold's spectator header so the overlay replaces it |
| `docs/` | Calibration and OBS guides |

## Docs

- [docs/calibration.md](docs/calibration.md) — finding offsets for a new build
- [docs/obs-setup.md](docs/obs-setup.md) — streaming setup and caster hotkeys

## License

Obelisk is free software under the [GNU General Public License v3.0 or later](LICENSE).
Derivative works must be released under the same terms.

## Trademarks

Age of Mythology: Retold is a trademark of Microsoft Corporation. Obelisk is
an unofficial community tool and is not affiliated with, sponsored by, or
endorsed by Microsoft, Xbox Game Studios, World's Edge or Forgotten Empires.
The game's data and art that Obelisk displays are extracted from your own
installed copy at build time and are not distributed with this repository;
they remain the property of their respective owners.
