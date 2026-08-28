# overlay/assets — generated, not committed

Everything in this folder besides this file is extracted from the local Age
of Mythology: Retold install by `tools/assets/extract-hud-icons.cjs`, run by
`pnpm extract:assets` (and so by `pnpm build` and `pnpm dev`). The files are
gitignored: the art is Microsoft's and is not redistributed here.

The renderer imports them by name (`theme.ts`, `ChartPanel.tsx`,
`SpectatorPlayerCard.tsx`, `gameCursor.ts`, `StreamCursor.tsx`). To add an
icon, add a row to the table in `extract-hud-icons.cjs` — a file dropped in
here by hand is ignored and overwritten by the next extraction. See
`tools/assets/README.md`.
