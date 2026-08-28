# Streaming with OBS

Obelisk renders the same overlay two ways:

1. **In-game overlay window** — a transparent, click-through window floating
   over the game. Good for playing/observing locally.
2. **OBS browser source** — the overlay served over loopback HTTP. This is the
   right choice for broadcasting, and it is unaffected by game fullscreen mode.

## Browser source setup

1. Start Obelisk. In **Layout & OBS**, click **Copy URL** (default
   `http://127.0.0.1:37401/overlay`).
2. In OBS: **Sources → + → Browser**.
3. Paste the URL. Set **Width 1920**, **Height 1080** (match your canvas).
4. Leave "Shutdown source when not visible" **off** so it stays connected.
5. Position the source at the top of your scene.

The page has a transparent background, so it composites over your game capture
with no extra work. It reconnects on its own if Obelisk restarts — the socket
retries every 1.5 s and a fresh connection immediately receives a full state
frame.

## Turn OFF "Capture Cursor" on your game source

Obelisk draws your mouse pointer into the overlay itself, so **untick "Capture
Cursor"** on the game capture (or display capture) source underneath it.

The reason is layering. OBS composites the pointer into whichever source
captures it — your game capture — and that source sits *below* the overlay in
the scene, so in the recording the pointer slides behind the bar, the unit
columns and the chart panel the moment it touches them. No scene ordering
fixes that: a capture's cursor cannot be lifted above a separate source above
it. Obelisk instead mirrors your pointer to the browser source 20 times a
second and paints the game's own arrow there, in the layer that is already on
top. It follows the game's cursor size, so it looks the same at 1080p and 4K.

Leaving OBS's cursor on as well shows both — one under the overlay and one
over it, a fraction of a second apart. The drawn pointer appears whenever your
mouse is over the game window, including menus and between matches, so nothing
is lost by turning the OBS one off.

## In-game overlay window

The transparent window is always-on-top and click-through, so it never steals
input from the game.

**The game must run in Windowed or Borderless mode.** Exclusive fullscreen
takes over the display and will paint over any external overlay — that's a
Windows compositing rule, not an Obelisk limitation. The OBS route above has no
such constraint.

To reposition it: **Layout & OBS → Edit overlay position** (or `Ctrl+Alt+E`).
The bar becomes draggable and shows a gold dashed border. Click **Lock overlay**
when you're happy; the position is saved and restored on next launch.

## Caster hotkeys

These work globally, so you can drive the overlay without alt-tabbing:

| Hotkey | Action |
| --- | --- |
| `Ctrl+Alt+1` | +1 series win, player 1 |
| `Ctrl+Alt+2` | +1 series win, player 2 |
| `Ctrl+Alt+0` | Reset series score |
| `Alt+T` | Swap which side each player is shown on (see note) |
| `Ctrl+Alt+E` | Toggle overlay edit mode |
| `Ctrl+Alt+H` | Show / hide overlay |

`Alt+T` is watched, not claimed: the memory helper notices the chord go by
and the keystroke still reaches whatever program has focus, so other tools
keep their own Alt+T bindings. That also means it only works while the
`Game memory` provider is running — under the mock simulation there is no
helper to watch for it. The other hotkeys are registered with Windows and
are exclusive to Obelisk while it runs.

## Pre-broadcast checklist

1. **Players tab** — names, gods, colors. Hit **Fetch stats** for ELO/winrate,
   or type them in manually (manual always wins over fetched).
2. **Series tab** — title and Bo-N.
3. **Provider tab** — `Game memory` for live data; `Mock simulation` is handy
   for dialling in your scene layout before anyone is actually playing.
4. **Diagnostics tab** — confirm tier is `live-full` before you go live.

## If live data isn't showing

Obelisk degrades in tiers rather than going blank:

| Tier | Meaning |
| --- | --- |
| `live-full` | Everything resolved. |
| `live-partial` | Attached, but some fields failed — those readouts collapse, the rest keep working. |
| `stats-only` | No live data. Names, gods, ELO, and series score still render, so the broadcast stays usable. |

Check the **Diagnostics** tab for the reason. The usual cause after a game
patch is stale offsets — see [calibration.md](calibration.md).
