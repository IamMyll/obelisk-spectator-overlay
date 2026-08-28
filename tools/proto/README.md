# Proto table extraction

Turns the game's own unit definitions into `protos/<name>.json` — the table
that gives the unit registry's per-proto counts a name and a price, and so
makes both a per-unit breakdown and an army value possible.

> The three tools here run automatically, in order, before every build:
> `pnpm extract:assets` (tools/assets/extract-all.cjs) locates the installed
> game and writes `protos/` from it. Nothing under `protos/` is committed —
> it is the game's own data and art, taken from the builder's own copy.
> The commands below are for running one step by hand.

```
node tools/proto/extract-protos.cjs "<game dir>" protos/retold-current.json
```

`<game dir>` is the Steam install's `game` folder, e.g.
`C:\Program Files (x86)\Steam\steamapps\common\Age of Mythology Retold\game`.

The source is `gameplay\proto.xml.XMB` inside `data\Data.bar`: an `alz4`
container (see `tools/bar`) holding Ensemble's binary XML, whose format is
documented at the top of `xmb.cjs`. On build 100.19.x it yields **1757 unit
definitions**, 500 of them tagged `MilitaryUnit` and 334 of those carrying a
cost. Each entry keeps its proto name, the game's own localised display name
(resolved from `strings\English\string_table.txt` in the same archive — a
UTF-8 file of `ID = "KEY" ; Str = "VALUE"` lines that the `displaynameid`
keys index into), resource cost, population count, and the non-`LogicalType`
half of its `unittype` taxonomy (`MilitaryUnit`, `AbstractInfantry`,
`Building`, …) — the `LogicalType*` tags are behaviour rules, ~25 per unit,
and say nothing about what a unit is.

Re-run it after a game patch. The costs are the game's own numbers, so this is
a regeneration rather than a re-derivation.

## The proto ID rule

The unit registry is proto-indexed — `count of proto N` is a `u32` at
`registry + N*0x10 + 8` (`docs/retold-findings.md`) — so a table is only useful
if its indices are the game's proto IDs. The numbering runs like this:

> 1. Every `<unit>` entry that carries **no `orderhint`** attribute, in file
>    order.
> 2. **Five IDs the file cannot account for**, immediately before the Japanese
>    roster. Origin unknown; the offset is measured, not derived.
> 3. **Five entries after that roster take no ID**, paying the shift back.
> 4. **One unused ID** at the seam (1469).
> 5. Then the 288 order-hinted entries, **appended** — IDs **1470..1757**,
>    sorted by `orderhint` **ascending** and then file order. The whole Aztec
>    roster lives here, plus the post-launch Greek and Norse myth units.
>
> (`orderhintinsert`, carried by exactly one entry, stays in place and is
> numbered with the first run. The name says insert, not append.)

Raw file position is therefore wrong three different ways: it drifts by a
*growing* amount inside the first run wherever an order-hinted entry sits — +2
by `VillagerGreek`, +9 by `VillagerAtlantean`, +24 by the trees — it is a flat
+5 across the Japanese roster, and it is wrong by hundreds for the appended
block. That the first drift *grows* is what gave the rule away: a fixed offset
would mean a renumbering, a scattered mismatch a different ordering entirely.

**How it was confirmed.** Live unit registries were dumped
(`obelisk-helper --unit-counts --abstract`) and decoded with the rule:

| Source | Anchors |
| --- | --- |
| Greek vs Atlantean replay | `VillagerGreek` 54, `Hoplite` 58, `Toxotes` 59, `VillagerAtlantean` 251, `VillagerAtlanteanHero` 252, `Oracle` 254, `Boar` 531, `Deer` 537, `TreeMarsh` 567, `TreeOak` 568, `TreeOlive` 571 |
| Norse vs Aztec replay | `VillagerNorse`, `VillagerDwarf`, `Hersir`, `Berserk`, `ThrowingAxeman`; and in the appended block `VillagerAztec` 1527, `QuimichinSpy` 1529, `TlamanihSpearman` 1530, `TequihuaArcher` 1531, `WarriorPriest` 1538, `Maquizcoatl` 1551, `LargeScorpion` 1563, `Calpulli` 1572, `WarHut` 1576, `Tapir` 1653, `Turkey` 1655, `TreePalmMexican` 1657, `TreeYucca` 1659 |
| Editor spawns | `Hamadryad` 1483 — which fixed the block's direction — plus `ChuKoNu` 953, `QiLin` 977, `VillagerJapanese` 1308, `Samurai` 1313, `Onmyoji` 1325, `Kitsune` 1327, `Oni` 1335 |
| Earlier, separately | `VillagerDwarf` 179 (Norse), `Kuafu` 945 / `KuafuHero` 946 (Chinese) |

**The editor is the fastest instrument here.** Spawning a chosen unit and
reading the registry back beats waiting for a replay that happens to contain
one, and spawning several at *distinct counts* identifies every ID in a single
dump. Both remaining corrections — the block's direction and the Japanese
shift — were found that way after two replays had missed them.

More telling than the anchors: each player's *entire* inventory reads as a
coherent civilisation and a coherent build order. A Greek with 30 villagers, 7
hoplites, a Minotaur and two relics; an Atlantean with 17 citizens, 7 hero
citizens, 3 oracles and Promethean offspring; a Norse with 11 villagers, 6
dwarves, 5 hersirs and a longhouse; an Aztec with 19 villagers, 15 turkeys, 2
calpulli, 2 war huts, 3 spearmen and a warrior priest — on a map whose Gaia
holds 891 `TreePalmMexican` and 861 `TreeYucca`. A wrong mapping produces none
of that.

The anchors are pinned in `apps/desktop/test/protoTableLoader.test.ts`, so a
regeneration that moves any of them fails the build — wrong names still look
like names, so this would be a silent failure otherwise.

Re-confirm after a patch that adds or removes units.

## What is still open

**Where the five extra IDs come from.** The Japanese shift is measured, not
explained. Five IDs the game has and `proto.xml` does not sit immediately
before the Japanese roster. They are not order-hinted entries — there are none
in that range — and not a merge of `aotg_proto.xml`, which holds 37 units.

**Which five entries pay it back.** Since the appended block starts at 1470 and
a monotonic sequence cannot shift and unshift, five entries after the roster
must take no ID. The extractor assumes the five directly after it, which land
on Japanese scenery — a barrel, two flags, a prop sword, a miniature shrine.
Nothing a player owns, so the composition strip and army value are correct
either way; if the truth is five other entries in that tail, only scenery is
mislabelled. Bisecting it needs editor spawns between `Oni` (1335) and the
seam, which are mostly props and VFX.

**Abstract types.** The 5000+ zone of the registry is the abstract-type/tag
system, where one entry (`AbstractFishingShip` and friends) covers every
civilisation's variant of a unit. `gameplay\abstract_unit_types.xml` holds only
the 137 `LogicalType*` rules, and no ordering derived from it, from proto.xml
first-appearance order, or from the two combined puts the abstract fishing-ship
list at the empirically known 5001 — so those IDs look like registration-order
artefacts rather than a data-file order. Obelisk does not need them: army value
and the per-unit breakdown are concrete protos, and the 5000+ zone is filtered
out of unit counts precisely because it double-counts.

## The upgrade techs

The same extraction also pulls the tracked upgrade lines from
`gameplay\techtree.xml.XMB` into the table's `upgrades` array — 31 techs:

- The three armory lines (weapons, armor, shields) × three tiers × **two
  parallel sets**: the shared Copper/Bronze/Iron set, and the Aztec set
  (Flint/Jade/Obsidian weapons, Feathered/Ceremonial/Sacred armor and
  shields), which carries identical per-tier effects under different names
  and art — plus a **fourth tier only Thor's armory reaches**: Dwarven
  Weapons, Meteoric Iron Armor, Dragonscale Shields (239–241).
- **Ballistics** (693), the armory's single-tier line.
- The three economy lines, one shared set each: gold
  (Pickaxe/ShaftMine/Quarry, 661–663), wood (HandAxe/BowSaw/Carpenters,
  658–660) and farm (Plow/Irrigation/FloodControl, 655–657).

The icon tool ships their art alongside the unit icons, keyed by tech name in
`index.json`'s `techs` map.

## The researchable techs

The same pass also writes a `researches` array: **every tech a player can
put in a queue** — 516 on this build — for the overlay's queue column. The
rule is the game's own data, not a hand-kept list: a positive
`researchpoints` (the research time in seconds at base speed), a
`displaynameid` and an `icon`. That takes in the armory and economy lines
above, the unit-line upgrades (Medium/Heavy/Champion Infantry), god techs
and the age-ups (`ClassicalAgeAthena` is 60 research points), and leaves
out relic techs, god-power backing techs and the hidden system techs, none
of which has a research time. Each entry carries the id under the tech id
rule below, the localised name, the icon path, `researchPoints` and the
cost; the icon tool extracts the art for all of them.

Each entry's `index` is the game's own tech id under **the tech id rule**,
the proto rule's simpler sibling:

> 1. `techtree.xml` `<tech>` entries with **no `orderhint`**, in file order —
>    ids 0..506 on build 100.19.x.
> 2. The 389 order-hinted entries **appended**, sorted by hint ascending and
>    then file order — ids 507..895. The whole Aztec armory set lives here
>    (833–841).
> 3. `aotg_techtree.techtree`'s 559 entries appended after those — ids
>    896..1454. Nothing tracked lives there.
>
> No seam gap, no unexplained shift: the runs account for every id.

The suspicion that file position was wrong proved right — the shared armory
sits at ids 380–388, not its file positions 683–691. The rule was **verified
exactly** rather than sampled: the `kbTechGetStatus` decompile (see "Tech
status — the accessor decoded" in `docs/retold-findings.md`) surfaced the
game's own id-ordered tech name table, and reading all 1455 entries from a
live process matched the rule's prediction on every id. Nine anchors across
all three regions (208–210, 352–360, 380–390, 833–841) are pinned in
`apps/desktop/test/protoTableLoader.test.ts` so a regeneration that moves
one fails the build.

## Unit icons

```
node tools/proto/extract-icons.cjs "<game dir>" protos/retold-current.json protos/icons
```

`proto.xml` gives each unit an icon path
(`resources\greek\player_color\units\hoplite_icon.png`); the art is in
`ui\UITextureCache.bar` under the same path with a `.dds` extension, 128×128
BC3. The tool pulls the ones the overlay can show (units, not buildings),
downscales them to 64×64 and writes PNGs named after the source art — a second,
unrelated art with the same basename (the Atlantean Oracle unit and a Greek
`technologies/oracle_icon`; two civs' harpies) gets its parent folders as a
prefix instead of overwriting the first — plus an `index.json` mapping proto
id → file. Age-up techs take the MINOR GOD's portrait (`minor_gods/<god>_icon`)
in place of the generic age icon the tech tree lists, as the game's own button
does.

**496 of the 500 military protos have an icon**, in 543 files and about 5 MB —
against roughly 10 MB at native size. 64px is chosen to stay crisp at the 32px
the strip draws them at, even on a 2× display.

The downscale is an alpha-weighted box filter in linear light. Both halves of
that matter: these icons are player-coloured cutouts on transparency, so
averaging in gamma space darkens their edges and averaging without alpha
weighting drags transparent black into every edge pixel, leaving a grey halo.

Icons are served by the local HTTP server at `/unit-icons/<file>` rather than
bundled into the renderer, because they belong to the proto table — a per-build
data file the user can replace after a patch. `%APPDATA%\obelisk\protos\icons`
overrides the shipped set, and the loader takes the icons sitting beside
whichever table it loaded, so a replacement table never pairs new ids with the
old build's art.

## Localised names

```
node tools/proto/extract-strings.cjs "<game dir>" protos/retold-current.json protos/strings
```

The overlay's language setting (Layout tab; `layout.language`, `auto` follows
the system) picks which of the game's 27 string tables its unit, technology
and relic names come from. The table records the string-table KEYS behind its
English (`displayName`, `rolloverId`), and this tool resolves them in every
`strings\<Language>\string_table.txt` in Data.bar, writing one
`protos/strings/<code>.json` per language — units by proto id, techs by name,
text only (~170 KB each). The app merges the chosen language's file over the
table at request time (`ProtoTableLoader.clientTableFor`); a language with no
file, or an entity a language lacks, keeps its English. Re-run it alongside
`extract-protos.cjs` after a patch. The overlay's own copy (tooltips, chart
tabs, status text) lives in `packages/shared/src/i18n/messages/<code>.ts`,
machine-drafted for every language but English and marked for review.
