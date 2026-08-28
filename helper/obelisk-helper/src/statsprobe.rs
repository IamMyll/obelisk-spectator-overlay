//! Read every per-player statistic the match-end telemetry emitter reads, so a
//! running match can settle at once which of them are usable.
//!
//! The offsets come from four decompiled functions (see
//! `docs/retold-findings.md`): the telemetry emitter `FUN_7ff6211bdf80`, which
//! labels each value with the game's own `E_*`/`M_*`/`O_*` name; the two stat
//! accessors it calls, `FUN_7ff6214c6920` and `FUN_7ff6214c6cc0`, whose switch
//! statements turn each name into a concrete field; and `FUN_7ff6212c7220`,
//! which is how it reaches the object those fields live on.
//!
//! **There are TWO per-player statistics objects, and they are not the same.**
//!
//! ```text
//! player   = [[[AoMRT_s.exe + 0x542BD10] + 0x8] + 0x1D8] + id*8   (gathered.rs)
//!
//! resStats = [player + 0x240]        kbGetTotalResourceAmount's object:
//!                                    gathered totals at [+0x2E8] + r*8
//!
//! idx      =  u32 [player + 0x2A8]   the emitter's object, via FUN_7ff6212c7220:
//! recs     = [[AoMRT_s.exe + 0x542C5C8] + 0x890]     stride 0x18 records
//! telStats = [recs + idx*0x18 + 8]   valid when i32[recs + idx*0x18] != -1
//! ```
//!
//! Nothing here is wired into the overlay. It exists to be run against a live
//! match and compared with the post-game screens, because a value read out of a
//! decompiler is a hypothesis until a screenshot agrees with it — which is how
//! the gathered totals were settled.

#![cfg(windows)]

use crate::gathered::decode;
use crate::memsource::MemSource;

const ROOT_STATIC: u64 = 0x542BD10;
/// Holds the table of telemetry-stats records at `+0x890` and its count at
/// `+0x880`.
const STATS_REGISTRY_STATIC: u64 = 0x542C5C8;

/// `(offset, name)` for the plain `i32` counters the second accessor
/// (`FUN_7ff6214c6920`) returns straight off the telemetry-stats object. The
/// name is the emitter's own label for the switch case that reads that offset;
/// the unlabelled ones are cases the emitter never calls.
const TEL_COUNTERS: &[(u64, &str)] = &[
    (0x2C, "IdleVillagerSeconds"),
    (0xC8, "E_VillagerPeak (kind 0x1A)"),
    (0xCC, "(kind 0x2B, unlabelled)"),
    (0xD0, "E_FishingShipPeak (kind 0x2C)"),
    (0xD4, "M_LargestArmy (kind 0x2D)"),
    (0xD8, "TotalRelicsCaptured (kind 0x2A)"),
    (0xDC, "GodPowersUsed (kind 0x2E)"),
    (0x160, "M_UnitsKilled (kind 6, all protos)"),
    (0x164, "(kind 9, unlabelled)"),
    (0x168, "M_BuildingsRazed (kind 8)"),
    (0x16C, "(kind 10, unlabelled)"),
];

/// Obfuscated resource quads on the telemetry-stats object, each reached the
/// same way the gathered totals are: the offset names a slot holding the array.
const TEL_QUADS: &[(u64, &str)] = &[
    (0x1A0, "kind 2 / E_TradeProfit"),
    (0x1D8, "trade sold (E_TradeFood/WoodSold)"),
    (0x1F0, "exchange (E_Gold_EarnedByExchange)"),
    (0x208, "kind 0x29"),
];

/// Score fields, all plain `i32` on the per-player object. `+0x6F8` is an
/// override the emitter prefers and falls back from when it reads negative.
const SCORE_FIELDS: &[(u64, &str)] = &[
    (0x6F8, "O_Score override (-1 = unset)"),
    (0x6FC, "score (what the config reads)"),
    (0x718, "score total"),
    (0x71C, "EconomyScore"),
    (0x720, "MilitaryScore"),
    (0x724, "KillsScore"),
];

/// Resource order, confirmed against a post-game Economy table.
pub const RESOURCES: [&str; 4] = ["gold", "wood", "food", "favor"];

/// How much of the per-proto kills array to dump: the concrete proto span on
/// this build (ids 0..1757). The array's true length is unknown, so entries
/// past it would be heap garbage — beyond this span everything is abstract
/// types anyway, which no per-victim tally should be keyed by.
pub const KILL_PROTO_SPAN: usize = 1758;

/// Why a player slot is or is not part of a live match.
///
/// A torn-down world does NOT null its root: after a match ends the world
/// pointer still resolves and the player table still holds addresses, but the
/// objects behind them have been freed — and a heap free scribbles its own
/// bookkeeping over the first bytes, which is where the vtable and the player
/// number live. So "the chain resolved" is worth nothing on its own, and the
/// only honest liveness test is a positive one taken from the object itself.
#[derive(Debug, PartialEq, Eq)]
pub enum Liveness {
    /// Vtable slot non-null and `+0x8` equals the table index.
    Live,
    /// Slot pointer null — an unused seat, not an error.
    Empty,
    Dead(String),
}

impl Liveness {
    pub fn is_live(&self) -> bool {
        matches!(self, Liveness::Live)
    }
}

/// Judge one player object. `index` is its slot in the player table, which the
/// object must agree with — the game numbers players by that index.
pub fn judge(vtable: Option<u64>, player_number: Option<u32>, index: usize) -> Liveness {
    match (vtable, player_number) {
        (Some(0), _) => Liveness::Dead("vtable slot is 0 (object freed)".into()),
        (None, _) => Liveness::Dead("object header unreadable".into()),
        (_, None) => Liveness::Dead("player number unreadable".into()),
        (Some(_), Some(n)) if n as usize != index => {
            Liveness::Dead(format!("player number {n} does not match table slot {index}"))
        }
        _ => Liveness::Live,
    }
}

#[derive(Default)]
pub struct Row {
    pub index: usize,
    pub player_addr: u64,
    pub vtable: Option<u64>,
    pub player_number: Option<u32>,
    /// `[player + 0x240]` — kbGetTotalResourceAmount's object.
    pub res_stats: u64,
    /// `FUN_7ff6212c7220(player)` — the telemetry emitter's object.
    pub tel_stats: u64,
    pub tel_index: Option<u32>,
    /// Obfuscated `[resStats + 0x2E8]` quad — the shipped gathered totals.
    pub gathered: Vec<Option<f32>>,
    /// Obfuscated `[player + 0x468]` quad — the shipped current stockpile.
    pub current: Vec<Option<f32>>,
    /// Plain `f32` at `telStats + 0x50..0x5C`, the emitter's `E_Total*`.
    /// Untested against the gathered quad, which is why both are printed.
    pub plain_totals: Vec<Option<f32>>,
    pub counters: Vec<(&'static str, u64, Option<i32>)>,
    /// Nonzero entries of the per-proto kills array `[telStats + 0x180]`
    /// (stat kind 6 with a proto filter — the emitter's `M_VillagersKilled`
    /// path), as `(protoId, kills)`. Their sum landing on `M_UnitsKilled` is
    /// the check that the array really is victim-proto-indexed.
    pub kills: Vec<(u32, u32)>,
    pub quads: Vec<(&'static str, u64, Vec<Option<f32>>)>,
    pub scores: Vec<(&'static str, u64, Option<i32>)>,
    /// Timeline samples: count at `telStats + 0x100`, base at `+0x110`, stride
    /// `0xB0`. The emitter derives the spent totals from the last one.
    pub sample_count: Option<u32>,
    pub sample_base: Option<u64>,
    pub last_sample: Option<u64>,
    /// `[last + 0x38]` and `[last + 0x50]`, each an obfuscated resource quad.
    pub sample_a: Vec<Option<f32>>,
    pub sample_b: Vec<Option<f32>>,
    pub liveness: Option<Liveness>,
    /// The same slot in the emitter's player table
    /// (`[[+0x53E5048 + 8] + 0x180]`). Equal addresses would mean one class;
    /// different ones mean two, and the offsets from each are not
    /// interchangeable.
    pub alt_addr: u64,
    pub alt_vtable: Option<u64>,
    pub alt_number: Option<u32>,
    /// `[resStats + 0x20]`, which the gathered-route notes call a back-pointer
    /// to the player object. If it equals the table entry, the pair is
    /// self-consistent, which is a liveness proof needing no identity field.
    pub res_back: Option<u64>,
    /// The same reads taken from the ALT table's entry instead, to settle
    /// which of the two tables the statistics actually hang off.
    pub alt_stats: u64,
    pub alt_gathered: Vec<Option<f32>>,
    pub alt_current: Vec<Option<f32>>,
    /// First `0x40` bytes of the world-table entry, for identifying the class.
    pub header: Vec<u64>,
    /// `player + 0x4F0 .. +0x520`, spanning the `+0x500` the peak recorder
    /// reads as a villager count.
    pub villager_window: Vec<(u64, u32)>,
}

impl Row {
    /// The emitter's own arithmetic: truncate each side, then subtract.
    pub fn spent_from_samples(&self, r: usize) -> Option<i32> {
        let a = (*self.sample_a.get(r)?)?;
        let b = (*self.sample_b.get(r)?)?;
        Some(b as i32 - a as i32)
    }

    /// The same quantity from the two quads the overlay already reads. If this
    /// agrees with `spent_from_samples`, "resources spent" needs no new memory
    /// reads at all — it is gathered minus current.
    pub fn spent_from_live(&self, r: usize) -> Option<i32> {
        let g = (*self.gathered.get(r)?)?;
        let c = (*self.current.get(r)?)?;
        Some(g as i32 - c as i32)
    }
}

/// The HUD's villager panel, which the per-frame update `FUN_7ff6218c5450`
/// copies out of the simulation into the view model:
///
/// ```text
/// mgr = [AoMRT_s.exe + 0x53E5048]
/// obj = [mgr + 0x8]              the same object whose +0x180 is the player table
/// src = [obj + 0x3F8]
///        u32 [src + 0x20] -> view model +0x48
///        u32 [src + 0x24] -> view model +0x4C  (VillagerAmount)
///        u32 [src + 0x28] -> view model +0x50  (IdleVillagerAmount)
/// ```
///
/// The update takes no player argument, so this is very likely the VIEWED
/// player's panel rather than a per-player table — which is what the window of
/// surrounding bytes is printed to settle.
pub struct ViewedPanel {
    pub obj: u64,
    pub src: u64,
    pub fields: Vec<(u64, Option<i32>)>,
    pub window: Vec<(u64, u32)>,
}

/// Every HUD economy record reachable from the record manager, found without
/// a signature: the viewed player's record is already reachable by a static
/// chain, so its vtable is ground truth, and any other slot in the manager
/// pointing at an object with that same vtable is another player's record.
///
/// If such slots exist, the whole-memory sweep for this class can be replaced
/// by a chain — which is the last thing keeping the sweep alive.
pub struct RecordHunt {
    pub manager: u64,
    pub viewed: u64,
    pub vtable: u64,
    /// `(offset in manager, record address, pop, villagers)`.
    pub found: Vec<(u64, u64, Option<u32>, Option<u32>)>,
}

pub struct Report {
    pub world: u64,
    pub table: u64,
    pub player_count: u32,
    pub rows: Vec<Row>,
    pub viewed: Option<ViewedPanel>,
    pub records: Option<RecordHunt>,
}

impl Report {
    /// A match is in progress when at least one player object still proves
    /// itself live. Nothing weaker distinguishes a running match from the
    /// freed remains of the last one.
    pub fn match_in_progress(&self) -> bool {
        self.rows.iter().any(|r| r.liveness.as_ref().is_some_and(|l| l.is_live()))
    }
}

/// An obfuscated resource quad: the slot at `at` holds the array pointer.
/// This is `FUN_7ff622d5a910(at, r)` for r in 0..4, exactly.
fn quad(pm: &dyn MemSource, at: u64) -> Vec<Option<f32>> {
    let Some(array) = pm.read_u64(at).filter(|p| *p != 0) else {
        return vec![None; RESOURCES.len()];
    };
    (0..RESOURCES.len())
        .map(|r| pm.read_u32(array + r as u64 * 8).map(|raw| f32::from_bits(decode(raw))))
        .collect()
}

/// `FUN_7ff6212c7220`: the telemetry-stats object for a player, found through a
/// registry of stride-`0x18` records keyed by the player's `+0x2A8`.
fn telemetry_stats(pm: &dyn MemSource, base: u64, player: u64) -> (Option<u32>, u64) {
    let Some(idx) = pm.read_u32(player + 0x2A8) else { return (None, 0) };
    if idx == u32::MAX {
        return (Some(idx), 0);
    }
    // The static holds a POINTER to the registry object; the decompiler's
    // `DAT_x + 0x890` is the contents of x plus 0x890, not the address plus it.
    let Some(reg) = pm.read_u64(base + STATS_REGISTRY_STATIC).filter(|p| *p != 0) else {
        return (Some(idx), 0);
    };
    let (Some(recs), Some(count)) = (pm.read_u64(reg + 0x890), pm.read_u32(reg + 0x880)) else {
        return (Some(idx), 0);
    };
    if recs == 0 || idx >= count {
        return (Some(idx), 0);
    }
    let rec = recs + idx as u64 * 0x18;
    // The tag reading -1 is the game's own "this slot holds nothing".
    if pm.read_i32(rec) == Some(-1) {
        return (Some(idx), 0);
    }
    (Some(idx), pm.read_u64(rec + 8).unwrap_or(0))
}

pub fn read(pm: &dyn MemSource) -> Result<Report, String> {
    let base = pm.module_base();

    let root = pm
        .read_u64(base + ROOT_STATIC)
        .filter(|v| *v != 0)
        .ok_or("root static is null — no game world")?;
    let world = pm.read_u64(root + 0x8).filter(|v| *v != 0).ok_or("world pointer is null")?;
    let player_count = pm.read_u32(world + 0x1E0).ok_or("cannot read the player count")?;
    if player_count > 64 {
        return Err(format!("player count reads {player_count} — offsets look wrong"));
    }
    let table = pm.read_u64(world + 0x1D8).filter(|v| *v != 0).ok_or("player table is null")?;

    let mut rows = Vec::new();
    for index in 0..player_count as usize {
        let mut row = Row { index, ..Default::default() };
        let Some(player) = pm.read_u64(table + index as u64 * 8).filter(|p| *p != 0) else {
            row.liveness = Some(Liveness::Empty);
            rows.push(row);
            continue;
        };
        row.player_addr = player;
        // Liveness is judged on the ALT table's object, which is the vtable'd
        // player class. The world table's entries are a different class with
        // no vtable and no player number, so nothing about them can be tested
        // this way — a fact that cost a shipped regression to learn.
        let alt = alt_table_entry(pm, base, index);
        row.alt_addr = alt.unwrap_or(0);
        row.vtable = alt.and_then(|a| pm.read_u64(a));
        row.player_number = alt.and_then(|a| pm.read_u32(a + 0x8));
        row.alt_vtable = row.vtable;
        row.alt_number = row.player_number;
        row.liveness = Some(judge(row.vtable, row.player_number, index));

        // Score lives on the vtable'd class, not on the world-table entry.
        let score_base = alt.unwrap_or(player);
        row.scores =
            SCORE_FIELDS.iter().map(|&(off, n)| (n, off, pm.read_i32(score_base + off))).collect();
        row.current = quad(pm, player + 0x468);
        if let Some(res) = pm.read_u64(player + 0x240).filter(|p| *p != 0) {
            row.res_stats = res;
            row.gathered = quad(pm, res + 0x2E8);
        }

        // The emitter passes FUN_7ff6212c7220 the object it got from its own
        // player lookup — the ALT table's — so the +0x2A8 index is read there.
        let (tel_index, tel) = telemetry_stats(pm, base, alt.unwrap_or(player));
        row.tel_index = tel_index;
        row.tel_stats = tel;
        if tel != 0 {
            row.plain_totals =
                (0..RESOURCES.len()).map(|r| pm.read_f32(tel + 0x50 + r as u64 * 4)).collect();
            row.counters =
                TEL_COUNTERS.iter().map(|&(off, n)| (n, off, pm.read_i32(tel + off))).collect();
            row.quads =
                TEL_QUADS.iter().map(|&(off, n)| (n, off, quad(pm, tel + off))).collect();
            // The per-proto kills array, for ground-truthing against the
            // post-game screens. One bulk read; nonzero entries only.
            if let Some(array) = pm.read_u64(tel + 0x180).filter(|p| *p != 0) {
                if let Some(buf) = pm.read_bytes(array, KILL_PROTO_SPAN * 4) {
                    for proto in 0..KILL_PROTO_SPAN {
                        let n = u32::from_le_bytes(buf[proto * 4..proto * 4 + 4].try_into().unwrap());
                        if n > 0 {
                            row.kills.push((proto as u32, n));
                        }
                    }
                }
            }
            row.sample_count = pm.read_u32(tel + 0x100);
            row.sample_base = pm.read_u64(tel + 0x110).filter(|p| *p != 0);
            // The emitter reads only the LAST sample; earlier ones are the
            // post-game graph's timeline.
            if let (Some(n), Some(sbase)) = (row.sample_count, row.sample_base) {
                if n > 0 && n <= 100_000 {
                    let last = sbase + (n as u64 - 1) * 0xB0;
                    row.last_sample = Some(last);
                    row.sample_a = quad(pm, last + 0x38);
                    row.sample_b = quad(pm, last + 0x50);
                }
            }
        }
        // The OTHER per-player table, from the telemetry emitter's own lookup
        // FUN_7ff6214abdd0. Whether its entries are the same objects as this
        // table's is the question; they are recorded together so the answer is
        // an address comparison rather than an assumption.
        if let Some(a) = alt {
            row.alt_current = quad(pm, a + 0x468);
            if let Some(s) = pm.read_u64(a + 0x240).filter(|p| *p != 0) {
                row.alt_stats = s;
                row.alt_gathered = quad(pm, s + 0x2E8);
            }
        }
        // FUN_7ff6214a0a80(player) returns player + 0x500 on its normal path,
        // and the peak recorder reads *that* as the villager count. If it
        // holds per player, villagers stop needing the HUD record.
        // FUN_7ff6214a0a80(player) returns player + 0x500 on its stock path and
        // FUN_7ff621498750(player) + 0x8B0 on the guarded one — and
        // FUN_7ff621498750 just maps a player to itself through the alt table
        // (index at +0x208), so the guarded answer is player + 0x8B0.
        row.villager_window = (0..8u64)
            .flat_map(|i| [0x4F0 + i * 4, 0x8A0 + i * 4])
            .filter_map(|off| pm.read_u32(score_base + off).map(|v| (off, v)))
            .collect();
        if row.res_stats != 0 {
            row.res_back = pm.read_u64(row.res_stats + 0x20);
        }
        row.header = (0..8u64).filter_map(|i| pm.read_u64(player + i * 8)).collect();
        rows.push(row);
    }

    Ok(Report {
        world,
        table,
        player_count,
        rows,
        viewed: viewed_panel(pm, base),
        records: hunt_records(pm, base),
    })
}

/// Walk the record manager looking for sibling HUD economy records.
fn hunt_records(pm: &dyn MemSource, base: u64) -> Option<RecordHunt> {
    let manager = pm.read_u64(base + 0x53E5500).filter(|p| *p != 0)?;
    let viewed = pm.read_u64(manager + 0x180).filter(|p| *p != 0)?;
    let vtable = pm.read_u64(viewed).filter(|p| *p != 0)?;

    let mut found = Vec::new();
    // Two passes: the manager's own slots, and — if the manager holds a
    // vector rather than inline slots — one level through each slot.
    for i in 0..0x100u64 {
        let off = i * 8;
        let Some(p) = pm.read_u64(manager + off).filter(|p| *p > 0x10000) else { continue };
        if pm.read_u64(p) == Some(vtable) {
            found.push((off, p, pm.read_u32(p + 0x84), pm.read_u32(p + 0x94)));
            continue;
        }
        // p may be an array of record pointers; check its first few entries.
        for j in 0..8u64 {
            let Some(q) = pm.read_u64(p + j * 8).filter(|q| *q > 0x10000) else { continue };
            if pm.read_u64(q) == Some(vtable) {
                found.push((off | (0x1000 + j * 8), q, pm.read_u32(q + 0x84), pm.read_u32(q + 0x94)));
            }
        }
    }
    Some(RecordHunt { manager, viewed, vtable, found })
}

/// `FUN_7ff6214abdd0`: the emitter's own player lookup, a second table living
/// on the same object whose `+0x3F8` feeds the HUD villager panel.
fn alt_table_entry(pm: &dyn MemSource, base: u64, index: usize) -> Option<u64> {
    let mgr = pm.read_u64(base + 0x53E5048).filter(|p| *p != 0)?;
    let obj = pm.read_u64(mgr + 0x8).filter(|p| *p != 0)?;
    let table = pm.read_u64(obj + 0x180).filter(|p| *p != 0)?;
    pm.read_u64(table + index as u64 * 8).filter(|p| *p != 0)
}

fn viewed_panel(pm: &dyn MemSource, base: u64) -> Option<ViewedPanel> {
    let mgr = pm.read_u64(base + 0x53E5048).filter(|p| *p != 0)?;
    let obj = pm.read_u64(mgr + 0x8).filter(|p| *p != 0)?;
    let src = pm.read_u64(obj + 0x3F8).filter(|p| *p != 0)?;
    let fields = [0x20u64, 0x24, 0x28].iter().map(|&o| (o, pm.read_i32(src + o))).collect();
    // A window either side of the three fields: if this is one player's panel
    // the neighbours are unrelated, and if it is a per-player table the same
    // shape repeats at a stride.
    let window = (0..0x20u64)
        .filter_map(|i| {
            let off = i * 4;
            pm.read_u32(src + off).map(|v| (off, v))
        })
        .collect();
    Some(ViewedPanel { obj, src, fields, window })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row_with(gathered: &[f32], current: &[f32], a: &[f32], b: &[f32]) -> Row {
        Row {
            gathered: gathered.iter().map(|v| Some(*v)).collect(),
            current: current.iter().map(|v| Some(*v)).collect(),
            sample_a: a.iter().map(|v| Some(*v)).collect(),
            sample_b: b.iter().map(|v| Some(*v)).collect(),
            ..Default::default()
        }
    }

    /// The emitter truncates each side before subtracting. Pin the arithmetic
    /// to the game's, since these numbers get compared with its own screen.
    #[test]
    fn spent_truncates_each_side_the_way_the_emitter_does() {
        let row = row_with(&[], &[], &[50.9, 50.1], &[100.1, 100.9]);
        assert_eq!(row.spent_from_samples(0), Some(50)); // 100 - 50
        assert_eq!(row.spent_from_samples(1), Some(50)); // 100 - 50
    }

    #[test]
    fn spent_from_live_uses_the_quads_the_overlay_already_reads() {
        let row = row_with(&[9852.4], &[372.9], &[], &[]);
        assert_eq!(row.spent_from_live(0), Some(9852 - 372));
    }

    /// A missing read must not silently read as zero spent — an absent value
    /// and a value of nothing are different answers.
    #[test]
    fn a_missing_side_yields_no_answer() {
        let mut row = row_with(&[100.0], &[10.0], &[1.0], &[2.0]);
        row.current[0] = None;
        assert_eq!(row.spent_from_live(0), None);
        assert_eq!(row.spent_from_samples(0), Some(1));
        assert_eq!(row.spent_from_samples(1), None); // past the end
    }

    /// The case that motivated the whole check: after a match ends the world
    /// and its player table still resolve, but the objects are freed and the
    /// allocator has overwritten their first bytes. Observed exactly this way
    /// on a live process — vtable 0 and player number 0 in slot 1.
    #[test]
    fn a_freed_player_object_is_not_live() {
        assert_eq!(
            judge(Some(0), Some(0), 1),
            Liveness::Dead("vtable slot is 0 (object freed)".into())
        );
    }

    /// Gaia is slot 0 and numbers itself 0, so it must read as live — dropping
    /// it is the row builder's job, not the liveness test's.
    #[test]
    fn gaia_is_live() {
        assert!(judge(Some(0x7FF6_1234_0000), Some(0), 0).is_live());
    }

    /// A stale object that kept a plausible vtable but sits at the wrong index
    /// is still not this match's player.
    #[test]
    fn a_mismatched_player_number_is_not_live() {
        assert!(!judge(Some(0x7FF6_1234_0000), Some(3), 1).is_live());
    }
}
