# Calibration — finding memory offsets for a new game build

Obelisk reads live data out of the running game with **read-only** memory
access. The game gets patched regularly and every patch shuffles addresses, so
the offsets live in **data files** (`signatures/<build>.json`), never in code.
Recalibrating after a patch means editing one JSON file — no rebuild, no
reinstall.

Every offset is found and confirmed **by hand**: you read a number off the
game's own UI, and you decide what each address means. Nothing here guesses
that a value is food or that a counter is the age. What the tooling does is the
mechanical half — sifting gigabytes for a value, intersecting one scan against
the next, walking pointers backwards, turning an address into a byte pattern —
all of it deterministic and checkable.

**No debugger is ever attached to the game.** Everything below is done with
`obelisk-helper`, from outside the process, reading only. That matters because
attaching a debugger can destabilise or crash the game outright.

## How the config works

A signature file has four parts:

| Section | What it does |
| --- | --- |
| `signatures` | AOB (array-of-bytes) patterns located by scanning the game's module image. These are **instruction bytes**, which survive patches far better than raw addresses. |
| `chains` | Pointer chains starting from a resolved signature: deref, add offset, deref again… |
| `structs` | Field layout of a player record (and, for a contiguous array, its `stride` — the byte distance between consecutive players). |
| `bindings` | Ties it together: which chain reaches the player array, which struct describes it, **how the array stores its records** (`element`), and where the match clock is. |

Resolution modes for a signature (`resolve.kind`):

- `match` — the address of the matched bytes themselves.
- `rip-relative` — for x64 `mov rax,[rip+disp32]`-style instructions. Obelisk
  computes `match + instrOffset + instrLen + disp32`.
- `absolute` — read a 64-bit pointer stored at `match + readAt`.
- `module-offset` — `moduleBase + offset`, no scan. The least patch-resilient
  form; use it only when there is no code reference to anchor an AOB to.

## Prerequisites

- The game running in a **skirmish** (not a menu) so player data exists.
- `obelisk-helper.exe` — shipped in `resources/helper/` of an install, or
  built in a dev checkout with `pnpm build:helper` (needs
  [Rust](https://rustup.rs)).

Every command below also accepts `--exe <name>` (default `AoMRT_s.exe`).

## The commands

| Command | Step |
| --- | --- |
| `--scan-value <n>` | Start a hunt: every address holding `<n>` |
| `--scan-next <n>` | Narrow it: those that now hold `<n>` |
| `--scan-list` | Show the current candidate set |
| `--scan-from <n>` | Start a hunt for a **small** value: mark where `<n>` is |
| `--scan-to <n>` | Keep only the marked places that changed to `<n>` |
| `--inspect <addr>` | Read around a confirmed address |
| `--find-array "<a>,<b>"` | Find the pointer table linking two records |
| `--pointer-scan <addr>` | Find paths from a module static to it |
| `--make-aob <addr>` | Anchor a static to instruction bytes |
| `--find-field --value <n>` | Locate one more field in a known record |
| `--queue-probe` | Research in flight and every unit's current action type, live; `--train` lists train/research actions decoded, `--value <n>` finds which action objects hold an i32, `--unit <n>` dumps one unit's action list, `--watch <slot> --seconds N` diffs one unit's train action, entries, manager and object every 2 s (survives a replay restart) |
| `--scan --poll <hz>` | Validate a finished config against the HUD |
| `--dump-module <file>` | Write the module image out for static analysis |
| `--command-probe` | Can commands be counted from outside? (APM) |
| `--parse-replay <file>` | Per-player APM from a `.mythrec` (no game needed) |
| `--find-replay-path` | Which replay the game is playing (`--sweep` to also search memory) |
| `--record-dump` | The live record-game object: filename, stream, writer chain |
| `--apm-probe` | Why the bar has no APM: which recording the feed found, and what it read |

---

## Step-by-step

### 1. Find the address of a value you can see

Start with food: it changes constantly, and the exact number is on screen.

```powershell
# Read food off the HUD — say it is 237 — then:
obelisk-helper.exe --scan-value 237 --type f32 --session cal.json
```

```
scanning all readable memory for f32 == 237 (±1)
28,431 candidate(s)
saved to cal.json
```

Now play until the number changes, and narrow:

```powershell
obelisk-helper.exe --scan-next 402 --session cal.json
```

Repeat until one address is left. Each round intersects against the previous
set, so unrelated memory that happened to hold 237 is gone the moment it fails
to also hold 402.

```
f32 == 88: 7 → 1 candidate(s)
  0x1F8A804BEF0  = 88.4
```

Notes that matter:

- **`--type`** defaults to `f32`. Resources are usually floats; counters are
  usually `u32`. If nothing survives, the value is probably stored as another
  type — try `--type u32` and start again.
- **`--tolerance`** defaults to `1.0` for floats and `0` for integers. The HUD
  shows a rounded integer while memory holds something fractional, which is
  why floats need any tolerance at all. If the value moves quickly, widen it
  (`--tolerance 50`) and then let the value change *a lot* between refines —
  the gap between readings has to be bigger than the tolerance, or nothing
  gets eliminated.
- **`--unaligned`** scans every byte offset instead of the type's natural
  alignment. Four times slower and rarely needed; real fields are aligned.
- The session file is just JSON. `--scan-list` prints what is in it.

#### When the value is too small to scan for

`--scan-value` breaks down on small numbers. An age, a tier, a tech level —
anything stored as a single digit — matches tens of millions of addresses, so
the scan **stops at the candidate cap partway through memory** and keeps
whichever addresses it reached first. Refining after that narrows a set that may
never have held the answer, and it looks just like a hunt that is going well.

Use the differential pair instead. It never builds the list of "everywhere
holding 2": it marks those places in a bitmap, then keeps only the ones that
changed the right way.

```powershell
# Age I on the HUD, before the age-up:
obelisk-helper.exe --scan-from 1 --type u32
#   ... play (or let the replay run) until the player advances ...
obelisk-helper.exe --scan-to 2 --type u32
```

```
6,531,687 slot(s) marked
...
19 address(es) made that transition
saved to calibration.json — narrow further with --scan-next <value>
```

Survivors land in the ordinary session, so a second age-up narrows them with
plain `--scan-next`. Two things worth knowing: the bitmap is fixed-size
(~128 MB for a 4 GB process) however common the value is; and you can run
`--scan-to` more than once against the same capture, which is how to try both a
0-based and a 1-based reading of a HUD number without re-capturing.

Confirm before moving on: re-run `--scan-next` with a fresh number a couple
more times and check the surviving address keeps tracking the HUD.

### 2. Map the record

That address is one field of a per-player record. Read around it:

```powershell
obelisk-helper.exe --inspect 0x1F8A804BEF0 --length 0x40
```

```
 offset  hex        f32              u32/i32
───────────────────────────────────────────────────────────
 +0x0     45030000   2096.000         1157824512
 +0x4     449D266E   1257.201         1151149678
 +0x8     44608000   898.000          1147174912
 +0xC     4233997C   44.900           1110677884
 +0x10    0000000E   0.000            14
 +0x14    00000013   0.000            19
```

Read each one against the HUD. Four plausible resources in a row at
`+0x0/+0x4/+0x8/+0xC` is the usual shape — but check *which is which* rather
than assuming food/wood/gold/favor, and note where the integer counters start.
An 8-byte slot that holds an address into the process is flagged as a pointer,
which is worth knowing when you get to step 3.

Record what you confirmed under `structs.player.fields`:

```json
"fields": {
  "food": { "offset": "0x0",  "type": "f32" },
  "wood": { "offset": "0x4",  "type": "f32" },
  "pop":  { "offset": "0x14", "type": "u32" }
}
```

### 2b. Work out how the players are stored

You now have one player's record. The next question is how to reach the
others, and there are two possibilities. Repeat step 1 for a **second**
player — hunt their food the same way — and subtract the two addresses.

**If the difference is small and round** (0x40, 0x400, 0x1000), the records
are a contiguous array and that difference is the stride. Confirm it by
viewing several records side by side:

```powershell
obelisk-helper.exe --inspect 0x1F8A804BEF0 --stride 0x40 --records 3
```

```
 offset  type         record 0        record 1        record 2
───────────────────────────────────────────────────────────────
 +0x0     f32          2096.00         2320.50            0.00
 +0x4     f32          1257.20         1414.36            0.00
 +0xC     f32            44.90           44.90            0.00
```

Each column is a player and the unused seat is zeroed. A wrong stride shows up
immediately as noise. Put it in the struct and you are done with this step:

```json
"structs": { "player": { "stride": "0x40", "fields": { … } } }
```

**If the difference is huge** — megabytes, or a number with no round
structure — stop. The records are not an array at all; they are separate heap
allocations, and *no stride will ever reach the second player*. **Age of
Mythology: Retold does this**: two players' records have been observed 252 MB
apart. What connects them is a table of pointers elsewhere in memory. Hand
both confirmed addresses to `--find-array`:

```powershell
obelisk-helper.exe --find-array "0x1F8A804BEF0,0x2ABF3C21A30"
```

```
looking for a pointer table with slots for both 0x1F8A804BEF0 and 0x2ABF3C21A30
(records are 0xFC0F540 bytes apart — separate allocations)

3 candidate table(s), tightest first:

  [1] slots 0x503D4FF6B8 and 0x503D4FF6B0   spacing 0x8   recordOffset 0x10
  [3] slots 0x1D65903FD60 and 0x1D65903FD68   spacing 0x8   recordOffset 0x10
```

This sweeps memory for 8-byte values pointing at (or just before) each record,
and pairs up hits that share the same **delta** — both slots must point at the
same kind of object for an offset into it to mean anything. A non-zero
`recordOffset` means the pointers target a wrapper and your record starts that
far inside it.

Several candidates is normal: a thread's stack or a temporary can hold a
transient copy of the same pair. **Re-run the command and keep the slots that
persist**, then inspect around them — a run of similar pointers is the table,
and where the run *starts* is slot 0:

```powershell
obelisk-helper.exe --inspect 0x1D65903FD40 --length 0x80
```

That run's start is what step 3 points at, and the layout goes in the
binding rather than the struct:

```json
"bindings": {
  "playerArray": {
    "chain": "playerArray",
    "struct": "player",
    "element": "pointer",
    "slotStride": "0x8",
    "recordOffset": "0x10"
  }
}
```

With `element: "pointer"` the chain must resolve to **slot 0 of the table**,
not to a player record. `struct.stride` is then unused — nothing strides. A
null slot is read as an empty seat and that player is simply omitted from the
snapshot, which is what you want for a 4-player game in an 8-seat table.

`element` defaults to `inline`, so configs written before this existed keep
working unchanged.

#### When the records identify themselves — `slotField`

By default a `vtable-scan` binding numbers its rows in address order. That is
stable within a match but arbitrary across matches, so slot 2 today is not
necessarily the same player tomorrow, and names and colours have to be assigned
by hand each time.

If the record carries the game's own player number, name that field in
`slotField` and it becomes the slot instead:

```json
"playerArray": {
  "struct": "player",
  "element": "vtable-scan",
  "vtable": "playerObjectVtable",
  "slotField": "playerNumber",
  "skipGaia": true
}
```

`skipGaia` then drops the row whose number is **0**, rather than the first row
by position — which is the only correct way to do it, since Gaia is a real
record that can be allocated anywhere.

#### When one class does not hold everything — `join`

A game may split what the overlay needs across two unrelated classes. Retold
does: one object carries the player number and age, another carries the
economy, and the second has no player identity at all. Neither is an array, so
they cannot be matched by position.

Declare the second class as a join, matched on fields that both records carry:

```json
"join": { "struct": "hud", "vtable": "playerRecordVtable", "on": ["pop", "popCap"] }
```

Both structs must declare every `on` field, each at **its own offset** — the
values are compared, not the addresses. Choose keys that are jointly
distinctive: two players sharing a population is ordinary, so `pop` alone would
mis-pair them, while sharing both a population *and* a cap is not. A key missing
from either record counts as a non-match, and a row whose join finds nothing
reports its own fields with a `join` error rather than borrowing another
player's numbers.

The pairing is decided **once and then held by address**, not re-matched every
poll. The keys are live game values that the two objects update at slightly
different instants, so per-poll matching made joined fields flicker in and out
whenever the values moved. A held pair is only dropped after several
consecutive polls of key disagreement — a transient mid-update read recovers,
while a record that genuinely re-targeted (Retold's observer-view record swaps
players when the "Viewing" dropdown changes) is evicted and re-paired within a
second. Pairing also refuses to guess: if two *distinct* value-sets both match
(a fresh match starts everyone at the same pop), the row reports a `join` error
until the players diverge, because a wrong sticky pair would last the whole
match.

The joined record's fields never overwrite the primary's, so the `on` keys keep
the values the slot number was read alongside.

### 3. Get from a static address to the player array

Heap addresses change every launch, so you need a path that starts somewhere
stable. Point the pointer scan at whichever base step 2b established — the
**start of record 0** for an inline array, or **slot 0 of the pointer table**
if the records turned out to be separately allocated:

```powershell
obelisk-helper.exe --pointer-scan 0x1F8A804BEF0
```

```
  depth 1: 0 path(s) so far
  depth 2: 2 path(s) so far

3 path(s), nearest hop first:

  [1] AoMRT_s.exe+0x1F010  depth 2  offsets ["0x0", "0x10", "0x0"]
  [2] AoMRT_s.exe+0x1F0A8  depth 2  offsets ["0x0", "0x418", "0x650"]
  [3] AoMRT_s.exe+0x1F010  depth 3  offsets ["0x0", "0x18C8", "0x30", "0x0"]
```

Several will be reported and the tool deliberately picks none of them. Some are
real structural links; others are two unrelated allocations that happen to sit
near each other on the heap this session.

**Restart the game, redo step 1, and run the scan again.** Keep only the paths
that appear both times — that is the whole test, and it is why this step is
worth doing twice. Prefer the shortest surviving chain.

If nothing is found, raise `--max-depth 5` or widen `--max-offset`.

That gives you the `chains` entry:

```json
"playerArray": {
  "base": "playerArrayBase",
  "offsets": ["0x0", "0x10", "0x0"],
  "finalIsAddress": true
}
```

### 4. Anchor the static to code

`AoMRT_s.exe+0x1F010` still moves on the next patch. Instruction bytes usually
do not, so find the code that loads that global:

```powershell
obelisk-helper.exe --make-aob 0x7FF69327F010
```

```
unique pattern found (+0x0 from it to your static):

{
  "pattern": "48 8B 05 ?? ?? ?? ?? 48 8D 05 3A DF",
  "resolve": {
    "kind": "rip-relative",
    "instrOffset": 0,
    "dispOffset": 3,
    "instrLen": 7
  },
  "expectUnique": true,
  "discoveredBy": "manual"
}
```

The displacement is wildcarded, because that is exactly the part a rebuild
shifts, and the pattern is verified to match **exactly once** in the module
image before being offered. Paste it into `signatures`.

If it reports a non-zero offset from the reference to your static, the code
loads the *enclosing* global and indexes into it — your chain's first offset
must be that value instead of `0x0`. The output says so explicitly.

If no unique reference exists it falls back to suggesting a `module-offset`.
That works, but expect to redo it every patch.

### 5. Validate before shipping it

```
obelisk-helper.exe --exe AoMRT_s.exe --config my-draft.json --scan --poll 2
```

You get a resolution table then a live value stream:

```
== signatures ==
  playerArrayBase      OK    0x7FF6ABCD1234
== chains ==
  playerArray          OK    0x1F2A3B4C5D0
== polling @ 2 Hz ==
t=  241.0  P1 food=812 pop=34  P2 food=655 pop=31
```

Compare those numbers against the game HUD. If they match and stay matched
through an age-up and a fight, you're done.

Common failures:

| Status | Meaning | Fix |
| --- | --- | --- |
| `not-found` | Pattern matched nothing | Bytes changed in this patch — redo step 4 |
| `ambiguous` | Pattern matched more than once | Extend the pattern until unique |
| `deref-failed step N` | Chain broke at hop N | Pointer path changed — redo step 3 |

### 6. Install it

Save as `signatures/<buildVersion>.json`, commit it, and **ship a new app
build**. That is the only route: `pnpm dist` copies the config into the
installer as-is, and there is deliberately no import feature.

*Why the escape hatch went.* A config supplies the address of the game
state the observer gate reads — the check that stops this tool showing a
player their opponent's economy. A config a user can drop in is a config
that can point that check at a lie, so hand-editing one was a
thirty-second bypass. The helper now also refuses any config that declares
no gate, or whose `allowStates` names anything but observing and replay
(`GATE_ALLOWED_STATES` in `main.rs` — the policy is in the binary, where a
file cannot reach it). Handing a caster a JSON is no longer a supported
workflow; handing them an installer is.

Obelisk still detects the running game's build from the exe's PE version
and picks the config whose `game.buildVersion` matches.

The build version is the running executable's own file version:

```powershell
(Get-Process AoMRT_s).MainModule.FileVersionInfo.FileVersion
```

## Adding one more field later

Once a config resolves, `--find-field` locates an individual value inside the
player record without starting a fresh hunt — idle villagers, a unit count,
anything you can read off the screen:

```powershell
# Note your idle villager count in game (say it is 7), then:
obelisk-helper.exe --find-field --exe AoMRT_s.exe `
    --config signatures/<build>.json --value 7
```

```
player 1 record at 0x1F8A804BEF0 (stride 0x40)
offsets currently holding 7:
  +0x18    u32  7
  +0x2C    u32  7
```

Change the value in game, re-run with the new number, and keep the offset that
matches **both** times. One reading is a coincidence; two is a field.

```json
"idleVillagers": { "offset": "0x2C", "type": "u32" }
```

## Dumping the module for static analysis

Scanning finds *where* a value is. It cannot tell you what the game **calls**
that value, or which code writes it — and some questions (what does this
score component mean? which container does the HUD sample from?) are far
cheaper to answer by reading the game's own code in a disassembler than by
another round of scan-and-refine.

There is a catch specific to this title: `AoMRT_s.exe` is **DRM-encrypted on
disk**, and only about a quarter of its code section is readable in the
shipped file. Point a disassembler at the installed executable and most of it
is high-entropy noise that force-disassembles into nonsense. The decrypted
code exists only inside the running process.

So dump it from there:

```powershell
# With the game running (a paused replay is ideal — nothing needs to move).
obelisk-helper.exe --exe AoMRT_s.exe --dump-module C:\dumps\AoMRT_s_dumped.exe
```

The result is a normal PE that Ghidra, IDA or Binary Ninja will open as-is.
Two fix-ups are applied on the way out:

- **Sections are re-aligned** so each section's file offset equals its RVA —
  which is what a memory image already is. A pleasant side effect is that any
  hex editor can seek straight to an RVA.
- **`ImageBase` is set to the address the process actually loaded at.** This
  matters: vtable slots and static pointers in a live image hold *runtime*
  addresses, and loading the dump anywhere else would leave every one of them
  pointing outside the image.

Because the base is recorded honestly, **module offsets carry over unchanged**
— an `AoMRT_s.exe+0x4789AF0` from a signature file is the same field in the
dump, whatever address ASLR happened to pick that launch.

Two things to keep in mind. The dump is a **snapshot of a running game**, so
`.data` holds live values rather than initial ones — useful for seeing what a
static holds mid-match, misleading if you mistake a captured heap pointer for
a constant. And a dump is only ever as current as the build it came from;
re-dump after a game update rather than reusing an old image.

## Practising without the game

`test-target.exe` is a dummy process with a documented memory layout, shipped
alongside the helper, and `signatures/test-target.json` is a complete working
config for it. Because its layout is known, it is the way to rehearse the whole
hunt — and to check your reading of this guide — with no game running:

```powershell
test-target.exe                 # leave running
obelisk-helper.exe --exe test-target.exe --config signatures/test-target.json --scan --poll 4
```

Working the steps above against it should land on: resources as `f32` at
`0x0/0x4/0x8/0xC`, villagers at `0x10`, pop at `0x14`, pop cap at `0x18`. Its
food climbs quickly, so use a wide `--tolerance` and leave several seconds
between refines.

It deliberately exposes the **same players through both layouts**, so you can
rehearse either branch of step 2b:

| Config | Layout | Expect |
| --- | --- | --- |
| `test-target.json` | inline array | `stride 0x40`, chain `["0x0", "0x10", "0x0"]` |
| `test-target-ptr.json` | pointer table | `slotStride 0x8`, `recordOffset 0x10`, chain `["0x0", "0x18", "0x0"]` |

Both from the static `test-target.exe+0x1F010`. For the pointer branch, the
two player records are separate allocations with a 1 MB spacer forced between
them — subtracting their addresses gives a meaningless number, exactly as it
does in the real game, so `--find-array` is the only way through.

In the app: Diagnostics tab → set process to `test-target.exe`, pick the
test-target signature file, Provider tab → **Game memory**. You should reach
`live-full`. This is the fastest way to confirm your install works before
touching the real game.

## Reporting / sharing

The Diagnostics tab has **Copy diagnostic report** — a JSON blob with the build,
per-signature resolution status, and field availability. That's the right thing
to paste when asking for help or sharing a working config after a patch.

## Ground rules

Obelisk **only reads**. The helper has no memory-write code path at all, and it
opens the process with `PROCESS_VM_READ | PROCESS_QUERY_LIMITED_INFORMATION`
— no injection, no modification, no debugger. (Host-to-guest mode does not even
open the process; it reads the guest's RAM from outside.) Keep it that way:
this is a spectator tool.
