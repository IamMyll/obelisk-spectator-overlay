# Obelisk clean-spectator mod

A local UI mod for Age of Mythology: Retold that empties the spectator HUD's
central panel of its UI components — the per-player resource rows (icons,
gatherer counts, amounts), the three power-bar rows and the two population
totals — while keeping the panel itself: the ornate per-player background
artwork and the god watermarks stay on screen, so the header still looks
dressed while Obelisk's overlay supplies the numbers.

Two placement edits ride along, both revivals from this mod's earlier
repositioning era (retired at the redesign, brought back by preference):

- the menu bar (the "Global Game Panel": objectives / tech tree / diplomacy
  / settings) is re-oriented VERTICAL and moved down the right screen edge
  beside the minimap, its bottom 280 design px up from the screen bottom —
  under Obelisk's chart toggle. A layout flip, not a rotation, so every
  icon stays upright and every tooltip works; its play-pause and speed
  buttons stay collapsed (the replay playback panel bottom-left already
  carries them)
- the god power stacks step 120 design px down from their stock corner,
  and side backdrops flank the main panels (which stay stock and uncropped):
  each is the UPPER HALF of the same per-civ art, at native size (375×84,
  a full-size brush tile cropped by a half-height element — nothing
  stretched), carrying the vacated spot, over which Obelisk draws each
  player's avatar and stats
- the global build/research queues are HIDDEN (opacity 0, no hit-testing,
  the same treatment as the resource rows): Obelisk draws its own queue
  column in that band beside each unit-composition column. The XAML keeps
  the columns laid out as they last stood — vertical, hugging each screen
  edge under the god powers inside a fixed-height scroll viewer — so
  showing them again is a two-attribute change

Everything else is the stock spectator UI: god power / age-up / major god
panels, buff gauges, the scoreboard and the clock all sit exactly where the
game puts them.

## How it works — and why hidden things stay "alive"

Retold's spectator header is one `SpectatorResourcesHeader` template in
`Content\InGame\HUD_SpectatorBase.xaml` (inside `game\ui\UI.bar`). It layers
the two `BGPanel` background images and the `BGGodWatermark` art, then fills
them through named `ControlTemplate` hooks: `SpectTopPanelUpperPart` (the
resource rows; in a 1v1 the template comes from `HUD_Spectator1v1.xaml`) and
`SpectTopPanelBottomPart` (the power bars and pop totals).

Loose files in an enabled mod override archive entries by relative path;
this mod ships THREE files, each stock except for edits marked with
`Obelisk mod:` comments.

**The files are not in the repository** — they are the game's own XAML,
which is Microsoft's. What is committed is the EDITS, as unified diffs in
`patches/`; `tools/assets/build-mod.cjs` (run by `pnpm extract:assets`, and
so by every build) pulls the stock files out of the builder's own `UI.bar`
and applies them, writing the `game/` tree that gets installed. The three
files:

- `HUD_SpectatorBase.xaml` — `Opacity="0" IsHitTestVisible="False"` on the
  two content hooks above, and the header grid deepened (280 → 760, all of
  it in the third row) so the queue columns still fall inside the region
  their content clips to — at the stock height they vanished. The
  backgrounds and watermarks are separate siblings in rows the deepening
  does not touch, so they stay visible untouched, and the hooks host both
  files' templates, so the 1v1 resource rows hide through them.
- `HUD_MouseResources.xaml` (~490KB) — the `MenusPanel` template flipped
  vertical with its host hook (the "Global Game Panel") re-anchored
  bottom-right, 130 above the lower grid edge. The match clock, scoreboard and
  `ActiveGodPowersPanel` are STOCK in the game's own right-side stack, which
  steps down (top margin 72 -> 227) under Obelisk's upgrades and queue panels.
- `HUD_Spectator1v1.xaml` — the two queue `ItemsControl`s rebuilt as
  vertical columns inside fixed-height `ScrollViewer`s (stock: a
  horizontal row each) and then hidden with `Opacity="0"
  IsHitTestVisible="False"`, and the two god-power hooks' top margins.

Hidden elements get `Opacity="0"` + `IsHitTestVisible="False"` rather than
being removed. **Do not "properly" remove them.** The game creates its
per-player HUD economy records only while the bound resource elements exist,
and Obelisk's memory provider reads the economy from exactly those records
(joined on pop/popCap — see `signatures/retold-draft.json`). An early version
of this mod emptied the templates outright, and every player except the
observer's currently-viewed one lost resources/villagers in the Obelisk
overlay. Invisible-but-alive keeps the records; transparent pixels keep the
panel clean.

## Install

From Obelisk: **Layout & OBS → Clean spectator mod**, which copies this folder
into the game's `mods\local` for each Steam account it finds and stamps the
copy with the Obelisk version that wrote it (`obelisk-mod.json`). The same
panel reports the installed copy as *out of date* when it no longer matches
what the running build ships, and removes it again. Obelisk's own installer
never touches the game folder — see `apps/desktop/src/main/mods/modInstaller.ts`.

By hand, equivalently: copy the `obelisk-clean-spectator` folder (the one
containing `game\`) to:

```
C:\Users\<you>\Games\Age of Mythology Retold\<steam id>\mods\local\
```

Either way, restart the game. The mod appears in **Mods → Mod Manager** and
local mods are enabled by default. Disable or delete it there to get the stock
spectator UI back.

## After a game patch

Nothing, usually: the next build re-extracts the stock files from the
patched `UI.bar` and re-applies the diffs, which tolerate the edited
passages moving within the file. If the game changed one of those passages
the build fails naming the hunk; then:

```
node tools/bar/barextract.cjs "<game dir>\ui\UI.bar" out\xaml "HUD_(MouseResources|Spectator1v1|SpectatorBase)\.xaml$"
```

re-apply the `Obelisk mod:` edits by hand — each is marked by a comment;
only the `MenusPanel` one is more than an attribute change — into
`game\ui_myth\Content\InGame\`, and regenerate the diffs:

```
node tools/assets/build-mod.cjs "<game dir>" --make-patches
```

Editing the mod works the same way: change the generated files under
`game\`, run `--make-patches`, commit `patches/`.

## Sync the installed copy

The playable copy lives in the user profile `mods\local\` folder (see
Install); after editing files here, press **Update** in Obelisk's mod panel —
it clears the installed folder before copying, so files this repo copy no
longer ships cannot linger and keep loading. Copying by hand works too, but
then the stale files are yours to delete.
