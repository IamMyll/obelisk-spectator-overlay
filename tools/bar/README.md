# Retold .bar archive tools

Age of Mythology: Retold packs its assets into `.bar` archives (magic `ESPN`,
version 6 — the AoE3:DE lineage of the format). These scripts read the UTF-16
file table at the end of the archive.

**Two sizes per entry, and the order matters.** The table stores the
DECOMPRESSED size first and the STORED size second. Texture entries are stored
uncompressed, which is why the first version of these tools got away with
reading the first size and copying bytes. The `gameplay\*.xml.XMB` entries are
compressed: a 16-byte `alz4` header followed by one raw LZ4 block. Reading the
decompressed size from disk for those hands back the container plus whatever
follows it in the archive — which looks like a successful extraction and is
not. `barread.cjs` reads the stored size and runs `alz4.cjs` over it; plain
entries pass through untouched.

The overlay's resource/stat icons in
`apps/desktop/src/renderer/src/overlay/assets/` are extracted this way from
`game\ui\UITextureCache.bar` — by `tools/assets/extract-hud-icons.cjs`, which
runs before every build and holds the definitive `file → cache entry` table;
the files themselves are gitignored (see `tools/assets/README.md`). The
notes below record why each entry was chosen:

- `food/wood/gold/favor.png` ← `resources\in_game\res_<name>.dds` (the SMALL
  variants, which the game's own resource rows use; they are redrawn with
  heavier outlines for small display, so never substitute the `_large`
  versions: downscaled to pill size those go pale and unreadable)
- `villagers/military.png` ← `resources\spectator\icons\vs_civilian.dds` /
  `vs_military.dds` (the spectator power-bar's own icons; replaced the
  gold-monochrome `gamepad_quick_select` glyphs used at first)
- `pop.png` ← `resources\in_game\res_pop.dds` (64×64 BC3)
- `apm.png` ← `resources\front_end\Lobby\icon_inputmode_mouse.dds` (26×26
  base, 52×52 4K — the lobby's input-mode mouse, gold; the card's eAPM
  readout. The `glyphs\mouse\Icon_Mouse*.dds` set is the same mouse at
  85px with wide padding, for key-prompt use)
- `age_1..5.png` ← `resources\in_game\score_age_<n>.dds` (128×128 BC3, the
  scoreboard's age medallions — beware the same-named copies under
  `Gamepad_Radial_Menu\`, extract with pattern `"in_game.score_age_[0-9]"`)

The overlay icons ship at TWO densities, selected by the browser per
`devicePixelRatio` via `srcSet` (see `IconSet` in `overlay/theme.ts`):
`<name>.png` is the base `UITextureCache.bar` entry (1x — crisp at 1080p,
where the CSS box maps 1:1 to physical pixels and the 4K art would be
downscaled soft), and `<name>@2x.png` is the same entry from
**`UITextureCache4K.bar`**, which holds identical names at double the
resolution (`res_food.dds`: 64×64 vs 32×32; `vs_civilian.dds`: 40×34 vs
20×17 — crisp on high-DPI, where the base art would be upscaled blocky).
`res_pop.dds` is 64×64 in both caches, so `pop.png` has no `@2x`. When
adding an icon, extract BOTH variants.

## Usage

List entries (offset, sizes, flags, name), optionally filtered by regex:

```
node tools/bar/barlist.cjs "<game dir>\ui\UITextureCache.bar" "res_(food|wood|gold|favor)"
```

Extract matching entries (flattens paths into the output dir):

```
node tools/bar/barextract.cjs "<game dir>\ui\UITextureCache.bar" out\dds "res_panel"
```

`<game dir>` is the Steam install's `game` folder, e.g.
`C:\Program Files (x86)\Steam\steamapps\common\Age of Mythology Retold\game`.

## DDS → PNG

BC1/BC3 (and uncompressed RGBA) textures convert with the bundled decoder,
no external tool:

```
node tools/bar/dds2png.cjs out\dds out\png --linearize
```

**Always pass `--linearize` for overlay icons.** Retold samples UI textures
through an sRGB view and presents without re-encoding, so in-game the stored
bytes appear darker and more saturated; a browser shows raw bytes as-is,
which looks pale/washed out next to the game (this shipped once). The flag
bakes the transform into the PNG at 50% strength by default — the full
transfer proved too deep on the overlay's dark panels, and 0.5 is the
operator-approved tuning; pass `--linearize=1` for the exact in-game
rendering. Every icon in `overlay/assets/` is produced with the default.

## The game cursor

`cur_standard.cur` (from `ArtUI.bar`) is used two ways and has to be one
piece of art in both: as the overlay window's CSS `cursor:` value, which
Chromium decodes from the .cur itself, and as a drawn sprite in the OBS
browser source, where the pointer must be painted into the overlay layer to
appear above it in a recording (see `StreamCursor.tsx`). `<img>` needs an
ordinary raster, so the PNG beside it is generated rather than extracted
separately:

```
node tools/bar/cur2png.cjs apps/desktop/src/renderer/src/overlay/assets/cur_standard.cur \
  apps/desktop/src/renderer/src/overlay/assets/cur_standard.png
```

No `--linearize` here — the cursor is not a UITextureCache texture and the
CSS cursor renders the .cur's bytes as they are, so the sprite has to match
those, not the in-game transfer applied to UI textures.

BC7 (DXGI 98/99 — the top menu's `hud\top_*.dds` buttons, the minimap's
collapse/expand arrows, a few others) decodes natively too: `bc7.cjs` is a
transcription of the format's eight block modes from the Direct3D spec, so
no texconv step is needed. Windows' own WIC codec cannot open these files,
which is why the decoder exists.

## Format notes (reverse-engineered)

Header: `ESPN` magic (u32-aligned), u32 version = 6, u32 byte-order marker
`0x44332211`, zero padding; u64 file-table offset at `0x120`; first file data
begins at `0x130`.

File table: u32 root-name length, UTF-16 root name (e.g. `game\ui_myth\`),
u32 entry count, then per entry: u64 data offset, u32 size ×3 (all equal when
uncompressed), u32 name length, UTF-16 name, u32 flags (0 = stored).
