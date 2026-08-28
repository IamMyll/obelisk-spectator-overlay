//! Count commands: the probe that decides whether APM is readable at all.
//!
//! `docs/retold-findings.md` ("APM — the game has the fields and the UI, and
//! never fills them") establishes both the route and the open question. The
//! game's own `MilitaryAPM`/`EconomicAPM` are never computed by the client, so
//! the only way to an APM figure is to count commands — and the commands are
//! reachable from the same `worldRoot` static the overlay already resolves:
//!
//! ```text
//! world    = [[AoMRT_s.exe + 0x542BD10] + 0x8]
//! cmdMgr   = [world + 0x130]
//! count    =  u32 [cmdMgr + 0x110]
//! entries  = [cmdMgr + 0x120]     stride 0x10: { +0x0 command ptr, +0x8 u32 }
//! ```
//!
//! read out of the record-game's own `collectCommands` (`FUN_7ff622ce3850`,
//! `+0x1C93850`). Two things decide whether an overlay can count from it, and
//! this probe answers both in one run against a live replay:
//!
//! 1. **Is the count cumulative or per-update?** `collectCommands` reads the
//!    list fresh every update, so it is probably rebuilt each tick — in which
//!    case a polling reader misses whatever lands between samples, and misses
//!    it *systematically* rather than noisily. So the probe does not watch the
//!    count alone: it samples a whole window of `u32`s around it as fast as
//!    the reads go and reports which slots never fall. **A slot that only ever
//!    rises is the cumulative counter worth reading**; if none exists,
//!    polling cannot count honestly and the answer is the live `.mythrec`.
//! 2. **Does a command carry a player id?** It must — the simulation is
//!    lockstep and an observing client executes every player's commands — but
//!    no field on the record-game path reads one. The probe captures command
//!    objects as it finds them and reports every offset whose values stayed
//!    inside this match's player-number range and varied, which is the shape a
//!    player id has.
//!
//! The two phases are deliberately separate: capturing command objects costs
//! several reads each and would depress the sample rate that phase one is
//! measuring.
//!
//! Nothing here is wired into the overlay, and like the rest of the
//! calibration commands it reads memory directly rather than through the
//! observer gate.

#![cfg(windows)]

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use crate::memsource::MemSource;

/// `worldRoot` — the same static the shipped config anchors by AoB.
const ROOT_STATIC: u64 = 0x542BD10;
/// `playerManager` — the static behind the vtable'd per-player objects, the
/// same one the overlay reads identity, age and colour from.
const PLAYER_MANAGER_STATIC: u64 = 0x53E5048;
/// The registry of telemetry-statistics records, keyed by the player object's
/// `+0x2A8`. A raw module offset, like the config's: no AoB anchor was ever
/// found for it, so it moves on a game patch.
const STATS_REGISTRY_STATIC: u64 = 0x542C5C8;
/// `[world + 0x130]` — the command manager, from `collectCommands`.
const CMD_MGR: u64 = 0x130;
/// `u32 [cmdMgr + 0x110]` — how many entries the manager is holding.
const COUNT_OFF: u64 = 0x110;
/// `[cmdMgr + 0x120]` — the entry table.
const ENTRIES_OFF: u64 = 0x120;
/// Each entry is `{ +0x0 command object pointer, +0x8 u32 turn stamp }`.
const ENTRY_STRIDE: u64 = 0x10;
/// The serializer writes this byte as the command's type discriminator before
/// handing the object to its own writer through vtable slot `+0x68`.
pub const CMD_TYPE_OFF: u64 = 0xAC;
/// `u32 [command + 0x38]` — the player id, from the first probe run: with
/// three slots it took exactly `{1, 2}` and never `0`, and a field that is
/// never Gaia is the only shape a command's owner can have. Every other
/// candidate that run turned up included `0`, which makes them flags.
pub const DEFAULT_ID_OFF: u64 = 0x38;
/// `u32 [cmdMgr + 0x128]` — the cumulative counter found by the same run:
/// it rose 38 times by one while the sawtoothing count at `+0x110` summed to
/// the same 38, and each command carries its own sequence number at `+0x3C`
/// drawn from it. This is what an overlay reads for a match-wide command
/// total; it says nothing about who issued them.
pub const TOTAL_OFF: u64 = 0x128;

/// How much of a command object to capture. Comfortably past the type byte;
/// the object's true size is unknown, so anything beyond this would be a
/// guess printed as if it were a fact.
const CAPTURE_LEN: usize = 0x100;
/// Enough distinct commands for a per-offset value set to mean something,
/// without turning the report into a hex dump nobody reads.
const MAX_CAPTURES: usize = 64;
/// A count this large means the offsets are wrong, not that a player is fast.
const SANE_COUNT: u32 = 4096;

pub struct Route {
    pub root: u64,
    pub world: u64,
    pub cmd_mgr: u64,
    /// `u32 [world + 0x1E0]`, which bounds what a player id can be.
    pub player_count: Option<u32>,
}

pub fn resolve(pm: &dyn MemSource) -> Result<Route, String> {
    let base = pm.module_base();
    let root = pm
        .read_u64(base + ROOT_STATIC)
        .filter(|v| *v != 0)
        .ok_or("worldRoot static is null — no game world")?;
    let world = pm.read_u64(root + 0x8).filter(|v| *v != 0).ok_or("world pointer is null")?;
    let cmd_mgr = pm
        .read_u64(world + CMD_MGR)
        .filter(|v| *v != 0)
        .ok_or("command manager pointer is null — no match running?")?;
    Ok(Route { root, world, cmd_mgr, player_count: pm.read_u32(world + 0x1E0) })
}

/// One `u32` slot's behaviour across the whole sampling run. `falls == 0` with
/// `rises > 0` is the shape a cumulative counter has; anything that falls is
/// being rebuilt and cannot be polled without loss.
pub struct Slot {
    pub offset: u64,
    pub first: u32,
    pub last: u32,
    pub min: u32,
    pub max: u32,
    pub rises: u64,
    pub falls: u64,
    /// Sum of the positive deltas. On a sawtooth this is the closest thing to
    /// a total the sampler can offer — and it is a floor, not a total, since
    /// whatever rose and fell back between two samples was never seen.
    pub gain: u64,
}

impl Slot {
    pub fn monotonic(&self) -> bool {
        self.falls == 0 && self.rises > 0
    }
}

pub struct Capture {
    pub addr: u64,
    /// The entry's `+0x8`, which `collectCommands` compares against the
    /// update number.
    pub stamp: u32,
    pub bytes: Vec<u8>,
}

impl Capture {
    pub fn type_id(&self) -> Option<u8> {
        self.bytes.get(CMD_TYPE_OFF as usize).copied()
    }
}

/// An offset whose values across the captured commands all fell inside the
/// player-number range and were not all the same — what a player id looks
/// like from outside.
pub struct IdCandidate {
    pub offset: u64,
    /// 1 for a byte, 4 for a dword.
    pub width: u8,
    pub values: Vec<u32>,
}

/// How long commands stayed in the list, which is the whole question for a
/// *per-player* count.
///
/// The match-wide total is solved — `TOTAL_OFF` is cumulative and one cheap
/// read gets it. But the player id lives on the command object, and an object
/// is only reachable while its pointer sits in the entry table. So per-player
/// APM is shippable exactly when a command dwells there long enough for an
/// ordinary poll to see it: **the number that decides it is the MINIMUM
/// dwell, not the average**, because one command missed is one command
/// mis-attributed forever.
///
/// A command seen in only one sample is the dangerous case, not a short one:
/// its dwell is unknown and merely *bounded* by the sampling interval, so it
/// is counted separately rather than folded into the minimum.
#[derive(Default)]
pub struct Dwell {
    pub samples: u64,
    pub elapsed: Duration,
    /// Distinct `(address, stamp)` pairs seen.
    pub commands: u64,
    /// Longest **contiguous** presence of every command that was ever seen in
    /// two consecutive samples, in milliseconds, sorted.
    ///
    /// Contiguous, not last-minus-first, because the entry array is not
    /// cleared between bursts: the same slot re-read seconds later would
    /// otherwise report the *gap between bursts* as a dwell, which is how the
    /// first run of this phase produced a 12-second "dwell" for a list whose
    /// count sawtoothed to zero dozens of times in between.
    pub spans_ms: Vec<f64>,
    /// Commands never seen in two consecutive samples — present for less than
    /// one sampling interval.
    pub single_sighting: u64,
    /// Commands that vanished and came back. Above zero means the array holds
    /// stale pointers and any naive first-to-last dwell is fiction.
    pub reappeared: u64,
    /// Tally of the id field's values across the commands seen, so the id
    /// hypothesis can be checked against who was actually playing.
    pub by_id: std::collections::BTreeMap<u32, u64>,
    pub id_offset: u64,
}

impl Dwell {
    pub fn min_ms(&self) -> Option<f64> {
        self.spans_ms.first().copied()
    }

    pub fn median_ms(&self) -> Option<f64> {
        self.spans_ms.get(self.spans_ms.len() / 2).copied()
    }

    pub fn max_ms(&self) -> Option<f64> {
        self.spans_ms.last().copied()
    }

    /// The poll rate that would have caught every command in this run, with no
    /// safety margin applied — a ceiling to reason from, not a setting to
    /// ship. Undefined while any command was seen only once.
    pub fn implied_hz(&self) -> Option<f64> {
        if self.single_sighting > 0 {
            return None;
        }
        self.min_ms().filter(|m| *m > 0.0).map(|m| 1000.0 / m)
    }

    pub fn achieved_hz(&self) -> f64 {
        self.samples as f64 / self.elapsed.as_secs_f64().max(0.001)
    }
}

/// Which per-player object a window was taken from.
///
/// There are four, and the findings doc's hardest-won correction is that they
/// are **not interchangeable**: two player classes and two statistics objects,
/// where conflating any pair produces plausible-looking garbage rather than an
/// error. A counter could live on any of them, so all four are watched.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum ObjKind {
    /// `[[+0x53E5048 + 8] + 0x180]` — the vtable'd class carrying identity,
    /// age, god, colour and score.
    Vtabled,
    /// `[[worldRoot + 8] + 0x1D8]` — the world's own table, a different class
    /// with no vtable and no player number.
    WorldTable,
    /// `[worldPlayer + 0x240]` — kbGetTotalResourceAmount's object.
    ResStats,
    /// The telemetry emitter's object, via the registry keyed by `+0x2A8`.
    TelStats,
}

impl ObjKind {
    pub fn name(self) -> &'static str {
        match self {
            ObjKind::Vtabled => "vtabled player",
            ObjKind::WorldTable => "world-table player",
            ObjKind::ResStats => "resStats",
            ObjKind::TelStats => "telStats",
        }
    }
}

/// The monotonic slots on one per-player object.
pub struct PlayerSlots {
    pub player: u32,
    pub kind: ObjKind,
    pub addr: u64,
    pub slots: Vec<Slot>,
}

/// An offset that rose on every player and whose gains sum to the global
/// counter's — the shape of a per-player command counter.
pub struct Match {
    pub kind: ObjKind,
    pub offset: u64,
    pub per_player: Vec<(u32, u64)>,
    pub sum: u64,
}

/// An offset that rose on every player but whose gains land *near* the global
/// count rather than on it. Reported separately and never as a finding: a
/// counter that also counts something else would look like this, and so would
/// two unrelated slots. It exists so "no match" can be read as "and nothing
/// came close" rather than leaving that unsaid.
pub struct NearMiss {
    pub kind: ObjKind,
    pub offset: u64,
    pub sum: u64,
}

#[derive(Default)]
pub struct PerPlayer {
    pub samples: u64,
    pub elapsed: Duration,
    pub players: Vec<PlayerSlots>,
    /// How much `cmdMgr + TOTAL_OFF` moved over this phase — the number the
    /// per-player gains have to add up to.
    pub global_gain: u64,
    pub matches: Vec<Match>,
    pub near_misses: Vec<NearMiss>,
    /// How many (kind, offset) pairs the sum test actually examined, so "no
    /// match" carries the weight of the search behind it.
    pub tested: usize,
}

pub struct Report {
    pub route_root: u64,
    pub route_world: u64,
    pub cmd_mgr: u64,
    pub player_count: Option<u32>,
    pub window_len: usize,
    /// Samples taken in phase one and how long it ran, so the report can state
    /// the rate the verdict was reached at rather than implying an ideal one.
    pub samples: u64,
    pub read_failures: u64,
    pub elapsed: Duration,
    pub slots: Vec<Slot>,
    pub captured: Vec<Capture>,
    pub id_candidates: Vec<IdCandidate>,
    pub types_seen: Vec<u8>,
    pub dwell: Dwell,
    pub per_player: PerPlayer,
    /// `u32 [cmdMgr + TOTAL_OFF]` at the start and end of the whole run — the
    /// match-wide command total, read the way an overlay would.
    pub total_first: Option<u32>,
    pub total_last: Option<u32>,
    /// Set when the manager pointer moved mid-run: the match ended or
    /// restarted under the probe and the numbers describe two different
    /// objects, so they mean nothing.
    pub mgr_moved_to: Option<u64>,
}

impl Report {
    pub fn count_slot(&self) -> Option<&Slot> {
        self.slots.iter().find(|s| s.offset == COUNT_OFF)
    }

    /// Slots that only ever rose. The count slot is excluded only when it is
    /// not itself monotonic; if it is, it is the answer and belongs here.
    pub fn monotonic_slots(&self) -> Vec<&Slot> {
        self.slots.iter().filter(|s| s.monotonic()).collect()
    }
}

/// Phase one: sample the window as fast as the reads go.
///
/// One read per sample covers every slot, so a rise and a fall in different
/// slots are known to belong to the same instant — which is the whole point of
/// watching a window rather than the count alone.
fn watch(
    pm: &dyn MemSource,
    cmd_mgr: u64,
    window_len: usize,
    duration: Duration,
    progress: &mut dyn FnMut(u64, Duration),
) -> (Vec<Slot>, u64, u64, Duration) {
    let n = window_len / 4;
    let mut slots: Vec<Option<Slot>> = (0..n).map(|_| None).collect();
    let mut buf = vec![0u8; window_len];
    let mut samples = 0u64;
    let mut failures = 0u64;
    let start = Instant::now();
    let mut last_report = start;

    while start.elapsed() < duration {
        if !pm.read_into(cmd_mgr, &mut buf) {
            failures += 1;
            continue;
        }
        samples += 1;
        for i in 0..n {
            let v = u32::from_le_bytes(buf[i * 4..i * 4 + 4].try_into().unwrap());
            match &mut slots[i] {
                None => {
                    slots[i] = Some(Slot {
                        offset: i as u64 * 4,
                        first: v,
                        last: v,
                        min: v,
                        max: v,
                        rises: 0,
                        falls: 0,
                        gain: 0,
                    });
                }
                Some(s) => {
                    if v > s.last {
                        s.rises += 1;
                        s.gain += (v - s.last) as u64;
                    } else if v < s.last {
                        s.falls += 1;
                    }
                    s.last = v;
                    s.min = s.min.min(v);
                    s.max = s.max.max(v);
                }
            }
        }
        if last_report.elapsed() >= Duration::from_secs(1) {
            last_report = Instant::now();
            progress(samples, start.elapsed());
        }
    }

    (slots.into_iter().flatten().collect(), samples, failures, start.elapsed())
}

/// Phase three: how long does a command stay reachable?
///
/// Reads the count and then the whole entry table in **one** bulk read, so
/// every entry in a sample shares an instant and a dwell is not smeared by the
/// reads that measured it. The id field is read once per newly-seen command —
/// a handful of extra reads across a whole run, since commands are rare.
fn dwell(
    pm: &dyn MemSource,
    cmd_mgr: u64,
    duration: Duration,
    id_offset: u64,
    progress: &mut dyn FnMut(u64, Duration),
) -> Dwell {
    /// One command's sighting history. Runs are tracked by sample index, so a
    /// gap of even a single sample ends the run.
    struct Sighting {
        last_sample: u64,
        run_start: f64,
        longest_run_ms: f64,
        runs: u64,
    }

    let mut seen: std::collections::BTreeMap<(u64, u32), Sighting> =
        std::collections::BTreeMap::new();
    let mut by_id: std::collections::BTreeMap<u32, u64> = std::collections::BTreeMap::new();
    let mut buf: Vec<u8> = Vec::new();
    let mut samples = 0u64;
    let start = Instant::now();
    let mut last_report = start;

    while start.elapsed() < duration {
        samples += 1;
        let Some(count) = pm.read_u32(cmd_mgr + COUNT_OFF) else { continue };
        if count == 0 || count > SANE_COUNT {
            continue;
        }
        let Some(entries) = pm.read_u64(cmd_mgr + ENTRIES_OFF).filter(|p| *p != 0) else {
            continue;
        };
        let want = count as usize * ENTRY_STRIDE as usize;
        buf.resize(want, 0);
        if !pm.read_into(entries, &mut buf) {
            continue;
        }
        let now = start.elapsed().as_secs_f64();
        for i in 0..count as usize {
            let off = i * ENTRY_STRIDE as usize;
            let addr = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
            if addr == 0 {
                continue;
            }
            let stamp = u32::from_le_bytes(buf[off + 8..off + 12].try_into().unwrap());
            match seen.entry((addr, stamp)) {
                std::collections::btree_map::Entry::Occupied(mut e) => {
                    let s = e.get_mut();
                    if s.last_sample + 1 == samples {
                        s.longest_run_ms = s.longest_run_ms.max((now - s.run_start) * 1000.0);
                    } else {
                        // A gap: this is a fresh appearance, not a continuation.
                        s.runs += 1;
                        s.run_start = now;
                    }
                    s.last_sample = samples;
                }
                std::collections::btree_map::Entry::Vacant(e) => {
                    e.insert(Sighting {
                        last_sample: samples,
                        run_start: now,
                        longest_run_ms: 0.0,
                        runs: 1,
                    });
                    if let Some(id) = pm.read_u32(addr + id_offset) {
                        *by_id.entry(id).or_insert(0) += 1;
                    }
                }
            }
        }
        if last_report.elapsed() >= Duration::from_secs(1) {
            last_report = Instant::now();
            progress(seen.len() as u64, start.elapsed());
        }
    }

    let mut spans_ms: Vec<f64> = Vec::new();
    let mut single_sighting = 0u64;
    let mut reappeared = 0u64;
    for s in seen.values() {
        if s.longest_run_ms > 0.0 {
            spans_ms.push(s.longest_run_ms);
        } else {
            single_sighting += 1;
        }
        if s.runs > 1 {
            reappeared += 1;
        }
    }
    spans_ms.sort_by(|a, b| a.partial_cmp(b).unwrap());

    Dwell {
        samples,
        elapsed: start.elapsed(),
        commands: seen.len() as u64,
        spans_ms,
        single_sighting,
        reappeared,
        by_id,
        id_offset,
    }
}

/// Phase four: does each PLAYER carry its own command counter?
///
/// The pending list turned out to be unpollable — commands are reachable for
/// microseconds — so per-player attribution cannot come from reading command
/// objects. But `cmdMgr + 0x128` proves the game counts commands somewhere,
/// and the same class of counter kept per player would make per-player APM a
/// pair of cheap reads.
///
/// The test is the one that settled `+0x128` itself: **two independent
/// measures agreeing**. Every player object is watched for slots that only
/// ever rise, and a slot whose per-player gains SUM to the global counter's
/// gain over the same window is not a coincidence — it is the same events
/// counted twice, once per player and once in total.
fn per_player(
    pm: &dyn MemSource,
    cmd_mgr: u64,
    window_len: usize,
    duration: Duration,
    progress: &mut dyn FnMut(u64, Duration),
) -> PerPlayer {
    let targets = live_targets(pm);
    let n = window_len / 4;
    let mut tracked: Vec<Vec<Option<Slot>>> =
        targets.iter().map(|_| (0..n).map(|_| None).collect()).collect();
    let mut buf = vec![0u8; window_len];
    let mut samples = 0u64;
    let global_first = pm.read_u32(cmd_mgr + TOTAL_OFF);
    let start = Instant::now();
    let mut last_report = start;

    while start.elapsed() < duration {
        samples += 1;
        for (pi, p) in targets.iter().enumerate() {
            if !pm.read_into(p.addr, &mut buf) {
                continue;
            }
            for i in 0..n {
                let v = u32::from_le_bytes(buf[i * 4..i * 4 + 4].try_into().unwrap());
                match &mut tracked[pi][i] {
                    None => {
                        tracked[pi][i] = Some(Slot {
                            offset: i as u64 * 4,
                            first: v,
                            last: v,
                            min: v,
                            max: v,
                            rises: 0,
                            falls: 0,
                            gain: 0,
                        });
                    }
                    Some(s) => {
                        if v > s.last {
                            s.rises += 1;
                            s.gain += (v - s.last) as u64;
                        } else if v < s.last {
                            s.falls += 1;
                        }
                        s.last = v;
                        s.min = s.min.min(v);
                        s.max = s.max.max(v);
                    }
                }
            }
        }
        if last_report.elapsed() >= Duration::from_secs(1) {
            last_report = Instant::now();
            progress(samples, start.elapsed());
        }
    }

    let global_last = pm.read_u32(cmd_mgr + TOTAL_OFF);
    let global_gain = match (global_first, global_last) {
        (Some(a), Some(b)) => b.saturating_sub(a) as u64,
        _ => 0,
    };

    let rows: Vec<PlayerSlots> = targets
        .iter()
        .zip(tracked.into_iter())
        .map(|(p, slots)| PlayerSlots {
            player: p.number,
            kind: p.kind,
            addr: p.addr,
            slots: slots.into_iter().flatten().filter(|s| s.monotonic()).collect(),
        })
        .collect();

    let (matches, near_misses, tested) = find_matches(&rows, global_gain);
    PerPlayer {
        samples,
        elapsed: start.elapsed(),
        players: rows,
        global_gain,
        matches,
        near_misses,
        tested,
    }
}

/// `[worldRoot + 0x510]` — the record-game object, from the function that
/// drives it (`FUN_7ff621ecfd00`). Live and collecting during a spectated
/// match, which is what makes it the place to look.
pub const RECORD_GAME: u64 = 0x510;

/// Everything the record-game structure holds, captured in one pass.
///
/// A live match is expensive to arrange — someone has to be spectating a real
/// game — so this takes the whole structure at once rather than asking for
/// another one each time a pointer turns out to be interesting. Every window
/// is raw bytes; interpretation belongs to whoever reads the report.
pub struct RecordGame {
    pub addr: u64,
    /// First `0x200` bytes of the object.
    pub header: Vec<u8>,
    /// `[recordGame + 0x28]` and its first `0x200` bytes — the stream that
    /// carries both the playback array and the write chain.
    pub stream_addr: u64,
    pub stream: Vec<u8>,
    /// The write chain the serializer walks: `[stream + 0x18]`, dereferenced
    /// twice, then `+0x10` for the byte sink whose vtable slot `+0xA0` does
    /// the writing. Each step is reported even when it fails, since a chain
    /// that does not resolve is itself the finding — it means nothing is being
    /// serialised.
    pub chain: Vec<(&'static str, u64, Option<Vec<u8>>)>,
    /// `u32 [stream + 0x0]` / `[stream + 0x10]` — the playback side.
    pub play_count: Option<u32>,
    pub play_array: Option<u64>,
    /// `recordGame + 0x90`, the current update.
    pub current_update: Vec<u8>,
    /// `[recordGame + 0x130]` with its count at `+0x138`: the commands
    /// collected for this tick, and the objects behind them.
    pub collected: Vec<(u64, Vec<u8>)>,
    pub collected_count: Option<u32>,
    /// `[recordGame + 0x48]` — the wide string the recording's filename is
    /// built from, as `"%ls%hs"` with `".mythrec"` appended
    /// (`FUN_7ff622ce22e0`). Naming the file the game thinks it is writing is
    /// the shortest route to finding it on disk.
    pub file_stem: Option<String>,
}

pub fn record_game(pm: &dyn MemSource) -> Result<RecordGame, String> {
    let base = pm.module_base();
    let root = pm
        .read_u64(base + ROOT_STATIC)
        .filter(|v| *v != 0)
        .ok_or("worldRoot static is null")?;
    let addr = pm
        .read_u64(root + RECORD_GAME)
        .filter(|v| *v != 0)
        .ok_or("no record-game object — is a match running?")?;
    let header = pm.read_bytes(addr, 0x200).ok_or("record game unreadable")?;

    let stream_addr = pm.read_u64(addr + 0x28).unwrap_or(0);
    let stream = if stream_addr != 0 {
        pm.read_bytes(stream_addr, 0x200).unwrap_or_default()
    } else {
        Vec::new()
    };

    // Walk the serializer's own route, one hop at a time.
    let mut chain: Vec<(&'static str, u64, Option<Vec<u8>>)> = Vec::new();
    let mut hop = |label: &'static str, at: u64, chain: &mut Vec<_>| -> u64 {
        let v = if at == 0 { 0 } else { pm.read_u64(at).unwrap_or(0) };
        let win = if v > 0x10000 { pm.read_bytes(v, 0x40) } else { None };
        chain.push((label, v, win));
        v
    };
    let p1 = hop("[stream+0x18]", if stream_addr != 0 { stream_addr + 0x18 } else { 0 }, &mut chain);
    let p2 = hop("[[stream+0x18]]", p1, &mut chain);
    let sink = hop("sink = [that+0x10]", if p2 > 0x10000 { p2 + 0x10 } else { 0 }, &mut chain);
    hop("sink vtable", sink, &mut chain);

    let play_count = if stream_addr != 0 { pm.read_u32(stream_addr) } else { None };
    let play_array = if stream_addr != 0 { pm.read_u64(stream_addr + 0x10) } else { None };

    let current_update = pm.read_bytes(addr + 0x90, 0x80).unwrap_or_default();

    let collected_count = pm.read_u32(addr + 0x138);
    let mut collected = Vec::new();
    if let (Some(n), Some(list)) = (collected_count, pm.read_u64(addr + 0x130)) {
        if list != 0 && n <= 64 {
            for i in 0..n as u64 {
                if let Some(c) = pm.read_u64(list + i * 8).filter(|p| *p > 0x10000) {
                    if let Some(bytes) = pm.read_bytes(c, 0xC0) {
                        collected.push((c, bytes));
                    }
                }
            }
        }
    }

    let file_stem = pm
        .read_u64(addr + 0x48)
        .filter(|p| *p > 0x10000)
        .and_then(|p| pm.read_utf16(p, 260))
        .filter(|s| !s.is_empty());

    Ok(RecordGame {
        addr,
        header,
        stream_addr,
        stream,
        chain,
        play_count,
        play_array,
        current_update,
        collected,
        collected_count,
        file_stem,
    })
}

/// A command object still sitting in the heap.
pub struct Retained {
    pub addr: u64,
    pub player: u32,
    pub seq: u32,
    pub kind: u8,
}

/// Find command objects the process is still holding.
///
/// The recording is written in full when a match ends, so every command must
/// be retained somewhere until then — and it is not retained as a flat copy of
/// the file format, which two live sweeps (private memory, then file mappings
/// as well) established. The remaining possibility is the objects themselves.
///
/// A command has a distinctive shape, and requiring all of it at once is what
/// makes sifting a multi-gigabyte heap for it tractable:
///
/// ```text
/// +0x00  u64  vtable — must point inside the game's own module
/// +0x38  u32  player id — 1..player count, never 0 (Gaia issues nothing)
/// +0x3C  u32  sequence number — below the global counter, or -1 if unassigned
/// +0x40  u32  ALWAYS 0xFFFFFFFF in every command captured
/// +0x44  u32  ALWAYS 3 in every command captured
/// +0xAC  u8   command type — must be one this build knows
/// ```
///
/// The two constants at `+0x40` and `+0x44` are doing most of the work.
/// Without them the sieve matched 24,228 objects against a counter of 593 —
/// a vtable plus a small integer plus a plausible type byte describes half the
/// heap, and the giveaway was 4,730 supposed `cheat` commands. Eight bytes of
/// fixed pattern is what separates a command from anything else shaped like
/// one.
///
/// The count is self-checking: `cmdMgr + 0x128` says how many commands the
/// match has seen, so a sweep finding about that many objects has found the
/// retained set, and one finding far fewer has found something else.
pub fn find_retained(
    pm: &dyn MemSource,
    max_player: u32,
    total: u32,
    progress: &mut dyn FnMut(u64, usize),
) -> Vec<Retained> {
    let lo = pm.module_base();
    let hi = lo + pm.module_size();
    let mut out = Vec::new();
    let mut scanned = 0u64;
    let mut last = 0u64;

    for region in pm.readable_regions() {
        if region.is_image {
            continue;
        }
        pm.for_each_chunk(&region, 8 * 1024 * 1024, 0x200, &mut |addr, buf| {
            scanned += buf.len() as u64;
            if scanned - last >= 1024 * 1024 * 1024 {
                last = scanned;
                progress(scanned, out.len());
            }
            if buf.len() < 0xB0 {
                return;
            }
            let mut off = 0usize;
            while off + 0xB0 <= buf.len() {
                let vt = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                if vt >= lo && vt < hi {
                    let player =
                        u32::from_le_bytes(buf[off + 0x38..off + 0x3C].try_into().unwrap());
                    let seq = u32::from_le_bytes(buf[off + 0x3C..off + 0x40].try_into().unwrap());
                    let fixed_ff =
                        u32::from_le_bytes(buf[off + 0x40..off + 0x44].try_into().unwrap());
                    let fixed_3 =
                        u32::from_le_bytes(buf[off + 0x44..off + 0x48].try_into().unwrap());
                    let kind = buf[off + 0xAC];
                    if fixed_ff == u32::MAX
                        && fixed_3 == 3
                        && player >= 1
                        && player <= max_player
                        && (seq == u32::MAX || seq <= total)
                        && crate::replay::is_known_type(kind)
                    {
                        out.push(Retained { addr: addr + off as u64, player, seq, kind });
                    }
                }
                off += 8;
            }
        });
    }
    out
}

struct Target {
    number: u32,
    kind: ObjKind,
    addr: u64,
}

/// Every per-player object this project knows how to reach, Gaia dropped.
///
/// The vtable'd class is found by the rule the overlay already uses — the
/// object's `+0x8` must agree with its slot — and the other three hang off
/// that, so a torn-down world contributes nothing rather than garbage.
fn live_targets(pm: &dyn MemSource) -> Vec<Target> {
    let base = pm.module_base();
    let mut out = Vec::new();

    let world = pm
        .read_u64(base + ROOT_STATIC)
        .filter(|p| *p != 0)
        .and_then(|r| pm.read_u64(r + 0x8))
        .filter(|p| *p != 0);
    let world_table = world.and_then(|w| pm.read_u64(w + 0x1D8)).filter(|p| *p != 0);

    let Some(mgr) = pm.read_u64(base + PLAYER_MANAGER_STATIC).filter(|p| *p != 0) else {
        return out;
    };
    let Some(obj) = pm.read_u64(mgr + 0x8).filter(|p| *p != 0) else { return out };
    let Some(table) = pm.read_u64(obj + 0x180).filter(|p| *p != 0) else { return out };
    let count = pm.read_u32(obj + 0x170).unwrap_or(0).min(64);

    for i in 1..count as u64 {
        let Some(vtabled) = pm.read_u64(table + i * 8).filter(|p| *p != 0) else { continue };
        if pm.read_u32(vtabled + 0x8) != Some(i as u32) {
            continue;
        }
        let number = i as u32;
        out.push(Target { number, kind: ObjKind::Vtabled, addr: vtabled });

        if let Some(wp) = world_table.and_then(|t| pm.read_u64(t + i * 8)).filter(|p| *p != 0) {
            out.push(Target { number, kind: ObjKind::WorldTable, addr: wp });
            if let Some(res) = pm.read_u64(wp + 0x240).filter(|p| *p != 0) {
                out.push(Target { number, kind: ObjKind::ResStats, addr: res });
            }
        }
        if let Some(tel) = telemetry_stats(pm, base, vtabled) {
            out.push(Target { number, kind: ObjKind::TelStats, addr: tel });
        }
    }
    out
}

/// The emitter's statistics object for one player, by the route the findings
/// doc records: an index on the player object into a registry of records, each
/// tagged `-1` when it holds nothing.
fn telemetry_stats(pm: &dyn MemSource, base: u64, player: u64) -> Option<u64> {
    let idx = pm.read_u32(player + 0x2A8)?;
    if idx == u32::MAX {
        return None;
    }
    let reg = pm.read_u64(base + STATS_REGISTRY_STATIC).filter(|p| *p != 0)?;
    let recs = pm.read_u64(reg + 0x890).filter(|p| *p != 0)?;
    if idx >= pm.read_u32(reg + 0x880)? {
        return None;
    }
    let rec = recs + idx as u64 * 0x18;
    if pm.read_i32(rec) == Some(-1) {
        return None;
    }
    pm.read_u64(rec + 0x8).filter(|p| *p != 0)
}

/// How far off the global count a sum may land and still be worth printing as
/// a near miss. Wide on purpose: a per-player counter that also counted a few
/// events the global one does not would land here, and so would nothing at
/// all, which is exactly what the reader needs to be able to tell apart.
const NEAR_MISS_TOLERANCE: f64 = 0.35;

/// Offsets whose per-player gains add up to the global counter's gain, per
/// object kind.
///
/// An offset only qualifies if **every** player of that kind has it rising: a
/// counter kept per player exists on all of them or on none, and a slot that
/// moved for one player alone is that player's own business, not a share of a
/// total. Kinds are kept apart because the same offset means different things
/// on the four objects.
fn find_matches(
    rows: &[PlayerSlots],
    global_gain: u64,
) -> (Vec<Match>, Vec<NearMiss>, usize) {
    let mut matches = Vec::new();
    let mut near = Vec::new();
    let mut tested = 0usize;
    if global_gain == 0 {
        return (matches, near, tested);
    }

    let kinds: BTreeSet<ObjKind> = rows.iter().map(|r| r.kind).collect();
    for kind in kinds {
        let of_kind: Vec<&PlayerSlots> = rows.iter().filter(|r| r.kind == kind).collect();
        if of_kind.len() < 2 {
            continue;
        }
        let offsets: BTreeSet<u64> =
            of_kind.iter().flat_map(|r| r.slots.iter().map(|s| s.offset)).collect();
        for off in offsets {
            let per: Vec<(u32, u64)> = of_kind
                .iter()
                .filter_map(|r| {
                    r.slots.iter().find(|s| s.offset == off).map(|s| (r.player, s.gain))
                })
                .collect();
            if per.len() != of_kind.len() {
                continue;
            }
            tested += 1;
            let sum: u64 = per.iter().map(|(_, g)| *g).sum();
            if sum == global_gain {
                matches.push(Match { kind, offset: off, per_player: per, sum });
            } else if sum > 0 {
                let off_by = (sum as f64 - global_gain as f64).abs() / global_gain as f64;
                if off_by <= NEAR_MISS_TOLERANCE {
                    near.push(NearMiss { kind, offset: off, sum });
                }
            }
        }
    }
    near.sort_by_key(|n| (n.sum as i64 - global_gain as i64).abs());
    (matches, near, tested)
}

struct LivePlayer {
    number: u32,
    addr: u64,
}

/// The vtable'd per-player objects, Gaia dropped. Same table and same liveness
/// rule the overlay already uses: the object's `+0x8` must agree with its slot.
fn live_players(pm: &dyn MemSource) -> Vec<LivePlayer> {
    let base = pm.module_base();
    let mut out = Vec::new();
    let Some(mgr) = pm.read_u64(base + PLAYER_MANAGER_STATIC).filter(|p| *p != 0) else {
        return out;
    };
    let Some(obj) = pm.read_u64(mgr + 0x8).filter(|p| *p != 0) else { return out };
    let Some(table) = pm.read_u64(obj + 0x180).filter(|p| *p != 0) else { return out };
    let count = pm.read_u32(obj + 0x170).unwrap_or(0).min(64);
    for i in 1..count as u64 {
        let Some(addr) = pm.read_u64(table + i * 8).filter(|p| *p != 0) else { continue };
        if pm.read_u32(addr + 0x8) == Some(i as u32) {
            out.push(LivePlayer { number: i as u32, addr });
        }
    }
    out
}

/// Phase two: grab command objects whenever the list is non-empty.
///
/// Deduplicated on `(address, stamp)` rather than address alone, because the
/// allocator reuses a freed command's address and the same pointer really can
/// be two different commands a second apart.
fn capture(
    pm: &dyn MemSource,
    cmd_mgr: u64,
    duration: Duration,
    progress: &mut dyn FnMut(usize),
) -> Vec<Capture> {
    let mut out: Vec<Capture> = Vec::new();
    let mut seen: BTreeSet<(u64, u32)> = BTreeSet::new();
    let start = Instant::now();
    let mut last_report = start;

    while start.elapsed() < duration && out.len() < MAX_CAPTURES {
        let Some(count) = pm.read_u32(cmd_mgr + COUNT_OFF) else { continue };
        if count == 0 || count > SANE_COUNT {
            continue;
        }
        let Some(entries) = pm.read_u64(cmd_mgr + ENTRIES_OFF).filter(|p| *p != 0) else {
            continue;
        };
        for i in 0..count as u64 {
            if out.len() >= MAX_CAPTURES {
                break;
            }
            let entry = entries + i * ENTRY_STRIDE;
            let Some(addr) = pm.read_u64(entry).filter(|p| *p != 0) else { continue };
            let stamp = pm.read_u32(entry + 0x8).unwrap_or(0);
            if !seen.insert((addr, stamp)) {
                continue;
            }
            if let Some(bytes) = pm.read_bytes(addr, CAPTURE_LEN) {
                out.push(Capture { addr, stamp, bytes });
            }
        }
        if last_report.elapsed() >= Duration::from_secs(1) {
            last_report = Instant::now();
            progress(out.len());
        }
    }

    out
}

/// Every offset that behaves like a player id across the captures: it varied,
/// and it never held a value outside the match's player numbers.
///
/// A single-player capture set makes this vacuous — nothing varies — which is
/// why the report prints how many commands it is drawn from.
fn id_candidates(captures: &[Capture], player_count: Option<u32>) -> Vec<IdCandidate> {
    // Without a player count from the world, fall back to the engine's own
    // ceiling: twelve slots including Gaia.
    let limit = player_count.unwrap_or(12).max(2);
    let mut out = Vec::new();
    if captures.len() < 2 {
        return out;
    }

    for off in 0..CAPTURE_LEN {
        let mut vals: BTreeSet<u32> = BTreeSet::new();
        let mut ok = true;
        for c in captures {
            let v = c.bytes[off] as u32;
            if v >= limit {
                ok = false;
                break;
            }
            vals.insert(v);
        }
        if ok && vals.len() > 1 {
            out.push(IdCandidate {
                offset: off as u64,
                width: 1,
                values: vals.into_iter().collect(),
            });
        }
    }

    for off in (0..CAPTURE_LEN - 3).step_by(4) {
        let mut vals: BTreeSet<u32> = BTreeSet::new();
        let mut ok = true;
        for c in captures {
            let v = u32::from_le_bytes(c.bytes[off..off + 4].try_into().unwrap());
            if v >= limit {
                ok = false;
                break;
            }
            vals.insert(v);
        }
        if ok && vals.len() > 1 {
            out.push(IdCandidate {
                offset: off as u64,
                width: 4,
                values: vals.into_iter().collect(),
            });
        }
    }

    out
}

pub struct Options {
    /// Phase one's duration. Phases two and three each get a third of it,
    /// since the first is what needs a long window to be believed.
    pub seconds: f64,
    pub window_len: usize,
    pub id_offset: u64,
    /// How much of each player object phase four watches. Wide enough to reach
    /// past the score block at `+0x718`, since a command counter has no reason
    /// to sit near the identity fields.
    pub player_window: usize,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            seconds: 20.0,
            window_len: 0x200,
            id_offset: DEFAULT_ID_OFF,
            player_window: 0x800,
        }
    }
}

/// What a phase is currently doing, so one callback serves all four.
pub enum Progress {
    Watch { samples: u64, elapsed: Duration },
    Capture { commands: usize },
    Dwell { commands: u64, elapsed: Duration },
    PerPlayer { samples: u64, elapsed: Duration },
}

/// Run all three phases against a live match.
pub fn run(
    pm: &dyn MemSource,
    opts: &Options,
    progress: &mut dyn FnMut(Progress),
) -> Result<Report, String> {
    let seconds = opts.seconds;
    let route = resolve(pm)?;

    if let Some(c) = pm.read_u32(route.cmd_mgr + COUNT_OFF) {
        if c > SANE_COUNT {
            return Err(format!(
                "count at cmdMgr+0x{COUNT_OFF:X} reads {c} — the offsets look wrong for this build"
            ));
        }
    }

    let window_len = opts.window_len.max(4) & !3;
    let total_first = pm.read_u32(route.cmd_mgr + TOTAL_OFF);

    let (slots, samples, read_failures, elapsed) = watch(
        pm,
        route.cmd_mgr,
        window_len,
        Duration::from_secs_f64(seconds),
        &mut |samples, elapsed| progress(Progress::Watch { samples, elapsed }),
    );

    let captured = capture(
        pm,
        route.cmd_mgr,
        Duration::from_secs_f64((seconds / 3.0).max(3.0)),
        &mut |commands| progress(Progress::Capture { commands }),
    );

    let dwell = dwell(
        pm,
        route.cmd_mgr,
        Duration::from_secs_f64((seconds / 3.0).max(3.0)),
        opts.id_offset,
        &mut |commands, elapsed| progress(Progress::Dwell { commands, elapsed }),
    );

    let per_player = per_player(
        pm,
        route.cmd_mgr,
        opts.player_window,
        Duration::from_secs_f64((seconds / 3.0).max(3.0)),
        &mut |samples, elapsed| progress(Progress::PerPlayer { samples, elapsed }),
    );

    let total_last = pm.read_u32(route.cmd_mgr + TOTAL_OFF);

    let mut types_seen: Vec<u8> = captured.iter().filter_map(|c| c.type_id()).collect();
    types_seen.sort_unstable();
    types_seen.dedup();

    // Re-resolve at the end: if the manager moved, the match ended or
    // restarted under the probe and phase one watched two different objects.
    let mgr_moved_to = resolve(pm)
        .ok()
        .map(|r| r.cmd_mgr)
        .filter(|later| *later != route.cmd_mgr);

    let id_candidates = id_candidates(&captured, route.player_count);

    Ok(Report {
        route_root: route.root,
        route_world: route.world,
        cmd_mgr: route.cmd_mgr,
        player_count: route.player_count,
        window_len,
        samples,
        read_failures,
        elapsed,
        slots,
        captured,
        id_candidates,
        types_seen,
        dwell,
        per_player,
        total_first,
        total_last,
        mgr_moved_to,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cap(bytes: Vec<u8>) -> Capture {
        let mut b = bytes;
        b.resize(CAPTURE_LEN, 0);
        Capture { addr: 0x1000, stamp: 0, bytes: b }
    }

    #[test]
    fn a_varying_in_range_byte_is_a_candidate() {
        let mut a = vec![0u8; CAPTURE_LEN];
        let mut b = vec![0u8; CAPTURE_LEN];
        a[0x20] = 1;
        b[0x20] = 2;
        let out = id_candidates(&[cap(a), cap(b)], Some(3));
        assert!(out.iter().any(|c| c.offset == 0x20 && c.width == 1));
    }

    #[test]
    fn an_out_of_range_byte_is_not() {
        let mut a = vec![0u8; CAPTURE_LEN];
        let mut b = vec![0u8; CAPTURE_LEN];
        a[0x20] = 1;
        b[0x20] = 90;
        let out = id_candidates(&[cap(a), cap(b)], Some(3));
        assert!(!out.iter().any(|c| c.offset == 0x20 && c.width == 1));
    }

    #[test]
    fn a_constant_field_is_not_a_candidate() {
        let a = vec![0u8; CAPTURE_LEN];
        let b = vec![0u8; CAPTURE_LEN];
        let out = id_candidates(&[cap(a), cap(b)], Some(3));
        assert!(out.is_empty());
    }

    #[test]
    fn one_capture_yields_nothing() {
        let a = vec![0u8; CAPTURE_LEN];
        assert!(id_candidates(&[cap(a)], Some(3)).is_empty());
    }

    fn slots(spec: &[(u64, u64)]) -> Vec<Slot> {
        spec.iter()
            .map(|&(offset, gain)| Slot {
                offset,
                first: 0,
                last: gain as u32,
                min: 0,
                max: gain as u32,
                rises: 1,
                falls: 0,
                gain,
            })
            .collect()
    }

    #[test]
    fn gains_that_sum_to_the_global_count_are_a_match() {
        let rows = vec![
            PlayerSlots { player: 1, kind: ObjKind::Vtabled, addr: 0x10, slots: slots(&[(0x2C4, 76), (0x300, 5)]) },
            PlayerSlots { player: 2, kind: ObjKind::Vtabled, addr: 0x20, slots: slots(&[(0x2C4, 38), (0x300, 5)]) },
        ];
        let (m, _, _) = find_matches(&rows, 114);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].offset, 0x2C4);
        assert_eq!(m[0].per_player, vec![(1, 76), (2, 38)]);
    }

    #[test]
    fn an_offset_missing_on_one_player_is_not_a_match() {
        // 114 on its own would sum correctly, but a per-player counter that
        // only exists for one player is not a per-player counter.
        let rows = vec![
            PlayerSlots { player: 1, kind: ObjKind::Vtabled, addr: 0x10, slots: slots(&[(0x2C4, 114)]) },
            PlayerSlots { player: 2, kind: ObjKind::Vtabled, addr: 0x20, slots: slots(&[(0x300, 0)]) },
        ];
        assert!(find_matches(&rows, 114).0.is_empty());
    }

    #[test]
    fn the_same_offset_on_two_different_object_kinds_is_not_a_pair() {
        // The four objects are different classes; +0x2C4 on one has nothing to
        // do with +0x2C4 on another, and pairing them would invent a counter.
        let rows = vec![
            PlayerSlots { player: 1, kind: ObjKind::Vtabled, addr: 0x10, slots: slots(&[(0x2C4, 76)]) },
            PlayerSlots { player: 2, kind: ObjKind::WorldTable, addr: 0x20, slots: slots(&[(0x2C4, 38)]) },
        ];
        assert!(find_matches(&rows, 114).0.is_empty());
    }

    #[test]
    fn a_close_sum_is_a_near_miss_not_a_match() {
        let rows = vec![
            PlayerSlots { player: 1, kind: ObjKind::Vtabled, addr: 0x10, slots: slots(&[(0x2C4, 70)]) },
            PlayerSlots { player: 2, kind: ObjKind::Vtabled, addr: 0x20, slots: slots(&[(0x2C4, 38)]) },
        ];
        let (m, near, tested) = find_matches(&rows, 114);
        assert!(m.is_empty());
        assert_eq!(near.len(), 1);
        assert_eq!(near[0].sum, 108);
        assert_eq!(tested, 1);
    }

    #[test]
    fn nothing_matches_when_no_commands_were_issued() {
        let rows = vec![
            PlayerSlots { player: 1, kind: ObjKind::Vtabled, addr: 0x10, slots: slots(&[(0x2C4, 0)]) },
            PlayerSlots { player: 2, kind: ObjKind::Vtabled, addr: 0x20, slots: slots(&[(0x2C4, 0)]) },
        ];
        assert!(find_matches(&rows, 0).0.is_empty());
    }

    #[test]
    fn a_single_sighting_voids_the_implied_rate() {
        // One command whose dwell is unknown is exactly the case that would
        // be mis-attributed, so no rate may be quoted from the rest.
        let d = Dwell {
            spans_ms: vec![100.0, 120.0],
            single_sighting: 1,
            ..Default::default()
        };
        assert_eq!(d.implied_hz(), None);
    }

    #[test]
    fn the_implied_rate_comes_from_the_shortest_dwell() {
        let d = Dwell { spans_ms: vec![50.0, 200.0, 400.0], ..Default::default() };
        assert_eq!(d.implied_hz(), Some(20.0));
        assert_eq!(d.median_ms(), Some(200.0));
    }

    #[test]
    fn monotonic_needs_a_rise_not_just_no_fall() {
        let flat =
            Slot { offset: 0, first: 5, last: 5, min: 5, max: 5, rises: 0, falls: 0, gain: 0 };
        assert!(!flat.monotonic());
        let climbing =
            Slot { offset: 0, first: 1, last: 9, min: 1, max: 9, rises: 4, falls: 0, gain: 8 };
        assert!(climbing.monotonic());
    }
}
