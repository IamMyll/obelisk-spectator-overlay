# Game-derived assets

Obelisk draws the game's own art — resource, age and stat icons on the
overlay, the unit and technology icons in the composition strips and queue,
the mouse cursor — and prices armies from the game's own unit table. None of
it lives in this repository. **Age of Mythology: Retold**, its data and its
art are Microsoft's; every build extracts what it needs from the builder's
own installed copy of the game, and the results are gitignored.

```
pnpm extract:assets                 # what `pnpm build` and `pnpm dev` run first
node tools/assets/extract-all.cjs --force
```

`extract-all.cjs` finds the game (`find-game.cjs`: `OBELISK_GAME_DIR`, else
every Steam library in `libraryfolders.vdf` via the Steam registry keys) and
runs the four extractions:

| Output | Tool | Source |
| --- | --- | --- |
| `protos/retold-current.json` | `tools/proto/extract-protos.cjs` | `data\Data.bar` → `gameplay\proto.xml.XMB`, `techtree.xml.XMB` |
| `protos/strings/<lang>.json` | `tools/proto/extract-strings.cjs` | `data\Data.bar` → `strings\<Language>\string_table.txt` |
| `protos/icons/*.png` + `index.json` | `tools/proto/extract-icons.cjs` | `ui\UITextureCache.bar` |
| `apps/desktop/src/renderer/src/overlay/assets/*` | `tools/assets/extract-hud-icons.cjs` | `ui\UITextureCache.bar`, `ui\UITextureCache4K.bar`, `art\ArtUI.bar` |
| `mod/obelisk-clean-spectator/game/**` | `tools/assets/build-mod.cjs` | `ui\UI.bar` + the committed `patches/` |

A stamp (`protos/.extracted.json`) records the archives' sizes and mtimes
and the extraction tools' own; an unchanged game with every output present
is skipped, so a routine build pays nothing. A game patch, or an edit to any
extraction tool, re-extracts on the next build. `--force` re-extracts
regardless.

`extract-hud-icons.cjs` is the whole provenance of the overlay's HUD art:
one table of `file → cache entry → densities`. Adding an icon means adding a
row there, not dropping a file into the assets folder — anything placed
there by hand is ignored by git and overwritten by the next extraction.

The packaged app still ships `protos/` as a resource (electron-builder.yml)
so that the overlay works without the game's archives at runtime; the point
of this step is that the *repository* redistributes nothing.

## Trademarks

Age of Mythology: Retold is a trademark of Microsoft Corporation. Obelisk is
an unofficial community tool and is not affiliated with, sponsored by, or
endorsed by Microsoft, Xbox Game Studios, World's Edge or Forgotten Empires.
