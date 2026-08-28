# App icon

```
npx electron tools/icon/make-icon.cjs build/icon-source.webp build --transparent=56
```

Regenerates `build/icon.png` (256×256) and `build/icon.ico` (16/24/32/48/64/
128/256) from the master art in `build/icon-source.webp`. Both are committed,
so a normal build needs nothing from this directory — re-run it only when the
artwork changes.

`--transparent` replaces the master's black field with alpha before anything is
resampled, so every size inherits the same cut (`black-to-alpha.cjs`, which
floods the near-black surround inward from the border and leaves the dark-metal
subject alone; 56 is the threshold picked by eye for this art). Keep the flag on
when regenerating: the committed icons are cut, and the icon wants the taskbar's
background rather than a black tile. The overlay's default tournament logo is
the same image — `apps/desktop/src/renderer/src/overlay/assets/logo_default.png`
is a copy of `build/icon.png`, so refresh it in the same pass.

**It runs under Electron, not node.** The master is a WebP and Node has no
decoder for one; Chromium has had one for years. A hidden window does the
decode and the resampling, which is why this needs no image dependency at all.

Two details worth keeping:

- **Downscaling halves repeatedly** rather than going straight to the target.
  One 360→16 `drawImage` aliases badly however good the smoothing hint is;
  successive halving is the thing browsers do well.
- **The ICO stores PNG blobs**, which Vista and later read at every size. The
  alternative — BMP entries with a separate AND mask — is hand-rolled alpha
  for no gain here.

`electron-builder.yml` names `build/icon.ico` explicitly for the exe, the NSIS
installer, the uninstaller and the installer header, rather than relying on
`buildResources` auto-detection: a renamed or missing icon should fail the
build, not quietly ship Electron's default atom.

The control window also sets the icon **in dev only** — a packaged build takes
it from the exe, but `electron-vite dev` runs Electron's own binary and would
otherwise show the atom while developing.
