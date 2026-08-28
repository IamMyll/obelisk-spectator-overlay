# Retold calibration — findings so far

Working notes for calibrating Age of Mythology: Retold. Records what is
established, what has been **dis**proved, and what to try next, so the next
session does not repeat the dead ends.

Target: `AoMRT_s.exe`, build `100.19.17020.0`. All work done in **observer /
replay** mode, paused, reading memory read-only from the host.

---

## Confirmed

**The per-player object also carries name, color, and (probably) god — plus a
static match clock.** All found in one session against a Kronos-vs-Odin replay
("boreas_test2" vs "Visby", AI):

| Field | Where | Notes |
| --- | --- | --- |
| name | `+0xE8` of the per-player object, **pointer** to UTF-16 | Second copy at `+0x100`. Not SSO-inline even for short names ("Visby" was behind the pointer). The `deref` field option exists for exactly this. |
| color | `+0xAC`, `u32` ARGB (`0xAARRGGBB`) | Mirrored at `+0xB4`. Player 1 `0xFF3232FF` (Retold default blue), player 2 `0xFFFF0000` (red), Gaia `0xFF774538` (brown). |
| god | `+0x638`, `u32` ID — **CONFIRMED, 13 data points** | A 12-player replay with all twelve classic gods ground-truthed every ID: Greek 1–3 (Zeus, Hades, Poseidon), Egyptian 4–6 (Ra, Isis, Set), Norse 7–9 (Thor, Odin, Loki), Atlantean 10–12 (Kronos, Oranos, Gaia); Mother Nature reads 13. The two entries from the first replay (8=Odin, 10=Kronos) re-confirmed. **Freyr and the Chinese gods remain unobserved** — likely 14+ but not assumed; the config maps only observed IDs and unmapped ones read as errors. One oddity: an earlier replay's Gaia-player row read 7 — scenario-dependent leftover, irrelevant since that row is dropped. |
| match clock | `AoMRT_s.exe+0x5496BF8`, `u32` seconds, **module static** | No pointer chain to break. Two-point scan-and-refine against the HUD clock (237 → 245). AoB-anchored to the game's own `movsxd r8, dword [rip+clock]` read. A twin static sits `0x84` later. `f64` seconds is disproved (0 candidates); `f32` and ms encodings were never this clean. |
| score | `+0x6FC` of the per-player object, `u32` (copy at `+0x718`) | Verified exactly against the scoreboard for both players of one replay (2816/2525), with both copies agreeing in dumps from a second replay. **The array route was tried first and RETRACTED**: the score also lives in a player-indexed stride-`0x18` array (total `+0x0` = comp `+0x4` + comp `+0x8`), but the 2-hop static chain to it **died on the very next replay** (its final slot went null — which also exposed that `resolve_chain` treated a null deref as address `0x0`; fixed). Anchoring the array's descriptor by its stat-ID field was then tested and **disproved**: the ID is a per-match index (`0xBEC` one match, `0x223` the next), and `--find-path` roots do not repeat across worlds. The lesson, again: in Retold, prefer fields on vtable-anchored objects over any chain into per-match heap structures. |

*The god-name hunt's negative results, for the record: the god is not a small
int (≤40) anywhere in the object's first `0x1000`; god names are not reachable
as strings within two pointer hops of the player object; "Kronos"/"Odin" are
not inline in the object; the bare god-name strings in proto data are
SSO-inline wstring buffers of tech/sound records, and a god-name table walk at
the first plausible stride found a string hash-map, not a civ table.*

**The player record struct.** Resources are `u32` — not floats — laid out
contiguously:

| Field | Offset |
| --- | --- |
| food | `+0x9C` |
| wood | `+0xA0` |
| gold | `+0xA4` |
| favor | `+0xA8` |

Verified against the HUD in two different matches, for two different players,
and across a game restart (boreas_test2 367/47/140/27; Visby 81/190/70/4;
boreas_test2 242/62/26/15 after restart). This is the single most solid thing we
have.

**Population**, confirmed on two independent matches (13/35 in the 4-player
replay, 9/15 in the 2-player):

| Field | Offset |
| --- | --- |
| population | `+0x84` |
| population cap | `+0x88` |

**`+0x94` is villager POPULATION — not a villager count, and not villagers plus
fishing ships.** Fishing ships do not contribute at all. Confirmed by the
operator, who supplied the governing game rule: **Atlantean villagers cost 2
population each**, so five of them read 10.

The disproof of the old formula is one clean case. With the registry
independently confirming the player's whole inventory, the Atlantean player has
**5 citizens and 3 fishing ships** — and `+0x94` reads **10**. No sum of 5 and 3
gives 10.

| Player | villagers | fishing ships | `+0x94` | villager pop | old "villagers + ships" |
| --- | --- | --- | --- | --- | --- |
| Atlantean | 5 citizens (2 pop each) | 3 | **10** | 5 × 2 = 10 ✓ | 8 ✗ |
| Norse | 8 gatherers + 1 dwarf (1 pop each) | 0 | **9** | 9 ✓ | 9 ✓ |

It also re-explains the observation that originally established the wrong
formula. The player reported as having "5 villagers and 5 fishing ships" while
displaying 10 was **Atlantean**: that 10 was 5 × 2, and the five fishing ships
contributed nothing. The old reading survived only because 5 + 5 and 5 × 2 happen
to give the same answer — a coincidence in the one sample it was built on.

The same weighting resolves population, which had never quite added up. `+0x84`
reads 16 for the Atlantean against 11 units; at 2 per citizen,
5 × 2 + 3 oracles + 3 fishing ships = 16 ✓. For the Norse, `+0x84` reads 11
against 8 gatherers + 1 dwarf + 1 berserk, consistent with a 2-population
berserk and free ox carts. **So population is unit-weighted too, and neither
`+0x84` nor `+0x94` can be turned into a unit count without the per-proto
population costs.** For counting units, use the registry, which is exact.

Note the earlier appeal to `cStatTypeEconomicUnitHighNoFishingShip` as
corroboration for the old formula. It was not evidence either way: the existence
of a "no fishing ship" variant says such a distinction exists *somewhere*, not
which variant `+0x94` is. A string merely *consistent* with a hypothesis was
treated as support for it.

Obelisk maps this to the `villagers` field because the overlay mirrors the game's
own HUD, which shows this number under a villager icon. **It is a population
figure, not a headcount** — mirror it, never compute with it.

**Careful reading the 2-player observer HUD:** it shows two groups — the left
group is player 1 (blue), the right group is player 2 (red) — and packs each
player into a 2x2 grid that reads **column-major** (food, wood down the left;
gold, favor down the right), not row-major. Reading it row-major swaps wood and
gold and makes correct memory look wrong.

**A static route to that record**, found by forward search:

```
AoMRT_s.exe+0x53E5500 -> deref -> manager object -> +0x180 -> deref -> record
```

Wired up in `signatures/retold-draft.json`; resolves and reads correctly.

**Survives a full process restart.** Restarted the game and reloaded the same
replay: the record moved from `0x2D30EF59C20` to `0x2AD342A7740` — a completely
different heap — and the route still landed on it, matching the HUD exactly
(boreas_test2 242/62/26/15). So the route does not depend on any particular heap
arrangement.

**No match in progress is detectable, and fails safe.** With the game at the
menu with no replay loaded, `gameRoot` still resolves but the chain
deref-fails at `+0x180` — it does not return a stale record. So the overlay can
treat a chain deref-failure as "no match in progress" rather than an error
state, and there is no risk of it displaying last match's numbers over an empty
menu. Worth an explicit test case.

**Cleared on a different replay with a different player count.** Loaded a
2-player replay (the 4-player one had been used before) without restarting: the
route resolved to `0x2AD3256E3A0` and matched the HUD exactly (boreas_test2
253/162/104/1, pop 9/15). This is the test that killed the earlier four-hop
chain, so the route has now passed both a heap teardown and a change of match
shape. It is the best-tested thing we have after the struct offsets.

**An all-player score array.** Stride `0x18`, index 0 = Gaia/aggregate,
indices 1..N = players in player order:

| Offset | Meaning |
| --- | --- |
| `+0x0` | total score |
| `+0x4` | component A (economy?) |
| `+0x8` | component B (military?) |
| `+0x14` | total score again |

`+0x4` + `+0x8` == `+0x0` for every player, checked across all four. **No
usable path to it**: it sits mid-buffer and the 307 pointers into it target
assorted offsets rather than its base, so exact-match forward search cannot
reach it. Not wired up.

**It is indexed by player number**, which solves labelling for this structure.
Re-located in the 4-player replay by scanning for the distinctive score tuple
(4788/4066/3936/3731) and clustering — two instances, identical layout — the
records read in player-number order with Gaia at index 0:

| Index | Player | Total | A | B |
| --- | --- | --- | --- | --- |
| 1 | boreas_test2 (P1) | 4788 | 2918 | 1870 |
| 2 | Visby (P2) | 3936 | 2511 | 1425 |
| 3 | Alexandria (P3) | 3731 | 2560 | 1171 |
| 4 | Troy (P4) | 4066 | 2691 | 1375 |

Scanning a distinctive multi-value tuple and clustering is by far the fastest
way to re-find this array in a new session. The memory on either side of it is
unrelated (0x20-stride blocks and a timestamp list), so no economy data hides
next to it.

**The record's class identity.** `+0x0` of the record holds
`AoMRT_s.exe+0x4789AF0`. Its first eight qwords are all pointers into `.text`,
so it is a vtable — one that simply has no RTTI. Being module-relative it is a
*constant*, which makes it a far better anchor than any heap offset.

**Finding every player record by vtable.** Scanning all of memory for slots
holding that vtable (`--find-refs 0x<vtable>`, taking the hits where it sits at
`+0x0` of the pointed-at object) enumerates every instance of the class. In the
2-player replay that returned three records:

| Record | food/wood/gold/favor | pop | Who |
| --- | --- | --- | --- |
| `0x2AD154A75A0` | 72 / 100 / 50 / 0 | 8/15 | Lycopolis |
| `0x2AD2F2BBC60` | 253 / 162 / 104 / 1 | 9/15 | boreas_test2 |
| `0x2AD3256E3A0` | 253 / 162 / 104 / 1 | 9/15 | boreas_test2 (route target) |

That is one record per HUD panel plus one for the viewed player. **This is a
better anchoring strategy than the pointer chain**: it depends only on a
module-relative constant, it reaches *all* displayed players rather than one,
and it is immune to the registration-order problem. The cost is a full memory
scan (~4 GB, several seconds), but records are stable within a match, so an
overlay would scan once at match start and cache the addresses.

**Implemented** as the `vtable-scan` binding kind. The config names a signature
resolving to the vtable *address* (`playerRecordVtable`, module offset
`0x4789AF0`); the helper sweeps for slots holding that value, treats each as a
record base, and drops records whose declared field values are identical — which
is what collapses "one record per HUD panel plus one for the current view" down
to one entry per player. Both players now reach the overlay.

Two costs worth knowing. The sweep takes seconds, so it runs on `scan` and is
cached for the match; it re-sweeps only when none of the cached records still
read, which is what a match ending looks like. And **slot numbers are assigned
in address order**, which is stable within a match but arbitrary across matches:
the record carries no player index we could find, so a slot is a handle, not the
game's player number. Names and colours have to be assigned per slot by hand.

**Which part of the record is the player, and which is the widget.** Diffing
the two boreas_test2 records (same player, different panels) against Lycopolis
separates them cleanly:

- `+0x00`–`+0x70` — per-panel UI state: the vtable, then seven pointers to
  child widgets. Differs between the two records of the *same* player, so it is
  presentation, not data. Also `+0xB0`, `+0xE8`, `+0xFC`.
- `+0x84`–`+0xE0` — the player's data. Byte-identical between the two
  boreas_test2 records and different for Lycopolis.

**Still open: telling records apart.** A viewed-player index *does* exist and
can be found reliably by scan-and-refine across observer view switches — scan
for the current player number, switch the "Viewing:" dropdown, refine to the
new number. Four switches (Troy 4 -> Visby 2 -> Alexandria 3 -> boreas_test2 1)
took 3.6 M candidates down to 5, one of which sat `0x18C` past the record base
and tracked every switch.

**But `+0x18C` is not a record field, and must not be used as one.** In the
next replay that offset held the high dword of a vtable pointer. The record
proper **ends at about `+0x100`**: from `+0x100` onward is a run of `0x50`-stride
child widget objects, each with its own vtable and a back-pointer to the
record. The index lives in one of those neighbouring allocations, so its
distance from the record is a property of that match's heap layout, not of the
type. (This also confirms the earlier `~0x100` size estimate, which had been
wrongly doubted.)

The lesson generalises the one below from routes to *offsets*: an offset
verified many times within a single match can still be outside the struct.
Only offsets re-verified in a **fresh match** belong in a config. The four
resource offsets, pop, pop cap and villagers have all passed that bar; this one
did not.

*A caution from the same run:* a module-relative static at RVA `0x5D1FF7C`
survived three refines (4, 2, 3) and looked like an ideal anchor — a global
holding the viewed player, needing no pointer chain. It failed on the fourth
switch. Three consecutive correct values were coincidence. Always spend the
extra refine.

`+0xC4` (boreas 1, Lycopolis 5), `+0xDC` and `+0xE0` are player-scoped but do not
match player numbers; they are probably civilisation or god attributes.

**~~`age` is `+0xDC`~~ — RETRACTED. Age is not in this record at all.**

`+0xDC` was fitted to two ages (Archaic 2, Classical 3) and shipped with
`bias: -2`. The Heroic check killed it. In a replay with a **Heroic** player and
an **Archaic** opponent:

| Offset | Archaic | Classical (replay A) | Heroic (replay B) | verdict |
| --- | --- | --- | --- | --- |
| `+0xDC` | 2 | 3 | **3** | not age — 2 and 3 collide |
| `+0xE0` | 8 | 10 | **10** | not age — same collision |

Ages 2 and 3 produce identical values, so neither field distinguishes them. The
config entry was removed.

**Then the whole record was searched, and nothing fits.** Scanning every 4-byte
offset in `+0x0..+0x100` across four records (two replays × {age 1, age 2} and
{age 1, age 3}) for a value that reads the same at age 1 in both replays *and*
steps linearly with the age gap returns **no candidate at all**. Age is not
stored in the HUD player record.

That is consistent with something already in this document: the `.rdata` property
table for this widget lists `VillagerAmount`, `IdleVillagerAmount`,
`PopulationAmount`, `MilitaryUnitsAmount`, and the four resources — **and no age
property**. The record backs the resource panel; the age indicator is a different
widget with different backing data.

**Three follow-up routes were tried and all came back negative**, with a Heroic
player and an Archaic opponent live on screen:

- *The record's child widgets.* The eight pointers at `+0x10..+0x70` were
  dereferenced and compared between the two players. They are the individual
  resource stat widgets — vtables and layout, no age.
- *The simulation-side player object, via its economy.* Scanning for the viewed
  player's food (22655) as `u32`, `f32` (±1) and `f64` (±1) finds **only the two
  HUD records**. Every other hit was isolated noise or unrelated float data with
  no resource block around it. This independently corroborates the older finding
  that the economy is reachable *only* through the HUD records.
- *The unit manager.* It is per-(player, world) and its parent is the world
  object, not a player object, so it offers no route to per-player attributes
  beyond unit counts.

**Why the usual method could not be applied — and the tool built to fix it.**
Age would normally fall to scan-and-refine: scan for the current value, let it
change, refine. But an age is a single digit. Scanning `u32 == 2` **stops at the
4 M candidate cap after 5 seconds**, having covered only part of memory, and
keeps whichever addresses it reached first. Refining that set then narrows
something that may never have contained the answer, while looking exactly like a
successful hunt.

`--scan-from` / `--scan-to` solve this. Pass one marks every aligned slot holding
the old value **in a bitmap** — one bit per slot, so the cost is fixed at
memory-size/32 no matter how common the value is — and pass two keeps only the
marked slots that now hold the new value. Measured on this build:

| | exact-value scan | differential scan |
| --- | --- | --- |
| `u32 == 2` | 4,000,000 (**capped, partial sweep**) | 6,531,687 marked, full sweep |
| time | 5 s (bailed early) | 6.5 s |
| state kept | 4 M addresses | 128 MB bitmap, fixed |

Validated against a known answer: capturing `22655` (the viewed player's food,
35 hits by exact scan) marks exactly **35** slots, matching to the same value
returns those **35**, and matching to a value nothing holds returns **0**.

**The recipe for age**, once a replay can be run across an age-up:

```
obelisk-helper --exe AoMRT_s.exe --scan-from 1 --type u32   # before, HUD age N
#   ... let the replay advance past the age-up ...
obelisk-helper --exe AoMRT_s.exe --scan-to 2 --type u32     # after,  HUD age N+1
#   ... survivors land in the normal session; --scan-next narrows further
```

Try both a 0-based and a 1-based reading of the HUD age, since the encoding is
unknown — that is two runs of pass two against the *same* captured bitmap, so it
costs one extra sweep rather than a whole re-capture. A second age-up then cuts
the survivors again through the ordinary `--scan-next`.

**First run of that recipe — a strong lead, not yet a finding.** With both
players in Archaic, three bitmaps were captured (age stored as 0, 1 or 2). One
player then advanced to Classical:

| encoding | candidates surviving |
| --- | --- |
| 0 → 1 | 14,205 |
| 1 → 2 | 5,101 |
| 2 → 3 | 1,240 |

Filtering those against the per-player unit managers — a per-player attribute
should live in a per-player object — leaves **five** addresses, all in the
`0 → 1` set, and all at `manager+0x10` or `manager+0x14` of the player who aged
up. Nothing survives that filter in the other two encodings, so **age is
0-based** (Archaic 0), and it lives beside the unit registry rather than in the
HUD record.

Reading those offsets on every manager narrows it further:

| | player A (Classical) | player B (Archaic) |
| --- | --- | --- |
| `+0x10` across the 3 worlds | 0, **1**, **1** | 0, 0, 0 |
| `+0x14` across the 3 worlds | 1, 1, 1 | 1, 1, 1 |

`+0x14` reads 1 for *everyone*, so it is not age. `+0x10` is 1 for the Classical
player and 0 for the Archaic one — **except in one world, where it reads 0 for
the Classical player too**.

That looked like each world carrying its own knowledge of a player's age. **The
second age-up disproved it.** With that player now in Heroic, `+0x10` read
`0, 0, 0` — it went *back* to zero — and the *other* player's `+0x10` read
`0, 0, 1` despite never ageing. Both offsets fluctuate independently of age, so
they are transient counters that happened to tick `0 → 1` during the first
observation window. Nothing was written to the config, which is the only reason
this cost nothing.

*The lesson: the manager-proximity filter selects for "per-player thing that
changed", and in a running game a great many per-player things change.
Plausible location plus one correct transition is still only two facts.*

**Where the hunt actually stands.** Both age-ups have been applied to all three
encodings by ordinary `--scan-next`:

| encoding | after age-up 1 | after age-up 2 |
| --- | --- | --- |
| 0-based (0→1→2) | 14,205 | **129** |
| 1-based (1→2→3) | 5,101 | **360** |
| offset-2 (2→3→4) | 1,240 | **63** |

All three survive, because *any* monotonically incrementing counter fits a
shifted sequence — which is exactly what the survivors turn out to be. Inspecting
the smallest set shows its members sitting at the `size` field of
`{ptr, size, capacity}` vectors that simply grew.

**The filter that breaks the deadlock costs one more replay step and no new
tooling: advance the replay *without* an age-up, then refine with the value
unchanged.** Every monotonic counter moves and is eliminated; age does not move
and survives. It is the inverse of the usual refine.

Applied, followed by a structural filter that drops candidates sitting at the
`size` field of a `{ptr, size, capacity}` vector (a heap pointer immediately
before, a capacity no smaller than the value immediately after):

| encoding | after 2 age-ups | after a quiet interval | after dropping vector sizes |
| --- | --- | --- | --- |
| 0-based | 129 | 57 | 53 |
| 1-based | 360 | 305 | **6** |
| offset-2 | 63 | 35 | 11 (9 of them one strided run) |

The 1-based set is the interesting one. None of its six members sits in an
obviously per-player structure, so **age is still not identified** — but the
search space is now small enough to finish.

**The step that finishes it: let the *other* player age up.** Age is per-player,
so the true field for player A must have a structural twin for player B. Capture
a bitmap on player B's current age value, match after they advance, and look for
a pair — one address holding A's age, one holding B's — at the same offset in two
objects of the same class. Nothing else in these candidate sets will have a twin
like that.

> **Practical constraint: candidate addresses die with the *match*, not merely
> with the process.** Loading a different replay in the same `AoMRT_s.exe`
> reallocates match state: the 305-candidate set collapsed to 3 on a replay
> change, and all three turned out to be `{ptr, size, capacity}` vector sizes
> that coincidentally still read 3. An age hunt has to be finished inside one
> match.

**A further negative, from a replay whose two players differed by one age**
(viewed player Heroic, opponent Classical — the cleanest possible diff). Every
`u32` in the first `0x200` of both players' unit managers was compared across
all three worlds, looking for a small value where the Heroic player reads exactly
one more than the Classical one. **No field qualifies.** Age is not in the unit
manager either.

**Status: solved for the viewed player, open for the rest — see the resolution
below.** Age is not in the HUD player record (whole record, three ages), not in
its child widgets, not in the unit manager, and not reachable from the economy.
Every differential candidate set inspected before the five-age ladder resolved to
vector `size` fields.

**The per-player-array hypothesis was tested, and it fails.** With one player in
Mythic and the other in Classical, bitmaps were captured for `4`, `2` and `0` and
intersected at every 4-byte stride up to `0x40`, in both directions — looking for
a table reading `[… viewed=4, opponent=2, empty, empty …]`. No stride is
selective: the bare pair yields tens of thousands of coincidences, and even
requiring two empty seats after the pair leaves **over a thousand** at every
stride. Ages are not in a contiguous player-indexed array, or not one with that
shape.

*Worth noting the bitmaps needed no new Rust for this — the `--scan-from` file
format is documented above and was parsed directly by a script, which is why the
hypothesis cost one experiment rather than a tool.*

**RESOLVED for the viewed player: age is `u32` at `+0x6C` of the widget whose
vtable is `AoMRT_s.exe+0x472EB28`, 0-based (Archaic 0 … Wonder 4).**

What finally worked was running the *whole* age ladder inside a single replay
rather than catching one transition. In a game where one player reached Wonder
Age, the chain was captured across seven pauses — five ages plus two deliberate
intervals where the replay advanced but nobody aged up:

| pause | viewed player | 0-based chain | 1-based chain |
|---|---|---|---|
| start | Archaic | 12,627,880 marked | 12,627,880 marked |
| age-up | Classical | 55,609 | 2,744 |
| age-up | Heroic | 417 | 147 |
| age-up | Mythic | 23 | 115 |
| *idle, no age-up* | Mythic | 18 | 114 |
| age-up | Wonder | **6** | 80 |
| *idle, opponent aged* | Wonder | **6** | — |

Both encodings were carried in parallel from the start, since it was not known
whether Archaic was 0 or 1; the 0-based chain converged and the 1-based one did
not. The two idle intervals matter as much as the age-ups: they are the only
step that discriminates an age from a counter that happens to increment.

**The step that identified it was the "Viewing:" dropdown, not more playback.**
With six survivors all reading `4` (Wonder), switching the observer view to the
opponent — then in Mythic — made exactly two of them read `3`. A field that
walks with one player's age-ups *and* reports another player's age on demand is
an age field; nothing else does both. The two are mirrors of the same value in
two widgets:

| object | vtable | age at | notes |
|---|---|---|---|
| `+0x0` holds vtable | `AoMRT_s.exe+0x472EB28` | `+0x6C` | **single instance in memory** — use this one |
| vtable-like ptr at `+0x60` | `AoMRT_s.exe+0x47802A0` | `+0x7C` | second mirror, no vtable at `+0x0` |

The first is directly usable by the existing `vtable-scan` machinery. Being a
module offset it survives heap teardown but **will move on the next game patch**,
so it wants an AoB anchor before it is relied on.

**This is the viewed player's age only.** Scanning for the vtable finds exactly
one instance, so there is no per-player widget array behind it — the value
follows the dropdown, exactly like the economy fields already documented above.

**PER-PLAYER AGE, RESOLVED: `u32` at `+0x20` of the object whose vtable is
`AoMRT_s.exe+0x46FA998`, with the player number at `+0x8`.** This is the field
the overlay wants — it is not view-dependent, and one instance exists per player:

| instance | `+0x8` player | `+0x20` age |
|---|---|---|
| `0x25A94389270` | 0 (Gaia) | 0 |
| `0x25A95B4A1B0` | 1 | 4 — Wonder |
| `0x25AB066D310` | 2 | 3 — Mythic |

A whole-memory scan for that vtable returns **exactly three objects** — no
per-world duplication for this class, unlike the unit managers. Encoding is the
same 0-based ladder as the HUD widget.

**How it was found, because the method generalises.** Four of the six ladder
survivors were view-*independent*: they tracked the viewed player's ages but did
not flip on the view switch. A separate chain for the opponent (`0 → 2 → 3`,
seeded from the same Archaic bitmap) left 594. No candidate from one set sat at a
consistent offset from any in the other — expected, since player records are
separate heap allocations. Proximity was never going to pair them; the *table*
had to be found instead.

So the search was inverted. For each of our four addresses, `--find-refs` with a
`0x1000` window yields every slot holding a pointer `P` with `P + delta` landing
on it. If that slot belongs to a player-indexed table, a neighbouring slot holds
another player's base `P2`, and `P2 + delta` must land on one of the opponent's
594. Scanning neighbours at ±0x40 around 451 such slots produced **four pairings
in two tables, each table confirmed by two independent deltas**:

| table slot | your object | delta | opponent object |
|---|---|---|---|
| `0x25A943173B8` | `0x25A95B4A1B0` | `+0x20`, `+0x908` | `0x25AB066D310` |
| `0x25AB3807668` | `0x25AB47128B0` | `+0x178`, `+0x198` | `0x25AB16D6B60` |

Both tables read `[Gaia, player 1, player 2]` at 8-byte stride. All eight
addresses read 4 for the Wonder player and 3 for the Mythic one. The first
table's objects carry a vtable at `+0x0` and their own player number at `+0x8`,
which makes them self-identifying and is why that one is used.

*The general lesson: when two players' fields cannot be paired by proximity,
pair them through the pointer table by requiring a **shared delta**. Two
independent deltas agreeing across the same slot pair is far stronger evidence
than any single value match, and it needs no further gameplay.*

Note this object also carries what look like player colours at `+0xAC`
(`0xFF3232FF` and `0xFFFF0000`) — unverified, but worth a look if the overlay
ever needs colours, which are currently assigned by hand.

*One pairing was claimed and retracted here.* `0x25AB4712A18` read `2` while the
opponent was in Heroic and sat `0x10` from a confirmed candidate, which looked
like a per-player table. It did not step to `3` when they reached Mythic. Two
numbers agreeing at one sample is not a structure — the same mistake, in a new
costume, as the `+0xDC` retraction below.

*Aside — a flaw this exposed in `--unit-counts`.* Its "largest total wins"
rule for picking the full simulation state is wrong: a player's own world
contains their **pending construction**, so it can hold *more* units than the
true state. In this match the three worlds held 801/800/800 units and the tool
labelled the 801 one authoritative, when that is exactly the signature of an
own-view. The unit counts are unaffected; only the world label is unreliable.

**The methodological point, which cost two wrong answers in a row here.** First
`+0xCC` was named "best fit" from a diff with *no* ground truth — it stepped the
wrong way. Then `+0xDC` was fitted to exactly two points and shipped. Two points
define a line through *any* pair of values; it takes a third to test one. A field
should not enter a config until it has been observed at more values than the
number of parameters being fitted.

**`+0x8C` is military population, not age.** It read 0 for an Atlantean with no
military and 2 for a Norse player with one berserk, and it makes that player's
population balance exactly: 10 economic + 2 military = 12 total. Now wired, as
the HUD struct's `military` field — the overlay's military pill had been reading
a field no config declared, so the stat never appeared at all. It remains the
weakest-evidenced field in the config (one match, two players), and unlike its
neighbours it is load-bearing: the overlay waits for every stat it draws before
showing the bar, so if this offset is wrong on some civ or game mode the symptom
is no overlay, not a wrong number.

**`+0x180` is an array slot, not a named field.** The manager object holds a
dense run of 8-byte-spaced pointers from at least `+0x168` to `+0x1F8`, and the
objects they point at have *different* vtables from each other. So the manager
is a registry of heterogeneous objects and `+0x180` merely means "whatever was
registered 4th". This is the likely mechanism behind every route that verified
once and then broke: registration order is not part of the type, so it can
shift with player count, map, or game mode.

The implication is that slots should be located **by identity, not by index** —
scan the run for the element whose `+0x0` equals the known vtable RVA, rather
than hard-coding `+0x180`. Obelisk's signature schema cannot currently express
that; it would need something like a `matchVtable` selector on a chain hop.

**Unit lists by type — the first simulation data reached, and the basis for
unit-count features.** Found by scan-and-refine on an observable count: with a
replay running, scan for the current number of a unit type, let the replay
advance until the count changes, refine. Fishing ships 3 -> 4 -> 5 took
2,140,794 candidates to 29.

The surviving structure is an **array of vectors**, entry stride `0x10`:

| Offset in entry | Meaning |
| --- | --- |
| `+0x0` | pointer to the element array |
| `+0x8` | **size** — the number of units of this type |
| `+0xC` | capacity |

Neighbouring entries read `(…,16,16)`, `(ptr,5,8)`, `(ptr,8,8)`, i.e. one entry
per unit type. **The count of any unit type is just that `size` field** — no
enumeration needed to display counts.

Dereferencing the size-5 vector gave exactly five 8-byte pointers followed by
stale data past the size boundary. Each points at a unit object:

| Offset | Meaning |
| --- | --- |
| `+0x0` | unit ID (sequential: 262927, 262931, 262935, 262940, 262942) |
| `+0x4` | **proto/type ID** — `293` for all five |
| `+0x8` / `+0xC` | position X / Z as `f32` (e.g. 298.5, 114.3) |

All five ships shared type ID `293` and had distinct positions.

**Confirmed per-player, with a decoded proto table.** *(Read with the later
correction: a census since showed only one player's units are instantiated at
all, so "per-player" may be an artifact of there being nothing else to see. The
proto table below is unaffected and has since been confirmed directly.)* A
20-unit entry was
matched against operator-supplied inventories for both players and reproduces
**player A's** composition across six categories while containing **none** of
player B's units (no ox carts, gatherers or berserk):

| proto | count | player A has |
| --- | --- | --- |
| 251 | 5 | 5 citizens |
| 254 | 3 | 3 oracles |
| 293 | 5 | 5 fishing ships |
| 308 | 1 | 1 dock |
| 318 | 1 | 1 town center |
| 348 | 2 | 2 houses |
| 554 | 3 | **unidentified** — see below |

Several of those counts are individually ambiguous, because player B's
inventory also contains groups of 5, 3, 2 and 1. The unambiguous anchors are
proto 293 (5 fishing ships — B has none) and this cross-check: a 10-unit entry
holds exactly `293×5 + 251×5`, i.e. fishing ships plus citizens, which equals
player A's `+0x94` economic-unit count of 10. Another 10-unit entry holds
`251×5 + 254×3 + 318×1 + 308×1`. **Every entry examined contains only player
A's units** — no gatherers, ox carts or berserk — which is what confirms the
per-player model.

Entries are **category subsets** of that player's units: a 20-unit entry, a
16-unit one (the same minus houses, dock and town centre), and the two 10-unit
ones above. Grouping such an entry by proto ID yields per-player unit
composition, which is the feature this line of work was for.

**Sentry tower is proto `321`, not `554`.** A pure 4-unit entry holds `321x4`,
matching player A's four sentry towers (each player starts with four at map
load). Proto `554` appears three times with map-load IDs (44/45/109) and
corresponds to nothing in the operator's inventory for player A — it predates
play and is **unidentified**. Do not trust building counts until it is.

**Some entries are pure per-proto lists** — `321x4` (towers), `293x5` (fishing
ships), `554x3`, `251x5` (citizens) — which is what makes "count units of type
N" a single `u32` read. Others are mixed category lists. Three *separate*
entries each hold the same `251x5` citizens, so a unit belongs to many lists at
once and entry count is not unit count.

Proto IDs for this build, player A (Kronos/Atlantean). Every one of that
player's 24 units is accounted for, which is what makes the table trustworthy
rather than a set of individually-ambiguous count matches:

| proto | count | unit |
| --- | --- | --- |
| 251 | 5 | citizen |
| 254 | 3 | oracle |
| 293 | 5 | fishing ship |
| 308 | 1 | dock |
| 318 | 1 | town centre |
| 321 | 4 | sentry tower |
| 348 | 2 | house |
| 554 | 3 | cow |
| | **24** | complete inventory |

Cows resolved the last anomaly: proto `554` carries map-load IDs (44/45/109)
because herdables are placed at map generation, and it was the group that made
earlier totals fail to balance. The 20-unit entry is this inventory minus the
four towers.

**Note the mundane failure mode this exposed.** Three separate identifications
were wrong or unconfirmed purely because the operator's unit list omitted
animals — not because the memory was misread. When decoding by count matching,
an incomplete inventory produces confident, wrong answers. Ask for *everything*
the player owns, herdables and starting objects included, before trusting a
mapping.

*(Superseded reading, kept as a warning:* this was first read as a global
array, on two bad arguments — entry sizes summing to 500+, which overcounts
because the lists overlap, and a view-switch test that only ruled out the
*viewed* player's array rather than a fixed one.)

**Detail behind the per-player conclusion.**
Switching the observer to the opponent (who has zero fishing ships) left the
entry at size 5 while the viewed record plainly changed, which rules out *the
viewed player's* array but **not** a fixed single-player one. Ground truth then
settled it. With player A on Kronos (5 citizens, 5 fishing ships, 3 oracles,
plus starting buildings) and player B on Odin (10 gatherers, 1 dwarf,
1 berserk), a 16-unit entry decomposed exactly as player A and nothing else:

| proto | count | player A's units |
| --- | --- | --- |
| 554 | 3 | starting buildings (IDs 44/45/109 — map-load creation) |
| 251 | 5 | citizens |
| 254 | 3 | oracles |
| 293 | 5 | fishing ships |

Two independent checks agree: A's `+0x94` economic-unit count is 10 (5 citizens
+ 5 fishing ships) and entries of size 10 exist; and it explains why the owner
search below found nothing — every unit in the sample shares one owner, so
there was never a split to find.

An earlier note here claimed the array was global. That was wrong. It rested on
summing entry sizes to 500+, which overcounts because the lists overlap, and on
reading the view-switch result as stronger than it was.

Ownership per unit may therefore be **implicit in which player's array a unit
appears in**, needing no owner field at all. Confirming that means locating a
second player's array — scan for a count only that player has (B's 10 gatherers
or 1 berserk) and refine as it changes.

**The lists overlap — a unit belongs to several of them.** Three different
entries all begin with the same unit pointer and share further elements. That
fits AoM's abstract-type system (the binary contains `AbstractFishingShip`),
the same categories `kbUnitQuery` filters on. Two consequences: entries are
keyed by *type or tag*, abstract types included; and **summing entry sizes
overcounts badly**, because one unit appears in many lists.

**~~Not indexed by proto ID.~~ Retracted — it *is* indexed by proto ID.** The
earlier negative came from sampling entries counted off a base that had itself
been guessed, so the entry numbers were meaningless. With the true base (below)
the indexing is exact and was confirmed *directly*, not by count matching:

- Entry **321** dereferences to exactly four unit objects, and all four read
  proto `321` at `+0x4` (the sentry towers, IDs 2/3/4/5).
- Entry **554** dereferences to exactly three, all reading proto `554`
  (the cows, IDs 44/45/109).

That is the test that should have been run the first time. Comparing an entry's
*size* against an expected count can be satisfied by coincidence; reading the
proto ID out of the elements themselves cannot.

Corroborating it, all eight populated low entries land on their known protos
with the right sizes:

| entry | size | unit |
| --- | --- | --- |
| 251 | 5 | citizen |
| 254 | 3 | oracle |
| 293 | 3 | fishing ship |
| 308 | 1 | dock |
| 318 | 1 | town centre |
| 321 | 4 | sentry tower |
| 348 | 1 | house |
| 554 | 3 | cow |

**So counting units of a type is a single `u32` read at `base + protoId*0x10 + 8`.**
That is the whole feature, and it needs no enumeration and no empirical
identification of which entry means what.

**The array has two zones.** Of 5246 entries only 97 are populated: the eight
concrete protos above, and 89 entries in the range **5000–5238**. The high zone
is the abstract-type/tag system (`AbstractFishingShip` and friends), which is
what makes the lists overlap — a unit appears under its proto *and* under every
abstract type it belongs to. This also reconciles the old `0x13890` offset:
`0x13890 / 0x10 = 5001`, an abstract type, whose size tracked fishing ships
because it *is* the abstract fishing-ship list. The offset was never wrong, only
misread as a proto entry.

**~~Still unresolved: the array base and extent.~~ Resolved.** The base is found
by the backward walk described above; the array is **5246 entries** (`0x147E0`
bytes), and the count is stored beside the pointer in the registry record, so it
can be read rather than inferred. The old base `0x25D15C1DC90` was a guess and
is what made the entry numbering arbitrary.

**~~Still unresolved: which entry means what.~~ Resolved** — the index *is* the
proto ID. See above.

**Still unresolved:**
- *The owner field.* Not found, and now tested properly against a **known
  two-owner sample**. A 16-unit entry was found holding five proto-293 units
  (one player's fishing ships) alongside eleven belonging to the other, so any
  owner field had to split 5/11. Checked and ruled out:
  - the common header — `+0x18` is `-1` and `+0x1C` is `258` on every unit.
    **This bullet is the error. `+0x1C` IS the owner field** — see "The owner
    field" below. It read `258` on every unit only because every unit in the
    sample belonged to player 1. An intermediate correction here noted that
    `+0x1C` also reads `260` and concluded it separated entity *kinds* rather
    than players; that was half right (the low byte is a kind code) and it
    stopped one byte short of the answer;
  - everything to `+0x80` — the objects are polymorphic and diverge past
    `+0x20`, so no uniform far offset exists;
  - `+0x10`, the header's only pointer — distinct per unit, so a component
    rather than an owner reference, and dereferencing it gives a near-empty
    block;
  - the unit ID at `+0x0` — its high 16 bits are `0` or `4`, but they split
    3/13 along *creation batch* (the `0` group has IDs 44/45/109, placed at map
    load), not by player.

  **Suggested experiment:** all of the above compared units of *different*
  protos, because each civilisation has its own. Run a replay where both
  players are the **same civilisation**, then compare two units of an identical
  proto owned by different players. Everything civ- and type-related is held
  constant and the owner should be the field that differs.

- *Entry semantics.* **Resolved for the low zone** (index = proto ID). The high
  zone, indices 5000–5238, is the abstract-type system; which abstract type each
  index is has not been decoded, and does not need to be for unit counts.

**A registry belongs to one player, not to whoever is being viewed.** Each unit
has *two* objects — a simulation one and a visual one whose position lags
slightly on moving units — so object counts run to roughly twice the unit count.
Which player a given registry serves is read from `+0x1C` on its units (see "The
owner field" below), never inferred from matching totals against a player record;
that inference is what the retraction below is about.

### ~~Only one player's units are instantiated~~ — RETRACTED

**This was wrong, and the cause was my own method.** Both players' units are in
memory the whole time, in **separate per-player registries**. The census that
"proved" otherwise scanned for the u64 `0x00000102_FFFFFFFF`, and the `0x0102`
half of that constant is *the owner field with player 1 in it*. The filter was
player-1-specific by construction, so it could never have returned player 2's
units — before or after any setting change. I then confirmed the negative by
checking only the sibling registry inside a single registry object, never asking
whether other registry objects existed.

**Every downstream conclusion from it is void**, including "a unit-count feature
can only ever show one player's units". Per-player unit counts *are* available.

The lesson is sharper than "verify negatives": a scan constant lifted from one
sample can silently encode the very property being tested. The header pair had
already shown variation (`260` on some entities) and I recorded that as an entity
*kind* difference without ever asking whether the other byte varied too.

### The owner field — found

`+0x1C` is the owner. It is a `u16` pair: **the high byte is the player number,
the low byte an entity-kind code** (`2` for units, `4` for the proto-873
entities).

| `+0x1C` | hex | player | kind |
| --- | --- | --- | --- |
| 257 | `0x0101` | 1 | under construction (see below) |
| 258 | `0x0102` | 1 | complete unit |
| 260 | `0x0104` | 1 | map feature (proto 873) |
| 514 | `0x0202` | 2 | complete unit |

**The kind byte, evidenced.** Player 1 has two registries that differ by exactly
one house: one lists two proto-348 units, the other one. The extra house
(ID 262939) reads `+0x1C` = `0x0101` while the settled one (ID 262929) reads
`0x0102` — same player, different kind. It appeared while the replay was briefly
unpaused, so "under construction" fits, though that specific label is inference
rather than ground truth. What *is* established is that the low byte separates
categories within one player, and that some registries include a category others
exclude.

Confirmed by exactly the controlled experiment this document proposed several
sessions ago — two units of an *identical* proto owned by different players, so
everything civilisation- and type-related is held constant. **Cows supply it for
free**, being a shared proto both players own:

| cows (proto 554) | IDs | `+0x1C` |
| --- | --- | --- |
| Atlantean | 44, 45, 109 | 258 (`0x0102`) |
| Norse | 46, 47 | 514 (`0x0202`) |

Same proto, same fields, only the owner differs. Sentry towers (proto 321, four
each) give a second instance of the same control.

This closes a question open since the first unit-system session. It was missed
because every earlier sample came from one player, which made a *player*
constant look like a *universal* one — the same failure that produced the
retraction above.

### Registries are per-player

Scanning for the registry record signature and keeping records with a sibling
exactly `0x18` later finds every registry object. In this match:

| registry array | low-zone contents |
| --- | --- |
| `0x2770D162A60`, `0x27710A2A880` | 251:5 254:3 293:3 308:1 318:1 321:4 348:1 **554:3** — Atlantean |
| `0x2772BEFDAF0`, `0x27731849EE0` | 178:9 179:1 180:3 183:1 308:1 316:1 321:4 **554:2** — Norse |
| `0x2770D11FDE0`, `0x27732201510`, `0x27731B077A0` | protos 310, 520–575 (574:111, 575:171) — Gaia/nature |

The cow counts alone identify the owners: 3 against 2, matching operator ground
truth exactly. Each player's registry appears **twice** with identical contents,
which lines up with each unit having two objects.

Norse protos decoded from the operator's inventory (8 gatherers, becoming 9 when
one completed during the test; 1 dwarf; 3 ox carts; 1 berserk; 2 cows):

| proto | count | unit |
| --- | --- | --- |
| 178 | 9 | gatherer |
| 179 | 1 | dwarf |
| 180 | 3 | ox cart |
| 183 | 1 | berserk |
| 316 | 1 | town centre (Norse) |
| 321 | 4 | sentry tower (shared proto) |
| 554 | 2 | cow (shared proto) |

`308` appears at 1 for *both* players, so it is not the Atlantean dock as
previously assumed — it is some shared building. Not yet identified; do not rely
on it.

> **So per-player unit counts are deliverable after all.** Locate the registry
> whose units carry the wanted player in `+0x1C`, then read
> `base + protoId*0x10 + 8`. The original "how many fishing ships does this
> player have" feature is back on.

### The unit manager — and how to find it without a pointer chain

Each registry is owned by a small object that names its player. Implemented as
`obelisk-helper --unit-counts`.

| Offset | Meaning |
| --- | --- |
| `+0x00` | u32 **player number** — 0 is Gaia/nature, 1..N the real players |
| `+0x20` | u32 units this player owns (`+0x24` capacity) |
| `+0x28` | u32 registry entries (= the proto count), then `-1` at `+0x2C` |
| `+0x30` | u32 registry capacity |
| `+0x38` | pointer to the proto-indexed registry |
| `+0x40` | a second registry of the same size follows |

`+0x0` is what finally solves **labelling** — which player a set of units belongs
to — a question open since the first session on this data.

**It is found by structure, not by any path.** Scan for the u64 `{entries, -1}`
at `+0x28`, step back `0x28`, then require: a player number ≤ 11, the capacity
and the second registry both agreeing on the size, and — the decisive test — a
populated entry whose elements really do carry that entry's index as their proto
ID. Thousands of vectors in memory are sized to the proto count; only the
registries survive the last check.

The validation had to be tightened once, and the bug is instructive. The first
version treated "could not read the element" as "nothing to verify, so accept",
and duly reported a **player 7 owning 4,283,624,192 units**. Unverifiable is not
the same as verified. Now a malformed entry rejects outright, an unreadable one
is skipped, and a registry is accepted only if something was positively
confirmed or it is genuinely empty. Regression tests cover each case.

### Why every player has three managers — solved

**There are three parallel world states: the true simulation, plus one per
player holding only what that player has seen.** Each world keeps its *own
object instances*, so a single logical unit exists as several distinct objects —
which is what the earlier "each unit has two objects" observation actually was.

The managers are held in **player-indexed tables**, one per world:

```
table + 0x00  u32 capacity (1024)
table + 0x08  u32 slot count (3 = Gaia + 2 players)
table + 0x10  manager for player 0 (Gaia)
table + 0x18  manager for player 1
table + 0x20  manager for player 2
```

| table | Gaia | player 1 | player 2 | what it is |
| --- | --- | --- | --- | --- |
| `0x2770FFCD3D0` | 735 | 21 | 22 | the true simulation state |
| `0x2772E812C50` | 194 | 21 | **0** | what player 1 has seen |
| `0x2763DEEF1B0` | 248 | **0** | 22 | what player 2 has seen |

Four independent lines of evidence, none of which relies on matching a single
number:

1. **Each view zeroes out the opponent** — exactly what fog of war does.
2. **The Gaia subsets are spatially separated and centred on the right base.**
   Player 1's units have centroid **(225, 115)** and its table's Gaia set
   **(198, 108)**; player 2's units **(81, 197)** against **(101, 180)**. Each
   player knows the scenery near *their own* base.
3. **The object sets are disjoint.** Comparing the tree lists (proto 575, 467 /
   171 / 133 objects), the three share **no object addresses at all**, while
   overlapping heavily by unit *ID*. Same logical trees, separate per-world
   instances.
4. **The slot index equals the player number the manager reports** at `+0x0`,
   independently, in all three tables.

**Use the table with the largest total.** A player's own world can only ever
hold a subset of what exists, so the full simulation state wins by a wide
margin (778 against 215 and 270 here). `--unit-counts` groups the managers into
their tables, labels each world, and marks the one to use.

*Known limitation of that heuristic:* in a later replay all three worlds held
**identical** totals (805 units each, same per-player counts). Every player could
evidently see everything, so there was nothing to choose between the tables —
the tool picked one arbitrarily and labelled the other two "partial world",
which is misleading. The counts are still correct whichever is chosen; only the
labels are meaningless in that case. Worth detecting and saying so explicitly.

This also explains the house discrepancy noted above: player 1's *own* world
lists two houses (including the `0x0101` one) while the true state lists one. A
player's world contains their pending construction; the simulation counts the
finished building. Read counts from the full simulation state and the two agree.

*An earlier version of this section said the distinction was unknown and "not
fog of war, since the empty ones stayed empty under `Revealed`". The reasoning
was wrong: `Revealed` uncovers terrain, not units, so it never populated the
opposing view — and the manager counts were identical under both settings
precisely because visibility does not change what the simulation instantiates.*

**`Map Visibility` is irrelevant — tested, both ways.** The setting was flipped
`Normal` → `Revealed` just before this discovery, which made it a plausible
cause. It is not. Flipping back to `Normal` (with a brief unpause to make it take
effect) and re-running the player-2 scan gives a **byte-for-byte identical**
result: 66 candidates, 22 distinct units, same protos, same counts.

| | Revealed | Normal |
| --- | --- | --- |
| player-2 scan hits | 66 | 66 |
| distinct units | 22 | 22 |
| protos | 178:9 179:1 180:3 183:1 308:1 316:1 321:4 554:2 | identical |

So both players' units are instantiated regardless of fog of war, and **the
overlay needs no visibility setting from the user.** Worth having tested rather
than assumed: a "set Map Visibility to Revealed" requirement would have been
documented, shipped and wrong.

**A static route to the unit array exists.** Walked and verified live:

```
AoMRT_s.exe+0x549EB20
  -> +0x0 -> +0x2A8 -> +0x90 -> +0x50 -> +0xB8   (a slot)
  -> deref -> owner object          (holds the array pointer at +0x38)
  -> +0x38 -> deref -> unit array base
  -> +0x13890 -> entry -> +0x8 = 5  (player A's fishing ships)
```

A second, independent route was also reported:
`AoMRT_s.exe+0x54E70D8` with offsets `["0x0","0xA0","0x2A0","0x218","0x1C8"]`.

Two things made this work after several failures. The array base had to be
found first (`--find-refs` with `--window 0x20000`, since nothing points within
`0x8000` of an entry — the entry sits `0x13890` into the array). And
`--find-path` had to be given a much larger `--max-nodes`: at the default it
silently truncated at depth 4 and reported "no path", which looks identical to
a genuine negative. **Raise `--max-nodes` before believing a no-path result.**

**Both routes FAILED the restart test — neither is usable.** After restarting
the game and reloading the same replay, path 1 broke at `+0x2A8` and path 2 at
`+0xA0`; in both cases the first hop still dereferenced, so the statics are
real but the objects behind them are not the same ones. A control run in the
same session confirmed the test was sound: the player-record config resolved
and read correctly. So both paths were artifacts of one session's object graph.

That is now **three** distinct findings killed by the restart test
(`+0x18C`, the four-hop record chain, and both of these), against one that has
survived it repeatedly (the `gameRoot -> +0x180` record route). Treat forward
path search as a *generator of candidates*, never as a result.

**Identity anchoring by vtable was tried on the unit array, and it does not
work.** The owning container is a *plain struct with no vtable*. The array
pointer sits in a `0x18`-stride record and the nearest enclosing object with a
vtable uses `AoMRT_s.exe+0x47F71C0` — which a scan shows has **16,000+
instances**, so it is a generic base class and identifies nothing. There is no
class constant to anchor on, and this route is closed.

**But a path-free anchor does exist, one level down: the units themselves.**
Unit objects share a recognisable header, so they can be found by a structural
scan of memory, with no pointer chain and no operator interaction. From any one
unit, two reference sweeps reach the registry. Because every step is a scan
rather than a stored offset, the whole procedure is immune to the failure mode
that killed the pointer chains.

The procedure, start to finish (all re-derived from scratch this session in a
process where both old routes were dead):

1. **Find units.** Scan `u64 == 1112396529663` (`0x00000102_FFFFFFFF`), the
   `+0x18`/`+0x1C` header pair, and subtract `0x18` for the object base. 592
   hits, of which 539 are zeroed free slots in the unit pools and the rest are
   live units. Keep the ones whose `+0x0` is a plausible ID, `+0x4` a small
   proto ID, and `+0x8`/`+0xC` f32 map coordinates.

   **This constant selects player 1 only.** `0x0102` is the owner field: high
   byte the player number, low byte the entity kind. For player *n* scan
   `(0x0n02 << 32) | 0xFFFFFFFF` — player 2 is `2211908157439`
   (`0x00000202_FFFFFFFF`). Scanning the player-1 form and concluding that only
   one player's units exist is a mistake this document made and had to retract.
2. **Unit → list.** `--find-refs <unit>` returns the element arrays of every
   vector holding it (30 slots for a house).
3. **List → registry entry.** `--find-refs <slot> --window 0x400` finds the
   element array's base; the slot holding it *is* the registry entry's `+0x0`.
4. **Entry → base.** Walk backwards while entries keep conforming to
   `{ptr, u32 size, u32 cap}`. Capacity being a power of two makes the test
   sharp enough that the run ends exactly at the array bounds.

Step 4 has one trap worth recording: a vector can be **allocated but empty**
(`ptr` set, `size` 0, `cap` 1). Rejecting that case truncates the walk at the
first drained list and puts the base thousands of entries too late — which is
precisely the kind of error that produced the bogus entry numbering behind the
retracted "not indexed by proto ID" finding.

**This procedure PASSED the restart test.** Re-run end to end in a fresh process
(new pid, new heap at `0x277…`, control chain resolving to `0x2772E5184F0`),
every step reproduced:

| Step | First process | After restart |
| --- | --- | --- |
| header scan | 592 hits | 589 hits |
| distinct units | 21 | 23 |
| array base | `0x1DCC363E290` | `0x2770D162A60` |
| registry size | 5246 | 5246 |
| populated low entries | 251/254/293/308/318/321/348/554 | identical, identical sizes |
| high zone | 89 entries, 5000–5238 | 89 entries, 5000–5238 |
| entry 321 dereferences to | 4 × proto 321, IDs 2/3/4/5 | 4 × proto 321, IDs 2/3/4/5 |
| entry 554 dereferences to | 3 × proto 554, IDs 44/45/109 | 3 × proto 554, IDs 44/45/109 |

This is the **first unit-side finding to survive a heap teardown**, and it is
the first thing in this project to do so without being a struct offset. The
reason it holds where four pointer chains failed is that it stores no path: every
step is a scan or a locally-verified structural walk, so there is nothing that
registration order can invalidate.

**The registry belongs to the Atlantean player, and never to the viewed one in
either run.** Operator ground truth for the viewed player after the restart:
8 gatherers, 1 dwarf, 1 berserk, 3 ox carts, 2 cows, **0 fishing ships** — the
Norse player. The registry holds citizens, oracles and fishing ships and **3**
cows against their 2, so it is plainly the other player's.

*Two coincidences nearly sold a wrong reading here, and both are worth
recording.* Matching the registry to a record by arithmetic gave the right
answer in run 1 and the wrong one in run 2:

- In run 1 the registry's 5 citizens + 3 fishing ships = 8 economic units
  matched a record reading exactly 8 — but that record was the *Norse* player,
  who simply had 8 gatherers at that moment.
- In run 2 the registry's 11 pop-consuming units matched the viewed record's
  population of exactly 11 — again the Norse player, by chance.

Both matches were exact, both were meaningless. A single scalar agreeing is not
identification: the reliable discriminators are **composition** (protos only one
civilisation has) and **an odd count the other player cannot produce** (3 cows
against 2). This is the same failure that produced the retracted `+0x18C` and
the "not indexed by proto ID" errors, in a new costume.

**`+0x94` re-confirmed as economic units, on a civilisation with no fishing
ships.** The viewed Norse player reads 9 = 8 gatherers + 1 dwarf. Every previous
confirmation involved fishing ships, so this is the first check that the field is
"economic units" in general rather than "villagers plus fishing ships"
specifically. The dwarf counting confirms it tracks the gathering role, not a
unit type.

**The registry is exact, not a subset — 8 of 8 entries confirmed against
operator ground truth.** Switching the observer to the Atlantean player gave:
3 fishing ships, 5 citizens, 3 oracles, 1 dock, 1 house, 1 town centre,
4 sentry towers, 3 cows. Every one matches its registry entry exactly:

| proto | registry | HUD/operator |
| --- | --- | --- |
| 251 citizen | 5 | 5 |
| 254 oracle | 3 | 3 |
| 293 fishing ship | 3 | 3 |
| 308 dock | 1 | 1 |
| 318 town centre | 1 | 1 |
| 321 sentry tower | 4 | 4 |
| 348 house | 1 | 1 |
| 554 cow | 3 | 3 |

An eight-way exact match is not something coincidence produces. **The registry is
a complete and accurate inventory of that player's units**, and a "camera-scoped
subset" reading is disproved.

**Two objects shared the unit header but are not units** (protos 881 and 882,
IDs 2954/3310). They have no registry entry at their proto index, and a
reference sweep finds only 5 slots pointing at them, four self-adjacent —
against 30–51 for a real unit, which sits in many category lists. So the header
constant is a good unit *finder* but not a unit *test*; membership in the
registry is the test.

**The registry record.** The array pointer lives in a record of stride `0x18`:

| Offset | Meaning |
| --- | --- |
| `+0x0` | size (entry count) |
| `+0x4` | `-1` |
| `+0x8` | capacity |
| `+0xC` | padding (uninitialised — reads as garbage) |
| `+0x10` | pointer to the array |

Three of these sit together. The first holds the 5246-entry unit registry; the
second is a second 5246-entry registry holding only map features; the third is
a 15-entry array. **5246 is the build's proto count**, so it is a data-file
constant rather than a match property — but it is far too common to anchor on
(8,327 records in memory have that size, since per-proto tables are everywhere).

**What is usable today:** a per-player unit count for a type, once that type's
entry offset is identified empirically, plus per-unit ID, proto ID and map
position.

---

## Disproved — do not retry these

**The record is not per-player. It is a viewed-player buffer.** Switching the
observer "Viewing:" dropdown leaves the record at the *same address* and swaps
in the newly selected player's numbers. In a 2-player replay the HUD shows both
players at once, so two such buffers exist — which is what an early
"two player records 252 MB apart" measurement actually compared. There is no
pointer table of player records; that whole premise came from misreading these
buffers.

**~~Other players' resources are not in memory.~~ Narrowed — true only when the
HUD is not displaying them.** The original test was done in a **4-player**
replay, whose HUD shows only the viewed player, and there the finding holds:
while viewing Visby, boreas_test2's food/wood/gold could not be found as
contiguous `u32`, `f32` or `f64`, nor as per-resource arrays indexed by player,
nor within a widened +/-0x200 window; every apparent hit was chased down and
proved coincidental (one was an incrementing ID list in which `367` happened to
be an identifier).

*Re-tested exhaustively with a validated pipeline, and it holds.* Ground truth
was captured for all four players at one instant (`00:03:46`) by switching the
observer to each in turn:

| Player | Food | Wood | Gold | Favor | Pop | Age |
| --- | --- | --- | --- | --- | --- | --- |
| boreas_test2 | 400 | 47 | 146 | 27 | 19/35 | II |
| Troy | 127 | 120 | 23 | 8 | 16/25 | I |
| Visby | 96 | 155 | 100 | 4 | 16/25 | I |
| Alexandria | 226 | 170 | 170 | 2 | 17/25 | I |

Viewing Troy, the other three were searched for as `u32` (exact), `f32` and
`f64` (tolerance 0.99), and fixed-point `u32` scaled x100 (tolerance 100), in
both **player-major** (one player's four resources together) and
**resource-major** (all players' food together) layouts, with spatial windows
of `0x20`, `0x100`, `0x400` and `0x1000`. All negative.

**The pipeline was validated first**, which is what makes those negatives worth
something: scanning `u32` for Troy's own 127/120/23 and clustering recovers the
known HUD record as the `+0x04 +0x08` pattern, with exactly one instance —
confirming again that a 4-player replay holds one HUD record, for the viewed
player only. Two apparent hits were chased and both were coincidence: a
stride-`0x50` array of game objects where 160/240/400 are unit **HP** (three of
the sought numbers landed in three different records), and a scaled-integer
cluster at the same noise level with no dominant offset pattern.

Note the tension with the score array below, which *does* hold all four
players: the simulation clearly tracks every player, so this is about what is
reachable, not about what the engine knows.

But in a **2-player** replay, whose HUD shows both players side by side, both
players' records exist and are readable. See "Finding every player record by
vtable" above. So the rule is not "only the viewed player" but **"only the
players the HUD is currently displaying"**.

**The panel records are not siblings in an array.** Having found all three
records by vtable scan, the obvious next move is to look for a parent holding
them in player order — that would give both a path and a labelling. It does not
exist. `--find-refs` on the two panel records returns reference sets with no
slot pair closer than `0x810`, and the two have different group shapes
(Lycopolis `+0x0/+0x110/+0x130`, boreas `+0x0/+0x50/+0xA0/+0xF0/+0x140`). Most
references are child widgets pointing back at their parent. Each HUD panel is
an independent widget tree hung off the UI hierarchy. Do not look for a
per-player panel array; there is none.

**Ghidra decompilation did not find the writer.** Full auto-analysis of the
87 MB binary takes ~100 minutes and produces a 593 MB database (kept at
`C:\ghidra-projects\obelisk`, reusable; scripts run against it in ~2 minutes).
Three separate searches all failed, each for an instructive reason:

1. *Exact offset set.* Requiring one function to store to all of
   `9C/A0/A4/A8` through the same register matched **exactly one** function out
   of 4.7 M instructions — and it was wrong. `FUN_142bb0260` doubles elements
   of a 16-`int` statistics array (`param_1[0x27] = param_1[7] * 2`).
2. *Class identity.* The record's vtable (`AoMRT_s.exe+0x4789AF0`) is
   referenced by **nothing** in the static image — no `lea`, no stored pointer,
   no 64-bit immediate. Verified three independent ways: Ghidra's reference
   database, a raw-byte scan of `.text` decoding RIP displacements directly,
   and a whole-file search for the pointer value. The RVA mapping was checked
   end-to-end first (file RVA `0x4789AF0` holds `0x140E055C0`, matching live
   memory), so this is real, not a mapping error. The vtable sits among a run
   of vtables spaced `0x58` apart, eleven of which *are* `lea`'d from one
   constructor; the record also carries further vtable pointers at `+0x28`,
   `+0x30`, `+0x38`. Some widget framework assembles type identity at runtime.
3. *Displacement range.* "Writes 3+ distinct offsets in `+0x84..+0xB0`" gave
   208 functions; requiring population *and* resources cut it to 10. The most
   promising, `FUN_1404ad210`, does `mov [rcx+0x9C],rax` — an 8-byte store
   covering food and wood — but turned out to be `std::vector` growth
   allocating `n * 0x30`, where `0x9C` is just `0x30 * 3 + 0xC` from an
   unrolled copy loop. Its siblings (`0x38` stride) are the same template.

**The lesson: displacement-based search cannot work on this binary.** Offsets
like `0x9C` are manufactured in bulk by unrolled loops over arrays, and real
fields hide inside wider stores (an 8-byte store covers two `u32`; a 16-byte
SIMD store covers four). Any future static attempt needs an anchor that is not
an offset — a string, a constant, or a referenced vtable.

**The string anchor was tried too, and it explains why all of this fails.**
Retold's HUD is XAML driven through view models (`Content/InGame/*.xaml`,
`Athens*ViewModel` types), so the fields have real names in the binary. A
contiguous property-name table sits at `.rdata`:

| RVA | Property |
| --- | --- |
| `0x4785738` | `VillagerAmount` |
| `0x4785748` | `IdleVillagerAmount` |
| `0x4785760` | `PopulationAmount` |
| `0x4785778` | `MilitaryUnitsAmount` |
| `0x4785790` | `GoldAmount` |
| `0x47857a0` | `FavorAmount` |
| `0x47857b0` | `FoodAmount` |
| `0x47857c0` | `WoodAmount` |

That list matches the fields we mapped by hand exactly. But **none of those
strings is referenced by any instruction or stored in any data word** (checked
for several copies of each — note a naive string survey deduplicates by content
and hides the duplicates). The neighbouring `.rdata` that *is* referenced (77
`lea`s) holds property-accessor vtables, and the code that builds them is a
delegate factory: a `0x48`-byte object holding a vtable, a `weak_ptr` target
and an accessor pointer. Following the accessors leads to
`std::weak_ptr::lock()` refcount plumbing, not field getters.

*Caveat on every "0 references" result above:* the RIP-decoding scanner was
validated afterwards — it finds 134,870 RIP-relative `lea`s in `.text`, 53,384
of them targeting `.rdata`, across all destination registers, including 256
inside the very region holding these strings. So it works. But several strings
that intuitively *should* be referenced (a `printf` format, an assert's source
path) also came back with zero, so treat individual negatives as probable
rather than certain. The vtable negative is the strongest of them, because
Ghidra's own reference database independently agreed.

So the name-to-offset binding is resolved **at runtime by string lookup**, and
there is no static link from `FoodAmount` to `+0x9C` for any tool to recover.
That is the root cause behind every failure above, and it means static analysis
is the wrong instrument for this particular question. Ghidra remains useful for
other questions, but not for mapping these fields.

**One actionable side-finding:** the property list names the field we could not
identify. `+0x94` is very likely `VillagerAmount` or `IdleVillagerAmount` —
cheap to settle live by comparing the two against the HUD.

**A four-hop chain found by forward search was not structural.** It resolved
and read correctly, then broke on the next replay: the `+0x250` hop read `0x20`
instead of a pointer. Forward search finds *a* route through whatever pointers
exist at that instant, which is not the same as a durable one.

**~~`0x7FF765849AF0` is not a vtable.~~ Retracted — it is one.** See "The
record's class identity" above. Its RTTI chain resolves to a "name" that is the
ASCII digits `140634409151086`, but that is because engine classes carry no
RTTI at all (next entry), not because the pointer is not a vtable.

**No RTTI for engine classes.** The PE has 2082 type descriptors but only 20
plain class names, none `B`-prefixed. `.?AVBPlayer@@` is absent. The RTTI that
exists belongs to third-party libraries (fbxsdk, Alembic, `std::`) and the
newer `Athens*` UI layer. `BPlayer`, `BWorld`, `BGame`, `BPlayerProxy` appear
in the binary as **plain strings only**. So the player class cannot be located
by type information.

**Byte-pattern search for the resource-copy code was inconclusive.** 289 sites
in `.text` reference `[reg+0x9C]`, 33 touch two or more of `0xA0/0xA4/0xA8`;
inspection showed they are unrelated (`0x9C` is simply a common offset).

---

## The rule this cost us

A route confirmed in **one** match state is a guess. It only counts as
structural once it reproduces after the heap is torn down and rebuilt — i.e.
load another replay, re-derive, and keep only what appears both times. Struct
*offsets* have survived every test; *routes* have not.

---

## Next step

*(Superseded: the Ghidra step that used to sit here is done and is written up
under "Ghidra decompilation did not find the writer".)*

Nothing from the unit-registry work has passed the restart test yet, so **none
of it belongs in `signatures/retold-draft.json` today**. The rule this document
already sets — a route counts only once it reproduces after the heap is torn
down — applies to the scan procedure as much as to a pointer chain.

1. **Re-run the four-step unit procedure in a fresh process** (restart, load a
   replay) and check three things reproduce: the header constant still finds
   units; the backward walk still lands on a base where entry 321 dereferences
   to proto-321 units; and the registry still has 5246 entries. Only the first
   and second are load-bearing — 5246 will change if the proto list does.
2. **~~Test the one-player-only finding.~~ Done — retracted, and `Map
   Visibility` ruled out as a factor.** Both players' units are instantiated
   under either setting. Nothing further needed here.

2b. **Build per-player unit counts, which are now unblocked.** The route is:
   scan the owner constant for the wanted player, take any unit, reach its
   registry by the four-step procedure, then read
   `base + protoId*0x10 + 8` per type. Proto IDs are decoded for both
   civilisations in this match. What is *not* yet known is whether proto IDs are
   stable across builds, and whether the registry can be reached without a full
   memory scan — the scan takes seconds, which is fine at match start but not
   per frame.
3. **Then, and only then**, decide whether to add a scan-based binding kind to
   the signature schema. It would need to express "scan for objects matching a
   constant, then walk", which is a bigger change than the vtable-scan binding
   the player records want — and it is only worth building if step 2 says the
   data is worth showing.

Independent of the unit work, the player-record side is finished and unshipped:
resources, pop, pop cap and economic units all survive restarts and match
changes. Wiring the overlay to real data is still the highest-value next task,
and it does not depend on any of the above.

## Tooling built for this

All in `obelisk-helper`, all read-only, no debugger attached (a debugger
crashes the game):

| Command | Purpose |
| --- | --- |
| `--scan-value` / `--scan-next` / `--scan-list` | value hunt with an on-disk session |
| `--scan-from` / `--scan-to` | differential scan: what changed *from* X *to* Y |
| `--inspect` | read around an address, `--stride`/`--records` for array views |
| `--find-refs` | who points at (or just before) an address |
| `--find-path` | forward search from module statics to a target |
| `--find-array` | pointer table linking two separately allocated records |
| `--make-aob` | anchor a static to wildcarded instruction bytes |
| `--unit-counts` | find every player's unit registry and break it down by proto |
| `--scan --poll` | resolve a config and stream live values |

`--unit-counts` takes `--registry-entries <n>` (default 5246 — the proto count,
which a patch can change), `--proto <n>` to read a single type, and
`--abstract` to include the overlapping abstract-type lists.

`--scan-from` / `--scan-to` take `--type` (default `u32`), `--tolerance`, and
`--transition-file` (default `calibration-transition.bin`). **Use them instead of
`--scan-value` whenever the value is small enough to be common** — an age, a
tier, a tech level, a count under about a thousand. The exact-value scan will
silently truncate on those; this will not.

---

## Dual-worker proto IDs (Kronos vs Nuwa replay, build 100.19.17020.0)

`--unit-counts` against a paused replay with operator ground truth: the Kronos
player held **exactly 1 hero citizen** (plus 3 citizens), the Nuwa player
**exactly 1 Kuafu**.

Kronos player registry: `251: 3, 252: 1, 254: 3, 308: 1, 321: 4, 556: 5`.

**Proto 252 = Atlantean hero citizen, confirmed.** The only count-1 entries
are 252 and 308; 308 is already ground-truthed as the dock, and 252 is
adjacent to the known citizen proto 251 (3 citizens ✓). Added to
`retold-draft.json` as `heroCitizen`.

Nuwa player registry: `308: 1, 321: 4, 556: 8, 942: 5, 945: 1, 960: 1,
961: 1, 1012: 2` — the `1012: 2` row only appears with `--abstract`, because
the breakdown's concrete/abstract split is at proto 1000 and the Chinese DLC
protos straddle it. It also resolves the "disagrees with the manager's own
count" warning: 21 concrete + 2 = 23 ✓.

**Kuafu is one of 945 / 960 / 961 — NOT settled.** All three read 1 while the
player has 1 Kuafu; 1012 is excluded (count 2). `942: 5` is very likely the
Chinese villager (the only villager-scale count, in the same numbering block)
but was not read against an operator villager count. To settle Kuafu: dump
again at a moment where the Kuafu count differs (a second one trained, or the
first one lost) — the entry that tracks it is the Kuafu; the two that stay at
1 are buildings or another starting unique.

Same dump, incidental: the Kronos player shows **no proto-318 town centre**,
though 318 was exact in the earlier all-Atlantean dump. Not investigated —
noted so a future reader does not treat 318's absence as a contradiction.

**Second dump, later in the same replay, right after Nuwa created a Hero
Kuafu** (a unit unique to Nüwa). Nuwa player full-state registry:
`308: 1, 316: 1, 320: 1, 321: 4, 556: 9, 873: 2, 942: 11, 945: 1, 946: 1,
960: 1, 961: 1`, abstract-side `1012: 3`.

- **942 = Chinese villager, confirmed by tracking**: 5 → 11 as the eco grew.
- **946 = Hero Kuafu, observed**: the entry appeared 0 → 1 at the moment the
  unit was created, and it sits in the Chinese proto block (the shared-range
  newcomers 316/320 are TC-block building protos from her expansion).
- **945/960/961 all still read 1** — nothing dropped to 0, so the Kuafu was
  not consumed by whatever created the Hero Kuafu.
- **945 = Kuafu, INFERRED (not observed)**: of the three stuck-at-1
  candidates, 945 is adjacent to the confirmed Hero Kuafu 946, exactly as the
  confirmed Atlantean base/hero pair 251/252 is stored. 960/961 are then two
  Chinese one-off structures. To upgrade this to observed: catch any moment
  where the Kuafu count differs (second trained, or lost) and re-dump — the
  entry that moves is the Kuafu.

**Third dump — a different replay (fresh heap), Chinese player with exactly
1 Kuafu at the start**: `308: 1, 316: 1, 321: 4, 556: 3, 942: 2, 945: 1,
960: 1`. **961 is absent — eliminated as the Kuafu** (it was particular to
the earlier Nuwa game, not a Chinese standard). The Kuafu is 945 or 960;
both read 1 here, so the 945 adjacency inference stands unchanged, now with
one fewer alternative.

**Fourth dump — same replay later, operator ground truth: 2 Kuafus and
1 Hero Kuafu.** Full-state registry: `945: 2, 946: 1` — both exact — while
960 had grown to 5 (a multiplying structure, ruled out). **945 = Kuafu is
now OBSERVED, not inferred**, and 946 = Hero Kuafu is re-confirmed in a
second independent replay. The base/hero adjacency heuristic (251/252,
945/946) is two-for-two, worth trying first for any future hero-variant
proto — but as a shortlist generator, not as proof; this pair took a
tracked count change to settle, and the next one will too.

---

## Idle villagers: HUD record `+0x98` (`IdleVillagerAmount`)

Hunted by differential scan in a paused replay (operator ground truth:
viewed player's idle count 7 → 12 → 13 → 11 across pauses). 18 addresses
tracked every transition; classifying them:

- **`+0x98` of the HUD economy record — the field to use.** Both of the
  viewed player's record copies held it (idle at `+0x98`, immediately
  between the known `villagers +0x94` and `food +0x9C`), verified by
  walking back from the stats to the object head: the vtable there equals
  the resolved `playerRecordVtable` exactly. The opponent's record read
  their true 0. The name matches the property list's `IdleVillagerAmount`
  (the same list that named `+0x94`). One signature-file line; no new
  machinery.
- A stride-`0x18` run of nine entries all tracking the same value — the
  per-match stat-array infrastructure again (same family as the score
  array), whose anchoring is already disproved. Ignore.
- A **module static** (`AoMRT_s.exe`-image address) also tracks the viewed
  player's idle count. Single-value (no per-player rows), so useless for
  the overlay, but noteworthy: the first known static that follows the
  observer's viewed player.
- Assorted heap singles (widget caches etc.), not investigated.

Lesson worth keeping: before hunting a "new" record class for a stat,
check the KNOWN records' unmapped gaps first — this field sat in a struct
the config had been reading for weeks, in the one 4-byte hole between two
mapped fields.

---

## The match-statistics tracker (resources gathered, peaks)

Ground truth: a post-game Statistics → Economy screen (9852/7039/7526/181
and 8704/6644/6514/140 gathered; villager peaks 67/58; fishing peaks
18/19). Value scans plus adjacency intersection found the totals as
contiguous u32 quads, in TWO structures:

- A **viewed-player singleton**: `AoMRT_s.exe+0x5490210 → +0x0 → +0xF0` =
  the quad (peaks nearby at +0x108/+0x110). One player only; not used.
- The **all-players array** — the one wired up:
  `AoMRT_s.exe+0x5DA4860 → deref → +0x248 → deref → +0x500` = row 0 of a
  stride-`0x150` array, one row per player number, **row 0 = Gaia**. Each
  row self-identifies: player number at `+0x8` (never trust position).
  Row layout: gathered food/wood/gold/favor quad at `+0x20..+0x2C` (u32),
  villager peak at `+0x38` (both players matched the post-game table).
  The static anchors to a unique AOB (`statsTracker` in retold-draft).

Both scans were NEGATIVE for the totals living in the player object
(first 0x2000) or the HUD economy record (first 0x800) — the tracker is
its own object.

Wired as the new `bindings.statsArray` (chain + inline stride array merged
into player rows by the row's own player number). The helper re-resolves
the chain EVERY POLL: it is two dereferences, and a torn-down world must
read as "no stats" rather than a stale heap's numbers.

**Validation status: FAILED the live test — the route is POSTGAME-ONLY.**
On its first mid-match trial the chain still resolved but into the
PREVIOUS match's freed tracker (reused heap). The helper's structure check
(rows must read consecutive player numbers) is what keeps stale rows from
reaching the overlay. The postgame rows are built AT match end; they are
not the live accumulators.

### The live accumulators (hunted across three more replays)

What live hunting established, all by tracked-value differentials with
operator gold arithmetic (current + spent − start):

- The live gathered values are **f32 with fractional parts** (never u32,
  never f64) — which is why integer scans at postgame only ever find the
  postgame COPIES. Quad order **[gold][wood][food][favor]**, and BOTH
  conventions exist side by side in the same per-player allocation:
  start-INCLUSIVE (e.g. 214.545/0/230/0.5) and start-EXCLUSIVE
  (114.545/0/30/0 — what the postgame Economy table shows).
- A **sampled copy** feeds the timeline: a singleton stats object (vtable
  sweepable, exactly one instance) holds the last SAMPLE of the quad plus
  series vectors — it lags the true accumulator and is fixed to player 1
  (not view-bound; a view switch changes nothing and creates no second
  instance).
- The true accumulator lives inside a large per-player allocation
  referenced from a table of {ptr, ptr+0xA0} entry pairs — no
  module-static route was found to it (pointer-scan depth 4 empty), and
  the per-player table entries' siblings do not mirror its layout.
- Villager-peak hunting (grow → drop discriminator) found several
  per-player stat families (a self-identifying vtable'd pair of objects
  with player number at +0x10; script-layer view-model blobs; series
  buffers) — none carrying the gathered quads.

**The postgame-window f32 scan ran (KeeN/Loki vs BenniWr/Oranos), and it
worked**: both players' live blobs found by value while the postgame
screen was up. Results:

- **Player 1's quad address is PROCESS-STABLE**: `0x1D6F8C6C170`
  (singleton object head + 0x2B0, f32 quad `[gold][wood][food][favor]`)
  held player 1's accumulator across THREE different replays in one
  process, and at match end it equals the postgame Economy table exactly. The depth-2 static routes to the
  singleton (found in the Thor session) make player 1's live totals
  wireable today.
- **Player 2's blob was found by value but has no reachable route**: it
  hangs off a per-player pointer hub (rows for both players ~0x1A40
  apart), but the hub itself has no vtable in its preceding 0x2000, no
  pointer-scan path (depth 4), and no forward-search path (depth 5,
  0x400 window). The hub is reached through something deeper than the
  tools can currently see.
- The singleton does NOT contain player 2 data anywhere in its region.
- Convention note: at match end the singleton quad MATCHES the table
  (start-exclusive by the table's own convention); the earlier
  "start-inclusive" reading from the Thor session likely reflected an
  operator tally that missed 100 gold of spending, not a second
  convention at that address. The +0x37C/+0x210 dual-quad allocation does
  hold two variants offset by the starting stock, though — both are real.

**Where this leaves the feature**: exact live totals are one-sided
(player 1 only). To get both sides, either a deeper route hunt is needed
(likely Ghidra work on the singleton's class to find the per-player
container it samples FROM), or the overlay computes totals per player
from polled income deltas (approximate; drifts with market/tribute).

### Deep-hunt continuation plan (Ghidra, build 100.19.17020.0)

Everything below as MODULE OFFSETS (`AoMRT_s.exe+X`), portable across
boots and machines. Observed module base in the hunting session was
`0x7FF7971D0000`.

- **Singleton stats class vtable: `+0x46A7050`.** The singleton's object
  head carries it at `+0x0`; the sampled per-player-1 gathered quad
  (f32 `[gold][wood][food][favor]`, equals the postgame Economy table at
  match end) sits at head `+0x2B0`. The head also holds std::vector
  triples from `+0x20` (series buffers) — this class IS the timeline
  sampler.
- **Plan**: decompile the vtable's methods (and xref callers). The
  sampler method writes head`+0x2B0` — decompile it and read where it
  COPIES FROM: that source walk is the per-player container the heap
  hunt could not reach backward (a pointer hub with per-player rows
  ~0x1A40 apart, holding pointer bundles into per-player stat blobs;
  the gathered accumulators live in those blobs, exclusive-convention
  quad observed at blob+0x37C, inclusive at +0x210 in one layout).
- Statics that point at (objects pointing at) the singleton, from the
  live pointer scan — useful Ghidra entry points via their xrefs:
  `+0x53E5330` (→ manager, `+0x428` → singleton inner `head+0x50`),
  `+0x5147D18/+0x5147D28/+0x5147D30` (offsets `0x28/0xB8/0xB4`),
  `+0x551EFA0` (`0x140`), `+0x5144210..+0x5144270` cluster
  (`0xB88..0xBA4`).
- The POSTGAME rows (already wired: `statsTracker` static `+0x5490210`,
  singleton-style copy; array route `+0x5DA4860 → +0x248 → +0x500`,
  stride 0x150 rows) are built at match end from these live structures —
  the code that populates them is another road to the live container:
  find writers of the postgame array and read their source.
- Once the container route is known, wire it like `statsArray` (chain +
  per-player rows keyed by player number), fields `goldGathered` etc. as
  f32, and the existing provider/overlay plumbing lights up live.

### Ghidra session 1 (build 100.19.17020.0, project `C:\ghidra-projects\obelisk`)

Tooling now exists: `ghidra/scripts/*.java` (headless post-scripts:
DeepHuntStats, VerifyBuild, DumpBytes, ListClasses, FindStrings, FindPtrs,
FindU32, RipScan, RefsInRange, DecompileList, RegionSurvey, CallerFilter,
ScanDisplacements, ScanSIB, GapCheck) plus `ghidra/run-deep-hunt.ps1`.
Reports land in `ghidra/out/`. Image base in the project is `0x140000000`;
the imported exe is the right build (FileVersion 100.19.17020.0, PDB
`AoMRT_s.pdb`).

**The plan's premise is dead: `+0x46A7050` is NOT a vtable.** In the image
it is `+0x10` into the ASCII `__FILE__` string
`F:\...\xboxlive\XSAPI\External\xal\Source\Xal\Source\Core/operation.h`
(Xbox Live SDK source-location data). So the live session's "singleton
vtable sweep" was sweeping for a *string interior pointer*, the "object
head" it derived is not a class head, and the `+0x2B0` field offset is
relative to a wrong base — displacement hunts on it chase a phantom. The
"singleton" is likely an Xbox-Live-telemetry-adjacent object (XSAPI/XAL
operation state embedded in whatever samples the stats). Contrast: the
three trusted vtables all verify in the image as real code-pointer tables
(`+0x4789AF0` playerRecord, `+0x472EB28` age widget, `+0x46FA998`
per-player age), and the match-clock static `+0x5496BF8` shows exactly its
one AoB'd `movsxd` reader (`FUN_141035c10`, which also reads the twin).

**`+0x5490210` decoded — and it explains postgame-only.** The region
`+0x5490160..+0x5490208` is the static *reflection type record* for
`AthensPostGameTimelineViewModel`-family class
`AthensPostGameStatisticsViewModel`, registered by `FUN_140074820`
(name-hash into a 2048-bucket table at `+0x5425AC0`; siblings:
`+0x54902D0` TimelineViewModel via `FUN_140074a60`, `+0x5484A00`
PlayerViewModel via `FUN_140061610`). The wired `statsTracker` chain
roots in view-model state that only exists while the postgame screen
does — the route was never going to work live.

**Game classes have no RTTI** (only third-party libs do), so class-name
hunting is out. And a **coverage catastrophe** explains every "no refs"
dead end this session: only **28% of `.text` was disassembled** in the
project (17.9 MB of 63.7 MB). The kb-syscall name/help pool (403 copies
of the registration error string, all refless), the `E_*` telemetry stat
names (`E_GoldSpent`, `E_VillagerPeak`, tribute/income breakdowns at
`+0x40D08E0..+0x40D0E98`), and the writer of `DAT_1453e5330` all live in
or are referenced from unanalyzed code. Full auto-analysis was kicked off
to fix the project; redo the failed ref hunts after it lands.

**Semantic targets located for next time (all confirmed in-image):**

- `kbGetTotalResourceAmount(int playerID, int resourceID)` — a script
  syscall that returns exactly the per-player gathered total the overlay
  wants. Name at `+0x43184B8`, help at `+0x4316FF0`. Its impl walks
  playerID → per-player stats — decompiling it hands us the container
  route. Not found yet (registration metadata unreferenced pre-analysis).
- The kb impl region: `+0x1BFC000..+0x1C0C000` (kbArea\* etc.). All kb
  impls fetch context via `FUN_141bf24e0`; 321 callers enumerated;
  context`+0x160` is the area table. Target impl is NOT among the
  `(float, param_2)` filtered callers — it likely routes via world/player
  objects instead of the KB context.
- `E_*` stat-name table `+0x40D08E0..+0x40D0E98` — the match-end
  telemetry event's field keys; its emitter reads the per-player stats
  container. Sibling Gauntlet keys just before it ARE referenced (by
  `FUN_14016d010`, a telemetry event builder keyed "NodeID"/"SeasonID"/
  ...), so the emitter is findable once analysis completes.
- Postgame VM registrations give property/type names with live refs
  (`AthensPostGamePlayerViewModel` etc.) — the VM fill code is another
  road to the container.

**Negative results worth not repeating:** no absolute pointer, no u32
RVA, and no RIP-relative site anywhere in the image references the
kb-syscall name strings or the `E_*` names (pre-analysis); the
`0x2B0/0x37C/0x210` displacement sweeps only surfaced camera smoothing,
audio mixing, video-decoder inits, and a min/max bounds class at
`FUN_141f4ee90` (0x3F8-byte object, INT_MIN/INT_MAX sentinel pairs) —
none of them stats.

**THE IMPORTED EXE IS PARTIALLY ENCRYPTED — re-import from a live dump
before any further Ghidra work.** The full-analysis attempt (vtable
seeding via `SeedVtables.java` created 21,097 function objects from
53,729 vtable-slot targets, then 6 h of auto-analysis, which hit the
timeout but saved) left instruction coverage EXACTLY where it started:
28% of `.text` (17.9 MB of 63.7 MB). Probing the dark regions shows why:
they disassemble to garbage (`IRETD`, `CLI`, x87 `FSTP` in an AVX-era
binary, absolute operands like `[0xe3bb123029ae7756]`) — high-entropy
bytes, not code. The on-disk `AoMRT_s.exe` is Steam-DRM-encrypted for
most of `.text`, and only the ~28% clear portion (which contains the kb
impl region, the HUD/telemetry code found this session) was ever
analyzable. This is also the real reason the syscall registration
strings, the `E_*` names, and the writers of the game-globals statics
have no static references: the code that uses them exists only in the
decrypted in-memory image.

**CONFIRMED, and fixed — `--dump-module`.** The encryption theory was
verified by comparing the same RVA windows on disk and in memory
(64 KiB samples, Shannon entropy over byte frequency plus `0xCC`
padding density — real MSVC x64 code is heavily int3-padded, ciphertext
is not):

| RVA | on disk | in memory |
| --- | --- | --- |
| `0x1BFC000` (kb region, always worked) | 6.69 entropy, 2150 int3 | 6.54, 2148 |
| `0x800000` | **7.79**, 2384 | 6.40, 2211 |
| `0x2000000` | **7.96**, 1460 | 6.58, 1328 |
| `0x3200000` | **8.00**, 419 | 6.35, 930 |

Entropy 8.00 with int3 at chance level (419 ≈ 65536/256) is ciphertext;
the dump reads as ordinary code in exactly those places. The one region
that always analysed is the one region that was never encrypted.

`obelisk-helper --exe AoMRT_s.exe --dump-module <out.exe>` now does the
capture ([dump.rs](../helper/obelisk-helper/src/dump.rs)). It works with
`--source vmm` too, but note the game does **not** need to be in a VM
for this — a native dump off the running process is faster and was what
produced the working image. Two fix-ups make the result loadable:

- **Sections re-aligned**: each section's `PointerToRawData` is set to
  its `VirtualAddress` and `FileAlignment` to `0x1000`, so file offsets
  and RVAs become the same number — which is what a memory image
  already is. (Handy side effect: you can read the dump at `RVA` with
  any hex editor.)
- **`ImageBase` rewritten to the observed load address.** This one is
  load-bearing. Absolute pointers in a running image — every vtable
  slot, every static pointer — hold *runtime* addresses; loading the
  dump at the on-disk preferred base would leave all of them pointing
  outside the image and vtable recovery would fail outright.

Import the result as an ordinary PE. **Every RVA in this document still
applies unchanged** — verified on import: `playerRecordVtable`
`+0x4789AF0` holds a pointer whose RVA is `0xE055C0`, exactly as in the
old project. Observed base for the dump session was `0x7FF621050000`
(ASLR moves it every launch; the header records whatever it was).

The dump is a **live snapshot**, which is a feature and a caveat. `.data`
holds runtime values — the match clock at `+0x5496BF8` read `0xCA` (202
seconds) at capture and `gameRoot` holds a real heap pointer — so
statics can be read as *examples* of what they hold mid-match. Equally,
do not mistake a captured heap pointer for a constant.

Function discovery came free: the PE loader recovered **153,870
functions** from `.pdata` at import. The exception directory was never
encrypted, so function boundaries were always known — the code behind
them simply was not. `SeedVtables.java` (written for the encrypted
image, and the source of the 21,097-function seed pass) is therefore
**unnecessary here** and was not used.

Next: redo this session's ref hunts against the dump — they were the
right idea aimed at the wrong bytes. `kbGetTotalResourceAmount` impl via
its name/help strings, the `E_*` match-end telemetry emitter, and the
writers of `DAT_1453e5330` / `+0x5DA4860`. All the headless scripts are
reusable as-is; point them at program `AoMRT_s_dumped.exe`.

### Analysis of the dump: 91.5% coverage, and the hunts land

Auto-analysis of `AoMRT_s_dumped.exe` **succeeded** (it did not time out)
and took instruction coverage from 28% to **91.5%** of `.text`
(58.3 MB of 63.7 MB). The refless strings became referenced immediately:
all three `kbGetTotalResourceAmount` strings are used by the syscall
registration function `FUN_7ff622c5b930` (`+0x1C0B930`).

*A wrinkle worth knowing:* that registration function is enormous
(a single "function" spanning 250 KB+) and contains undisassembled
stretches, so the registration site itself had to be read as raw bytes
rather than decompiled. `DisasmAt.java` iterates an explicit address
range for this reason — chaining `getInstructionAfter` stops dead at
the data islands inside such functions.

### PER-PLAYER GATHERED TOTALS, RESOLVED — a fully static route

The registration call at `+0x1C49687` decodes to
`register(registry, "kbGetTotalResourceAmount", fn +0x1C0A050, 4, …)`,
and that implementation, with its accessor, gives the whole route:

```
root   = [AoMRT_s.exe + 0x542BD10]     module static
world  = [root + 0x8]
count  =  u32 [world + 0x1E0]          player count (bounds check)
table  = [world + 0x1D8]               player POINTER table, 8-byte stride
player = [table + playerId*8]          playerId is the game's own number
stats  = [player + 0x240]              per-player statistics object
array  = [stats + 0x2E8]
raw    =  u32 [array + resourceId*8]   8-byte stride, low dword used
value  = (raw + 0x5BFFCF66) ^ 0x723B74F9
```

Three things make this the answer the deep hunt was looking for:

- **It is anchored to a module static**, not to a heap object or a
  registration slot, so it is immune to the failure that killed every
  forward-search path (`+0x18C`, the four-hop record chain, both unit
  array routes).
- **It is indexed by the game's own player number**, so it covers
  *every* player rather than the observer's current view — the thing
  the live-accumulator hunt could never achieve for player 2.
- It confirms, from the game's own code, the layout this document
  inferred from the heap: players are separate allocations behind a
  pointer table.

**The values are obfuscated**, which is why every value scan for the
live totals failed and only the postgame *copies* were ever findable.
The accessor (`FUN_7ff622d5a910`, `+0x1D0A910`) reads a u64 and returns
`(stored + 0x00E2793B5BFFCF66) ^ 0x8BAB2AC3723B74F9` masked to 32 bits;
the low-32 form above is exact, since carries propagate upward only.
The decoded u32 is an integer count that the game converts to float —
so these are whole numbers, not the fractional f32s seen in the sampled
timeline copy.

`+0x542C580` holds the **resource type count** and bounds every read.

**Resource index order is NOT yet confirmed.** Two independent hints
agree on `0=gold, 1=wood, 2=food, 3=favor`: the HUD icon pointer table
at `+0x479D6C0` runs gold/wood/food at `0x10` stride, and the live quad
found in the earlier session read `[gold][wood][food][favor]`. That is
two hints, not a verification — settle it by reading all four indices
live and comparing against the postgame Economy table, exactly the
ground truth used for the postgame route.

### The same accessor exposes a whole stats system

`FUN_7ff6230676e0` (`+0x20176E0`) is `getStat(stats, &out, kind, index)`,
a switch over stat *kinds*; `kbGetTotalResourceAmount` is merely kind 0.
Other kinds visible in it, all relative to the same per-player `stats`
object, are worth mining before any new heap hunting:

| kind | where the value lives |
| --- | --- |
| 0 | container `stats+0x2E8`, obfuscated, `index*8` — **gathered totals** |
| 2 / 3 / 4 / 0x29 | containers `stats+0x338` / `+0x350` / `+0x368` / `+0x3F0`, same shape |
| 9 / 10 / 0xD / 0xE | plain `f32` at `stats+0x390` / `+0x394` / `+0x398` / `+0x39C` |
| 0x12 | `[world+0x468] + 0x418 + index*4`, `f32`, index < 0x10 |
| 0x26 | `f32` at `[stats+0x20] + 0x4D0` |

The `E_*` telemetry names catalogued above (`E_GoldSpent`,
`E_VillagerPeak`, tribute sent/received, income by source) are very
likely the names of these kinds — mapping the enum onto this table is
the cheapest remaining win in the whole stats area.

### VALIDATED LIVE — it is a per-player accumulator

Implemented as `obelisk-helper --gathered-totals`, which walks every hop
and reports each address so a break says *where* it happened.

First run, against a paused 2-player replay: the route resolved end to
end, the table held **3 slots** (Gaia plus two players) and the
resource-count static read **4** — both matching the match — and Gaia's
entries decoded to **exactly 0**, which is what confirms the
obfuscation arithmetic rather than merely being consistent with it.

**The decoded dword is a float's BIT PATTERN, not an integer count.**
Ghidra types the accessor as returning an integer, but every caller
reads XMM0, so the value it computes *is* the float. This is the same
fractional f32 the earlier heap session saw, now reached by a stable
route.

The discriminator was a re-read after letting the replay run. At t=6s
both players read an identical `50 / 250 / 200 / 0` — which proves
nothing on its own, since a shared constant and an accumulator that has
not accumulated yet look the same. After some minutes:

| index | t=6s (both) | player 1 | player 2 |
| --- | --- | --- | --- |
| 0 | 50 | 50 | 50 |
| 1 | 250 | **461.2** | **507.50226** |
| 2 | 200 | **381.15002** | **368.09003** |
| 3 | 0 | 0 | 0 |

Grew *and* diverged per player: these are live per-player accumulators.
Each index begins at the starting allocation rather than at zero — the
game counts starting resources as gathered, and so does its own
postgame table (see the confirmation below, which found no offset
between them).

### CONFIRMED against the postgame Economy table — all eight values

Read at the postgame screen of that same replay, against the table's
own numbers:

| | index 0 | index 1 | index 2 | index 3 |
| --- | --- | --- | --- | --- |
| player 1 memory | 7526.6553 | 7039.8643 | 9852.441 | 181.00183 |
| player 1 table | Gold **7526** | Wood **7039** | Food **9852** | Favor **181** |
| player 2 memory | 6514.416 | 6644.907 | 8704.732 | 140.57538 |
| player 2 table | Gold **6514** | Wood **6644** | Food **8704** | Favor **140** |

**Index order is now CONFIRMED, not inferred: `0=gold, 1=wood, 2=food,
3=favor`** — eight independent values, each matching a distinct number.

**The game TRUNCATES, it does not round.** Three of the eight decide
it: 7526.6553 → 7526, 6644.907 → 6644, 140.57538 → 140. Rounding would
have produced 7527, 6645 and 141. An overlay that rounds will disagree
with the game's own screen by one on roughly half of all values.

**Memory equals the table exactly — there is no offset to apply, and
the "two conventions" story was wrong.** This document previously
recorded a start-inclusive and a start-exclusive variant living side by
side, and predicted this comparison would come out one starting
allocation apart. It does not. The value reads the starting allocation
at t=0 *and* the table's figure at the end, so the game simply counts
the starting resources as gathered and displays that same number. The
earlier note already suspected the second convention was an artifact of
an operator tally that missed some spending; that suspicion was right,
and the two-convention claim is **retracted**.

*Also worth knowing: the route still resolves at the postgame screen* —
the world is not torn down there. That is the exact inverse of the old
`statsTracker` route, which only ever worked postgame.

**Player numbering matches**: memory slot 1 is the table's player 1 and
slot 2 its player 2, so the pointer table is indexed by the game's own
player number, as the bounds check implied.

**WIRED AND SHIPPING.** Two schema additions carried it: `derefOffset`
on a struct field (so four fields share one array pointer and differ
only by `resourceId * 8`), and `transform` (add, xor, reinterpret,
floor). `bindings.statsArray` gained `element: pointer` with
`recordOffsets`, a pointer CHAIN from each table entry — the entry is a
player object and the statistics are the object *pointed to* by its
`+0x240`. Reading that as an addition rather than a dereference was the
one bug in the change, and it presented as silence: rows simply never
appeared, with no error, because a failed field read drops its errors
along with its values. There is now a test that parses the shipped
config and asserts the bindings it should produce, because a section
that fails to deserialize becomes `None` and looks exactly like a bad
offset from the outside.

### The telemetry emitter — the stats system's own labels

`FUN_7ff6211bdf80` (`+0x16DF80`) is the match-end telemetry builder,
and it is the Rosetta stone for this whole area: it holds both the
per-player object and the stats object, and labels dozens of values
with their `E_*`/`O_*` names. Worth reading in full before hunting
anything else statistical. What it establishes directly:

- **The resource index order, independently.** It calls the indexed
  accessor as `(stats+0x1D8, 2)` for `E_TradeFoodSold` and
  `(stats+0x1D8, 1)` for `E_TradeWoodSold` — food 2, wood 1, matching
  the order confirmed against the Economy table from a completely
  different call site.
- **Plain `f32` totals on the stats object**, no obfuscation:
  `E_TotalGold` `+0x50`, `E_TotalWood` `+0x54`, `E_TotalFood` `+0x58`,
  `E_TotalFavor` `+0x5C` — the same `[gold][wood][food][favor]` order
  again. Whether these equal the gathered totals or are a different
  measure is **untested**; do not assume they are interchangeable with
  the `+0x2E8` array that *was* ground-truthed.
- **Sibling containers**, all read through the same accessor:
  `+0x1D8` resources sold by trade, `+0x1F0` gold earned by exchange.
- **`O_Score` reads `+0x6F8`, falling back to `+0x718`. RESOLVED — the
  config's `+0x6FC` is correct and there is no bug.** Read live for both
  players: `+0x6F8` is an OVERRIDE slot holding `-1` when unset, which
  is exactly why the game falls back, and its fallback `+0x718` equals
  `+0x6FC` (player 1 both 25072, player 2 both 16480). So the emitter
  and the config arrive at the same number by different doors. Worth
  recording because the apparent four-byte discrepancy looked like a
  shipped bug and was not one.
- **The score COMPONENTS, named at last** — a contiguous run on the
  per-player object, which answers a question open since the score
  array was first found: `EconomyScore` `+0x71C`, `MilitaryScore`
  `+0x720`, `KillsScore` `+0x724`, beside the total at `+0x718`. The
  old stride-`0x18` array's unnamed "component A / component B" are
  almost certainly economy and military, though that identification is
  by analogy and has not been checked value-for-value. Live values from
  one replay: player 1 total 25072 with `13669 / 8922 / 2498`, player 2
  total 16480 with `8427 / 6764 / …`. Note the three do **not** sum to
  the total (25089 against 25072), so either a component is missing or
  the total is not a plain sum — do not present them as a breakdown
  until the Overview screen confirms the names and the arithmetic.
- Also read straight off the objects: `E_Gold_Mining` at player
  `+0x1C8`, `IdleVillagerSeconds` at stats `+0x2C`, and
  `E_TotalTributeReceived` at player `+0x210` — the last one obfuscated
  again, by an ADD of `0x1BA4F0AC9755FEA4` with no xor, so the
  `transform` binding already covers it.

**A second accessor exists**, `FUN_7ff6214c6920(stats, &out, kind,
playerFilter)` (`+0x476920`), distinct from the indexed one and keyed by
its own enum: `E_VillagerPeak` is kind `0x1A`, `E_FishingShipPeak`
`0x2C`, `M_LargestArmy` `0x2D`, `HL_MostDeaths` `0xB`, `HL_TitanKills`
`6`. A third, `FUN_7ff6214c6cc0` (`+0x476CC0`), serves
`UnspentResources` (kind 1), `E_TradeProfit` (2) and
`PercentageMapExplored` (`0x12`). Peaks and totals therefore come from
three different accessors, not one. **Both have since been decompiled —
see "The second and third accessors, decoded" below**, which also
corrects the RVA quoted here in an earlier revision (`+0x4A6920` was
computed against the wrong image base; the dump's is `0x7FF621050000`).

**The spent totals are DERIVED, not stored.** The emitter computes them
from the last entry of a timeline sample array — count at stats
`+0x100`, base at stats `+0x110`, stride `0xB0` — as
`getStat(sample+0x50, r) - getStat(sample+0x38, r)` for each resource,
in the same `0=gold 1=wood 2=food 3=favor` order. So an overlay wanting
"resources spent" must do that subtraction itself; there is no field to
read. That sample array is also the timeline the post-game graph draws.

### NOT decoded: the post-game stride-`0x150` row

To be explicit, since it is easy to assume otherwise: none of the above
maps the post-game row layout behind `statsTracker`. Those offsets
(`+0x8` player number, `+0x20..+0x2C` gathered quad, `+0x38` villager
peak) remain the only known ones in that structure, and the rest of its
`0x150` bytes are unmapped. The emitter reads the LIVE objects, not
that row.

That is now mostly a moot target: everything the row was wanted for is
reachable live and per player through the routes above, and the row
itself only exists once a match has ended. If it is ever decoded, the
writer that populates it — not the reader — is the thing to find.

**The writer hunt was run, and it did not decode the row — but it did
explain why the old chain was so fragile.** `+0x5DA4860` is not the base
of a stride-`0x150` array at all. It is the pointer of a
`{ptr, size, capacity}` vector — size at `+0x5DA4868`, capacity at
`+0x5DA486C` — holding 8-byte POINTERS, built and sorted by
`FUN_7ff622c23380` (`+0x1BD3380`) for the post-game screen's player
list. The wired chain `+0x0 → +0x248 → +0x500` therefore walks *into
that vector's contents* rather than following a declared structure,
which is exactly the shape of a route that resolves by luck, reads
plausibly once, and lands in freed heap the next match. Anyone
returning to this should start from the vector's ELEMENTS, each of
which is a pointer to a per-player post-game object, rather than from
the old offsets.

### A proper "match in progress" flag — not found; use a positive test

`IsGameOver` exists as a name (`+0x472EF80`) but is a **UI view-model
property**, registered with a getter (`FUN_7ff6218ba8c0`) that reads a
byte at view-model `+0x7D8` through the reflection layer. It is not a
global, and reaching it means resolving a view model that only exists
while its screen does — worse than what we have.

Until a real flag turns up, the honest best is a **positive** test
rather than the current inference from a failed dereference:
`worldRoot → +0x8` (the world) non-null, and optionally the player
table's count at world `+0x1E0` being sane. Both are cheap, both are
evidence that a world EXISTS rather than evidence that something broke,
and the distinction matters because a deref failure cannot tell "no
match" apart from "wrong offsets".

### PER-PLAYER OBJECTS BY STATIC CHAIN — the vtable sweep can go

The emitter obtains its per-player object from `FUN_7ff6214abdd0`
(`+0x45BDD0`), whose body is a plain table lookup:

```
mgr    = [AoMRT_s.exe + 0x53E5048]
obj    = [mgr + 0x8]
count  =  u32 [obj + 0x170]        bounds-checked before indexing
table  = [obj + 0x180]             8-byte stride, slot 0 = Gaia
player = [table + playerId*8]
```

**Verified live**: slot 1 holds an object whose `+0x0` is exactly the
resolved `playerObjectVtable` and whose `+0x8` reads 1. So this chain
reaches precisely the objects the whole-memory sweep hunts for — age,
god, name, colour, score and player number — for a couple of
dereferences instead of a multi-second 4 GB pass.

*Not yet wired, and — importantly — wiring it would NOT remove the
memory sweep.* This was assumed and is wrong, so it is worth stating
plainly. `refresh_vtable_records` runs **one parallel pass carrying
three targets**: the player vtable, the join (HUD record) vtable, and
the unit-manager structural needle. Its own comment says the price is
"per pass, not per target". Sourcing players from the static chain
removes one target from a pass that must still run for the other two,
so the multi-second 4 GB cost stays exactly where it is.

What the chain WOULD buy is smaller but real: player identity, age, god
and score would resolve **immediately** on attach instead of waiting
for a sweep plus its cooldown, which is the bulk of match-start
latency. Worth doing for that reason — not for the sweep.

**Killing the sweep outright needs static routes for all three.** The
players now have one. The unit managers do not. And the HUD economy
record — the hard case — **no longer needs one at all**:

### CURRENT resources, from the same static route — the HUD record is redundant

`kbGetResourceAmount(int playerID, int resourceID)` ("the current
stockpile amount", help at `+0x4318320`) registers implementation
`+0x1C09F60`, and that implementation is **byte-for-byte the same walk
as the gathered one** — same `worldRoot`, same player table, same
`+0x240` stats object. The only difference is the stat kind: it asks
for **kind 1** where the gathered totals are kind 0.

Kind 1's container, from the accessor's switch, is
`[[stats + 0x20] + 0x468]`. And `stats + 0x20` turns out to be a
**back-pointer to the player object**, so in practice:

```
array = [player + 0x468]
raw   =  u32 [array + resourceId*8]
value = (raw + 0x5BFFCF66) ^ 0x723B74F9   → f32 bits, same as gathered
```

**Verified live**: player 1's index 2 decodes to `107.44` while the HUD
read food 107, and index 0 to `372.0` — same `0=gold 1=wood 2=food
3=favor` order as everything else. The entries' high dwords are a
constant (`0x8AC8AFAF`), which is the 64-bit obfuscation's upper half
and confirms directly that only the low dword matters.

**This removes the reason the HUD record class is in the config at
all.** It was wired only because it was the one place current
food/wood/gold/favor had ever been found. With current resources,
gathered totals, pop, age, god, name, colour and score all reachable
from the static player table, the HUD record — and the value-join built
to attach it, and its sweep target — can go. That also dissolves the
schema constraint that blocked the player chain, since a `pointer`
element with no join is already expressible.

*The one schema addition it needs:* a field currently supports a single
dereference (`offset` → deref → `+derefOffset` → read), and this path
needs two (`+0x20` → deref → `+0x468` → deref → `+ r*8`). A
`derefOffsets` CHAIN on the field — each entry added then dereferenced,
with the existing `derefOffset` as the final add — covers it and stays
backward compatible.

That leaves the **unit managers** as the last sweep target — *and* the
HUD record, for the reason below.

### Villagers and idle villagers are NOT stat kinds — the HUD record stays

The obvious next step was to check whether `villagers`, `idleVillagers`
and the per-resource gatherer counts are reachable as stat-accessor
kinds, which would let the HUD economy record be dropped entirely. They
are not.

Both are registered UI properties, and their getters were reached the
same way `IsGameOver`'s was — the registration stores the getter
pointer beside the name:

| property | registration | getter | reads |
| --- | --- | --- | --- |
| `VillagerAmount` | `+0xDA0E70` | `+0xDA0D70` | view-model `+0x4C` |
| `IdleVillagerAmount` | `+0xDA1050` | `+0xDA0F50` | view-model `+0x50` |

Both getters simply return a **cached field of the view-model object**.
They do not call the stat accessor, do not touch the per-player object,
and have no simulation-side source of their own. So these values live
in UI state by construction, which is exactly what the HUD record
already is — reading them means reading a view model, and the sweep for
that class is what finds one.

**Consequence: the HUD record cannot be dropped**, and the sweep keeps
that target. Current resources were the only field the record was
uniquely needed for, and they now come from the player object; but
villagers, idle villagers and gatherers still have no other known
source.

If someone wants to finish this, the next hop is the **writer** of
those view-model fields (`+0x4C`/`+0x50`), not the getter — whatever
populates them must compute from the simulation, and that computation
is the reusable source. That is a genuinely open lead, not a dead end.

*(An earlier revision said `FUN_7ff6212c7220` was "a second, independent
route to the same stats this document already reaches through `+0x240`".
**That is wrong** — they are two different objects. See the next
section.)*

### THERE ARE TWO STATS OBJECTS — a correction that invalidated a whole probe

Every offset in the telemetry emitter is relative to an object that is
**not** the one at `player + 0x240`. Both are per-player, both hold
statistics, and assuming they were the same produced a probe that read
consecutive integers where villager peaks should have been.

```
resStats = [player + 0x240]
    kbGetTotalResourceAmount's object.
    Gathered totals: decode(u32 [[resStats + 0x2E8] + r*8]).
    This is the one the overlay ships, and the one ground-truthed
    against the post-game Economy table.

telStats = FUN_7ff6212c7220(player)          (+0x277220)
    idx  =  u32 [player + 0x2A8]                   0xFFFFFFFF = none
    recs = [[AoMRT_s.exe + 0x542C5C8] + 0x890]     stride 0x18 records
    n    =  u32 [AoMRT_s.exe + 0x542C5C8 + 0x880]
    valid when idx < n and i32 [recs + idx*0x18] != -1
    telStats = [recs + idx*0x18 + 8]         (then an RTTI dynamic_cast)
    Everything the emitter reads — E_Total*, the peaks, the timeline
    samples, IdleVillagerSeconds, the trade containers — lives HERE.
```

The tell that something was wrong was not an error. It was six
consecutive integers (`213 214 215 216 217 218`) sitting where six
unrelated counters should have been: real statistics do not count up by
one per field. **Reading a plausible-looking number from the wrong
object is the failure mode this whole document keeps re-learning**, and
the only thing that catches it is knowing what the values ought to look
like before you read them.

`--stats-probe` walks both objects and prints them side by side.

### The second and third accessors, decoded

`FUN_7ff622d5a910(slotAddr, i)` is the indexed reader every container
goes through, and it is exactly the arithmetic already in `gathered.rs`:

```c
if (*slotAddr && i >= 0 && i < resourceCount)
    return (u64[*slotAddr + i*8] + 0xE2793B5BFFCF66) ^ 0x8BAB2AC3723B74F9;
```

so a "container" is a slot holding an array pointer, and its entries are
8 bytes apart with only the low dword meaningful.

`FUN_7ff6214c6920(telStats, &out, kind, filter)` — plain `i32` fields on
`telStats`, no obfuscation, with the emitter's own label for each:

| kind | field | emitter label |
| --- | --- | --- |
| `0x1A` | `+0xC8` | `E_VillagerPeak` |
| `0x2B` | `+0xCC` | *(never called)* |
| `0x2C` | `+0xD0` | `E_FishingShipPeak` |
| `0x2D` | `+0xD4` | `M_LargestArmy` |
| `0x2A` | `+0xD8` | `TotalRelicsCaptured` |
| `0x2E` | `+0xDC` | `GodPowersUsed` |
| `6` | `+0x160`, or `[+0x180] + proto*4` when a proto filter is given | `M_UnitsKilled` / `M_VillagersKilled` |
| `8` | `+0x168` | `M_BuildingsRazed` |
| `0xF` | `f32 [+0x60 + i*4]`, or `+0x78` unfiltered | — |
| `0x19` | the PLAYER object: `+0x6F8` if non-negative, else `+0x718 + i*4` | `O_Score` |
| `0x14` | the player object via `FUN_7ff6212d2090` | `O_Titans` |

`0xC8`–`0xDC` is one contiguous run of six counters, which is why the
wrong-object read showed a counting sequence.

`FUN_7ff6214c6cc0(telStats, &out, kind, filter)`:

| kind | field | emitter label |
| --- | --- | --- |
| `2` | container `+0x1A0` | `E_TradeProfit` |
| `9` | `+0x164` | *(never called)* |
| `10` | `+0x16C` | *(never called)* |
| `0x12` | `[[+0x53E5048 + 8] + 0x340] + 0x58 + i*4` | `PercentageMapExplored` |
| `0x29` | container `+0x208` | *(never called)* |

**`UnspentResources` (kind 1) hits the `default` case and always returns
0.** It is dead in this build — worth knowing before anyone tries to
show it.

For a container read with a negative filter the accessor returns
`(int)u64[container + 8] - 0x68AA015C`: a third obfuscation, an add with
no xor, over the container's own total slot.

**Spent totals, exactly.** From the emitter, over the timeline samples
(count `telStats + 0x100`, base `[telStats + 0x110]`, stride `0xB0`):

```
last     = base + (count - 1) * 0xB0
spent[r] = (int)decode(u32 [[last + 0x50] + r*8])
         - (int)decode(u32 [[last + 0x38] + r*8])
```

each side truncated *before* the subtraction, in the usual
`0=gold 1=wood 2=food 3=favor` order. Since `+0x50` is a total and
`+0x38` a stockpile, **spent should equal gathered minus current** —
both of which the overlay already reads, so this may need no new memory
access at all. `--stats-probe` prints both derivations side by side;
they have not yet been compared on a live match.

### THE VILLAGER WRITER — found, and it is a static route

The open lead was: whatever populates the view-model fields `+0x4C` and
`+0x50` must compute them from the simulation, and that computation is
the reusable source. It does, and it is a plain copy.

Finding it took one new script, `ghidra/scripts/FieldWriters.java`,
which scans for `[reg + disp]` memory operands and keys the hits by
*(function, base register)* — so a function touching several of the
requested offsets through one register ranks first. The offsets `+0x4C`
and `+0x50` are so common that the whole image yields 120 sites, but
**only 14 of them use a base register other than `RSP`/`RBP`**, and
stack frames are exactly what the register key filters out. Of those 14,
one sits in the same `+0x874xxx`/`+0x875xxx` region as the caller of the
property registrar that declares `VillagerAmount`.

`FUN_7ff6218c5450` (`+0x875450`), a per-frame HUD update:

```c
vm = [this + 0x780];                 // the villager panel's view model
if ([[0x53E5048 + 8] + 0x3F8] && (vm[0x48] || vm[0x4C] || vm[0x50])) {
    vm[0x48] = -1; vm[0x4C] = -1; vm[0x50] = -1;      // "unknown"
    src = [[AoMRT_s.exe + 0x53E5048] + 8];
    src = [src + 0x3F8];
    if (src) {
        vm[0x48] = u32 [src + 0x20];
        vm[0x4C] = u32 [src + 0x24];    // VillagerAmount
        vm[0x50] = u32 [src + 0x28];    // IdleVillagerAmount
    }
}
```

So villagers and idle villagers are a **static chain**, no sweep:

```
mgr = [AoMRT_s.exe + 0x53E5048]      the same static as the player table
obj = [mgr + 0x8]                    the same object; +0x180 is the player table
src = [obj + 0x3F8]
      u32 [src + 0x20]   a third counter (the panel shows three)
      u32 [src + 0x24]   villagers
      u32 [src + 0x28]   idle villagers
```

**The catch, stated plainly: the update takes no player argument.** One
call site, one view model, no index — so this is almost certainly the
*viewed* player's panel, and the overlay's requirement is per-player
data. Until `[obj + 0x3F8]` is examined on a live match it is not known
whether it is one player's counters or the head of a per-player table,
and that single question decides whether the HUD-record sweep target can
finally go. `--stats-probe` prints the chain plus a `0x80`-byte window
around it precisely to settle it: one player's panel has unrelated
neighbours, a per-player table repeats at a stride.

Chain-resolves-and-reads-zero on a dead world, which is the expected
shape and proves nothing either way.

*Note also what this makes of `[obj + 0x3F8]`: an object scoped to the
viewed player, reached from a static. That is the shape the separate
"viewed player static" lead has been looking for.*

### THE MATCH-IN-PROGRESS TEST — and why the previously recommended one fails

An earlier section proposed testing for a live match by checking
`worldRoot → +0x8` non-null plus a sane player count, on the grounds
that this is positive evidence rather than an inferred deref failure.
**Both checks pass on a world that has been torn down**, so the
recommendation was wrong and is superseded by this one.

Observed on a live process sitting past the end of a replay:

| read | value |
| --- | --- |
| `worldRoot → +0x8` | non-null |
| `world + 0x1E0` (player count) | 3 — correct |
| player table | populated, three plausible heap addresses |
| `[player + 0x240] → +0x2E8` gathered quad | decoded to **7526 / 7039 / 9852 / 181** |
| `player + 0x0` (vtable) | **0** |
| `player + 0x8` (player number) | **0**, in table slot 1 |
| `player + 0x2A8` (telStats index) | **0xFFFFFFFF** |

Those gathered values are exactly the previous match's post-game Economy
table. So the chain does not merely survive teardown — **it keeps
returning correct-looking numbers for a match that has ended**, which is
strictly worse than returning nothing.

What actually distinguishes the two states is that a freeing allocator
writes its own bookkeeping over the start of the block, and that is
where the vtable and the player number live. The test:

> A player-table entry belongs to this match if its `+0x0` is non-zero
> **and** its `+0x8` equals its slot index. A match is in progress if any
> entry passes.

Cheap, needs no signature, and unlike the vtable-scan path it does not
depend on having resolved a vtable address first. Gaia is slot 0 and
numbers itself 0, so it passes — dropping Gaia is the row builder's job,
not this test's.

**The test is right; applying it to the world table was wrong.** It was
shipped for one commit as `verifySlotAt: "0x8"` on the `statsArray`
binding and a live replay immediately disproved it — see the next
section, which is the more important finding.

### THERE ARE ALSO TWO PER-PLAYER OBJECT CLASSES

`world + 0x1D8` and `[[+0x53E5048 + 8] + 0x180]` are both player-indexed
tables, both slot-0-is-Gaia, both length 3 in a 1v1 — **and they hold
different objects.** Live, at the same index:

| | world table entry | alt table entry |
| --- | --- | --- |
| `+0x0` | `0` | `0x7FF62574A998` = `playerObjectVtable` |
| `+0x8` | `0` | `0` / `1` / `2` — the player number |
| `+0x240` | the resource-stats object | a code pointer (means something else) |
| `+0x2A8` | `0xFFFFFFFF` | a live registry index (1924 / 3103 / 3091) |
| `+0x6FC` | `0` | the score |
| `+0x3C` | ASCII `"teal"` | — |

So the world table's class is **not** polymorphic and carries no player
number, which is why `verifySlotAt: "0x8"` on it would have passed only
for Gaia and silently deleted every real player's gathered totals. It
is removed, and the shipped-config test now asserts it stays removed.

This also explains why the route is safe as it stands: `stats_for` is
only ever called for players the vtable sweep already found *alive*, so
the freed-world reads it would otherwise be exposed to are unreachable
in practice. The dead-world danger was real but not reachable.

What the world-table entries do prove, verified live on all three slots,
is `[[entry + 0x240] + 0x20] == entry` — the stats object's back-pointer
returns to its own entry. That is a genuine structural check if one is
ever wanted here.

**And it fixes the probe.** Read `+0x2A8` on the *alt* entry and the
telemetry-stats object resolves; read it on the world entry and it is
`0xFFFFFFFF` forever. Everything in the section below depends on that.

### VALIDATED LIVE — peaks, spent, totals, score components

Run against a running (unpaused) 2-player replay, `match in progress:
YES`:

**`E_Total*` is the gathered quad, exactly.** `f32 [telStats + 0x50..]`
read `5873.66 / 6079.86 / 7902.44 / 150.86` while the obfuscated
`[resStats + 0x2E8]` quad read the same four numbers to the last
decimal, for both players. So an unobfuscated copy exists — though it
sits behind the longer chain, so it is a cross-check rather than an
upgrade.

**Spent totals: `gathered − current` is correct.** Player 1's
sample-derived and live-derived figures agreed on all four
(`4497 / 5840 / 6910 / 99`). Player 2's differed by tens because the
timeline sample lags — 158 samples exist, taken periodically, and the
replay was moving. The emitter uses the sample only because it runs at
match end; live, the subtraction the overlay can already do is the
better answer, and it needs no new memory access.

**The peaks are real**, and the fishing-ship peak confirms the mapping
outright: `18 / 19` for the two players, which is *exactly* the
post-game figure recorded for this replay in an earlier session. The
villager peaks read `63 / 56` against a known final `67 / 58` — still
climbing, which is what a peak mid-replay should do.

**`E_VillagerPeak` was then ground-truthed by controlled experiment**,
in a skirmish the operator played, against their own HUD:

| operator action | HUD villagers | `telStats + 0xC8` | `+0xCC` |
| --- | --- | --- | --- |
| (baseline) | 8 | **8** | 8 |
| trained 2 | 10 | **10** | 10 |
| deleted 2 | 8 | **10** | 10 |

So `+0xC8` matches the count exactly, rises with it, and **does not
fall** — peak semantics, confirmed, and the emitter's name for it is
right. The training step was accidental on the operator's part, which
makes it the better test of the two: nobody was waiting for a
particular number.

The same table is the negative result that matters: **neither field is
the current villager count.** `+0xCC` shadowed `+0xC8` through every
sample here, though the two are genuinely different measures — mid-replay
they read `63` against `45`. This skirmish was simply too short and too
lossless to separate them.

| field | player 1 | player 2 |
| --- | --- | --- |
| `E_VillagerPeak` `+0xC8` | 63 | 56 |
| *(unlabelled)* `+0xCC` | 45 | 40 |
| `E_FishingShipPeak` `+0xD0` | **18** | **19** |
| `M_LargestArmy` `+0xD4` | 33 | 52 |
| `TotalRelicsCaptured` `+0xD8` | 1 | 1 |
| `GodPowersUsed` `+0xDC` | 3 | 3 |
| `M_UnitsKilled` `+0x160` | 66 | 21 |
| `M_BuildingsRazed` `+0x168` | 2 | 1 |
| `IdleVillagerSeconds` `+0x2C` | 80 | 240 |

Kinds 9 (`+0x164`) and 10 (`+0x16C`) are **`f32`, not `i32`** — they
read as billions until reinterpreted (`0x45AE9C00` = 5587.0,
`0x431C0000` = 156.0). Still unlabelled; the emitter never calls them.
The container at `+0x208` (kind `0x29`) also holds real values
(`1800 / 645 / 2645 / 55`) and is likewise unnamed.

**Score components sum exactly.** `EconomyScore + MilitaryScore +
KillsScore` = the total, for both players: `9841 + 8197 + 1396 = 19434`
and `8548 + 6369 + 667 = 15584`, each matching `+0x6FC` and `+0x718`.
The earlier note that they missed the total by 17 was not reproduced,
and it predates telling the two player classes apart. `+0x6F8` reads
`-1` on every player, which is exactly the "override unset" the emitter
falls back from — the decompile confirmed value-for-value. **Wired into
the config** as `economyScore` / `militaryScore` / `killsScore`.

**DISCONFIRMED: the HUD villager panel is not the villager source.**
`[[+0x53E5048 + 8] + 0x3F8]` resolves to a real vtable'd object, but
`+0x20 / +0x24 / +0x28` read `0 / 0 / 0` in two separate live replays,
including one where the view was following a player, while both players
had villagers throughout. The parent object is definitely right — the
alt player table at `+0x180` hangs off it and resolves perfectly. The
decisive detail is that the object's first `0x30` bytes were
**byte-identical across two different game sessions**, which is an
uninitialised singleton, not a live panel. The identification of
`FUN_7ff6218c5450` as the writer of *those* view-model fields was
circumstantial — same code region as the registrar that declares
`VillagerAmount` — and it does not survive the reading.

**The next attempt got closer and also did not land.** The peak
recorder `FUN_7ff6214e7270` (`+0x497270`) assigns a villager-ish count
from `FUN_7ff6214a0a80(player)`, and that accessor is small:

```c
longlong FUN_7ff6214a0a80(longlong player) {
    ctx = FUN_7ff621499b10();
    if (ctx && ctx->[0xC8] > 0xC3 && (ctx->[0xC0]->[0x18] & 8))
        if (FUN_7ff621498750(player))
            return FUN_7ff621498750(player) + 0x8B0;
    return player + 0x500;
}
```

`FUN_7ff621498750(x)` turned out to be a plain owner lookup — it reads
`u32 [x + 0x208]` as an index into the alt player table
(`[[+0x53E5048 + 8] + 0x180] + idx*8`, bounded by `+0x170`). So the
guarded branch resolves to `playerObject + 0x8B0`.

**Both branches read 0.** `u32 [player + 0x500]` and
`u32 [player + 0x8B0]` are zero for every player, on both player
classes, in a live match. So `param_1` to `FUN_7ff6214a0a80` is not a
player object at all — more likely a unit or entity, which would also
explain why `+0x208` is an owner index there. The chain was followed on
an assumption about its argument type that the readings do not support.

**The mod was NOT the confound, and neither was spectator mode.** Both
were checked. The panel route was retested in a *played skirmish* with
the full player HUD present and the same `0 / 0 / 0` came back, and the
object's first `0x30` bytes were byte-identical to both replay sessions.
Separately, the `obelisk-clean-spectator` mod only overrides the two
spectator HUD files, hides elements with `Opacity="0"` rather than
removing them (deliberately, so the per-player economy records survive),
and contains no `VillagerAmount` binding at all. Worth recording because
"our own UI mod changed what the game built" was a live hypothesis and
it is now excluded.

**Where that leaves the sweep.** The HUD record stays. Four routes to
per-player *current* villagers have now been tried and failed — the
view-model panel, `player + 0x500`, `player + 0x8B0`, and the peak
fields `telStats + 0xC8/+0xCC`, the last ruled out by the delete test
above. The pattern in the first three is worth naming: each was reached
by assuming what a decompiled function's *argument* was, and each read
plausible-looking zeros rather than erroring.

### Starting from ground truth instead — two results and a trap

The plan was to stop guessing at function arguments and instead start
from the HUD record's `+0x94`, which is validated and live, and walk
back to its writer. That was run. It produced one clean negative, one
useful positive, and a trap worth naming.

**Negative: there is no static table of HUD economy records.** The
record manager is already reachable —
`[AoMRT_s.exe + 0x53E5500] → +0x180` is the *viewed* player's record —
so its vtable is ground truth needing no signature. Scanning the whole
manager object (`0x800` bytes, plus one level of indirection through
every slot) for other pointers to objects carrying that same vtable
found **exactly one: the viewed record itself**, reading `pop 9`,
`villagers 8` against an operator screen showing 8. So the other
players' records are not hung off the manager, and **the sweep target
stays**.

**The trap: searching by offset finds homonyms.** `FieldWriters` on the
record's `+0x94 +0x98 +0x9C +0xA0 +0xA4 +0xA8` turned up
`FUN_7ff621db6fe0` (`+0xD66FE0`), which writes all six through one
register — a perfect-looking hit. It is a **max-merge**
(`if (dst[f] < src[f]) dst[f] = src[f]`) over a *different class*, and
its caller `FUN_7ff621db7520` walks the alt player table building
`0x140`-byte records through `FUN_7ff621db63f0(record, playerIndex)`.
Those records use the same offsets for entirely different things:

| offset | in the config's HUD record | in the `0x140` summary record |
| --- | --- | --- |
| `+0x84` | pop (join key) | a decoded stat from container `player + 0x180` |
| `+0x94` | **villagers** | `E_TotalTributeReceived` (`u64 [player+0x210]` + bias) |
| `+0x98` | **idle villagers** | `E_VillagerPeak` (`telStats + 0xC8`) |
| `+0x9C` | food | the unlabelled peak (`telStats + 0xCC`) |
| `+0xA0` | wood | `E_FishingShipPeak` (`telStats + 0xD0`) |
| `+0xA8` | favor | `M_LargestArmy` (`telStats + 0xD4`) |

Nothing about the hit announced this. It had to be caught by reading
what the writes actually *were*, which is the third time in one session
that a plausible-looking match on this data turned out to be a different
object. **Offsets are not identities.** When `FieldWriters` produces a
candidate, confirm it against a value already known to be live before
believing it.

**Positive, and worth keeping:** `FUN_7ff621db63f0(record, playerIndex)`
is a complete, statically-reachable per-player summary builder — it
walks the alt player table and fills a record from `telStats` and the
player object, with no sweep anywhere. If a post-game summary feature is
ever wanted, start here. It also **independently corroborates today's
peak table from a second call site**: it reads `telStats + 0xC8`,
`+0xCC`, `+0xD0`, `+0xD4` for exactly the fields the emitter names, which
is a different function reaching the same conclusion.

Current villagers per player remain unfound. Five routes now.

### THE CURRENT-RESOURCE FIELDS WERE DEAD — and that is why the sweep gated the overlay

`player.gold/wood/food/favor` were declared at a flat `+0x468` on the
`player` struct. That struct is filled from the **vtable-scanned** player
class, and that class has no resource array there. Confirmed live on
four players: `[altEntry + 0x468]` is null for every one of them, while
`[worldEntry + 0x468]` decodes correctly. A failed field read drops
silently, so the fields simply vanished and resources came from the HUD
record via the join — which is exactly why the overlay could not draw
until the multi-second sweep had found that record.

The offsets were never wrong; they were on the wrong class. `+0x468`
belongs to the world-table class, and the note claiming these "win over
the HUD record's copies because the player struct is merged before the
join" was describing something that never happened.

**Fixed by moving them onto the route that reaches them.** The stats
object's `+0x20` is a back-pointer to the world-table entry, so from
inside the `statsArray` binding the array is two hops away. That needed
a field-level deref chain, now `derefOffsets`:

```
offset 0x20 → deref → +0x468 → deref → + resourceId*8 → u32 → decode
```

Verified live and simultaneously against `--stats-probe`: the config
emitted `P1 food=41  P2 food=13` while the probe read `41.15` and
`13.09`. Per player, correct, and off a pure static chain.

### Rows before the sweep: `seedChain`

With resources no longer needing the join, the only thing keeping the
overlay dark was that the *rows* came from the sweep. They no longer
have to. `playerManager` (AoB-anchored, `+0x53E5048`) → `+0x8` →
`+0x180` is a pointer table of the very objects the sweep hunts, and
`playerArray.seedChain` walks it before sweeping.

Three points that make this safe and worth having:

- **Seeded addresses are not trusted.** Each must still carry the class
  vtable, the same check a swept address faces, so a stale table or a
  torn-down world yields addresses that drop out rather than phantom
  players.
- **`last_sweep` is deliberately not stamped.** Seeding finds players
  and nothing else; pretending a sweep ran would delay the pass that
  finds the economy records and unit managers by a full cooldown.
- **The seeding poll skips the join-driven sweep.** After seeding the
  join is incomplete by construction, and the existing trigger would
  have swept immediately — putting the whole point of seeding back on
  the critical path. That snapshot now goes out with players, ages,
  gods, names, colours, scores, current resources and gathered totals,
  and the sweep runs on the next poll to fill in villagers, idle
  villagers, gatherers and unit counts behind it.

The sweep is not removed and cannot be yet — it still reaches the HUD
economy records and the unit managers, and today's manager scan showed
no static table for the former.

**Still needs new binding machinery.** Everything on `telStats` is
reached by reading a `u32` index off the player object and using it to
index a *different* registry — `[[+0x542C5C8] + 0x890] + idx*0x18 + 8`,
guarded by `i32 [rec] != -1` and a count at `+0x880`. No existing
binding expresses "read an index here, then look it up over there", and
a `--find-refs` sweep for the telStats address found no pointer to it
from any object the config already reaches. So the peaks are validated
but not yet shippable; the registry lookup is the piece to build.

**Built — `bindings.killCounts`.** The registry lookup above now exists
as a binding, wired first for the kill statistics: it reads
`i32 [telStats + 0x160]` (the emitter's `M_UnitsKilled`) into
`values.unitsKilled`, and the per-proto kills array
`[telStats + 0x180] + proto*4` (the emitter's `M_VillagersKilled` path,
stat kind 6 with a proto filter) as `RawPlayerData.kills`, nonzero
entries only. The app classifies the victims through the proto table's
`AbstractVillager` tag into a villagers-killed pill — which is how
dwarves, Kuafu, Hero Kuafu and hero citizens count without a hand-kept
list. Two caveats, both recorded in the config: the `statsRegistry`
static is a raw module offset (`0x542C5C8`, no AoB anchor found yet, so
it moves on a patch), and **the per-proto array's victim-proto indexing
is not yet ground-truthed live** — the unfiltered total was validated
in a running replay (66/21), but the array read rests on the decompiled
accessor and the emitter's labels. `--stats-probe` now dumps the
array's nonzero entries per player exactly so one replay with known
kills can settle it: the entries should decode (via the proto table) to
units the opponent actually lost, and their sum should land near
`M_UnitsKilled`. The peaks remain reachable through the same binding
shape whenever they are wanted.

---

## Tech status (armory upgrades) — open; four storage shapes ruled out

Goal: per-player armory tiers for the overlay's armory row (UI shipped,
fed by the mock only). Session: a live skirmish where the operator
researched Copper Weapons (tech-tree file index 683), Copper Armor
(686), Copper Shields (689) and Bronze Weapons (684) one at a time —
four controlled transitions at known times, with differential bitmap
captures (`--scan-from/--scan-to`) around each.

**All four cheap hypotheses about where tech status lives are
disproved**, each by arithmetic the sets themselves could not satisfy:

- *Dense u32 status array in file order.* The u32 transition sets for
  1→2/1→3/1→4/2→3/2→4 were captured for weapons and armor; pairs at
  `armor = weapons + 3*stride` existed above chance for 1→3, but the
  three-point test — `shields = weapons + 6*stride`, i.e. shields at
  exactly twice armor's distance whatever the per-tech size — returned
  **zero** at every per-tech size up to 64KB (checked at 4-byte
  granularity via a joint delta histogram; flat noise, all singletons).
- *Dense u8 status array.* 32,694 bytes made a 1→3 transition when
  Bronze Weapons completed; **zero** carried the fingerprint that four
  researched armory techs in file order would print around them
  (`3,3,x,3,x,x,3` over bytes 683..689).
- *Research-order id list.* No `683,686,689,684` u32 sequence (the
  actual research order) exists anywhere in memory, at stride 4, 8, 12
  or 16.
- *Sorted researched-id list.* No `683,684,686` skip-sequence (685
  unresearched) either.
- *Tech objects carrying their own id near the status.* The value scans
  for 683/686/689 crossed with the transition sets share **no**
  consistent id-to-status offset within ±0x80.

So either statuses are packed in a shape none of these probes see (a
bitfield, a hash map keyed elsewhere), or tech ids are not tech-tree
file order at all — the proto-id lesson again. Two runs of guessing is
enough; the next step is reading the game's own accessor.

**Found on the way:** memory holds ~117 dense u32 tech-id tables —
consecutive runs `683,684,685,...`, some with civ-shaped gaps
(`...692,746,747...`). Id lists, not statuses, but they confirm plain
u32 tech ids in memory, and they are a re-findable structure if an
anchor into the tech system is ever needed.

**Next step (needs Ghidra, deferred until the machine with it is
available):** find the string `kbTechGetStatus` (fallbacks:
`TechGetStatus`, `techStatus`, `kbTechIsActive`), follow its xref to
the scripting registration, decompile the NATIVE function registered
beside it, and read the route out of its body — which object, which
offsets, what encoding. This is exactly how `kbGetTotalResourceAmount`
handed over the resource route. The four-research calibration protocol
above then becomes the verification, not the search: one Iron-tier
research against the decoded route settles it.

(The session's bitmap/session artifacts were scratch — candidate
addresses die with the match, so the METHOD above is the asset, not the
files.)

**Update: the deferred Ghidra step has since been run and the route
decoded — see "Tech status — the accessor decoded; a fully static
route" near the end of this document.**

---

## Observer gate — SOLVED and shipped

**The game's own state enum is the gate, and it is wired.** The route:

```
anchor = AoB "48 8D 0D ?? ?? ?? ?? E8 ?? ?? ?? ?? E8 ?? ?? ?? ?? 90 48 85 DB 74 ?? 48 8B 03 BA 01 00 00 00"
         (rip-relative, resolves 0x20 BEFORE the static)
state  = u32 [anchor + 0x20]        no dereference
```

On the session that found it: anchor `0x7FF626193F80`, state
`0x7FF626193FA0` (module `+0x5143FA0`). A second static at
`+0x5148C40` mirrors it exactly.

**Values, from the game's own state-name table** (name strings at
`+0x41E3428..`, pointer table from `+0x41E2AA0`):

| value | name | overlay |
| --- | --- | --- |
| 7 | `InSPSkirmishGame` | **blocked** |
| 8 | `InMPCasualGame` | **blocked** |
| 9 | `InMPRankedGame` | **blocked** |
| 10 | `InMPAsObserverGame` | allowed |
| 11 | `InReplayGame` | allowed |

**How the numbering was pinned — two live anchors, not counting.** A
single session that played a skirmish and then watched a replay made
the transition **7 → 11**, and those two values land exactly on
`InSPSkirmishGame` and `InReplayGame` in the table. That fixes the
table's alignment and therefore every value between them. The first
guess (a table starting at `+0x41E2AB0`, giving 5 → 9) was **wrong**:
its differential returned 712 hits and not one module static, while
7 → 11 returned 65 hits including six statics. A state global lives in
the module image, so the shape of the result chose the reading.

*Method note worth keeping:* capture the `--scan-from` bitmap for
BOTH candidate readings before the state changes. The bitmaps cost one
sweep each and are void once the process exits; having both meant the
wrong guess cost nothing.

**Which static, decided by a second transition.** Six module statics
survived; starting another skirmish separated them instantly (no
sweep — six reads). Two returned to 7 while four stayed at 11, and the
two that tracked are the state. The four were the plausible-looking
ones (followed by small flag-like integers); the two real ones sit
just before a wide-string pool ("MainGame…"), which had made them
*look* like string lengths that coincidentally read 11. Adjacency is
not evidence; the transition is.

**Still not directly observed: 10 (`InMPAsObserverGame`).** It follows
from an alignment that two anchors pin, which is strong, but nobody has
watched the number read 10. Observing a real multiplayer game confirms
it — worth doing before a broadcast depends on it, because if it is
wrong the failure mode is a caster's empty overlay.

**Enforcement lives in the helper** (`gate_allows`, checked at the top
of `poll_and_emit` before any binding is read), not in the app: the app
is one consumer among several — overlay, OBS clients, the state bus —
and a UI-level check would leave the data flowing behind it. It fails
closed at every step: no gate chain, an unresolvable chain, an
unreadable static, or an unlisted value all report no players, and the
cached vtable records are dropped so a snapshot taken while observing
cannot survive into a game the same person then plays.

**Verified live, both directions, in one skirmish.** With the shipped
config the helper reported 0 players and no clock; with a scratch
config identical except for `allowStates: [7]` it reported both players
in full. Same process, same moment — so the gate is reading the state
and acting on it, not merely failing.

### The two supporting measures, both shipped

The gate protects this app. These close the ways around it.

**The calibration CLI is gone from shipping builds.** It is behind a
cargo feature (`calibration`) that is OFF by default, so a plain
`cargo build` produces the shipping binary and dev opts in
(`pnpm build:helper`); `pnpm dist` uses `build:helper:dist`, which does
not. This was not merely surface reduction — the CLI's `--poll` path
calls the scan directly instead of going through `poll_and_emit`, so it
**bypassed the observer gate entirely**, as did `--stats-probe`,
`--gathered-totals` and every `--inspect`/`--scan-*` command. Verified:
the shipping binary answers `--inspect` and `--scan-value` by opening
the stdio protocol and waiting, having read nothing.

**Config import is gone, and the gate's policy moved into the binary.**
The gate was configured *by* the config: deleting its
`observerGate` section (which `gate_allows` treated as "no gate, allow")
or widening `allowStates` turned the gate off in seconds, and even a
kept gate could point its chain at any address that happens to read 11.
So: the Diagnostics tab's "Import config…" and its whole IPC path are
removed — a game patch is answered with a new app build — and the
helper now refuses a config that declares no gate (except against
`test-target.exe`, identified by the ATTACHED process's own path rather
than the config's claim) or whose `allowStates` names anything outside
`GATE_ALLOWED_STATES`. A unit test pins that policy.

What this does not fix, and cannot: someone who reverses the binary for
the offsets can write their own reader, which is true whether or not
Obelisk exists. The goal is that Obelisk itself reads only as an observer.

---

## Observer gate — the hunt (superseded by the section above)

Goal: refuse to show data unless the local user is an OBSERVER or
watching a REPLAY, so the shipped app cannot be used by a player to see
an opponent's economy. The gate belongs in the helper, not the UI —
this is a correctness boundary, not a display preference.

**The game distinguishes exactly the cases we need.** A name table of
game-state strings sits at `+0x41E3428..+0x41E3498`, in this order:

```
InSPSkirmishGame  InMPCasualGame  InMPRankedGame
InMPAsObserverGame  InReplayGame  RestartGame  Unloading
```

An 8-byte POINTER table indexes them, running from about `+0x41E2AB0`;
`+0x41E2AF0` holds the pointer to `InMPAsObserverGame` and `+0x41E2AF8`
the one to `InReplayGame`. Assuming the pointer table starts at
`+0x41E2AB0`, that puts the observer state at index **8** and replay at
**9** — *measured by position, not confirmed*, and the table's true
start was not pinned down (entries just before it, `+0x41E2AA0`, point
elsewhere and may belong to another table).

So the supported uses of Obelisk are two enum values and the other
three are live play. The gate is: read the current game-state value,
allow only observer/replay.

**What is still missing: the variable holding the current state.** No
analyzed code references the pointer table by its base, so the usual
"find the reader, read its walk" step did not land. `FUN_7ff622085c10`
(the settings/telemetry function that also handles `SpectatorAllowed`
and `SpectatorDelay`) reads `+0x41E2B30`, just past the table, and is
the most promising next thread.

**Other candidates the string sweep surfaced**, all unexplored:
`trCurrentPlayer` (a script syscall, "returns the current player",
registered in `FUN_7ff622eacbe0`), the `CurrentPlayerNum` /
`ObserverNum` view-model properties (`FUN_7ff62180f710`), and
`uiSpectatorFlipPlayers`. The spectator HUD xaml route is a DEAD END:
`FUN_7ff6215ee9d0` preloads both the spectator and normal HUD
resources unconditionally, so their presence proves nothing.

**The live step, which no static work can replace.** Run the same
probe while (a) playing a skirmish and (b) spectating or watching a
replay, and diff. The game-state variable is a small integer that must
differ between the two, which is exactly what `--scan-from` /
`--scan-to` is for — with the wrinkle that the two captures are
different matches, so the bitmap cannot be carried across; hunt each
separately and intersect by address. Confirming the enum values (8 =
observer, 9 = replay) falls out of the same session.

**Design note for when it lands.** Fail CLOSED: an unreadable or
unrecognised state must show nothing, not everything. The value should
gate the helper's snapshot emission, so no route — resources, techs,
unit counts — can leak while the local user is playing.

---

## The proto ID rule — solved

**A proto's ID is its position among `proto.xml` `<unit>` entries that carry no
`orderhint` attribute.**

That closes the "which entry means what" question for the concrete half of the
unit registry. Counting units of a type was already a single `u32` read at
`registry + protoId*0x10 + 8`; what was missing was a name for the index, and
the name is now a pure data-file derivation with no per-unit calibration.

**What made it look unsolvable.** The obvious reading — the index is the
`<unit>`'s position in the file — is wrong, and wrong in a way that hides its
own shape. Checked against the earlier ground-truthed entries in this document
it misses by different amounts in different places (Oracle +9, TownCenter +8,
Dock +28, House −14, Cow +24), which reads as "different build, plus a few
identifications that were guesses". It is neither. Dumping a paused 1v1
replay's registries and matching them against the *current* archive shows the
offset is **monotonic**: exactly +2 at `VillagerGreek`, +9 at
`VillagerAtlantean`, +24 at the tree protos. A constant offset would mean a
renumbering; a scattered one would mean a different ordering; a *growing* one
means entries in the file that take no ID at all.

There are 289 such entries out of 1757, and they are marked in the data:
`orderhint` (and one `orderhintinsert`). Skip them and the sequence lines up
exactly — 1468 numbered protos, 11 of 11 anchors, across three regions of the
ID space.

**Why the anchors are not the strong evidence.** Eleven matches could in
principle be luck. The whole inventory is not: decoded with the rule, the two
players in the replay read as *civilisations*. Player 1 is Greek — 30
`VillagerGreek`, 7 `Hoplite`, 3 `Toxotes`, a `Kataskopos`, `Jason`,
`Heracles`, a `Minotaur`, one `TownCenter`, 5 `House`, 4 `Granary`, 3
`Storehouse`, 4 `SentryTower`, 2 `MilitaryAcademy`, 2 `ArcheryRange`, a
`Temple`, an `Armory`, 2 `Relic`. Player 2 is Atlantean — 17
`VillagerAtlantean`, 7 `VillagerAtlanteanHero`, 3 `Oracle`, 4 `Murmillo`, 5
`MurmilloHero`, 2 `PrometheanOffspring`, 2 `TownCenter`, 4 `Manor`, an
`EconomicGuild`, 2 `MilitaryBarracks`, walls, and 7 `Pig`. A wrong mapping
produces neither a coherent civ nor a coherent build order.

**The lesson, which is this document's recurring one.** The earlier mismatch
was read as evidence about *the build* when it was evidence about *the rule*.
The tell was in the residuals: not "how big is the error" but "does the error
grow". A single monotonic sequence of offsets is a statement that something is
being skipped, and it points straight at the data rather than at another
replay.

**Still open.** Where the game numbers the 289 order-hinted units — real,
ownable ones among them (`Hamadryad`, `Siren`, `AmazonArcher`,
`TempleOfDemeter`, the Midas mines) — is unknown; presumably after the numbered
sequence, but the confirming replay contained none of them, so the extracted
table carries them without IDs rather than guessing. One dump from a game that
owns one settles it.

---

## The proto ID rule, part two: the appended run

The first pass at this rule was right about what it saw and wrong about the
shape of the whole. Correction, confirmed on a paused Norse-vs-Aztec replay:

**The game numbers protos in TWO runs.** Every `<unit>` entry carrying no
`orderhint` first, in file order — 1469 of them, IDs 0..1468. Then the 288
order-hinted entries **appended after that run**, IDs 1469..1756, ordered by
hint and then file order. (`orderhintinsert`, carried by exactly one entry,
stays in place and numbers with the first run; the attribute name says insert,
not append.) That accounts for all 1757 protos with no unused ID.

**How the second run was missed the first time.** The confirming replay was
Greek vs Atlantean, and neither player nor that map's Gaia owned a single
order-hinted proto — so the appended block never appeared in the dump, and the
absence read as "these units have no ID" rather than "this replay has none of
them". The gap was only visible once a replay contained an Aztec player, whose
whole roster lives up there.

**A tooling trap worth recording.** `--unit-counts` partitions its output at
`proto < 1000` — "concrete" below, "abstract" above, the latter hidden unless
`--abstract` is passed. That split predates knowing the real boundary, which is
5000. The Aztec player's units sit at 1527..1655, so they were classed as
abstract and hidden, and the visible breakdown summed to 9 units against a
manager count of 55. The first reading of that was "the registry is truncating"
— a memory-shaped explanation for a display-shaped problem. The `**disagrees
with the manager's own count**` note is what said otherwise: it had been firing
on every manager in both replays, including ones whose concrete units were
fully accounted for, which is not what a truncated read looks like.

**The decoded Aztec player** (19 villagers, 15 turkeys, 2 calpulli, 2 war huts,
3 Tlamanih spearmen, a Tequihua archer, a Quimichin spy, a warrior priest, a
Maquizcoatl and two large scorpions), on a map whose Gaia holds 891
`TreePalmMexican`, 861 `TreeYucca`, 62 `Tapir` and 4 `Jaguar`. The Norse
opponent decodes as 11 `VillagerNorse`, 6 `VillagerDwarf`, 5 `Hersir`, a
`Berserk`, a `ThrowingAxeman`, two ox carts and a longhouse. Four civilisations
now decode from three replays, and the earlier Norse and Chinese ground truth
in this document (`VillagerDwarf` 179, `Kuafu` 945/946) falls out of the same
rule without adjustment.

**Still open.** The appended block's internal ordering is confirmed across IDs
1527..1659, the span the Aztec replay covered. Ascending and descending
`orderhint` fit that span identically — the hint groups near the seam are small
enough to cancel against a one-slot shift in where the block starts — so
entries outside it could be off by one. Descending is what the extractor uses,
because it is the reading that leaves no unused ID. A dump from a game owning
something at either edge of the block (a `Hamadryad`, a `Siren`, an
`AmazonArcher`, a Midas gold mine) settles it.

---

## The appended block's direction, and an anomaly above id 946

Two corrections from an editor session (spawn a unit, read the registry — far
faster than hunting for a replay that happens to contain one).

**The appended block is ordered by `orderhint` ASCENDING.** Spawning
Hamadryads reads proto **1483**. Ascending puts Hamadryad — the 14th entry of
the block — at exactly that; descending puts it at 1729. The previous commit
had chosen descending on a parsimony argument (it left no unused ID), and the
argument was wrong: the block starts one ID *past* the in-place run's end, so
**1469 is unused**. Both readings fit the Aztec span because the hint groups
near the seam are small enough to cancel against that one-slot shift, which is
exactly why the edge of the block had to be probed rather than reasoned about.

**Unexplained: the in-place run gains five IDs above 946.** Spawning Samurai
reads proto **1313**; the in-place run puts it at 1308. `KuafuHero` at 946 is
exact, so five IDs appear somewhere between file positions 987 and 1349. It is
not order-hinted entries — there are none in that range — and it is not a
simple merge of `aotg_proto.xml`, which holds 37 units, not 5.

The constraint that makes this interesting: the block anchors (1483, 1527,
1655, 1657, 1659) all still land exactly, so whatever adds five IDs before
Samurai must *also* remove five before the seam. A monotonic sequence cannot
shift and unshift, so the in-place run is not simply "file order minus the
hinted entries" — it contains five entries the file does not, and omits five
the file does, somewhere either side of the Japanese block.

**Status.** IDs 0..946 and the whole appended block (1470..1757) are confirmed
against live games. IDs 947..1468 — the Chinese tail, the Japanese roster and
the miscellany after it — are off by up to five and should not be trusted for
naming. The extractor prints the Samurai miss on every run rather than burying
it, and the table's `idMapping.note` carries the same warning.

The way to close it is more editor anchors in that range, spawned with
*distinct counts* so each ID is identifiable in one dump.

---

## Tech status — the accessor decoded; a fully static route

The deferred Ghidra step from "Tech status (armory upgrades) — open" is
done, and it worked exactly the way `kbGetTotalResourceAmount` did: find
the syscall's name string, decompile the registered implementation, read
the route out of its body. Everything below is from
`AoMRT_s_dumped.exe` (base `0x7FF621050000` that session; all offsets
RVA), reports in `ghidra/out/tech-status.md`,
`tech-status-lookup.md`, `tech-name.md`, `tech-name2.md`.

The whole kbTech\* family registers in one function
(`FUN_7ff62311a380`, `+0x20CA380`), with `kbTechGetStatus` first.
Its implementation is `FUN_7ff623117d60` (`+0x20C7D60`), and it anchors
to the **same worldRoot static as the resource route**:

```
root      = [AoMRT_s.exe + 0x542BD10]      the resource route's static
world     = [root + 0x8]
trees     = [world + 0x250]                per-player tech trees, 8-byte stride
tree      = [trees + playerId*8]           playerId bounds-checked < 0x10
count     = u32 [tree + 0x10]              per-player tech count
records   = [tree + 0x8]                   pointer array, one slot per techId
record    = [records + techId*8]           per-tech heap object; may be NULL
flags     = u8  [record + 0x10]
status    = (flags & 2) ? 2 : (flags & 1)  cTechStatus encoding, see below
progress  = f32 [record + 0x5C]            0..100 (kbTechGetPercentComplete /100)
```

A NULL record slot is not an error: the lookup helper
(`FUN_7ff622fb0bd0`, `+0x1F60BD0`, shared by every kbTech\* impl) falls
back to the game's global default-definition array —
`def = [[[root + 0x4E0] + 0x40390] + 0x10] + techId*0x110` — and reads
the same `+0x10` flags byte there. So per-player records are allocated
lazily and an untouched tech reads its default status from the shared
table, stride 0x110.

**The encoding is the script constants'** (registered in
`FUN_7ff6233a3830`, `+0x2353830`): `0 = cTechStatusUnobtainable`,
`1 = cTechStatusObtainable`, `2 = cTechStatusActive`. In the flags byte
at `record+0x10`: bit 1 set means Active (researched); otherwise bit 0
alone distinguishes Obtainable from Unobtainable. (The impl's optional
second argument folds a fourth "upgradeable" answer in via bit 3 and a
byte on the shared def at `+0x78`; the overlay needs none of that.)

**Tech ids are dense array indices, and the game keeps its own
id-ordered name table** — the direct instrument for the numbering
question `tools/proto/README.md` flags as provisional:

```
techData = [root + 0x4E0]                  tech-tree data manager
count    = u32 [techData + 0x38A48]        total tech count (every kbTech* bounds-checks it)
names    = [techData + 0x38A58]            id-ordered array, 0x18-byte stride
```

`kbTechGetName(id)` (`FUN_7ff623118320` `+0x20C8320` →
`FUN_7ff6211e63f0` `+0x1963F0`) is nothing but
`names + id*0x18` handed to a string routine, and `kbTechGetID(name)`
(`FUN_7ff623117e90`, `+0x20C7E90`) is a hash lookup over the same
`techData+0x38A48` structure — count and name array are two fields of
one name↔id map. Each 0x18 entry is a string object (first field a
`char*` or SSO buffer — pin down which from a live read; 0x18 says
ptr/len/cap, but confirm before parsing).

**Why every scan in the previous session missed.** Statuses are not a
dense status array, not an id list, and not id-tagged records: each
tech is a separate lazily-allocated heap object behind a per-player
pointer array, and researching flips **bit 1 of one byte** in one
allocation. The u32/u8 differential scans were looking for whole-value
transitions in id-indexed dense storage; the "id near status" probe
assumed the record stores its own id within ±0x80, and nothing says it
stores it at all. The four disproofs stand — they ruled out exactly the
shapes this isn't.

**Verification protocol, one live session, no research needed for the
numbering half:**

1. *Numbering:* walk `root → techData → names`, read the string entries
   at ids 239–241, 620–628, 655–663 and 683–693, and compare with the
   extractor's file-position names (shared armory at 683–691, Aztec at
   620–628, economy at 655–663, Ballistics 693, Thor tier 239–241). If
   they match, `techtree.xml` file order IS the id — settled without
   touching a match. If they don't, the name table hands over the true
   mapping for all 31 tracked techs at once.
2. *Status route:* in a skirmish, read `u8 [record + 0x10]` for
   Copper Weapons' id before and after researching it — expect bit 1 to
   flip (status 1 → 2). One research settles the route, per the
   original plan.

Neither could run this session: the status records live on the heap, so
the module dump cannot contain them, and the game was not running.

### Verified live, same day — and the tech id rule solved outright

The game came up and both halves closed in one session.

**The numbering.** All 1455 entries of the id-ordered name table were
read out of the live process (entries at `names + id*0x18`; the entry's
first qword points at a plain null-terminated UTF-16 buffer — early
"length field" readings were neighbouring pool records, not metadata).
The result killed file-position numbering immediately — id 683, the
extractor's provisional index for Copper Weapons, is `SeasideInfiltrators`
— and handed over the whole answer at once. `<tech>` entries carry
`orderhint` exactly like `<unit>` entries do (389 of 896 on this build),
and **the tech id rule is the proto rule's simpler sibling, verified
exactly — 1455/1455 ids match the prediction**:

1. `techtree.xml` entries with no `orderhint`, in file order → 0..506.
2. The 389 hinted entries appended, sorted by hint ascending then file
   order → 507..895 (the Aztec armory set lives here).
3. `aotg_techtree.techtree`'s 559 entries appended after those →
   896..1454 (none hinted; the Blessing/FavorOnAgeUp pool).

No seam gap, no Japanese-style shift — every id accounted for. The
tracked techs land at: shared armory **380–388**, Ballistics **390**,
economy **352–360** (farm/wood/gold), Thor's fourth tier **208–210**,
Aztec armory **833–841**. The extractor now derives these
(`tools/proto/extract-protos.cjs`), and nine anchors across all three
regions are pinned in `protoTableLoader.test.ts`. This also explains the
old differential scans one level deeper: they watched around id 683
while the researched tech was id 380.

**The status route.** Walked live end to end (root `0x20B78326490` that
session): `[world+0x250]` held three tree pointers (Gaia + two players),
each tree's `+0x10` read exactly **1455**, and the flags byte decoded
coherently across all three players with no anomalies over 36 spot
checks: Gaia holding game-start system techs Active
(`ArchaicAgeWeakenUnits`, flags 0x23, progress 100); player 1 with
Classical/Heroic/Mythic all Active *and* Thor's Dwarven tier plus all
three shared armory tiers Obtainable at once — Thor's armory bonus, so
the readout identifies the civ by itself; player 2 in Classical with
tier 2 locked (0x00, Unobtainable) behind an unresearched tier 1 (0x09,
Obtainable) — the standard gating; the Aztec set Unobtainable for
everyone. Researched techs read bit 1 set with `+0x5C` = 100.0.

Flag values seen: 0x00 (locked), 0x01/0x09 (obtainable; bit 3 = the
accessor's "upgradeable" bit), 0x23/0x2B (active; bit 5 unknown,
harmless — the decode uses bits 0/1 only). `record+0x50` looks like
research time (30.0 on Copper Weapons), unconfirmed and unneeded.

**The route is wired.** The config's `techTreeTable` chain
(worldRoot → `+0x8` → `+0x250`) and `techStatus` binding carry it; the
helper reads the 31 tracked flags per player into `RawPlayerData.techs`
(tree count == `expectedCount` as the liveness check), and the app
derives each player's `upgrades` panel centrally beside army pricing
(`state/armyValue.ts`, `deriveUpgrades` in `@obelisk/shared`).
Verified through the full pipeline against a live match: both players'
statuses arrived with the exact gating pattern the hand-walked reads
showed, Thor's all-tiers-obtainable signature included.

**The same binding also carries the 114 `Relic*` techs** for the
overlay's relic tooltip: every relic's power is a tech (all carry
`STR_RLC_TECH_*` display names; `RelicMonkeyRespawn` is the one
same-prefixed support tech, excluded by that), and garrisoning a relic
is expected to research its tech for the owner — a player's ACTIVE
relic techs name their collection, while the registry's Relic-proto
count (601) gives the number including relics still being carried.
**The garrison-activates-tech link is the standing AoM mechanism but
has NOT been observed on this build** — the game was closed before it
could be. Verify by capturing a relic in a live match and watching its
tech id flip to status 2; until then the tooltip's names are the only
unverified reading on this route.

## APM — the game has the fields and the UI, and never fills them

Asked whether Obelisk could show APM. The first thing the hunt found
looked like a gift: **Retold computes APM itself**, or at least says it
does. `MilitaryAPM` and `EconomicAPM` are real property names in the
image (`+0x47831D8` / `+0x47831E8`), and `game/ui/UI.bar` carries the
screen that shows them — the post-game **Efficiency** tab, five sortable
columns:

| column | loc key |
| --- | --- |
| Town Centre Idle | `STR_POST_GAME_STAT_EFFICIENCY_TOWN_CENTRE_IDLE` |
| Villager Idle | `STR_POST_GAME_STAT_EFFICIENCY_VILLAGER_IDLE` |
| Total Housed | `STR_POST_GAME_STAT_EFFICIENCY_TOTAL_HOUSED` |
| Economic APM | `STR_POST_GAME_STAT_EFFICIENCY_ECONOMIC_APM` |
| Military APM | `STR_POST_GAME_STAT_EFFICIENCY_MILITARY_APM` |

It is a plain `AthensTabItem` with no visibility condition, bound to
`AthensPlayerMatchStatsViewModel` through the `EfficiencyEntry`
template, with per-column sort buttons and the same "highest gets a
star" trigger every other post-game tab uses.

**It is dead. The client never computes those five values.**

### The view model

`FUN_7ff621db3200` (`+0xD63200`) is the static initializer that
registers all **42** properties of `AthensPlayerMatchStatsViewModel`,
each as a descriptor of `{getter, 0, 0, name}` — the two zeros are the
setter slots, so every property is **read-only**; there is no setter
path that could fill a field without a direct store. The getters run in
declaration order from `+0xD60530` (`TotalFood`) to `+0xD62630`
(`MilitaryAPM`), and the object is `0x140` bytes
(`FUN_7ff62223dee0(0x140)` in the builder below).

Offsets read straight out of the getters:

```text
+0x118  i32   FavouriteHeroUnitCount     FUN_7ff621db1eb0 (+0xD61EB0)
+0x120  i64   TownCentreIdleTime         FUN_7ff621db2030 (+0xD62030)
+0x128  i64   VillagerIdleTime           FUN_7ff621db21f0 (+0xD621F0)
+0x130  i64   TotalHousedTime            FUN_7ff621db23b0 (+0xD623B0)
+0x138  i32   EconomicAPM                FUN_7ff621db2570 (+0xD62570)
+0x13C  i32   MilitaryAPM                FUN_7ff621db2630 (+0xD62630)
```

### The proof that they are never filled

`FUN_7ff621db7520` (`+0xD67520`) builds the screen. Its player loop
walks **the same table the shipped `playerManager` signature already
resolves**:

```text
mgr    = [[AoMRT_s.exe + 0x53E5048] + 0x8]
count  =  u32 [mgr + 0x170]
player = [[mgr + 0x180] + id*8]
        skipped when i32[player + 0xC0] == 2 or i32[player + 0x24] != 0
```

— worth recording on its own: that is the game's own rule for which
players appear on a post-game screen, and it is the same route Obelisk
uses for identity, age, god and colour.

For each surviving player it allocates `0x140` bytes and calls
`FUN_7ff621db63f0` (`+0xD663F0`) to fill the view model. That function
does real work for the other 37 properties — favourite units, age
times, counts — and then **ends** on:

```c
param_1[0x24] = 0xffffffffffffffff;   // TownCentreIdleTime = -1
param_1[0x25] = 0xffffffffffffffff;   // VillagerIdleTime   = -1
param_1[0x26] = 0xffffffffffffffff;   // TotalHousedTime    = -1
param_1[0x27] = 0;                    // ONE 8-byte store zeroing BOTH
                                      // EconomicAPM (+0x138) and
                                      // MilitaryAPM (+0x13C)
```

Those are the last statements in the constructor, so nothing earlier can
survive them. A `FieldWriters` sweep for `+0x120 +0x128 +0x130 +0x138
+0x13C` over the whole image returns exactly one non-stack writer of the
set on this class: `FUN_7ff621db6fe0` (`+0xD66FE0`), which is the
`HighestStats` fold — it takes the max of the two APM fields and the
*min* of the three idle times across players, for the star. A fold over
zeros is a zero.

So: the columns render, the sort buttons work, and every cell reads 0
(APM) or -1 (idle times, presumably formatted as blank). **Verify it in
thirty seconds** — finish any match, open the post-game screen's
Efficiency tab. If it shows five columns of zeros, this section is
right and no further work on that route is worth doing.

### What this means

There is no game-computed APM to read, live or post-game. **Counting
commands is not the fallback, it is the only route** — which is where
the question started.

### The command list — reachable from a static Obelisk already has

`FUN_7ff622ce3850` (`+0x1C93850`) is the record-game's
`collectCommands` (named by its own failure string, "Record game
collectCommands failed.", from
`Source\simulation\Sources\recordgame.cpp`). It reaches the commands
through **`worldRoot`, which is already an AoB-anchored signature in the
shipped config**:

```text
world    = [[AoMRT_s.exe + 0x542BD10] + 0x8]
cmdMgr   = [world + 0x130]
count    =  u32 [cmdMgr + 0x110]
entries  = [cmdMgr + 0x120]        stride 0x10:
                                     +0x0  command object pointer
                                     +0x8  u32, a turn/update stamp
```

`collectCommands` accepts an entry when its `+0x8` is `0` or less than
the update number it was called with, copies the surviving pointers into
the record-game's own list (`recordGame + 0x130`, count at `+0x138`),
and hands them to `mCurrentUpdate` at `recordGame + 0x90`, whose command
array is `+0xA0` with the count at `+0xA8` — that count is the
`getCommandAmount()` in the assert string.

The serializer `FUN_7ff623363f60` (`+0x2313F60`) walks that array and,
per command, writes **a `u8` type discriminator from `command + 0xAC`**
before calling the command's own serialize through **vtable slot
`+0x68`**. So a command object is: vtable at `+0x0`, a one-byte type id
at `+0xAC`.

### What is NOT known, and the trap

- **Whether a command carries a player id, and where.** It must — the
  sim is lockstep and an observing client executes everyone's commands —
  but no field on this path reads one, so the offset is unfound. Until
  it is, per-player APM is not possible, only a match-wide total.
- **Whether that list is cumulative or per-update.** `collectCommands`
  reads it fresh every update and the record-game clears its own copy
  each call, which strongly suggests per-update. **If it is, an 8 Hz
  `ReadProcessMemory` poll does not undercount noisily, it undercounts
  systematically**, and there is no way to tell from the readings how
  much was missed. That is the whole feasibility question and it is
  answerable in one live session: read `u32 [cmdMgr + 0x110]` in a tight
  loop during a busy replay and see whether it climbs monotonically or
  sawtooths.
- If it sawtooths, the thing to look for is a monotonic total or a
  per-player counter elsewhere on the command manager — `--inspect` a
  window around `cmdMgr` while spamming commands in a replay.

### The third route, if the command manager will not give a clean count

The recorded game is written **continuously during the match** and moved
into place at the end — `recordgame.cpp` logs `RecordGame: recording
finished - file size %lld - moving from %s to %s`. So a growing file
holding every player's full command stream exists on disk while
observing, and the replays folder confirms the destination
(`.mythrec`). That route needs the file format decoded, which is a much
larger job than reading a counter, but it has one decisive advantage
over polling: it cannot miss a command.

### Dumps

`ghidra/out/apm-accessors.md` (the 42 property registrations and the two
APM getters), `apm-siblings.md`, `apm-populator.md` (the `HighestStats`
fold), `apm-vm-build.md` (the screen builder and its player loop),
`apm-source.md` (the constructor that zeroes the five fields),
`apm-efficiency-writers.md` (the field-writer sweep), `recordgame.md`
and `command-serialise.md`.

### The command manager, read live — a cumulative counter and a player id

First `--command-probe` run, against a playing replay on build
100.19.17020.0, 3 player slots (Gaia + two). 29,097,200 samples in 30s
(~970k/s), 0 failed reads. At that rate the sampler is not plausibly
missing anything, which is what makes the rest of the run's numbers
usable rather than suggestive.

**`u32 [cmdMgr + 0x110]` sawtooths, as predicted** — 27 rises, 27 falls,
never above 2. So the entry list is rebuilt per update and cannot be
polled for a count. That much was expected.

**`u32 [cmdMgr + 0x128]` is cumulative.** It went `362 -> 400`: +38 in
exactly 38 steps of one, never falling. The sawtoothing count's rises
summed to **the same 38**. Two independent measures of the same 30
seconds agreeing is what promotes this from "a slot that happened to
climb" to the command counter.

**Each command carries its own sequence number at `+0x3C`, drawn from
that counter.** The first captures read `0x190`, `0x191`, `0x193` — 400,
401, 403 — against a counter that stood at 400 when the watch ended and
kept climbing through the capture pass. A command that has not been
given one reads `0xFFFFFFFF`. This is the corroboration that `+0x128`
counts *commands* rather than something else that happened 38 times.

**`u32 [command + 0x38]` is the player id.** Ten offsets varied while
staying inside the player range; `+0x38` is the only one that never read
`0`, and slot 0 is Gaia, which issues no commands. Every other candidate
(`+0x15`, `+0x2D`, `+0x35`, `+0x75`, `+0x78`, `+0x7C`) took the value 0
and is therefore a flag, not an owner. Twelve captured commands split
across `{1, 2}` — the two real players.

Four command types appeared at `+0xAC`: `0x00`, `0x03`, `0x04`, `0x42`.
Enough distinct types exist to classify commands later, which is what an
economic/military split would need.

```text
cmdMgr  = [[[AoMRT_s.exe + 0x542BD10] + 0x8] + 0x130]
count   =  u32 [cmdMgr + 0x110]     per-update, sawtooths — do not poll
total   =  u32 [cmdMgr + 0x128]     CUMULATIVE command count
entries = [cmdMgr + 0x120]          stride 0x10: { ptr, u32 stamp }
  command + 0x38   u32   player id (never 0 — Gaia issues nothing)
  command + 0x3C   u32   sequence number, 0xFFFFFFFF when unassigned
  command + 0xAC   u8    type discriminator
```

**What this does and does not buy.** A match-wide command total is now
one cheap read, no tight loop. Per-player is not: the id lives on the
command object, and an object is only reachable while its pointer sits
in the entry table, so attribution needs a poll that catches every
command. **The deciding number is the shortest time a command stays in
that table** — not the average, because one command missed is one
command mis-attributed for the rest of the match. `--command-probe`'s
third phase measures exactly that and reports the poll rate that would
have caught everything, refusing to quote one if any command was seen in
only a single sample.

### Run two: the counter holds, and per-player-by-polling is dead

45s watch, 44,540,144 samples (~990k/s), 0 failed reads, same replay.

**`+0x128` confirmed independently a second time.** `582 -> 696`, +114,
against a sawtoothing count whose rises summed to **exactly 114** — the
same agreement the first run produced at a different magnitude (38/38).
Over the whole run including the later phases it went `582 -> 810`, a
steady ~2.5 commands/s, or about 150 a minute across both players.

**The command manager's layout is now legible**, from which slots moved
and when:

```text
cmdMgr + 0x110   u32   size     of the pending list   (sawtooths)
cmdMgr + 0x118   u32   capacity of the pending list   4 -> 8, one step
cmdMgr + 0x120   ptr   the pending list itself
cmdMgr + 0x128   u32   CUMULATIVE command count
cmdMgr + 0x130   u32   size     of a second list      47 -> 66
cmdMgr + 0x138   u32   capacity of that list          64 -> 128, one step
```

The two capacity readings are what pin it: the pending count peaked at
exactly 8 in the same run that `+0x118` stepped 4 -> 8, and `+0x130`
crossed 64 in the same run that `+0x138` doubled 64 -> 128. Both are
vector growth, not counters, and neither is a candidate for anything.
What the second list holds is unknown and was not chased.

**`+0x38` holds up as the player id** on a bigger sample: 32 captured
commands, still exactly `{1, 2}`, still the only candidate that never
reads `0`. Sequence numbers continued to track the counter — the watch
ended with `+0x128` at 696 and the captures read `0x2B8`, `0x2B9`,
`0x2BC` (696, 697, 700). Five command types now seen at `+0xAC`:
`0x00 0x02 0x03 0x04 0x0E`.

#### Commands are reachable for less than a microsecond

**40 of 51 commands never appeared in two consecutive samples**, at
1.63 million samples per second. A command is therefore in the entry
table for under a microsecond: `collectCommands` runs, the pointers are
copied out, and the list is emptied inside the same simulation update.
Catching one is luck, and the ~1.7 bursts a second are the only moments
anything is there at all.

**So per-player APM cannot be polled from the command objects.** Not
lossily — at all. An overlay polling at 8 Hz, or 60, or 1000 would see
essentially nothing. The player id at `+0x38` is real and correct and
unreachable in practice, which is a more useful thing to know than a
merely pessimistic estimate would have been.

#### A measurement that lied, and why

The first version of this phase reported "median dwell 1163ms, longest
12245ms" **in the same run that found 40 single sightings** — two claims
that cannot both be true of one list. The cause: the entry array is not
cleared when the count drops to zero, so a slot still holding a pointer
from an earlier burst is read again during a later one, and a naive
first-seen-to-last-seen span reports **the gap between two bursts** as a
dwell. The fix is to track contiguous runs by sample index and report
the longest, so an absence of even one sample ends the span; the probe
now also counts how many commands vanished and came back, because that
number being above zero is the tell that stale pointers are in play.

Worth keeping as a habit: the contradiction was visible in the report
itself. A number that cannot coexist with the number beside it is a bug
in the measurement, not a surprising finding about the game.

#### What is left

The match-wide total is solved and cheap. Per-player now rests entirely
on whether **the game keeps its own per-player command counter** — which
is exactly what `+0x128` proves it is willing to do. Phase four hunts
for one by watching every player object for slots that only rise and
testing whether their gains **sum to the global counter's gain** over
the same window: the same two-independent-measures argument that settled
`+0x128`, which no single climbing slot could satisfy by luck.

### Run three: the counter holds a third time, and the dwell fix pays off

`1020 -> 1157`, +137, against summed rises of **exactly 137**. Three runs,
three magnitudes (38, 114, 137), three exact agreements. `cmdMgr + 0x128`
is settled.

**The vector-growth reading from run two was confirmed in reverse.** This
run reported only ONE monotonic slot in the manager window, not five: the
two capacity slots had already grown to fit and so did not move. A
capacity that only climbs when its size crosses it is not a counter, and
the way to tell is to watch a run where it does not need to grow.

**The dwell fix worked, and the answer is worse than "lossy".** Longest
*contiguous* presence across 39 commands: **0.1ms**, median 0.0ms, with
29 of them never appearing in two consecutive samples at 1.58M/s, and 4
that vanished and came back — the stale-pointer tell the old
first-to-last measure had been silently folding into its "dwell". A
command is reachable for on the order of a microsecond.

**So the player id at `+0x38` is correct and unreachable.** It survived a
third run (43 captures, still exactly `{1, 2}`, still the only candidate
that never reads `0`; seven command types now seen at `+0xAC`). But no
poll can catch the objects it lives on. Per-player attribution will not
come from reading commands, at any rate, ever.

**Phase four, first attempt: nothing.** Watching 0x800 bytes of each
*vtable'd* player object found no offset that rose on both players and
summed to the global gain of 47. Two slots came closest and are worth
naming so they are not re-found later: `+0x38` and `+0x3C` on that object
rose together, by +8 for player 1 and +2 for player 2 — a matched pair
that counts *something* per player, but 10 against a global 47, so not
commands.

That attempt was too narrow in two ways, both now fixed:

- **It watched one of four per-player objects.** The findings doc's own
  hardest correction is that there are two player classes and two
  statistics objects and that conflating them yields plausible garbage.
  Phase four now watches all four — vtable'd player, world-table player,
  `resStats`, `telStats` — and keeps the kinds apart in the sum test,
  since `+0x2C4` on one class has nothing to do with `+0x2C4` on another.
- **It demanded exact equality.** A per-player counter that also counted
  a few events the global one does not would have been discarded in
  silence. Near misses within 35% are now listed separately and labelled
  as not-a-finding, so "no match" can be read as "and nothing came
  close" rather than leaving that unsaid. The count of offsets actually
  tested is printed for the same reason.

If a per-player counter does not turn up on any of the four objects, the
memory route is exhausted for attribution and the answer is the live
`.mythrec` — which has every command with its owner and cannot miss one,
at the price of decoding the format. The match-wide total needs none of
that: it is one read of `cmdMgr + 0x128` and it works today.

### The replay format is already decoded — `jerkeeler/restoration`

<https://github.com/jerkeeler/restoration>, MIT licensed, Go. It parses
`.mythrec` into JSON **and already computes per-player eAPM**. This
supersedes the memory hunt for per-player attribution; read this section
before spending another run on the command manager.

**It independently confirms the memory work.** The command type ids read
off `command + 0xAC` across four probe runs were `0x00 0x01 0x02 0x03
0x04 0x07 0x0C 0x0E 0x25 0x42`. Restoration's registered command types,
derived from replay bytes by someone who never touched this process's
memory, are `0 task, 1 research, 2 train, 3 build, 4 setGatherPoint,
7 delete, 12 useProtoPower, 14 ungarrison, 37 changeControlGroup,
66 autoqueue` — ten distinct values observed, **every one valid, none out
of range**. Two independent derivations of the same enum, one from a
decompiled serializer and one from a file format. That settles `+0xAC`,
and it means the byte the game holds in memory is the byte it writes to
disk.

**It also supplies the definition of APM we would otherwise have had to
invent.** Restoration counts eAPM excluding six command types as
spam: `4 setGatherPoint`, `16 resign`, `35 autoScout`,
`37 changeControlGroup`, `53 startUnitTransform`, `69 buildWallConnector`.
Raw APM counts gather-point drags and control-group presses; that choice
is most of the difference between an APM figure people trust and one
they argue with.

#### The format, verified against this machine's own replays

Checked directly, not taken on trust, against a local **non-ranked**
`Record Game0.mythrec` (restoration's README only claims ranked
multiplayer, so this mattered):

```text
offset 0     273-byte preamble, starts 07 00 00 00 "RG"   — no gzip locally
offset 273   "l33t" magic
offset 277   u32 uncompressed length = 31,943,225
offset 281   78 9C — a plain zlib stream
```

Inflating gave **exactly** the declared 31,943,225 bytes in 98ms, and
the inflated data begins with the documented root node token `BG`. The
per-tick batch footer `19 00 00 00` occurs 45,346 times — 37.8 minutes at
the documented 20 Hz tick, a plausible game length and therefore a
consistency check on the tick rate as well.

**The inner stream is ordinary zlib, so it can be inflated
incrementally** as bytes arrive (`flate2::Decompress` in Rust). A live
tail does not need the file to be complete.

#### Two delivery modes, and only one has unknowns

- **Replay casting (observer state 11): no unknowns at all.** The file is
  complete on disk before playback starts. Parse it once, index commands
  by `gameTimeSecs`, and the overlay reads APM off the match clock it
  already has. Nothing needs to stream.
- **Live observing (state 10): one unknown.** The client is recording, and
  `recordgame.cpp` moves the file into place only at the end, so the
  in-progress recording lives somewhere else while the match runs.
  Whether it is flushed continuously — and where it sits — is testable
  the next time a real game is observed, by watching the file grow.

#### Caveats

- **Go, against a Rust helper.** For APM none of the expensive half is
  needed: no XMB name tables, no formatting. Only the header tree walk,
  the batch split, the type byte and the player id — a small subset of
  the 3,117 lines. Porting that subset beats shipping a second runtime.
- **Same patch fragility as the signatures.** Restoration's own notes
  document build 601511 moving the unit catalog and changing
  `prequeueTech`'s length. Offsets in a replay shift on a patch exactly
  like offsets in memory, and are fixed the same way.
- **1v1 only today**, and its winner detection assumes it.

#### What the memory route is still good for

`cmdMgr + 0x128` remains the cheapest live signal in the game: one read,
four times confirmed, no parsing, no file watching. It is a match-wide
total, so it cannot carry the per-player bar on its own — but as a
liveness check, or a sanity check against a replay-derived count, it
costs nothing.

### Per-player APM, working — `helper/obelisk-helper/src/replay.rs`

The command-log walk is ported to Rust (from restoration, MIT, credited in
the module header) and validated against this machine's replays. Only the
subset APM needs: no XMB tables, no name resolution, no formatting.
Counting actions needs a command's **tick, player and type**, nothing else.

```powershell
obelisk-helper --parse-replay <file.mythrec>
```

Needs no game running and no process attach — it reads a file.

#### The check that matters

Not "do the numbers look plausible" but **does the walk reach the file's own
final batch**. Each batch carries its index and the parser demands it
increase by exactly one; a wrong payload length desynchronises the cursor
and breaks that within a few batches. Six replays walked cleanly, every
batch, including a 39,957-batch 33-minute game. That is what makes the
numbers trustworthy, and it is printed first for that reason.

A ranked 1v1 (`…rm_anatolia-aztecaussie_que-mosca__pos`), all 17,742
batches, 2,499 commands:

```text
player 1: 1413 commands   APM 95.6   eAPM 69.4
   types 0:832 37*:299 2:86 4*:86 3:44 14:20 66:11 72:11
   rolling eAPM  1m 69  2m 41  3m 39  4m 39  5m 47  6m 26  7m 80
                 8m 86  9m 87  10m 95  11m 98  12m 84  13m 68  14m 75
player 2: 1086 commands   APM 73.5   eAPM 66.7
   types 0:718 2:156 4*:86 3:39 72:21 14:20 53*:11 71:7
```

Competitive numbers, and the rolling curve has the shape a real one does:
an opening burst of build orders, a dip through the scouting minutes, then
a climb into the 80–100 range as fights start. Player 1's 299
control-group presses against player 2's zero is also the clearest possible
demonstration of why raw APM and eAPM differ — 95.6 against 69.4 for the
same player.

#### Behaviour worth knowing

- **A truncated file is not an error.** Cutting that replay off mid-log at
  3 MB yields `TRUNCATED at batch 1886 of 17742` *after* parsing all 1,886
  batches that were there. That is the live case proved in miniature: parse
  what exists, keep `next_offset`, resume when the file grows.
- **A desync stops the walk.** Past a bad cursor every field is misread, so
  it reports where and why instead of producing confident nonsense. On a
  game patch this is the failure to expect, and it names the batch.
- **Garbage is refused**: `no command log found`.
- The window is half-open `(from, at]` so consecutive rolling windows never
  double-count — except at tick 0, which is a real command with no earlier
  window to belong to. A unit test pins both halves; the edge case was
  found by a test fixture, not in the wild.
- An early window is clamped to the match so far, so the first minute
  reports the rate over the time actually elapsed rather than dividing a
  handful of commands by a minute that has not happened.

#### Not done: which replay is playing

The parser is complete and the overlay is not wired to it, because one
question is genuinely open: **when the game is in observer state 11, which
`.mythrec` is it playing?** Candidates, none yet tested — the path held
somewhere in game memory (findable the way every other route here was),
the process's open file handles, or the most recently modified file in the
replays folder (cheap, usually right, wrong exactly when a caster has been
downloading replays). This needs deciding before the overlay can show APM
in replay mode.

Live observing (state 10) has its own open question, unchanged: whether the
in-progress recording is flushed continuously, and where it sits before
`recordgame.cpp` moves it into place.

### Which replay is playing — the game writes it to a text file

The recommendation to hunt the path in memory was wrong, and the memory
sweep is what proved it wrong. The game logs the answer:

```text
%USERPROFILE%\Games\Age of Mythology Retold\temp\Logs\MythLog.txt

858290   00:14:18:  Loading game file: 2026-08-09-…-mosca__pos.mythrec
```

`Loading game file:` names every scenario and replay as it opens, and the
file is written live. Reading it needs no sweep, no pointer chain, and —
alone among everything in this document — **nothing a game patch can
move**. `replaypath::from_log` takes the last such line and resolves the
bare name against each Steam account's `replays` folder, the same way the
clean-spectator mod install finds an account without being told which one.

Confirmed end to end against a live replay: the log named the file, the
resolver found it on disk, and `--parse-replay` read 95.6 APM / 69.4 eAPM
out of it.

**It takes the last load line whatever its extension, not the last
`.mythrec`.** Leaving a replay loads a `backgrounds\*.mythscn` for the
menu, and a route that filtered for replays would keep reporting the
finished match — putting APM on the bar for something nobody is watching.
The caller is told what was loaded and decides.

The log also carries `ModeTrack - entering mode: N (RecordedGame /
SavedGame / SinglePlayer)` lines, which are a second, independent witness
to what the game is doing. Not wired to anything — the observer gate is
already solved from memory — but worth knowing it exists.

#### The sweep, kept as the fallback

`--find-replay-path --sweep` searches process memory for UTF-16 paths
ending in `.mythrec`. It found the loaded replay on its first live run, as
7 copies against 1–3 for each browser-list entry: the file actually opened
gets copied between subsystems while the rest are listed once. That
copy-count ranking is a heuristic and is labelled as one.

Two things the first live run taught, both now fixed and tested:

- **Chunk edges produced truncated duplicates** (`ecord Game4.mythrec`).
  Chunks overlap, so a path cut in half here is whole in its neighbour;
  a walk that runs out of buffer rather than out of path is now dropped.
- **`is_alphanumeric` is not `is_ascii_alphanumeric`.** Heap filler of
  `0xAA` decodes to a Lao letter, so the walk backwards ran straight
  through it and glued garbage to the front of the path. Non-ASCII cannot
  simply be rejected — a profile or replay name may be in any script — so
  the fix is to anchor: if `X:\` appears, the path starts there. Found by a
  test fixture rather than in the wild.

### Observing a live multiplayer game — two results

Taken mid-match while genuinely observing: the match clock advanced
161 → 165 over four seconds, so a real game was running, not a lobby.

#### 1. State 10 is confirmed — the observer gate's last assumption

`u32 [gameStateAnchor + 0x20]` read **10** while observing a live
multiplayer game. That closes the oldest open question in this document.
The shipped gate allows 10 and 11 and blocks 7/8/9, but 10 had never been
directly observed — it followed from a table alignment pinned by a
skirmish reading 7 and a replay reading 11. It is now read, not inferred,
and all three values are ground truth.

The bytes immediately after the enum decode as UTF-16 `MainGame…`, which
is the state-name table the config's note describes, sitting where it
said it would.

#### 2. The recording is NOT written while observing

Nine folders watched for 45 seconds mid-match — both account folders and
their `replays`, the game's `temp` tree one level deep, and the system
temp directory. **Nothing appeared and nothing grew.**

Then, since a buffered recording would still have to exist somewhere, the
process's private memory was swept for the command log itself, looking
for the one property that is hard to fake: **batches whose indices run
consecutively**. Random bytes yield a batch or two by accident, never
twenty in a row counting 1, 2, 3. Over 3 GB scanned, at a threshold of 20
batches: **nothing**.

The first sweep found nothing too, but for a reason worth recording: it
read each region with one all-or-nothing `read_bytes`, so a region
holding a single unreadable page was skipped in silence. Rewritten to use
the chunked reader the other sweeps use, it covered 3,082 MiB against
2,592 MiB — and still found nothing, which is what makes the result
trustworthy rather than merely repeated.

#### It DOES record — that guess was wrong

The reading above was "observing probably does not record at all". It
does. On leaving the spectated game a `.mythrec` appeared immediately,
and it parses: **16,305 batches, 1,197 commands, both players**, at
45.3 / 41.5 and 42.8 / 38.6 APM/eAPM. So the client holds every command
of an observed match and writes a complete recording at the end.

The game reuses a fixed set of slots rather than creating new names —
`Record Game0.mythrec` went from 6,148,326 bytes to 4,552,964 with a
mtime at the moment of exit, a whole rewrite rather than an append, and
its creation date is still the day the file was first made. That is also
why watching for a *new* file would have been the wrong test.

**So per-player APM is available for observed live matches — but only
once they end.** For a live bar the question is where those commands sit
during the match, and the honest answer is that it is not yet known.

#### The untested hypothesis: a file mapping

One idea explains both negatives at once. If the recording is written
through a **memory-mapped file**, then the buffer is invisible to a sweep
that skips mappings — which `readable_regions` does deliberately, on the
documented assumption that mappings "never hold game state" — and the
file's size on disk does not move until it is closed, so a watcher
looking for growth sees nothing either. Two negatives, one cause.

`mapped_regions` was added to the `MemSource` trait for this, and
`--find-command-buffer --include-mapped` sweeps both sets. **It has not
yet been run during a live observed match**, which is the only condition
under which it means anything: the one run so far scanned 23.5 GB and
found nothing, but the match had already ended by then and the state enum
read 4, so the buffer was long freed. That run is evidence of nothing and
should not be quoted as if it were.

#### Where that leaves live casting

| mode | per-player APM | match-wide |
| --- | --- | --- |
| replay casting (state 11) | **works today** — the file is complete on disk | yes |
| live observing (state 10) | no route found | `cmdMgr + 0x128`, one read |

Per-player APM for a live cast would need one of:

- **A sampling estimate.** `cmdMgr + 0x128` gives an exact match-wide
  total; sampling the command list gives the player split. Multiplying
  the two estimates each player's share. It is an estimate, not a count,
  and this project shows a dash rather than a confident zero — so it
  would have to be labelled as such on the bar or not shipped.
- **A dedicated high-rate sampler.** Catching commands needs on the order
  of a million reads a second, which is a core burnt on a caster's
  machine during a broadcast. Not acceptable for what it buys.
- **Something not yet found** — the game must attribute commands to
  execute them, so the information exists in the process; four probe runs
  simply did not find a durable copy of it.

### Live observing: three searches, all negative — do not redo these

All of the following were run **during a confirmed live observed match**:
the state enum read 10 and the match clock was advancing. That condition
is what makes them worth recording; the same searches after a match ends
prove nothing, because whatever held the data has been freed.

**1. Not on disk, in any form.** No file is written while the match runs.
The game reuses ten fixed slots (`Record Game0..9.mythrec`) rather than
creating a new file, so "watch for a new file" was the wrong test from
the start — `Record Game0` went 6,148,326 → 4,552,964 bytes on exit, a
whole rewrite of an existing name.

Windows makes this easy to get wrong twice: a directory entry's size and
mtime are **stale for a file that is open**, so a growth watcher would
see nothing even if the game were writing continuously. Ruled out by
opening every slot and reading its length through the handle: all eleven
matched their directory entries exactly, and none was locked. Nothing was
open for writing.

**2. No command-log bytes in memory.** Swept private commit *and* file
mappings — `mapped_regions` was added to the `MemSource` trait precisely
because the default excludes them on the assumption that mappings never
hold game state. 3.6 GB, every footer candidate tried rather than the
first handful (`19 00 00 00` is the integer 25 and occurs constantly in a
heap, so an early cap exhausts itself on garbage before reaching
anything real).

Threshold lowered from twenty consecutive batches to **three**, in case
the buffer is a chain of small blocks rather than one span. Still
nothing. Three consecutive correct batch indices is not something random
bytes produce, and the process does not contain them.

**3. Commands are not retained as objects.** A sieve for the command
shape — vtable inside the module, player id in range, sequence below the
global counter, `0xFFFFFFFF` at `+0x40`, `3` at `+0x44`, a known type
byte at `+0xAC` — found 46 objects against a counter of 886, with
sequence numbers spread from 20 to 885 across the whole match. That is
the shape of freed allocations the heap has not reused yet, not a
history and not a live window. (Before the two constant fields were
added the same sieve matched 24,228 objects, including 4,730 supposed
`cheat` commands, which is how thoroughly a vtable plus a small integer
describes ordinary game objects.)

#### What this means

The client writes a complete, correct recording of an observed match —
16,305 batches, both players, parsed and confirmed — and it does so
**only when the match ends**. During play the command stream is not on
disk, not in memory in the file's format, and not held as objects.

The most likely remaining explanation is that a spectator's recording is
assembled at the end rather than accumulated, possibly from the server
rather than locally. Worth noting but not worth chasing: whatever the
mechanism, three independent searches say the data is not readable during
the match, and that is the decision-relevant fact.

**Per-player APM for a live cast has no route.** Replay casting has it in
full, and an observed match has it the moment the match ends.
`cmdMgr + 0x128` remains an exact, live, match-wide command count for one
read — it just cannot say who.

### The record-game object — a static route, and why the byte searches failed

Asked to find the write path in Ghidra rather than by sweeping. It
answered two things the dynamic searches could not.

**The game does not call Win32 file APIs.** Everything goes through its
own filesystem abstraction: the move at the end of a recording is
`(**(code **)(*DAT_7ff6265613f8 + 0xe8))(fs, &src, &dst)` — a vtable
call at `+0xE8` on a global VFS object. That is why grepping the
decompile for `CreateFile`, `WriteFile` or `MoveFile` finds nothing, and
why "find the file write" is not a text search.

**There is a static route to the live record-game object**, out of the
function that drives it (`FUN_7ff621ecfd00`, `+0xE7FD00`):

```text
recordGame = [[AoMRT_s.exe + 0x542BD10] + 0x510]     ← worldRoot, already anchored
  +0x28   gameStream
  +0x64   u32 current update index
  +0x90   mCurrentUpdate  (commands at +0xA0, count at +0xA8)
  +0x130  collected command pointers   } per-update, rebuilt each tick
  +0x138  u32 count, +0x13C capacity   }
```

Verified live, mid-match, while observing: `recordGame` resolves to a
real object with a module vtable, and `+0x138` read **2** with a live
pointer at `+0x130` — `collectCommands` running as it should. So the
recording machinery **is active during a spectated match**. That
contradicts the easy reading of the earlier negatives ("observing does
not record") and is the useful correction this pass produced.

**The gameStream is not a byte buffer.** `enqueueCommands` reads it as a
**stride-`0x40` array of update records** — count at `gameStream + 0x0`,
array at `+0x10` — which is the playback side pulling updates back out.
Read live during the observed match, that count is `0` and the array
pointer null: nothing is being played back, which is right for a live
game.

Sampling the stream object twice eight seconds apart, exactly one field
moved: **`gameStream + 0x70`, climbing about 16 per second**. A counter,
not a buffer. Its neighbours (`+0x38`, `+0x28`, `+0x18`) are pointers
into structures not yet decoded.

#### What this changes

The three byte-level searches were not wrong, they were looking for the
wrong thing: **the command history is not held in the file's format**,
so sweeping for batch footers could never have found it however
exhaustive the sweep. The recording is accumulated in the game's own
structures and serialised into the file layout only at the end.

That reopens live per-player APM as a question rather than settling it.
What is now known and was not before: a static route to the object that
owns the accumulation, and the fact that the accumulation is running
during a spectated match. What is still unknown: where the per-update
command history actually lands. The next step is to decode the
`gameStream`'s pointers — `+0x38` first, since it is the only one
pointing at a distinctly-aged allocation — rather than to sweep memory
again, which has now failed three times for a reason.

### Decoding the stream: the file is opened at the START of recording

Following the write path rather than sweeping for it settles what the
recording machinery does, and leaves one contradiction to resolve live.

**`FUN_7ff623363010` (`+0x2313010`) is the stream's open.** It is called
from `FUN_7ff622ce22e0` (`+0x1C922E0`), the record-game's start, and it:

```c
lVar8 = FUN_7ff6235fb880(*(undefined8 *)(param_1 + 0x28));  // wrap the file
*(longlong *)(param_1 + 0x18) = lVar8;                       // → the writer
...
FUN_7ff6235fbad0(*(param_1 + 0x18), 0x4752, &local_res18);   // write "RG"
```

`0x4752` is `"RG"` — **the exact magic at the head of every `.mythrec`**
(`07 00 00 00 52 47 …`). So this is the file being created and its header
written, and it happens when recording *starts*, not when it ends.

**The filename comes from the record-game object.** `FUN_7ff622ce22e0`
builds it as `L"%ls%hs"` from `[recordGame + 0x48]` and `".mythrec"`, then
hands it to the open. So the object knows the name of the file it is
writing, and reading that string is the shortest possible route to
finding it on disk — no sweeping, no guessing which of ten slots.

**The layout, then:**

```text
recordGame = [[AoMRT_s.exe + 0x542BD10] + 0x510]
  +0x28  stream          +0x48  filename stem (UTF-16)
  +0x90  mCurrentUpdate  +0x130/+0x138  commands collected this tick

stream
  +0x00  u32 playback update count      +0x10  playback array (stride 0x40)
  +0x18  BUFFERED WRITER over the file  +0x28  the file object
  +0x70  a counter, the only field seen moving live (~16/s)
```

The serializer reaches the byte sink as `[[stream + 0x18]]`, then `+0x10`,
and calls **vtable slot `+0xA0`** with `(bytes, length)`.

**Why the sweeps failed is now explicable.** The bytes go into a
*buffered writer* — a userspace buffer flushed to the file periodically —
so at any instant memory holds only whatever has not been flushed, not
the match's history. Sweeping for twenty consecutive batches was looking
for something that is never all in one place.

#### The contradiction to resolve

Read live, mid-spectate: `recordGame + 0x138` was **2** with a live
pointer, so `collectCommands` was running — but `[[stream + 0x18]]` read
`0xFFFFFFFFFFFFFFFF`, which the serializer would never dereference. Both
cannot be true of a stream that is being written.

`--record-dump` exists to settle it in one pass, because arranging a live
observed match is expensive and piecemeal reads waste it. It resolves the
route, prints the filename the game thinks it is writing, dumps the
record game and stream, walks the writer chain hop by hop reporting each
one even when it fails, and shows the commands collected for the current
tick with their player ids.

Route confirmed by its absence as well: `[worldRoot + 0x510]` is **null
outside a match** and populated during one, which is what a per-match
object should do.

### `--record-dump` live: the chain resolves, and the file does not exist

One pass, mid-spectate, and it settled the contradiction the other way
round from the earlier reading.

```text
recordGame 0x1351474B1B0        [worldRoot + 0x510]
  file it thinks it is writing: "Record Game.mythrec"
  stream 0x1351474B3E0          playback count 0, array null

  [stream+0x18]      0x1350DD292A0
  [[stream+0x18]]    0x1350E371810
  sink = [that+0x10] 0x1351474B4D0
  sink vtable        0x7FF7FE66FCC0   ← a real module vtable
```

**The write chain is fully live.** Every hop resolves and the sink has a
module vtable, so the serializer's `+0xA0` call has somewhere to go. The
earlier read that found `-1` at `[[stream + 0x18]]` was a *different*
record-game object from a different session; the route is fine.

**The filename is `Record Game.mythrec`** — no slot number. That is the
stem the end-of-match move renames into `Record Game0..9.mythrec`, which
is what `recordgame.cpp`'s "moving from %s to %s" does. It is also the
first direct evidence of what the temp name is.

**And that file exists nowhere on disk.** Not in `replays`, not anywhere
under the game's user folder. Checked while the chain was live.

#### The puzzle that remains

Three facts that do not sit together:

1. the write chain resolves and `stream + 0x70` climbs steadily (~16/s),
   so something is being serialised;
2. the named file does not exist on disk during the match;
3. no command-log bytes exist anywhere in the process — swept again with
   the chain confirmed live, private commit and file mappings, threshold
   lowered to three consecutive batches.

The most likely reconciliation, and it is a hypothesis rather than a
finding: **the stream reached through `recordGame + 0x28` is the
sync-record stream, not the game recording.** The open function builds
`.mythsyncrec` as well as `.mythrec`, and the serializer's other call
(`FUN_7ff6235d52e0` on the global `DAT_7ff62647eb60`, taking
`[lVar14 + 8]`) has the shape of a desync checker being fed the same
bytes. A sync stream would be small, live, and would explain a climbing
counter with no recording anywhere.

Testing that means finding the *second* stream — the one the `.mythrec`
name is attached to — rather than sweeping again, which has now failed
four times for reasons that are understood each time.

#### Where to stop

This is the point of diminishing returns for one session. What the work
produced is real and banked: a static route to the record-game object,
the file-naming rule, the fact that the file is opened and its `"RG"`
header written when recording *starts*, and the confirmation that the
serialiser runs during a spectated match. Per-player APM for a **live**
cast is still not reachable, and nothing found so far suggests it is one
step away.

Per-player APM for **replays** is finished and works, and an observed
match yields it the moment the match ends.

### SOLVED — live per-player APM. The recording is in the SYSTEM temp folder

```text
%TEMP%\Age of Mythology Retold\replays\Record Game.mythrec
```

Found by the user searching the whole drive after four of my searches
missed it. It is written **continuously while a match runs**, it is
readable while open, and the parser in `replay.rs` reads it as-is.

Measured on a live multiplayer game being spectated:

```text
3,552,251 → 3,593,194 bytes over 6 seconds   (~6.8 KB/s)

  8,993 batches, 1,221 commands   player 1  APM 88.2 / eAPM 75.4
                                  player 2  APM 74.7 / eAPM 70.6
  … 15 seconds later …
  9,254 batches, 1,267 commands   player 1  681 commands, eAPM 74.3
                                  player 2  586 commands, eAPM 71.8
```

Per-player APM, live, on a match in progress. That is the whole feature.

#### Why four searches missed it

Every one failed the same way, and it is worth stating plainly because
the cause was never subtle:

- The watcher recursed **one level under the game's own** `temp` folder
  (`Games\Age of Mythology Retold\temp`) but watched only the **top
  level** of the system `%TEMP%`. The file is one directory deeper, in
  `%TEMP%\Age of Mythology Retold\replays`.
- The recursive listing that looked for "any file written recently" was
  scoped to the game's user folder, `%LOCALAPPDATA%` and the Steam
  install — not `%LOCALAPPDATA%\Temp`'s subdirectories.
- `--record-dump` read the filename out of `recordGame + 0x48` as
  `Record Game.mythrec` and the conclusion drawn was "that file exists
  nowhere on disk". It existed; the search for it was the same
  too-shallow one.

Three memory sweeps then looked for the command log in the process
because the file "was not on disk". They were answering a question that
only existed because of a directory that was never listed. **When a
value that must exist cannot be found, suspect the search before
concluding the thing is absent.**

The static analysis was not wasted and was not wrong: the file *is*
opened when recording starts, its `"RG"` header written then, and the
name *does* come from `recordGame + 0x48`. Every one of those findings
holds. They pointed at a file that was there all along.

#### The two routes, and when each applies

| observing | replay casting |
| --- | --- |
| state 10 | state 11 |
| `%TEMP%\…\replays\Record Game.mythrec`, growing | the file named by `MythLog.txt` |
| `replaypath::live_recording()` | `replaypath::from_log()` |

They are complementary, and the log route confirms it: during a live
observed game the log's last "Loading game file" line is the menu's
`background_egypt.mythscn`, because a live match never loads a replay
file. `--find-replay-path` now reports the in-progress recording first
and falls back to the log.

`watch_dirs` now recurses one level under `%TEMP%` as well, so the
watcher can no longer miss this.

#### What is left

Nothing in the reverse engineering. Wiring it to the overlay is app-side
work: poll the file, parse incrementally from `next_offset` (the parser
already returns it and already treats a truncated tail as normal), and
publish per-player APM beside the existing bar values.


---

## The postgame screen — the mode stack (DECODED, wired, CONFIRMED live)

**Question:** how to tell the postgame report apart from the match it
summarises. Nothing the helper already reads changes at that screen: the
world stays loaded, every player record keeps resolving, the gathered
quads still decode, and — decisive — **the app-state enum does not
move**. The state-name table (pointer table `+0x41E2AA0`, names from
`+0x41E33D0`) is, in full: 0 Unknown, 1 Transitioning, 2 Uninitialized,
3 Unloading, 4 FrontEnd, 5 LoadingGame, 6 InSPScenarioGame, 7
InSPSkirmishGame, 8 InMPCasualGame, 9 InMPRankedGame, 10
InMPAsObserverGame, 11 InReplayGame, 12 RestartGame, 13 UnloadingGame,
14 UnloadedGame, 15 QuitFromFrontend, 16 QuitFromIngame, 17 CrashReport.
**There is no postgame state.** The "4" an earlier note saw after a match
was `FrontEnd` — the main menu, after leaving the report. Before this
was found the app inferred the screen from a frozen match clock, which a
long pause tripped the same way; that inference is gone.

### What the postgame screen actually is: a MODE, pushed over the game

`IsGameOver` was a dead end (a view-model byte at `+0x7D8`, reached only
through a screen that exists while it is shown). The string hunt found
the real thing instead: `"postGame()"` is a UI-script call issued by
three trigger sites (`+0xA214C0`, `+0xC557E0`, `+0x8782A0`) and the
native `postGame` XS function ("procedes to the post game report") is
registered in `FUN_7ff6216cde80`. What it reaches is the **mode
system** in `core/mode.cpp`:

- **Mode objects** are small vtable'd classes. The constructor of the
  PostGame mode, `FUN_7ff62195ac90` (`+0x90AC90`), stores the wide name
  `"PostGame"` at `+0x10` and the **mode id `0x12` at `+0x28`**. Its
  enter method `FUN_7ff62195ae30` (`+0x90AE30`) is the one that pushes
  the screen named `"postgame"` (via `FUN_7ff6220795c0`) and, tellingly,
  reads the world through `[worldRoot + 0x8]` — the world is alive
  underneath it by design.
- **The mode factory** `FUN_7ff6212d8bc0` (`+0x288BC0`) constructs every
  mode and registers it by id with
  `FUN_7ff62202a560(modeMgr, id, mode)`. Ids seen there, with the names
  the constructors store: 7 RandomMapGame, 8 SavedGame, 9 ScenarioGame,
  0xF Playtest, 0x10 BuildCinematic, 0x11 Cinematic, **0x12 PostGame**,
  0x1A CampaignSinglePlayer, plus 1, 3, 5, 0xC–0xE, 0x13, 0x14, 0x18,
  0x19, 0x22–0x24 whose names live in their own constructors. (These ids
  are NOT the app-state enum above, even where the numbers coincide.)
- **The mode manager** lives at `[appRoot + 0x168]`, where `appRoot` is
  the module static `+0x53E5530` (`DAT_7ff626435530`). Its layout, read
  from the manager's own methods in `+0xFDA4C0..+0xFDAD40`:

  | offset | meaning |
  | --- | --- |
  | `+0x08` | pointer array of every REGISTERED mode |
  | `+0x10` | i32 registered count |
  | `+0x20` | pointer array of the ACTIVE modes — a stack |
  | `+0x28` | i32 active depth |

  `FUN_7ff62202aa50(mgr, id, replace)` is the switch: find the registered
  mode whose `+0x28 == id`; if `replace`, call `vtable+0x18` (exit) on
  every active mode and clear the stack; then append the mode to the
  active array and call `vtable+0x10` (enter). `FUN_7ff62202a6e0(mgr, id)`
  is the game's own **"is mode *id* active"** — it walks the active
  array comparing `+0x28`. `FUN_7ff62202aba0` pops the top;
  `FUN_7ff62202ac70(mgr, id)` removes a specific mode from the stack.

**So the postgame test is exactly the game's own:** walk the active-mode
stack and look for id `0x12`. It answers the same whether the caster
sits on the statistics tab or has gone back to the map view and
returned — that path pops and re-pushes the same mode.

### Route, as shipped in `signatures/retold-draft.json`

```
appRootAnchor  AoB "48 83 EC 28 48 8B 05 ?? ?? ?? ?? 41 B9 01 00 00 00 4C 8B 80 70 01 00 00 32 C0 3B 15"
               (rip-relative, instrOffset 4: the 'mov rax,[rip+appRoot]' opening +0x1010E30;
                unique in the dumped image; resolves to +0x53E5530 on 100.19.17020.0)
modeStack      [appRoot] -> +0x168 deref = mode manager
postgameScreen stack = [mgr+0x20], depth = i32 [mgr+0x28], id = u32 [mode+0x28], want 0x12
```

The helper (`mode_stack_holds` in `main.rs`) re-resolves it every poll
and reports `onPostgameScreen: true/false` on the snapshot, omitting the
key when it cannot tell — a depth above `maxDepth` (8) or any unreadable
entry is "unknown", never "no". The state bus hides the overlay while it
reads true and shows it otherwise — there is no other postgame signal,
so a config without the binding shows the overlay over the summary.

### Confirmed live, at a replay's postgame screen

With the shipped config, `--scan` resolved `appRootAnchor` and the
`modeStack` chain to a heap manager (`0x213A7CEFA40` that session),
and `--inspect` on it read exactly the decoded layout: **29 registered
modes** at `+0x10`, **active depth 2** at `+0x28`, stack pointer at
`+0x20`. The two active entries, each read at `+0x10` (wide name) and
`+0x28` (id):

| stack slot | name | id |
| --- | --- | --- |
| 0 (bottom) | `SinglePlayer` | 13 (0xD) |
| 1 (top) | `PostGame` | **18 (0x12)** |

So the report is pushed over the game mode as decoded, the ids are the
factory's, and the probe reads `true` there. The world was fully alive
underneath: the same poll showed both players' rows, the postgame Economy
totals (9852/7039/7526/181 and 8704/6644/6514/140) and a clock stuck at
887 s — every reason the old inference could not tell this screen from a
match. Not yet watched: the pop after "view map", which the switch code
says leaves `[SinglePlayer]`. The frozen-clock heuristic that preceded
this route has been removed.

Also worth knowing, for anyone chasing UI screens rather than modes: the
static wide-string at `+0x5148C44` (`u_MainGame`) is the **current
screen name**, copied in by `FUN_7ff622087370` (`+0x1037370`) on every
`ScreenEnter` telemetry event — `"MainMenu"`, `"SkirmishLoadingScreen"`,
`"MainGame"` were seen among its writers. It would work as a second
opinion, but its postgame value was not pinned and screens are pushed
more freely than modes, so the mode stack is the route.


---

## Relic identity — the relic manager (DECODED, wired, confirmed live)

**Question:** which relic a player is CARRYING, by name and bonus, before
it is garrisoned. The tooltip could only name garrisoned relics, because
those are the ones whose `Relic*` tech fires; a carried one was a count
difference and a generic row.

**Dead ends first.** The Relic-proto unit records reachable from the
per-player unit registry (and the same ones the `0x0n02_FFFFFFFF` header
scan finds) are 0x90-byte pooled HANDLES: `+0x0` unit id, `+0x4` proto,
`+0x8/+0xC` position (`-10000,-10000` once garrisoned), `+0x30/+0x38`
intrusive list links into the neighbouring records, `+0x48` a self
pointer. Nothing in them names the relic, and no ASCII or UTF-16 string
in the binary links a unit to a relic except the `Relic*` tech names
themselves. The differential across nine relic records found no
identity field — the only varying small field (`+0x28`) repeats between
different relics.

**The route is the game's own script function.** The binary carries
`int kbRelicGetTechID(int unitID)` ("Returns the tech ID for the
provided unitID (must be a Relic)"), implemented at `FUN_7ff622c5b160`
(`+0x1C0B160`), and a `BRelicManager`
(`simulation/Sources/relicmanager.cpp`, types loaded from
`game\data\gameplay\relics.xml`). Decompiled:

```
root      = [AoMRT_s.exe + 0x542BD10]        the worldRoot static
world     = [root + 0x8]
relicMgr  = [world + 0x290]                  BRelicManager
unitTable = [world + 0x138]; count = i32 [world + 0x140]
unit      = [unitTable + (unitId & 0x3FFFF)*8], valid iff u32 [unit + 0x8] == unitId
isRelic   = FUN_7ff622ed35c0(unit, 0xCD)     unit-type bitset test
tech      = FUN_7ff62316bad0(relicMgr, unitId)
```

and the lookup (`+0x211BAD0`) is a plain table walk:

| manager offset | meaning |
| --- | --- |
| `+0x00` | relic TYPE table, stride 0x10: `+0x0` index, **`+0x4` tech id** |
| `+0x08` | i32 type count (115 on this build: the 114 relic techs + one) |
| `+0x10` | PLACED list, stride 8: `{i32 unitId, i32 typeIndex}` |
| `+0x18` | i32 placed count |

`tech = types[placed[k].typeIndex].tech` for the entry whose `unitId`
matches. Every relic on the map is in the placed list from the moment it
is created, so a relic's identity is known while it lies on the ground,
while it is carried, and after it is garrisoned alike.

**Confirmed live** (replay, both players holding one relic each): the
manager read 115 types, of which 114 were known relic techs, and 4
placed relics — unit 116 → 414 *Nose of the Sphinx*, 117 → 424
*Adamantine Shingles*, 118 → 457 *Ptah's Sceptre*, 119 → 417
*Gambanteinn, Odin's Wand*. Units 116 and 119 were the players'
garrisoned relics and matched the overlay's active-tech names exactly;
117/118 were the two on the ground (Gaia's registry). The unit ids are
the `+0x0` of the registry handles, which is what joins the two
structures. Then the helper's own path: `relics: [414]` and `[417]` on
the two players' snapshots.

### As shipped

`relicManager` chain (`worldRoot → +0x8 → +0x290`) and a `relics`
binding in `signatures/retold-draft.json`; `relic_map` /
`relics_for` in the helper (registry handles for proto 601 → manager
map → tech ids, reported as `RawPlayerData.relics`); `relicTechs` on
the provider snapshot; `applyUpgrades` turns the owned techs that are
not yet active into `relicCarriedNames`; both tooltips render those as
named rows tagged "(being carried)" with the relic's art and bonus text.
Configs without the binding fall back to the generic carried row.

**Not yet watched live:** a relic actually being carried — the replay
session had none in flight. The mechanism does not distinguish the case
(the registry counts a carried relic under its carrier's owner, and the
manager names it regardless), but the first carried relic seen on a
broadcast is worth a glance at the tooltip.


---

## Map size and building positions — territory ("map control") inputs

**The game has no map-control stat** (its own per-player coverage stat is
`PercentageMapExplored`, kind 0x12 — scouting, not territory), so the
overlay derives territory from building positions. Two routes carry the
inputs, both confirmed live:

**Map size**, read out of the game's own `kbGetMapXSize` /
`kbGetMapZSize` (impls `+0x1BFBCA0` / `+0x1BFBD00`, found by the
name-LEA beside the impl-LEA in the kb-registration function):

```
terrain = [world + 0x260]
mapX    = i32 [terrain + 0x0C] * f32 [terrain + 0x1C]     (tiles × tile size)
mapZ    = i32 [terrain + 0x10] * f32 [terrain + 0x1C]
```

Live: 135 × 135 tiles × 2.0 = a 270 × 270 map.

**Building positions**: the per-player unit registries again. One bulk
registry read names the protos with units; the client proto table's
`building: true` protos (222 on this build, generated into the config's
`mapControl.buildingProtos`) filter them; each entry's element handles
carry the position at `+0x8`/`+0xC` — the same 0x90-byte handles the
relic route reads. Live: both TCs at (237,135) and (33,135) on the 270
map, houses and farms around them, 10 vs 9 buildings early in a replay.

**The derivation is the app's** (`state/mapControl.ts`): a 45×45 grid
over the map, each cell owned by the player whose building is nearest if
any building is within `CONTROL_RADIUS` (40 game units — roughly a town
center's presence on Retold's coordinate scale); ties and unreached land
belong to nobody, so the percentages sum to at most 100. Shipped as
`RawSnapshot.mapSize` + `RawPlayerData.buildings` →
`live.mapControlPct` → a MAP pill beside EFF on both overlay surfaces.

Judgment calls, recorded: buildings define territory (an army walks away,
a town does not — the "territory by buildings" option was chosen over
army-presence variants); walls count (they are territory claims); the
radius and grid are tuning constants, not measurements.

**Army presence added (later session).** The same registry read now also
reports every living military unit's `(proto, x, z)` (`RawPlayerData.army`,
protos from `mapControl.armyProtos` — every military non-building
proto that is priced, plus the named costless ones — 347). A costless unit projects what
the player paid for it another way (`GOD_POWER_UNIT_WEIGHT`): a
god-power spawn its power's recast favor × 10 — Nidhogg, Son of Osiris
and Yinglong's Wrath all `repeatcost` 350 in the godpowers data, so
3500 — and any Titan* a hand-set 3500, level with them (the Secrets of
the Titans research would say 2900). Costless units not named there (pharaohs, Set animals,
scenario heroes) project nothing and are left out of the helper's
`armyProtos` list altogether (`unitPresence`). The derivation
became an influence map: a building projects a fixed weight
(only buildings that can ATTACK — the proto table's `attacks` flag, extracted from the proto's own damage-bearing attack actions: town centers, towers, fortress-class, docks, Great Temple; houses, temples, walls and wonders hold no ground — and each at its COST × `BUILDING_VALUE_SCALE` 0.25, clamped to 40..700 before scaling, so a town center or fortress projects 175, a temple 75, a house 12 — cost ranks the buildings, and the light scale keeps army presence ahead of territory; `RawPlayerData.buildings` carries the proto for this) within `CONTROL_RADIUS` 40,
a unit projects its `unitValue` within `ARMY_RADIUS` 20, both with a
linear falloff in squared distance; a cell goes to the higher total.
Three shares come out — `territoryPct` (buildings only),
`armyPresencePct` (units only) and `mapControlPct` (both) — the last is
the MAP pill, the other two its tooltip. An army parked in its own base
only reinforces cells its buildings already hold; an army in the middle
claims the middle, which no building reaches. Still stateless: no
smoothing, so the figure moves as armies walk. Not yet verified live —
the first match's `/ws` dump shows `army` on each raw player and the
three percentages on the live state.

## Player team number — read out of `kbPlayerGetTeam`

The overlay's sides used to follow player number, while the game's
spectator HUD orders by **team** (team 1 left, team 2 right). A lobby
where player 2 sits on team 1 mirrored the overlay against the
god-powers panels. Resolved the same way as the gathered totals and
tech status: find the syscall, decompile the registered impl.

Ghidra on `AoMRT_s_dumped.exe` (build 100.19.17020.0; reports in
`ghidra/out/player-team.md`, `player-team-lookup.md`): the name string
`kbPlayerGetTeam` sits in the kb registration function `+0x1C0B930`,
and its bounds-error string ("kbPlayerGetTeam - playerID is out of
bounds") is used by the impl `FUN_7ff622c42a60` (`+0x1BF2A60`) and its
out-param twin `+0x1C50890`. Both call the player lookup `+0x1BF2550`,
which is exactly the resource route's table walk:

```
root   = [AoMRT_s.exe + 0x542BD10]     worldRoot
world  = [root + 0x8]
count  = u32 [world + 0x1E0]
table  = [world + 0x1D8]
player = [table + playerId*8]
team   = u32 [player + 0xB4]           kbPlayerGetTeam's return
```

Wired as the `team` field of the `playerStats` struct via the `+0x20`
back-pointer to the table entry (the hop the current-stockpile fields
already take), so no new binding was needed. The merger now orders
sides by `(team, slot)` with the Swap-sides toggle still reversing the
result; slots without a team reading sort by slot after the ones that
have one.

Side notes from the same sweep: `rmGetPlayerTeam` (`+0x1ECF4E0`) reads a
different object — `[worldRoot + 0x520]` is a vector of random-map
player records with the team at `+0x1C` — and `kbPlayerIsAlly`
(`+0x1BF2C30`) reads a 16-entry relation table at `[player + 0x3F0]`
(`u32`, `< 2` means ally), useful if a relation rather than a team
number is ever wanted. Not verified live yet: the field lands in the
next match's `/ws` dump as `team` on each player.

## The queue column — research read live; the training route stops at protected code

Asked for an improved build/research queue over the spectator UI's own
(`GlobalQueue.Buttons` in `HUD_Spectator1v1.xaml`, the column the
clean-spectator mod turns vertical). Two halves, two very different
distances from done.

### Research: already decoded, one flag away

The tech-status route ("Tech status — the accessor decoded") reads
progress for the tracked upgrade ids only. The queue wants *every* tech in
flight — unit-line upgrades, god techs, the age-up — and the route gives
it for free: `techStatus.progressAll` makes the helper bulk-read the
per-player record pointer array (`expectedCount × 8` bytes, one read),
then read each allocated record's flags byte and progress float in one
span. Records are allocated lazily, so the per-record reads scale with the
techs a player has touched. Obtainable (`flags & 1`, not `& 2`) with
`0 < pct < 100` is "in flight", exactly as before.

`RawPlayerData.techProgress` now carries all of them; the app derives
`live.researchQueue` (`deriveResearchQueue`, beside `researching`) against
a new proto-table section, `researches`: every tech with a positive
`researchpoints`, a localised name and an icon — **516 on this build**,
sorted by id, the same ids the memory read is keyed by (CopperWeapons 380,
MediumInfantry 391, ClassicalAgeAthena 42). Relic techs and god-power
backing techs have no research time and stay out. Nothing here is a new
memory reading; the liveness check (tree count == 1455) is unchanged.
**Not yet observed live** — the game was closed this session; the first
live match with `progressAll` on should show the age-up tick in the
column, which is the cheapest confirmation there is.

### Training: decoded live off the action objects

The kb accessor family had the lookup, found the same way as
`kbTechGetStatus` — by its error string:

```
kbUnitIsTrainingOrResearching   FUN_141bf5d30  (+0x1BF5D30)
kbUnitGetActionType             FUN_141bf5e40  (+0x1BF5E40)
kbUnitGetNumberWorkers          FUN_141bf5fa0  (+0x1BF5FA0)
kbUnitGetProtoUnitID            FUN_141bf6110  (+0x1BF6110)
kbUnitGetCurrentQueueSize       FUN_7ff622c47170 (+0x1BF7170)   dumped program
kbUnitGetQueueTypeAtIndex       FUN_7ff622c471d0 (+0x1BF71D0)
kbUnitGetQueueItemAtIndex       FUN_7ff622c47300 (+0x1BF7300)
```

All four decompiled walks share one lookup, anchored to **the same
worldRoot static as the resource and tech routes**:

```
root      = [AoMRT_s.exe + 0x542BD10]
world     = [root + 0x8]                              (the config's new `world` chain)
unitTable = [world + 0x138]                           pointer array, 8-byte stride
unitCount = i32 [world + 0x140]
unit      = [unitTable + (unitId & 0x3FFFF) * 8]      may be NULL
            u32 [unit + 0x8] == unitId                (generation bits included — the liveness check)
mgr       = [unit + 0x98]                             the action manager
            i32 [mgr + 0x30] / [mgr + 0x38]           action count / pointer array (a second copy at +0x48/+0x40)
            [mgr + 0x58]                              the CURRENT action (kbUnitGetActionType)
action    : u8 [action + 0x1C]                        action type
i32 [unit + 0x470]                                    workers on the unit (kbUnitGetNumberWorkers)
```

so a unit id — the `+0x0` of the registry handles the relic and
map-control routes already read — resolves to its unit object in two
reads and its actions in two more.

**The game's own interrogator, decompiled from the DUMPED program**
(`FUN_7ff622ffd460`, `+0x1FAD460` — the first pass ran against the
encrypted on-disk `AoMRT_s.exe` in the same project, read garbage there
and was wrongly recorded as "protected code"; the handoff's warning to
use `AoMRT_s_dumped.exe` stands): `kbUnitIsTrainingOrResearching` hands
it `[unit+0x98]`, and it returns true if the CURRENT action (`+0x58`) is
type 13 or 12, else walks the list (`i32 +0x30` count, `[+0x38]` array)
for any action of type 13 (train) or 12 (research), in four passes split
by bit 0 of `u8 [action+0x5C]`. It confirms the route below from the
game's side and carries no queue depth. The action layouts were read
live, with a new calibration mode, `--queue-probe` (`helper/obelisk-helper/src/queueprobe.rs`):
a histogram of every unit's current-action type, `--value N` to find which
action objects hold a given i32, `--unit N` to dump one unit's whole action
list, `--train` to list every train/research action decoded.

**The research action, type 12** — found by hunting the three tech ids the
tree said were in flight (43 Hermes, 355 HandAxe, 358 Pickaxe): each sat
at `+0xD4` of a type-12 action on a different building, and nowhere else
at that offset:

```
i32 [action + 0xD4]   tech id
f32 [action + 0xD8]   total seconds       (60.0 for the age-up — techtree.xml's researchpoints)
f32 [action + 0xDC]   elapsed seconds     (32.9)
f32 [action + 0xE0]   fraction            (0.548 — exactly what the tech record's +0x5C says, /100)
```

(The tech tree route already carries all of this per player, so the
overlay reads research from there; this is the cross-check. It also
settled `record + 0x50` on the tech record: **research time in seconds**,
60.0 on the age-up and 30.0 on Pickaxe, matching `researchpoints`.)

**The train action, type 13** — player 2's town center carried one action
type player 1's (mid age-up) lacked:

```
f32 [action + 0xD0]   total seconds       (17.0 on an Aztec villager, 18.0 on a fishing ship, 11.0 on a Warrior Priest)
f32 [action + 0xD4]   elapsed seconds
f32 [action + 0xD8]   fraction            (== elapsed / total, exactly)
    [action + 0xF0]   queue entry array
i32 [action + 0xF8]   entries             (capacity at +0xFC)
u32 [entry + 0x0]     proto id            (1527 VillagerAztec on that first read)
```

Sampled eight times over 100 s on a Greek vs Aztec replay: elapsed
advanced every sample and the fraction tracked it; a Greek TC trained
VillagerGreek (54) **and Atalanta (74) at once**, two type-13 actions on
one building; an Aztec dock trained FishingShipAztec (1567), a temple
WarriorPriest (1538), a siege building a Juggernaut (103); and player 2's
TC train action sat frozen at 7.55 s for a full minute while the same TC
researched its age-up (tech 769, ClassicalAgeHuehuecoyotl) — training
pauses behind research, and the paused item is still queued, which is
what the game's own queue shows too.

Two properties that shape the reader:

- **Action objects are pooled.** Action `0x27B9255C8D0` was a fishing
  ship on unit 984, then a Warrior Priest on unit 1097, then Atalanta on
  unit 0, inside two minutes. Nothing about an action may be cached; every
  tick walks each building's current list.
- **The queue DEPTH, from the game's own accessors** (dumped program):
  `kbUnitGetCurrentQueueSize` (`+0x1BF7170`) -> `+0x22C1D50` ->
  `FUN_7ff622fee530` (`+0x1F9E530`), which walks the manager list and, for
  each TRAIN action, the entry array at `[action+0xF0]`, `[+0xF8]` entries
  at **stride 0x28**, counting those whose byte at `entry+0x21` is clear;
  each RESEARCH action counts one. `kbUnitGetQueueItemAtIndex`
  (`+0x1BF7300`) returns the first entry's u32 (the proto) for a train
  action and `+0xD4` (the tech) for a research one;
  `kbUnitGetQueueTypeAtIndex` (`+0x1BF71D0`) is 13/12 by action type. So
  the depth IS the entry count, and the reader now walks entries exactly
  as the game does. **A stacked queue is one train action PER ITEM**, seen live with a
  fast-train cheat on: five Axemen shift-queued at a town center appeared
  as five type-13 actions on its list at once, each with a one-entry
  array holding proto 112, only the first one's elapsed moving; as each
  finished the list went 5 -> 4 -> 3 -> 2 -> 1, sampled seventeen times a
  second. So `kbUnitGetQueueTypeAtIndex`'s index-by-action IS the queue
  order, the entry array is one item deep in practice, and the reader's
  per-proto sum across actions is exact. Two earlier replays that seemed
  to stack villagers never did (one TC trained back to back, one item at a
  time); the `+0x150`/`+0x160` pair that seemed to count was
  uninitialised (garbage on a fresh action). The list is rewritten as
  items complete, and a read torn across that rewrite showed 14 actions
  for one sample — the reader dedups by address.
- No owner field surfaced on the unit object (no 1-vs-2 field in its
  first 0x1400 bytes across the two town centers); ownership comes from
  the per-player unit registries, which is how the reader walks anyway —
  a player's buildings by handle, every building proto (222, generated
  into `trainQueue.trainerProtos`), only the owned ones costing a read.

**Wired**: the `world` chain and `trainQueue` binding in the config →
`train_queue_for` in the helper → `RawPlayerData.trainQueue` (one entry
per proto: items queued summed, furthest-along fraction as a percent) →
`live.trainQueue` straight through the memory provider → the column.
Confirmed on the live wire through `--config --scan --poll`: 
`P1 research=[365@79%] train=[54x1@75%]  P2 train=[1527x1@12% 1530x2@61% 1538x1@65%]`,
every figure moving tick to tick.

### What shipped

`QueuePanel` draws both halves as a slab directly under each player's upgrades
panel, in that panel's own slot size, wrapping when long — techs on the lines the
upgrades panel shows are left out — always on — there is no toggle
(the clean-spectator mod hides the game's own queue — opacity
0 and no hit-testing, the resource rows' treatment — so the two never overlap).
Icons with the game's radial wipe; count beside a unit, percent beside a
tech; tooltips with cost and an "about Ns left" floor from `researchpoints`.
