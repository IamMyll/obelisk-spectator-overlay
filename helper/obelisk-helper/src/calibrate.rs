//! Manual calibration tooling — value scanning and pointer mapping, run from outside
//! the process.
//!
//! Attaching a debugger to the game is not always an option (it can destabilise
//! or crash it, and under host-to-guest there is nothing in the guest to attach
//! *with*). These commands do the same jobs read-only, over whichever
//! [`MemSource`] is selected, so the whole hunt can run from the host.
//!
//! The division of labour is deliberate and is the point of the module:
//!
//! - **You** decide what every value *means*. Nothing here guesses that food
//!   is food or that a counter is the age. Every number is one you read off
//!   the game's own UI and typed in.
//! - **The tool** does the mechanical parts that are tedious and exact:
//!   sifting a few gigabytes for a value, intersecting successive scans,
//!   walking pointers backwards, and turning a static into a wildcarded byte
//!   pattern. All of it is deterministic and checkable.
//!
//! The four steps, matching `docs/calibration.md`:
//!
//! 1. [`first_scan`] / [`refine`] — narrow to the address holding a value you
//!    can see. A [`Session`] carries candidates between invocations, because
//!    the whole method is "scan, let the value change, scan again".
//! 2. [`inspect`] — read the neighbourhood of a confirmed address to find
//!    adjacent fields and confirm the per-record stride.
//! 3. [`pointer_paths`] — walk backwards from a heap address to a module
//!    static, so the config survives a restart.
//! 4. [`find_unique_aob`] — anchor that static to instruction bytes, so the
//!    config survives a patch.

use serde::{Deserialize, Serialize};

use crate::memsource::{MemSource, Region, CHUNK};

// ------------------------------------------------------------- value types

/// How to interpret the bytes at a candidate address.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScanType {
    F32,
    F64,
    I32,
    U32,
    U64,
    U8,
}

impl ScanType {
    pub fn parse(s: &str) -> Option<ScanType> {
        Some(match s.trim().to_ascii_lowercase().as_str() {
            "f32" | "float" => ScanType::F32,
            "f64" | "double" => ScanType::F64,
            "i32" | "int" => ScanType::I32,
            "u32" | "uint" | "dword" => ScanType::U32,
            "u64" | "qword" => ScanType::U64,
            "u8" | "byte" => ScanType::U8,
            _ => return None,
        })
    }

    pub fn name(self) -> &'static str {
        match self {
            ScanType::F32 => "f32",
            ScanType::F64 => "f64",
            ScanType::I32 => "i32",
            ScanType::U32 => "u32",
            ScanType::U64 => "u64",
            ScanType::U8 => "u8",
        }
    }

    pub fn width(self) -> usize {
        match self {
            ScanType::U8 => 1,
            ScanType::F32 | ScanType::I32 | ScanType::U32 => 4,
            ScanType::F64 | ScanType::U64 => 8,
        }
    }

    /// Natural alignment. Scanning on this grid is a
    /// "fast scan": it is several times quicker and real fields are aligned.
    pub fn align(self) -> usize {
        self.width()
    }

    pub fn is_float(self) -> bool {
        matches!(self, ScanType::F32 | ScanType::F64)
    }

    /// Read a value, widened to f64 for uniform comparison. Integers above
    /// 2^53 lose precision here; game-scale values are nowhere near that.
    pub fn read(self, buf: &[u8]) -> Option<f64> {
        if buf.len() < self.width() {
            return None;
        }
        Some(match self {
            ScanType::F32 => f32::from_le_bytes(buf[..4].try_into().ok()?) as f64,
            ScanType::F64 => f64::from_le_bytes(buf[..8].try_into().ok()?),
            ScanType::I32 => i32::from_le_bytes(buf[..4].try_into().ok()?) as f64,
            ScanType::U32 => u32::from_le_bytes(buf[..4].try_into().ok()?) as f64,
            ScanType::U64 => u64::from_le_bytes(buf[..8].try_into().ok()?) as f64,
            ScanType::U8 => buf[0] as f64,
        })
    }

    /// Does the value here match what the operator typed?
    ///
    /// Floats need a tolerance: the HUD shows a rounded or truncated integer
    /// while memory holds something fractional, so demanding equality would
    /// match nothing.
    pub fn matches(self, buf: &[u8], target: f64, tolerance: f64) -> bool {
        match self.read(buf) {
            Some(v) if v.is_finite() => (v - target).abs() <= tolerance,
            _ => false,
        }
    }
}

/// Default tolerance for a type. Wide enough for a HUD that rounds *or*
/// truncates; successive scans remove the extra candidates anyway.
pub fn default_tolerance(ty: ScanType) -> f64 {
    if ty.is_float() {
        1.0
    } else {
        0.0
    }
}

// ---------------------------------------------------------------- session

/// Candidates carried between invocations.
///
/// The method depends on scanning, letting the game change the value, and
/// scanning again — which cannot happen inside one command, so the surviving
/// set lives in a file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    /// Which process this was scanned against, so a later refine cannot
    /// silently intersect against a different target.
    pub exe: String,
    #[serde(rename = "type")]
    pub ty: ScanType,
    pub tolerance: f64,
    pub aligned: bool,
    /// Every value scanned for so far, oldest first — a record of the hunt.
    pub history: Vec<f64>,
    pub candidates: Vec<u64>,
}

impl Session {
    pub fn load(path: &str) -> Result<Session, String> {
        let text = std::fs::read_to_string(path)
            .map_err(|e| format!("could not read session {path}: {e}"))?;
        serde_json::from_str(&text).map_err(|e| format!("session {path} is not valid: {e}"))
    }

    pub fn save(&self, path: &str) -> Result<(), String> {
        if let Some(parent) = std::path::Path::new(path).parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        let text = serde_json::to_string(self).map_err(|e| e.to_string())?;
        std::fs::write(path, text).map_err(|e| format!("could not write session {path}: {e}"))
    }
}

// ---------------------------------------------------------------- scanning

/// Ceiling on first-pass candidates. A first scan for a common small integer
/// can match a great deal of memory; this bounds the session file and the
/// work a refine has to do.
pub const MAX_CANDIDATES: usize = 4_000_000;

/// Sweep all readable memory for `target`.
///
/// `progress` is called with bytes scanned so far — over a hypervisor link
/// this takes long enough that silence looks like a hang.
pub fn first_scan(
    pm: &dyn MemSource,
    ty: ScanType,
    target: f64,
    tolerance: f64,
    aligned: bool,
    progress: &mut dyn FnMut(u64),
) -> Vec<u64> {
    let width = ty.width();
    let step = if aligned { ty.align() } else { 1 };
    let mut hits: Vec<u64> = Vec::new();
    let mut scanned: u64 = 0;

    for region in pm.readable_regions() {
        if hits.len() >= MAX_CANDIDATES {
            break;
        }
        pm.for_each_chunk(&region, CHUNK, width, &mut |addr, buf| {
            if hits.len() >= MAX_CANDIDATES {
                return;
            }
            let mut off = 0usize;
            while off + width <= buf.len() {
                if ty.matches(&buf[off..], target, tolerance) {
                    hits.push(addr + off as u64);
                    if hits.len() >= MAX_CANDIDATES {
                        return;
                    }
                }
                off += step;
            }
            scanned += buf.len() as u64;
            progress(scanned);
        });
    }

    // Overlapping chunks can surface the same address twice.
    hits.sort_unstable();
    hits.dedup();
    hits
}

/// Keep only the candidates that now hold `target`.
///
/// Addresses that have become unreadable are dropped: memory the game has
/// freed cannot be the field we are looking for.
pub fn refine(
    pm: &dyn MemSource,
    ty: ScanType,
    target: f64,
    tolerance: f64,
    previous: &[u64],
) -> Vec<u64> {
    let width = ty.width();
    previous
        .iter()
        .copied()
        .filter(|&addr| match pm.read_bytes(addr, width) {
            Some(buf) => ty.matches(&buf, target, tolerance),
            None => false,
        })
        .collect()
}

// ----------------------------------------------------------------- inspect

/// Is this plausibly a pointer into the target's own memory?
fn points_into(regions: &[(u64, u64)], value: u64) -> bool {
    value != 0 && regions.iter().any(|&(lo, hi)| value >= lo && value < hi)
}

/// Render the memory around `addr` with each 4-byte slot interpreted several
/// ways, so the operator can recognise fields by eye.
///
/// With `stride`, the same offsets are shown across consecutive records side
/// by side — which is how you confirm a candidate really is an array of player
/// structs, and that the stride is right: the columns line up and each shows a
/// different player's numbers.
pub fn inspect(
    pm: &dyn MemSource,
    addr: u64,
    length: usize,
    stride: Option<u64>,
    records: usize,
) -> String {
    let mut out = String::new();
    let ranges: Vec<(u64, u64)> = pm
        .readable_regions()
        .iter()
        .map(|r| (r.base, r.base + r.size as u64))
        .collect();

    match stride {
        None => {
            out.push_str(&format!("memory at 0x{addr:X} ({length} bytes)\n\n"));
            out.push_str(" offset  hex        f32              u32/i32\n");
            out.push_str("───────────────────────────────────────────────────────────\n");
            let Some(buf) = pm.read_bytes(addr, length) else {
                return format!("could not read {length} bytes at 0x{addr:X}\n");
            };
            let mut off = 0usize;
            while off + 4 <= buf.len() {
                let dw = u32::from_le_bytes(buf[off..off + 4].try_into().unwrap());
                let f = f32::from_le_bytes(buf[off..off + 4].try_into().unwrap());
                let i = i32::from_le_bytes(buf[off..off + 4].try_into().unwrap());
                let fs = if f.is_finite() && f.abs() < 1.0e9 {
                    format!("{f:.3}")
                } else {
                    "-".to_string()
                };
                let signed = if i < 0 { format!(" / {i}") } else { String::new() };
                out.push_str(&format!(" +0x{off:<4X}  {dw:08X}   {fs:<15}  {dw}{signed}\n"));

                // An 8-byte aligned slot that lands inside the process is
                // worth flagging: that is what a pointer chain hops through.
                if off % 8 == 0 && off + 8 <= buf.len() {
                    let q = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                    if points_into(&ranges, q) {
                        out.push_str(&format!("          └─ pointer → 0x{q:X}\n"));
                    }
                }
                off += 4;
            }
        }
        Some(stride) => {
            let records = records.max(1);
            out.push_str(&format!(
                "record 0 at 0x{addr:X}, stride 0x{stride:X}, {records} records\n\n"
            ));
            let mut bufs: Vec<Option<Vec<u8>>> = Vec::new();
            for r in 0..records {
                bufs.push(pm.read_bytes(addr + r as u64 * stride, length));
            }
            out.push_str(" offset  type ");
            for r in 0..records {
                out.push_str(&format!("  {:>14}", format!("record {r}")));
            }
            out.push('\n');
            out.push_str(&"─".repeat(15 + records * 16));
            out.push('\n');

            let mut off = 0usize;
            while off + 4 <= length {
                for (label, as_float) in [("f32", true), ("u32", false)] {
                    out.push_str(&format!(" +0x{off:<4X}  {label} "));
                    for b in bufs.iter() {
                        let cell = match b {
                            Some(buf) if off + 4 <= buf.len() => {
                                let raw: [u8; 4] = buf[off..off + 4].try_into().unwrap();
                                if as_float {
                                    let f = f32::from_le_bytes(raw);
                                    if f.is_finite() && f.abs() < 1.0e9 {
                                        format!("{f:.2}")
                                    } else {
                                        "-".into()
                                    }
                                } else {
                                    format!("{}", u32::from_le_bytes(raw))
                                }
                            }
                            _ => "??".into(),
                        };
                        out.push_str(&format!("  {cell:>14}"));
                    }
                    out.push('\n');
                }
                off += 4;
            }
        }
    }
    out
}

// ---------------------------------------------------------------- references

// ---------------------------------------------------------------------------
// Per-player unit registries
// ---------------------------------------------------------------------------

/// Byte offsets inside a unit-manager object. Established by hand; see
/// `docs/retold-findings.md` for how each was confirmed.
mod mgr {
    /// u32 player number. 0 is Gaia/nature, 1..N are the real players.
    pub const PLAYER: u64 = 0x00;
    /// u32 count of units this player owns, and the capacity beside it.
    pub const UNIT_COUNT: u64 = 0x20;
    /// The registry vector: {u32 entries, i32 -1, u32 capacity, u32 pad, ptr}.
    pub const REGISTRY_ENTRIES: u64 = 0x28;
    pub const REGISTRY_CAPACITY: u64 = 0x30;
    pub const REGISTRY_PTR: u64 = 0x38;
    /// A second registry of the same size follows immediately.
    pub const REGISTRY2_ENTRIES: u64 = 0x40;
}

/// Bytes per registry entry: `{ptr, u32 size, u32 capacity}`.
pub const REGISTRY_ENTRY_STRIDE: u64 = 0x10;
/// Offset of the count within an entry.
pub const REGISTRY_ENTRY_SIZE: u64 = 0x8;
/// Highest plausible player number, used to reject coincidental matches.
const MAX_PLAYER_NUMBER: u32 = 11;

/// One player's unit manager: the object owning that player's unit registry.
#[derive(Debug, Clone, PartialEq)]
pub struct UnitManager {
    pub address: u64,
    /// From `+0x0`. 0 is Gaia/nature.
    pub player: u32,
    /// From `+0x20` — total units this player owns.
    pub unit_count: u32,
    /// The proto-indexed registry: entry *i* counts units of proto *i*.
    pub registry: u64,
}

/// Find every player's unit manager.
///
/// Anchored on structure rather than on a pointer path. Four separate pointer
/// chains into this data have been found and every one broke on the next
/// process, because the routes ran through registration slots whose index is
/// not part of any type. The manager, by contrast, describes itself: three
/// copies of the registry size around a `-1` sentinel, a player number small
/// enough to be a player number, and a registry whose entry *i* really does
/// contain units of proto *i*. Nothing else in memory does all of that at once.
///
/// `registry_entries` is the game's proto count (5246 on build 100.19.17020.0).
/// It is a property of the game's data files, so it survives a match, a restart
/// and a heap teardown — but not necessarily a patch that adds unit types.
pub fn find_unit_managers(
    pm: &dyn MemSource,
    registry_entries: u32,
    progress: &mut dyn FnMut(u64),
) -> Vec<UnitManager> {
    let needle = unit_manager_needle(registry_entries);
    let hits = first_scan(pm, ScanType::U64, needle as f64, 0.0, true, progress);

    let mut out: Vec<UnitManager> =
        hits.iter().filter_map(|&hit| validate_unit_manager(pm, hit, registry_entries)).collect();
    out.sort_by_key(|m| (m.player, std::cmp::Reverse(m.unit_count), m.address));
    out
}

/// The u64 needle a manager sweep anchors on: the registry vector's first two
/// words, `{entries, -1}`, read as one aligned value. Suitable as an extra
/// target for any aligned-slot sweep (`find_ptr_slots_parallel`).
pub fn unit_manager_needle(registry_entries: u32) -> u64 {
    ((0xFFFF_FFFFu64) << 32) | registry_entries as u64
}

/// Validate one needle hit (the address WHERE `{entries, -1}` was found) as a
/// unit manager. Everything that makes the structural anchor trustworthy
/// lives here: player number in range, capacity and second registry agreeing
/// on the size, and the registry positively proto-indexed.
pub fn validate_unit_manager(
    pm: &dyn MemSource,
    hit: u64,
    registry_entries: u32,
) -> Option<UnitManager> {
    let address = hit.checked_sub(mgr::REGISTRY_ENTRIES)?;

    let player = pm.read_u32(address + mgr::PLAYER)?;
    if player > MAX_PLAYER_NUMBER {
        return None;
    }
    // Both the capacity and the second registry must agree on the size. A
    // stray {entries, -1} pair in unrelated data will not.
    if pm.read_u32(address + mgr::REGISTRY_CAPACITY) != Some(registry_entries)
        || pm.read_u32(address + mgr::REGISTRY2_ENTRIES) != Some(registry_entries)
    {
        return None;
    }
    let registry = pm.read_u64(address + mgr::REGISTRY_PTR)?;
    let unit_count = pm.read_u32(address + mgr::UNIT_COUNT)?;
    if unit_count > MAX_ENTRY_UNITS {
        return None;
    }

    if !registry_holds_matching_protos(pm, registry, registry_entries) {
        return None;
    }
    Some(UnitManager { address, player, unit_count, registry })
}

/// No player can plausibly own this many units of one type; a larger entry
/// means the memory is not a registry.
const MAX_ENTRY_UNITS: u32 = 65_535;

/// Confirm a registry really is proto-indexed, by checking that populated
/// entries contain units whose own proto ID equals the entry's index.
///
/// This is what distinguishes a unit registry from the thousands of other
/// vectors in memory sized to the proto count. The size agreement alone is not
/// enough — an early version accepted a block of unrelated data as "player 7"
/// with four billion units, because its element pointer was unreadable and the
/// check treated "could not verify" as "nothing to verify".
///
/// So the rules are: a malformed entry rejects outright; a populated entry
/// whose elements disagree with the index rejects outright; an entry that
/// cannot be read is skipped without either accepting or rejecting; and a
/// registry is accepted only if at least one entry was positively verified or
/// the whole thing is genuinely empty (a real player who owns nothing).
fn registry_holds_matching_protos(pm: &dyn MemSource, registry: u64, entries: u32) -> bool {
    if registry == 0 {
        return false;
    }
    // Concrete protos live at low indices; reading the first chunk in one go
    // avoids thousands of round trips.
    let probe = (entries as u64).min(1024) * REGISTRY_ENTRY_STRIDE;
    let Some(buf) = pm.read_bytes(registry, probe as usize) else { return false };

    let mut verified = false;
    let mut populated = false;
    for index in 0..(buf.len() as u64 / REGISTRY_ENTRY_STRIDE) {
        let at = (index * REGISTRY_ENTRY_STRIDE) as usize;
        let elements = u64::from_le_bytes(buf[at..at + 8].try_into().unwrap());
        let size = u32::from_le_bytes(buf[at + 8..at + 12].try_into().unwrap());
        let capacity = u32::from_le_bytes(buf[at + 12..at + 16].try_into().unwrap());

        if elements == 0 {
            // A null vector must be entirely zeroed.
            if size != 0 || capacity != 0 {
                return false;
            }
            continue;
        }
        if size > MAX_ENTRY_UNITS || capacity < size || capacity > MAX_ENTRY_UNITS {
            return false;
        }
        if size == 0 {
            continue; // allocated but drained — legitimate, nothing to verify
        }
        populated = true;
        let (Some(first), ..) = (pm.read_u64(elements), ()) else { continue };
        let Some(proto) = pm.read_u32(first + 4) else { continue };
        if proto as u64 != index {
            return false;
        }
        verified = true;
    }
    verified || !populated
}

/// Number of units of `proto` this player owns: a single `u32` read.
pub fn unit_count_for_proto(pm: &dyn MemSource, m: &UnitManager, proto: u32) -> Option<u32> {
    pm.read_u32(m.registry + proto as u64 * REGISTRY_ENTRY_STRIDE + REGISTRY_ENTRY_SIZE)
}

/// The unit HANDLES behind one registry entry: the entry's element array
/// holds `size` pointers to the game's unit records, whose `+0x0` is the
/// unit id (docs/retold-findings.md, "Unit lists by type"). `None` when the
/// entry or its array will not read, or the size is past `cap` — a size
/// that large is a registry that did not resolve, not a real list.
pub fn unit_handles_for_proto(pm: &dyn MemSource, m: &UnitManager, proto: u32, cap: u32) -> Option<Vec<u64>> {
    let entry = m.registry + proto as u64 * REGISTRY_ENTRY_STRIDE;
    let size = pm.read_u32(entry + REGISTRY_ENTRY_SIZE)?;
    if size > cap {
        return None;
    }
    if size == 0 {
        return Some(Vec::new());
    }
    let array = pm.read_u64(entry).filter(|p| *p != 0)?;
    (0..size as u64).map(|k| pm.read_u64(array + k * 8).filter(|p| *p != 0)).collect()
}

/// Cheap per-poll liveness probe for a cached manager: the `{entries, -1}`
/// anchor and the player number must both still read as they did when the
/// manager was found. After a world teardown the memory usually stays
/// readable, so "the read succeeded" proves nothing — the VALUES have to
/// agree (the same reasoning as the vtable check on cached records).
pub fn unit_manager_alive(pm: &dyn MemSource, m: &UnitManager, registry_entries: u32) -> bool {
    pm.read_u64(m.address + mgr::REGISTRY_ENTRIES) == Some(unit_manager_needle(registry_entries))
        && pm.read_u32(m.address + mgr::PLAYER) == Some(m.player)
        && pm.read_u64(m.address + mgr::REGISTRY_PTR) == Some(m.registry)
}

/// Every populated entry as `(proto, count)`, cheapest as one bulk read.
pub fn registry_breakdown(
    pm: &dyn MemSource,
    m: &UnitManager,
    registry_entries: u32,
) -> Vec<(u32, u32)> {
    let len = registry_entries as usize * REGISTRY_ENTRY_STRIDE as usize;
    let Some(buf) = pm.read_bytes(m.registry, len) else { return Vec::new() };
    let mut out = Vec::new();
    for index in 0..registry_entries as usize {
        let at = index * REGISTRY_ENTRY_STRIDE as usize;
        let elements = u64::from_le_bytes(buf[at..at + 8].try_into().unwrap());
        let size = u32::from_le_bytes(buf[at + 8..at + 12].try_into().unwrap());
        if elements != 0 && size > 0 {
            out.push((index as u32, size));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Differential ("what changed") scanning
// ---------------------------------------------------------------------------

/// A record of *where* a value was, so a later pass can ask what changed.
///
/// Exists because exact-value scanning cannot find small numbers. An age, a
/// tier, a tech level — anything stored as a single digit — matches tens of
/// millions of addresses, so the first scan hits the candidate cap and stops
/// early, keeping whichever addresses it happened to reach first. Refining that
/// set narrows something that may never have contained the answer, and it looks
/// exactly like a successful hunt.
///
/// The fix is to never materialise "everywhere holding 2". Pass one marks those
/// locations in a bitmap — one bit per aligned slot, so the cost is fixed at
/// memory-size/32 regardless of how common the value is — and pass two keeps
/// only the marked locations that now hold the *new* value. What survives is
/// the set that made the transition, which is small.
#[derive(Debug, Clone, PartialEq)]
pub struct TransitionSnapshot {
    /// `(base, size, first bit index)` per region, in address order.
    regions: Vec<(u64, usize, u64)>,
    /// Bytes per slot — the scan type's alignment. Both passes must agree.
    granularity: usize,
    /// One bit per slot across all regions.
    bits: Vec<u8>,
    /// The value pass one looked for, kept so pass two can report it back.
    pub from_value: f64,
}

const TRANSITION_MAGIC: &[u8; 4] = b"OBTR";

impl TransitionSnapshot {
    pub fn marked(&self) -> u64 {
        self.bits.iter().map(|b| b.count_ones() as u64).sum()
    }

    fn bit_index(&self, addr: u64) -> Option<u64> {
        // Regions are in address order, so a binary search finds the owner.
        let i = self
            .regions
            .partition_point(|&(base, _, _)| base <= addr)
            .checked_sub(1)?;
        let (base, size, first) = self.regions[i];
        let delta = addr.checked_sub(base)?;
        if delta as usize >= size || delta as usize % self.granularity != 0 {
            return None;
        }
        Some(first + delta / self.granularity as u64)
    }

    fn set(&mut self, addr: u64) {
        if let Some(idx) = self.bit_index(addr) {
            let (byte, bit) = ((idx / 8) as usize, (idx % 8) as u8);
            if byte < self.bits.len() {
                self.bits[byte] |= 1 << bit;
            }
        }
    }

    fn is_set(&self, addr: u64) -> bool {
        match self.bit_index(addr) {
            Some(idx) => {
                let (byte, bit) = ((idx / 8) as usize, (idx % 8) as u8);
                byte < self.bits.len() && self.bits[byte] & (1 << bit) != 0
            }
            None => false,
        }
    }

    pub fn save(&self, path: &str) -> Result<(), String> {
        let mut out = Vec::with_capacity(self.bits.len() + 64 + self.regions.len() * 24);
        out.extend_from_slice(TRANSITION_MAGIC);
        out.extend_from_slice(&1u32.to_le_bytes());
        out.extend_from_slice(&(self.granularity as u32).to_le_bytes());
        out.extend_from_slice(&self.from_value.to_le_bytes());
        out.extend_from_slice(&(self.regions.len() as u64).to_le_bytes());
        for &(base, size, first) in &self.regions {
            out.extend_from_slice(&base.to_le_bytes());
            out.extend_from_slice(&(size as u64).to_le_bytes());
            out.extend_from_slice(&first.to_le_bytes());
        }
        out.extend_from_slice(&(self.bits.len() as u64).to_le_bytes());
        out.extend_from_slice(&self.bits);
        std::fs::write(path, out).map_err(|e| format!("could not write {path}: {e}"))
    }

    pub fn load(path: &str) -> Result<Self, String> {
        let b = std::fs::read(path).map_err(|e| format!("could not read {path}: {e}"))?;
        let need = |at: usize, n: usize| -> Result<(), String> {
            if b.len() < at + n { Err(format!("{path} is truncated")) } else { Ok(()) }
        };
        // Identify the file before measuring it: a short *foreign* file should
        // be reported as foreign, not as a truncated snapshot.
        if b.len() < 4 || &b[0..4] != TRANSITION_MAGIC {
            return Err(format!("{path} is not a transition snapshot"));
        }
        need(0, 28)?;
        let granularity = u32::from_le_bytes(b[8..12].try_into().unwrap()) as usize;
        let from_value = f64::from_le_bytes(b[12..20].try_into().unwrap());
        let count = u64::from_le_bytes(b[20..28].try_into().unwrap()) as usize;
        let mut at = 28;
        need(at, count * 24)?;
        let mut regions = Vec::with_capacity(count);
        for _ in 0..count {
            let base = u64::from_le_bytes(b[at..at + 8].try_into().unwrap());
            let size = u64::from_le_bytes(b[at + 8..at + 16].try_into().unwrap()) as usize;
            let first = u64::from_le_bytes(b[at + 16..at + 24].try_into().unwrap());
            regions.push((base, size, first));
            at += 24;
        }
        need(at, 8)?;
        let bits_len = u64::from_le_bytes(b[at..at + 8].try_into().unwrap()) as usize;
        at += 8;
        need(at, bits_len)?;
        Ok(TransitionSnapshot {
            regions,
            granularity,
            bits: b[at..at + bits_len].to_vec(),
            from_value,
        })
    }
}

/// Pass one: mark every aligned slot currently holding `value`.
pub fn capture_transition(
    pm: &dyn MemSource,
    ty: ScanType,
    value: f64,
    tolerance: f64,
    progress: &mut dyn FnMut(u64),
) -> TransitionSnapshot {
    let granularity = ty.align();
    let mut regions: Vec<(u64, usize, u64)> = Vec::new();
    let mut next_bit = 0u64;
    let mut raw = pm.readable_regions();
    raw.sort_by_key(|r| r.base);
    for r in &raw {
        regions.push((r.base, r.size, next_bit));
        next_bit += (r.size / granularity) as u64;
    }

    let mut snap = TransitionSnapshot {
        regions,
        granularity,
        bits: vec![0u8; (next_bit as usize).div_ceil(8)],
        from_value: value,
    };

    let width = ty.width();
    let mut scanned = 0u64;
    for region in &raw {
        pm.for_each_chunk(region, CHUNK, width, &mut |addr, buf| {
            let mut off = 0usize;
            while off + width <= buf.len() {
                if ty.matches(&buf[off..], value, tolerance) {
                    snap.set(addr + off as u64);
                }
                off += granularity;
            }
            scanned += buf.len() as u64;
            progress(scanned);
        });
    }
    snap
}

/// Pass two: of the slots marked before, keep those now holding `value`.
pub fn match_transition(
    pm: &dyn MemSource,
    snap: &TransitionSnapshot,
    ty: ScanType,
    value: f64,
    tolerance: f64,
    progress: &mut dyn FnMut(u64),
) -> Vec<u64> {
    let width = ty.width();
    let granularity = snap.granularity;
    let mut out = Vec::new();
    let mut scanned = 0u64;
    for region in pm.readable_regions() {
        pm.for_each_chunk(&region, CHUNK, width, &mut |addr, buf| {
            let mut off = 0usize;
            while off + width <= buf.len() {
                let at = addr + off as u64;
                if ty.matches(&buf[off..], value, tolerance) && snap.is_set(at) {
                    out.push(at);
                }
                off += granularity;
            }
            scanned += buf.len() as u64;
            progress(scanned);
        });
    }
    out.sort_unstable();
    out.dedup();
    out
}

/// A table of unit managers indexed by player number.
///
/// The game keeps one of these per *world state*: the true simulation, plus one
/// per player holding only what that player has seen. Each world has its own
/// object instances, so a single unit exists as several distinct objects.
#[derive(Debug, Clone, PartialEq)]
pub struct ManagerTable {
    /// Address of slot 0 (player 0 / Gaia).
    pub base: u64,
    /// `(player number, manager index)` in slot order.
    pub slots: Vec<(u32, usize)>,
}

/// Group managers into the tables that hold them.
///
/// Without this the caller sees a flat list of managers with several per player
/// and no way to tell which is authoritative. The tables are found by sweeping
/// for 8-byte slots pointing at any known manager and keeping runs of adjacent
/// slots — the same "adjacent slots mean an array" reasoning used elsewhere,
/// but anchored on objects already validated rather than on raw addresses.
pub fn group_managers_into_tables(
    pm: &dyn MemSource,
    managers: &[UnitManager],
    progress: &mut dyn FnMut(u64),
) -> Vec<ManagerTable> {
    use std::collections::HashMap;
    let index_of: HashMap<u64, usize> =
        managers.iter().enumerate().map(|(i, m)| (m.address, i)).collect();

    let mut slots: Vec<(u64, usize)> = Vec::new();
    let mut scanned: u64 = 0;
    for region in pm.readable_regions() {
        pm.for_each_chunk(&region, CHUNK, 8, &mut |addr, buf| {
            let mut off = 0usize;
            while off + 8 <= buf.len() {
                let v = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                if v != 0 {
                    if let Some(&i) = index_of.get(&v) {
                        slots.push((addr + off as u64, i));
                    }
                }
                off += 8;
            }
            scanned += buf.len() as u64;
            progress(scanned);
        });
    }
    slots.sort_unstable();
    slots.dedup();

    // Adjacent slots form one table; the slot's distance from the table base is
    // the player number, which the manager itself independently reports. Where
    // the two disagree the run is not a player-indexed table, so it is dropped.
    let mut tables: Vec<ManagerTable> = Vec::new();
    let mut i = 0;
    while i < slots.len() {
        let mut j = i;
        while j + 1 < slots.len() && slots[j + 1].0 == slots[j].0 + 8 {
            j += 1;
        }
        if j > i {
            let base = slots[i].0;
            let entries: Vec<(u32, usize)> = slots[i..=j]
                .iter()
                .map(|&(slot, idx)| (((slot - base) / 8) as u32, idx))
                .collect();
            if entries.iter().all(|&(pos, idx)| managers[idx].player == pos) {
                tables.push(ManagerTable { base, slots: entries });
            }
        }
        i = j + 1;
    }
    tables
}

/// One 8-byte slot holding a pointer at, or just before, an address.
#[derive(Debug, Clone, PartialEq)]
pub struct RefHit {
    pub slot: u64,
    /// How far *into* the pointed-at object the address sits. 0 means the
    /// pointer targets it exactly.
    pub delta: u64,
}

/// Find every 8-byte slot pointing at `target`, or up to `window` bytes before.
///
/// This is the primitive [`pointer_paths`] uses internally, exposed on its own
/// because automatic breadth-first search cannot always find a real chain: the
/// fan-out per level is large enough that any cap risks pruning the true path,
/// and it fails silently when it does. Walking the levels by hand — looking at
/// what each parent actually *is* before choosing which to follow — is slower
/// but never discards the answer without saying so.
///
/// A non-zero delta is the normal case rather than a failure: code holds a
/// pointer to an object's base while the field of interest sits inside it.
pub fn find_refs(
    pm: &dyn MemSource,
    target: u64,
    window: u64,
    progress: &mut dyn FnMut(u64),
) -> Vec<RefHit> {
    let mut out: Vec<RefHit> = Vec::new();
    let mut scanned: u64 = 0;
    for region in pm.readable_regions() {
        pm.for_each_chunk(&region, CHUNK, 8, &mut |addr, buf| {
            let mut off = 0usize;
            while off + 8 <= buf.len() {
                let v = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                if v != 0 && v <= target && target - v <= window {
                    out.push(RefHit { slot: addr + off as u64, delta: target - v });
                }
                off += 8;
            }
            scanned += buf.len() as u64;
            progress(scanned);
        });
    }
    // Closest first: a pointer landing on (or just before) the target is a
    // structural link; one landing a kilobyte away is usually a neighbour.
    out.sort_unstable_by_key(|r| (r.delta, r.slot));
    out.dedup();
    out
}

/// Find every aligned 8-byte slot holding exactly one of `targets`, in a
/// single pass over all readable regions fanned out across worker threads.
/// `result[i]` holds the slots for `targets[i]`, sorted and de-duplicated.
///
/// This is the launch-latency path: the live helper resolves player records by
/// sweeping for vtable values, and how fast that finishes is how soon the
/// overlay shows numbers. [`find_refs`] walks the same memory single-threaded
/// with a delta window and progress reporting, which calibration wants; the
/// live path only ever needs exact hits, and needs them fast.
pub fn find_ptr_slots_parallel(pm: &dyn MemSource, targets: &[u64]) -> Vec<Vec<u64>> {
    use std::sync::atomic::{AtomicUsize, Ordering};

    if targets.is_empty() {
        return Vec::new();
    }

    // Tile the regions so one multi-GB heap region does not serialize the
    // sweep. Tiles and chunk steps are 8-aligned (region bases are page
    // aligned), so aligned slots never straddle a boundary and chunks need no
    // overlap.
    const TILE: usize = 64 * 1024 * 1024;
    let mut tiles: Vec<Region> = Vec::new();
    for region in pm.readable_regions() {
        let mut off = 0usize;
        while off < region.size {
            let len = TILE.min(region.size - off);
            tiles.push(Region { base: region.base + off as u64, size: len, ..region });
            off += len;
        }
    }

    let next = AtomicUsize::new(0);
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .min(16)
        .min(tiles.len().max(1));

    let mut per_target: Vec<Vec<u64>> = vec![Vec::new(); targets.len()];
    std::thread::scope(|s| {
        let handles: Vec<_> = (0..workers)
            .map(|_| {
                let next = &next;
                let tiles = &tiles;
                s.spawn(move || {
                    let mut local: Vec<Vec<u64>> = vec![Vec::new(); targets.len()];
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        let Some(tile) = tiles.get(i) else { break };
                        pm.for_each_chunk(tile, CHUNK, 0, &mut |addr, buf| {
                            let mut off = 0usize;
                            while off + 8 <= buf.len() {
                                let v = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                                for (t, out) in targets.iter().zip(local.iter_mut()) {
                                    if v == *t {
                                        out.push(addr + off as u64);
                                    }
                                }
                                off += 8;
                            }
                        });
                    }
                    local
                })
            })
            .collect();
        for h in handles {
            if let Ok(local) = h.join() {
                for (dst, src) in per_target.iter_mut().zip(local) {
                    dst.extend(src);
                }
            }
        }
    });

    for slots in &mut per_target {
        slots.sort_unstable();
        slots.dedup();
    }
    per_target
}

// -------------------------------------------------------- forward path find

/// A path from a module static down to a target address.
#[derive(Debug, Clone, PartialEq)]
pub struct StaticPath {
    pub static_addr: u64,
    pub module_offset: u64,
    /// Ready for a config's `chains[].offsets`, resolving static → target.
    pub offsets: Vec<u64>,
    pub depth: usize,
}

/// Is `v` a plausible pointer into the target's own committed memory?
fn points_into_sorted(ranges: &[(u64, u64)], v: u64) -> bool {
    if v < 0x1_0000 {
        return false;
    }
    ranges
        .binary_search_by(|&(lo, hi)| {
            if v < lo {
                std::cmp::Ordering::Greater
            } else if v >= hi {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Equal
            }
        })
        .is_ok()
}

/// Search *forward* from module statics until reaching `target`.
///
/// [`pointer_paths`] walks backwards, which is the natural direction but fails
/// on hub objects: a game singleton can have dozens of referrers and each of
/// those dozens more, so any per-level cap prunes the real path and the search
/// reports "not found" for something plainly reachable.
///
/// Forward search inverts the asymmetry. Statics holding heap pointers number
/// in the thousands, and each object emits only as many pointers as fit in
/// `node_window` — so breadth stays manageable and the first path found is
/// also among the shortest, which is what a durable config wants.
///
/// `node_window` bounds how deep into each object we look for outgoing
/// pointers; a field beyond it is invisible, so widen it if a known link is
/// being missed.
pub fn find_path_from_static(
    pm: &dyn MemSource,
    target: u64,
    max_depth: usize,
    node_window: usize,
    max_nodes: usize,
    max_results: usize,
    progress: &mut dyn FnMut(usize, usize, usize),
) -> Vec<StaticPath> {
    let regions = pm.readable_regions();
    let mut ranges: Vec<(u64, u64)> =
        regions.iter().map(|r| (r.base, r.base + r.size as u64)).collect();
    ranges.sort_unstable();

    let module_lo = pm.module_base();
    let module_hi = module_lo + pm.module_size();

    struct Node {
        addr: u64,
        parent: Option<usize>,
        /// Offset within the parent object where this node's pointer was read.
        off: u64,
        static_addr: u64,
    }

    let mut nodes: Vec<Node> = Vec::new();
    let mut visited: std::collections::HashSet<u64> = std::collections::HashSet::new();
    let mut out: Vec<StaticPath> = Vec::new();

    // Roots: statics in the main module image holding a pointer into memory.
    for region in regions.iter().filter(|r| r.is_image) {
        if region.base < module_lo || region.base >= module_hi {
            continue;
        }
        pm.for_each_chunk(region, CHUNK, 8, &mut |addr, buf| {
            let mut off = 0usize;
            while off + 8 <= buf.len() {
                let v = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                if points_into_sorted(&ranges, v) && visited.insert(v) && nodes.len() < max_nodes {
                    nodes.push(Node { addr: v, parent: None, off: 0, static_addr: addr + off as u64 });
                }
                off += 8;
            }
        });
    }

    let build = |idx: usize, final_off: u64, nodes: &Vec<Node>| -> StaticPath {
        let mut chain: Vec<u64> = vec![final_off];
        let mut cur = idx;
        let mut depth = 1;
        while let Some(p) = nodes[cur].parent {
            chain.push(nodes[cur].off);
            cur = p;
            depth += 1;
        }
        chain.push(0); // the static's own dereference
        chain.reverse();
        StaticPath {
            static_addr: nodes[cur].static_addr,
            module_offset: nodes[cur].static_addr - module_lo,
            offsets: chain,
            depth,
        }
    };

    let mut level_start = 0usize;
    for depth in 0..max_depth {
        let level_end = nodes.len();
        if level_start >= level_end {
            break;
        }
        progress(depth, level_end - level_start, out.len());
        for i in level_start..level_end {
            let addr = nodes[i].addr;
            let Some(buf) = pm.read_bytes(addr, node_window) else { continue };
            let mut off = 0usize;
            while off + 8 <= buf.len() {
                let v = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                if v == target {
                    out.push(build(i, off as u64, &nodes));
                    if out.len() >= max_results {
                        return out;
                    }
                } else if points_into_sorted(&ranges, v)
                    && nodes.len() < max_nodes
                    && visited.insert(v)
                {
                    nodes.push(Node { addr: v, parent: Some(i), off: off as u64, static_addr: 0 });
                }
                off += 8;
            }
        }
        level_start = level_end;
    }
    // Shortest chains first — they survive patches better and are easier to check.
    out.sort_by_key(|p| (p.offsets.len(), p.module_offset));
    out
}

// ------------------------------------------------------- pointer-table find

/// A candidate pointer table, inferred from slots pointing at two records the
/// operator already confirmed.
#[derive(Debug, Clone, PartialEq)]
pub struct ArrayCandidate {
    /// Address of the slot pointing (nearest) at the first given record.
    pub slot_a: u64,
    /// Address of the slot pointing at the second given record.
    pub slot_b: u64,
    /// `|slot_b - slot_a|` — the table's slot stride if the records are in
    /// adjacent seats, or a multiple of it if not.
    pub spacing: u64,
    /// How far *before* each given address the pointers land. Zero means they
    /// point at the record itself; non-zero means they point at a containing
    /// wrapper, and becomes the config's `recordOffset`.
    pub delta: u64,
}

/// Find the pointer table linking two separately allocated records.
///
/// This is the step that replaces "compute the stride by subtraction" when
/// subtraction gives nonsense (records hundreds of MB apart are not in an
/// array; they are separate allocations reached through a table of pointers).
///
/// The operator confirms two records — usually the same field for two
/// different players — and this sweeps memory for 8-byte values pointing at
/// (or up to `max_delta` before) each. A pair of hits with the *same* delta,
/// sitting within `max_span` of each other, is how a `players[i]` /
/// `players[j]` slot pair looks. Same delta matters: both slots point at the
/// same kind of object, so an offset into it must agree.
pub fn find_pointer_tables(
    pm: &dyn MemSource,
    rec_a: u64,
    rec_b: u64,
    max_delta: u64,
    max_span: u64,
    progress: &mut dyn FnMut(u64),
) -> Vec<ArrayCandidate> {
    let mut hits_a: Vec<(u64, u64)> = Vec::new(); // (slot addr, delta)
    let mut hits_b: Vec<(u64, u64)> = Vec::new();
    let mut scanned: u64 = 0;

    for region in pm.readable_regions() {
        pm.for_each_chunk(&region, CHUNK, 8, &mut |addr, buf| {
            let mut off = 0usize;
            while off + 8 <= buf.len() {
                let v = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                if v != 0 {
                    if v <= rec_a && rec_a - v <= max_delta {
                        hits_a.push((addr + off as u64, rec_a - v));
                    }
                    if v <= rec_b && rec_b - v <= max_delta {
                        hits_b.push((addr + off as u64, rec_b - v));
                    }
                }
                off += 8;
            }
            scanned += buf.len() as u64;
            progress(scanned);
        });
    }

    // Overlapping chunks can report the same slot twice.
    hits_a.sort_unstable();
    hits_a.dedup();
    hits_b.sort_unstable();
    hits_b.dedup();

    let mut out: Vec<ArrayCandidate> = Vec::new();
    for &(sa, da) in &hits_a {
        for &(sb, db) in &hits_b {
            if da != db || sa == sb {
                continue;
            }
            let spacing = sa.abs_diff(sb);
            if spacing == 0 || spacing > max_span || spacing % 8 != 0 {
                continue;
            }
            out.push(ArrayCandidate { slot_a: sa, slot_b: sb, spacing, delta: da });
        }
    }
    // Tightest table first: small spacing and small delta are both signs of a
    // real slot pair rather than two coincidental copies of the pointers.
    out.sort_by_key(|c| (c.spacing, c.delta, c.slot_a));
    out
}

// ---------------------------------------------------------- pointer paths

/// One hop in a discovered pointer path: `[addr] + offset` lands on the next
/// hop (or on the final target).
#[derive(Debug, Clone, PartialEq)]
pub struct PtrNode {
    pub addr: u64,
    pub offset: u64,
    pub parent: Option<usize>,
}

/// A complete path from a module static down to the target.
#[derive(Debug, Clone, PartialEq)]
pub struct PtrPath {
    pub static_addr: u64,
    pub module_offset: u64,
    /// Ready for a config's `chains[].offsets`.
    pub offsets: Vec<u64>,
    pub depth: usize,
}

/// Turn a discovered path into `PointerChain` offsets.
///
/// Chain semantics are "add offset, then dereference", while a discovered hop
/// is "dereference, then add offset" — so the emitted list is shifted by one:
/// a leading `0`, each hop's offset walking from the static toward the target,
/// and the final offset applied without a dereference.
pub fn chain_offsets(path_from_static: &[PtrNode]) -> Vec<u64> {
    let mut offsets = vec![0u64];
    for node in path_from_static {
        offsets.push(node.offset);
    }
    offsets
}

/// Breadth cap per search level. Without it a popular value fans out
/// combinatorially and the search never finishes.
const MAX_NODES_PER_LEVEL: usize = 96;

/// Find paths from a module static to `target`, breadth-first.
///
/// This is a pointer scan for the address. It deliberately
/// picks nothing: every path found is reported, nearest hop first, because
/// some are real structural links and others are two unrelated allocations
/// that happen to sit near each other this session. Telling them apart means
/// restarting the game and re-running — which only the operator can do.
pub fn pointer_paths(
    pm: &dyn MemSource,
    target: u64,
    max_depth: usize,
    max_offset: u64,
    max_results: usize,
    progress: &mut dyn FnMut(usize, usize),
) -> Vec<PtrPath> {
    let regions: Vec<_> = pm.readable_regions();
    let module_lo = pm.module_base();
    let module_hi = pm.module_base() + pm.module_size();

    let mut nodes: Vec<PtrNode> = Vec::new();
    let mut frontier: Vec<(u64, Option<usize>)> = vec![(target, None)];
    let mut paths: Vec<PtrPath> = Vec::new();

    let build_path = |node: &PtrNode, nodes: &Vec<PtrNode>| -> Vec<PtrNode> {
        let mut path = vec![node.clone()];
        let mut cursor = node.parent;
        while let Some(idx) = cursor {
            path.push(nodes[idx].clone());
            cursor = nodes[idx].parent;
        }
        path
    };

    for depth in 0..max_depth {
        let wanted = frontier.clone();
        let mut found: Vec<PtrNode> = Vec::new();

        for region in &regions {
            pm.for_each_chunk(region, CHUNK, 8, &mut |addr, buf| {
                let mut off = 0usize;
                while off + 8 <= buf.len() {
                    let v = u64::from_le_bytes(buf[off..off + 8].try_into().unwrap());
                    if v != 0 {
                        for (t, parent) in &wanted {
                            if v <= *t && t - v <= max_offset {
                                found.push(PtrNode {
                                    addr: addr + off as u64,
                                    offset: t - v,
                                    parent: *parent,
                                });
                                break;
                            }
                        }
                    }
                    off += 8;
                }
            });
            if found.len() > MAX_NODES_PER_LEVEL * 32 {
                break; // pathological fan-out; what we have is plenty
            }
        }

        if found.is_empty() {
            break;
        }

        // Smallest offsets first: a pointer landing on (or just before) the
        // target is a real structural link, whereas one landing a couple of KB
        // away is usually two unrelated allocations that happen to sit near
        // each other on the heap.
        found.sort_by_key(|n| (n.offset, n.addr));

        for node in found.iter() {
            if node.addr >= module_lo && node.addr < module_hi {
                let path = build_path(node, &nodes);
                paths.push(PtrPath {
                    static_addr: node.addr,
                    module_offset: node.addr - module_lo,
                    offsets: chain_offsets(&path),
                    depth: depth + 1,
                });
                if paths.len() >= max_results {
                    return paths;
                }
            }
        }

        progress(depth + 1, paths.len());

        let base_index = nodes.len();
        let mut next = found;
        next.truncate(MAX_NODES_PER_LEVEL);
        nodes.extend(next.iter().cloned());
        frontier = next
            .iter()
            .enumerate()
            .map(|(i, n)| (n.addr, Some(base_index + i)))
            .collect();
    }

    paths
}

// ------------------------------------------------------------------- AOB

#[derive(Debug, Clone, PartialEq)]
pub struct AobCandidate {
    pub pattern: String,
    pub instr_offset: usize,
    pub disp_offset: usize,
    pub instr_len: usize,
    /// Absolute address of the instruction the pattern starts at.
    pub match_addr: u64,
}

/// Bytes of context kept before the 4-byte displacement. Covers the classic
/// x64 encodings that reference a global — `48 8B 05`, `48 8D 05`, `4C 8B 35`
/// and friends: REX prefix, opcode, ModRM.
const PRE_DISP: usize = 3;

/// How far before the static a referencing instruction may point. Code loads
/// the address of the enclosing global and then indexes into it, so the
/// reference typically sits a small, struct-sized distance earlier.
const MAX_REF_DELTA: u64 = 0x200;

/// Opcodes that carry a RIP-relative memory operand in the
/// `REX + opcode + ModRM(mod=00, rm=101) + disp32` form.
///
/// Shared by the candidate guard and the masking pass deliberately: when these
/// were two separate lists they drifted, and an opcode present in one but not
/// the other produced a pattern with an unmasked displacement in it.
fn is_rip_operand_opcode(op: u8) -> bool {
    matches!(
        op,
        0x8B | 0x8D | 0x89 | 0x88 | 0x8A | 0x63 | 0x85
            | 0x01 | 0x03 | 0x09 | 0x0B | 0x21 | 0x23 | 0x29 | 0x2B | 0x31 | 0x33 | 0x39 | 0x3B
    )
}

/// Mark every *relative* operand in `code[start..end]`, indexed from `start`.
///
/// An AOB is only worth more than a raw offset if it survives a rebuild, and
/// the bytes that reliably do not survive are the ones encoding a distance:
/// RIP-relative displacements and relative branch targets. Both appear
/// constantly in trailing context, so pinning them guarantees the pattern
/// breaks on the next patch while adding no real specificity.
///
/// An operand may be cut short by `end` — the visible part still moves, so
/// whatever is in range gets marked. Forms not recognised here are merely left
/// pinned, which costs patch-resilience rather than correctness.
fn mark_volatile_operands(
    code: &[u8],
    window_start: usize,
    scan_from: usize,
    end: usize,
    wild: &mut [bool],
) {
    let mut mark = |from: usize, to: usize, wild: &mut [bool]| {
        for k in from.max(window_start)..to.min(end) {
            wild[k - window_start] = true;
        }
    };
    let mut i = scan_from;
    while i < end {
        let b = code[i];
        // REX-prefixed RIP-relative memory operand: ModRM mod=00, rm=101.
        if (0x40..=0x4F).contains(&b) && i + 3 <= end {
            let op = code[i + 1];
            let modrm = code[i + 2];
            if is_rip_operand_opcode(op) && (modrm & 0xC7) == 0x05 {
                mark(i + 3, i + 7, wild);
                i += 7;
                continue;
            }
        }
        // call/jmp rel32.
        if b == 0xE8 || b == 0xE9 {
            mark(i + 1, i + 5, wild);
            i += 5;
            continue;
        }
        // jcc rel32.
        if b == 0x0F && i + 2 <= end && (0x80..=0x8F).contains(&code[i + 1]) {
            mark(i + 2, i + 6, wild);
            i += 6;
            continue;
        }
        // short jmp/jcc rel8.
        if b == 0xEB || (0x70..=0x7F).contains(&b) {
            mark(i + 1, i + 2, wild);
            i += 2;
            continue;
        }
        i += 1;
    }
}

/// Find RIP-relative references landing in `[lo, hi]` and turn each into a
/// wildcarded AOB, reporting which address each one targets.
///
/// We look for a 4-byte displacement `d` at position `p` where
/// `base + p + 4 + d` is in range, i.e. the displacement is the last field of
/// the instruction. That is true of the load/lea forms that reference globals;
/// instructions carrying an immediate after the displacement are missed, which
/// is acceptable since only one usable reference is needed.
pub fn build_rip_aobs_in_range(
    code: &[u8],
    base: u64,
    lo: u64,
    hi: u64,
    trailing: usize,
) -> Vec<(AobCandidate, u64)> {
    let mut out = Vec::new();
    if code.len() < PRE_DISP + 4 {
        return out;
    }
    let last = code.len() - 4;
    for p in PRE_DISP..=last {
        // The emitted parameters (dispOffset 3, instrLen 7) describe exactly
        // one encoding: REX + opcode + ModRM(mod=00, rm=101) + disp32. Demand
        // that whole shape. Without it the search "finds" any four bytes of
        // data that happen to arithmetic into range and emits a pattern that
        // is not an instruction at all — numerically resolvable, but pinned to
        // bytes with no reason to survive a patch.
        let rex = code[p - 3];
        let op = code[p - 2];
        let modrm = code[p - 1];
        if !(0x40..=0x4F).contains(&rex) || (modrm & 0xC7) != 0x05 || !is_rip_operand_opcode(op) {
            continue;
        }
        let disp = i32::from_le_bytes([code[p], code[p + 1], code[p + 2], code[p + 3]]);
        let next_instr = base.wrapping_add(p as u64).wrapping_add(4);
        let target = next_instr.wrapping_add(disp as i64 as u64);
        if target < lo || target > hi {
            continue;
        }
        let start = p - PRE_DISP;
        let end = (p + 4 + trailing).min(code.len());
        // Wildcard every byte a rebuild is going to move: this instruction's
        // displacement, and the displacement of any RIP-relative instruction
        // that falls in the trailing context. Pinning those buys no extra
        // specificity and guarantees the pattern breaks on the next patch.
        let mut wild = vec![false; end - start];
        for k in p..(p + 4).min(end) {
            wild[k - start] = true;
        }
        // Scan only the trailing context. `p + 4` is a real instruction
        // boundary (the primary instruction spans start..p+4), and the
        // primary's own opcode/ModRM bytes must stay literal — masking those
        // would leave a pattern that no longer identifies the instruction.
        mark_volatile_operands(code, start, p + 4, end, &mut wild);
        let mut tokens: Vec<String> = Vec::new();
        for (i, b) in code[start..end].iter().enumerate() {
            tokens.push(if wild[i] { "??".into() } else { format!("{b:02X}") });
        }
        out.push((
            AobCandidate {
                pattern: tokens.join(" "),
                instr_offset: 0,
                disp_offset: PRE_DISP,
                instr_len: PRE_DISP + 4,
                match_addr: base + start as u64,
            },
            target,
        ));
    }
    out
}

/// Anchor `static_addr` to instruction bytes, verifying the pattern is unique
/// in the module image before accepting it.
///
/// Returns the AOB plus the distance from what the code references to the
/// static actually wanted — the pointer search lands on `&global.field` while
/// the code loads `&global`, and that difference becomes the chain's first
/// offset.
///
/// Only executable image regions are searched. A four-byte sequence in *data*
/// can resolve into range by coincidence and would yield a unique-looking but
/// meaningless pattern.
pub fn find_unique_aob(
    pm: &dyn MemSource,
    static_addr: u64,
    note: &mut dyn FnMut(&str),
) -> Option<(AobCandidate, u64)> {
    let code: Vec<_> = pm
        .readable_regions()
        .into_iter()
        .filter(|r| r.is_image && r.executable)
        .filter(|r| r.base >= pm.module_base() && r.base < pm.module_base() + pm.module_size())
        .collect();
    let lo = static_addr.saturating_sub(MAX_REF_DELTA);

    // Masking volatile operands costs specificity, so allow more context than
    // would otherwise be needed before giving up on uniqueness.
    let mut best: Option<(AobCandidate, u64)> = None;
    for trailing in [5usize, 9, 16, 24, 32] {
        let mut all: Vec<(AobCandidate, u64)> = Vec::new();
        for region in &code {
            pm.for_each_chunk(region, CHUNK, 32, &mut |addr, buf| {
                all.extend(build_rip_aobs_in_range(buf, addr, lo, static_addr, trailing));
            });
        }
        // Nearest reference first: the closer it points, the likelier it is
        // the load of this very global rather than a neighbour.
        all.sort_by_key(|(_, target)| static_addr - *target);
        for (cand, target) in all {
            let delta = static_addr - target;
            // Candidates are ordered by delta, so once we reach one no closer
            // than the anchor we already hold, nothing later can improve it.
            if best.as_ref().is_some_and(|(_, b)| delta >= *b) {
                break;
            }
            let Ok(pattern) = crate::scan::parse_pattern(&cand.pattern) else { continue };
            if pm.scan_module(&pattern).len() == 1 {
                best = Some((cand, delta));
                break;
            }
        }
        // A direct reference cannot be bettered; anything else is anchored to a
        // neighbouring global and depends on the two staying the same distance
        // apart, so it is worth spending more context to avoid.
        if best.as_ref().is_some_and(|(_, d)| *d == 0) {
            break;
        }
        note(&format!(
            "{} after {trailing} trailing bytes; widening",
            match &best {
                Some((_, d)) => format!("best anchor so far is +0x{d:X} away"),
                None => "no unique pattern".to_string(),
            }
        ));
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::memsource::Region;

    struct Mock {
        base: u64,
        bytes: Vec<u8>,
    }

    impl MemSource for Mock {
        fn pid(&self) -> u32 {
            1
        }
        fn module_base(&self) -> u64 {
            self.base
        }
        fn module_size(&self) -> u64 {
            self.bytes.len() as u64
        }
        fn exe_path(&self) -> &str {
            "mock.exe"
        }
        fn describe(&self) -> String {
            "mock".into()
        }
        fn read_bytes(&self, addr: u64, len: usize) -> Option<Vec<u8>> {
            let off = addr.checked_sub(self.base)? as usize;
            self.bytes.get(off..off + len).map(|s| s.to_vec())
        }
        fn readable_regions(&self) -> Vec<Region> {
            vec![Region {
                base: self.base,
                size: self.bytes.len(),
                is_image: true,
                executable: true,
            }]
        }
    }

    /// Build an address space containing one unit manager, its registry, and
    /// the unit objects the registry points at. Laid out at fixed offsets from
    /// `base` so tests can reason about addresses directly.
    ///
    ///   base + 0x0000  manager
    ///   base + 0x1000  registry (`entries` * 0x10)
    ///   base + 0x9000  element array for the populated proto
    ///   base + 0x9100  one unit object
    fn manager_space(
        entries: u32,
        player: u32,
        unit_count: u32,
        proto: u32,
        elem_proto: u32,
    ) -> Mock {
        let base = 0x10_000u64;
        let mut b = vec![0u8; 0x10000];
        fn put32(b: &mut [u8], off: usize, v: u32) {
            b[off..off + 4].copy_from_slice(&v.to_le_bytes());
        }
        fn put64(b: &mut [u8], off: usize, v: u64) {
            b[off..off + 8].copy_from_slice(&v.to_le_bytes());
        }

        put32(&mut b, mgr::PLAYER as usize, player);
        put32(&mut b, mgr::UNIT_COUNT as usize, unit_count);
        put32(&mut b, mgr::REGISTRY_ENTRIES as usize, entries);
        put32(&mut b, (mgr::REGISTRY_ENTRIES + 4) as usize, 0xFFFF_FFFF);
        put32(&mut b, mgr::REGISTRY_CAPACITY as usize, entries);
        put64(&mut b, mgr::REGISTRY_PTR as usize, base + 0x1000);
        put32(&mut b, mgr::REGISTRY2_ENTRIES as usize, entries);
        put32(&mut b, (mgr::REGISTRY2_ENTRIES + 4) as usize, 0xFFFF_FFFF);

        // One populated registry entry.
        let entry = 0x1000 + proto as usize * REGISTRY_ENTRY_STRIDE as usize;
        put64(&mut b, entry, base + 0x9000);
        put32(&mut b, entry + 8, 1);
        put32(&mut b, entry + 12, 1);

        // Element array -> one unit whose own proto sits at +0x4.
        put64(&mut b, 0x9000, base + 0x9100);
        put32(&mut b, 0x9100, 4242);
        put32(&mut b, 0x9104, elem_proto);

        Mock { base, bytes: b }
    }

    #[test]
    fn finds_a_unit_manager_and_reads_counts() {
        let m = manager_space(256, 2, 7, 33, 33);
        let found = find_unit_managers(&m, 256, &mut |_| {});
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].player, 2);
        assert_eq!(found[0].unit_count, 7);
        assert_eq!(unit_count_for_proto(&m, &found[0], 33), Some(1));
        assert_eq!(unit_count_for_proto(&m, &found[0], 34), Some(0));
        assert_eq!(registry_breakdown(&m, &found[0], 256), vec![(33, 1)]);
    }

    #[test]
    fn rejects_a_registry_whose_units_have_the_wrong_proto() {
        // Entry 33 holding a proto-99 unit is not a proto-indexed registry.
        let m = manager_space(256, 2, 7, 33, 99);
        assert!(find_unit_managers(&m, 256, &mut |_| {}).is_empty());
    }

    #[test]
    fn rejects_an_absurd_entry_size() {
        // The real false positive this guards against: an earlier version
        // reported "player 7" with four billion units, because the element
        // pointer was unreadable and "could not verify" was treated as
        // "nothing to verify, so accept".
        let mut m = manager_space(256, 7, 7, 0, 0);
        let entry = 0x1000usize;
        m.bytes[entry..entry + 8].copy_from_slice(&0xDEAD_BEEFu64.to_le_bytes());
        m.bytes[entry + 8..entry + 12].copy_from_slice(&4_283_624_192u32.to_le_bytes());
        assert!(find_unit_managers(&m, 256, &mut |_| {}).is_empty());
    }

    #[test]
    fn rejects_an_implausible_player_number() {
        let m = manager_space(256, 250, 7, 33, 33);
        assert!(find_unit_managers(&m, 256, &mut |_| {}).is_empty());
    }

    #[test]
    fn accepts_a_player_who_owns_nothing() {
        // An all-empty registry is a real player with no units, not a false
        // positive — dropping it would lose a seat.
        let mut m = manager_space(256, 3, 0, 33, 33);
        let entry = 0x1000 + 33 * REGISTRY_ENTRY_STRIDE as usize;
        m.bytes[entry..entry + 16].fill(0);
        let found = find_unit_managers(&m, 256, &mut |_| {});
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].unit_count, 0);
    }

    #[test]
    fn rejects_a_null_vector_with_a_nonzero_size() {
        let mut m = manager_space(256, 3, 5, 33, 33);
        let entry = 0x1000 + 33 * REGISTRY_ENTRY_STRIDE as usize;
        m.bytes[entry..entry + 8].fill(0); // null elements, size left at 1
        assert!(find_unit_managers(&m, 256, &mut |_| {}).is_empty());
    }

    /// Memory holding one run of adjacent slots pointing at `addrs`.
    fn table_space(addrs: &[u64]) -> (Mock, u64) {
        let base = 0x10_000u64;
        let mut b = vec![0u8; 0x200];
        for (i, a) in addrs.iter().enumerate() {
            let off = 0x40 + i * 8;
            b[off..off + 8].copy_from_slice(&a.to_le_bytes());
        }
        (Mock { base, bytes: b }, base + 0x40)
    }

    fn fake_managers(players: &[u32], addrs: &[u64]) -> Vec<UnitManager> {
        players
            .iter()
            .zip(addrs)
            .map(|(&player, &address)| UnitManager { address, player, unit_count: player * 10, registry: 0 })
            .collect()
    }

    #[test]
    fn groups_managers_into_a_player_indexed_table() {
        let addrs = [0xAAA0u64, 0xBBB0, 0xCCC0];
        let (m, table_base) = table_space(&addrs);
        let managers = fake_managers(&[0, 1, 2], &addrs);
        let tables = group_managers_into_tables(&m, &managers, &mut |_| {});
        assert_eq!(tables.len(), 1);
        assert_eq!(tables[0].base, table_base);
        assert_eq!(tables[0].slots, vec![(0, 0), (1, 1), (2, 2)]);
    }

    #[test]
    fn rejects_a_run_whose_slot_positions_disagree_with_the_player_numbers() {
        // Adjacent pointers alone are not enough: in a real table the slot
        // index *is* the player number, and the manager says so independently.
        let addrs = [0xAAA0u64, 0xBBB0, 0xCCC0];
        let (m, _) = table_space(&addrs);
        let managers = fake_managers(&[0, 2, 1], &addrs);
        assert!(group_managers_into_tables(&m, &managers, &mut |_| {}).is_empty());
    }

    #[test]
    fn ignores_an_isolated_pointer_to_a_manager() {
        // A lone back-pointer is not a table.
        let addrs = [0xAAA0u64];
        let (m, _) = table_space(&addrs);
        let managers = fake_managers(&[0], &addrs);
        assert!(group_managers_into_tables(&m, &managers, &mut |_| {}).is_empty());
    }

    /// A mock whose bytes can be rewritten between passes, standing in for a
    /// value changing in game.
    fn u32_space(values: &[u32]) -> Mock {
        let mut b = vec![0u8; values.len() * 4];
        for (i, v) in values.iter().enumerate() {
            b[i * 4..i * 4 + 4].copy_from_slice(&v.to_le_bytes());
        }
        Mock { base: 0x10_000, bytes: b }
    }

    #[test]
    fn transition_finds_only_the_slot_that_changed() {
        // Four slots hold 2. Only the third becomes 3, so only it is the
        // answer — even though 2 is far too common to scan for directly.
        let before = u32_space(&[2, 2, 2, 2, 9]);
        let snap = capture_transition(&before, ScanType::U32, 2.0, 0.0, &mut |_| {});
        assert_eq!(snap.marked(), 4);

        let after = u32_space(&[2, 2, 3, 2, 9]);
        let hits = match_transition(&after, &snap, ScanType::U32, 3.0, 0.0, &mut |_| {});
        assert_eq!(hits, vec![0x10_000 + 8]);
    }

    #[test]
    fn transition_ignores_a_slot_that_reached_the_value_from_elsewhere() {
        // The last slot ends at 3 too, but it was 9 before, so it did not make
        // the transition. This is the whole point of the two passes.
        let before = u32_space(&[2, 9]);
        let snap = capture_transition(&before, ScanType::U32, 2.0, 0.0, &mut |_| {});
        let after = u32_space(&[3, 3]);
        let hits = match_transition(&after, &snap, ScanType::U32, 3.0, 0.0, &mut |_| {});
        assert_eq!(hits, vec![0x10_000]);
    }

    #[test]
    fn transition_reports_nothing_when_nothing_changed() {
        let m = u32_space(&[2, 2, 2]);
        let snap = capture_transition(&m, ScanType::U32, 2.0, 0.0, &mut |_| {});
        assert!(match_transition(&m, &snap, ScanType::U32, 3.0, 0.0, &mut |_| {}).is_empty());
    }

    #[test]
    fn transition_snapshot_survives_a_round_trip_through_disk() {
        // The two passes are separate process runs, so the bitmap has to
        // reload byte-identically or the second pass silently matches nothing.
        let m = u32_space(&[2, 7, 2, 2]);
        let snap = capture_transition(&m, ScanType::U32, 2.0, 0.0, &mut |_| {});
        let path = std::env::temp_dir().join("obelisk-transition-test.bin");
        let path = path.to_string_lossy().to_string();
        snap.save(&path).unwrap();
        let back = TransitionSnapshot::load(&path).unwrap();
        let _ = std::fs::remove_file(&path);
        assert_eq!(back, snap);
        assert_eq!(back.from_value, 2.0);
        assert_eq!(back.marked(), 3);
    }

    #[test]
    fn transition_snapshot_rejects_a_foreign_file() {
        let path = std::env::temp_dir().join("obelisk-transition-bad.bin");
        let path = path.to_string_lossy().to_string();
        std::fs::write(&path, b"not a snapshot at all").unwrap();
        let err = TransitionSnapshot::load(&path).unwrap_err();
        let _ = std::fs::remove_file(&path);
        assert!(err.contains("not a transition snapshot"), "{err}");
    }

    #[test]
    fn parses_type_aliases() {
        assert_eq!(ScanType::parse("float"), Some(ScanType::F32));
        assert_eq!(ScanType::parse("DWORD"), Some(ScanType::U32));
        assert_eq!(ScanType::parse("nonsense"), None);
    }

    #[test]
    fn float_matching_tolerates_a_rounded_hud() {
        // Memory holds 237.4; the HUD showed 237.
        let bytes = 237.4f32.to_le_bytes();
        assert!(ScanType::F32.matches(&bytes, 237.0, 1.0));
        // ...but it is not the same as 240.
        assert!(!ScanType::F32.matches(&bytes, 240.0, 1.0));
    }

    #[test]
    fn integer_matching_is_exact_by_default() {
        let bytes = 42u32.to_le_bytes();
        assert!(ScanType::U32.matches(&bytes, 42.0, default_tolerance(ScanType::U32)));
        assert!(!ScanType::U32.matches(&bytes, 43.0, default_tolerance(ScanType::U32)));
    }

    #[test]
    fn nan_never_matches() {
        let bytes = f32::NAN.to_le_bytes();
        assert!(!ScanType::F32.matches(&bytes, 0.0, 1.0e9));
    }

    #[test]
    fn first_scan_finds_aligned_values() {
        let mut bytes = vec![0u8; 256];
        bytes[64..68].copy_from_slice(&1234.0f32.to_le_bytes());
        let m = Mock { base: 0x1000, bytes };
        let hits = first_scan(&m, ScanType::F32, 1234.0, 0.5, true, &mut |_| {});
        assert_eq!(hits, vec![0x1000 + 64]);
    }

    #[test]
    fn aligned_scan_skips_a_misaligned_value() {
        // Same value written two bytes off the grid: a fast scan must miss it,
        // an unaligned scan must find it.
        let mut bytes = vec![0u8; 256];
        bytes[66..70].copy_from_slice(&1234.0f32.to_le_bytes());
        let m = Mock { base: 0, bytes };
        assert!(first_scan(&m, ScanType::F32, 1234.0, 0.5, true, &mut |_| {}).is_empty());
        assert_eq!(
            first_scan(&m, ScanType::F32, 1234.0, 0.5, false, &mut |_| {}),
            vec![66]
        );
    }

    #[test]
    fn refine_keeps_only_addresses_now_holding_the_value() {
        let mut bytes = vec![0u8; 64];
        bytes[0..4].copy_from_slice(&10.0f32.to_le_bytes());
        bytes[8..12].copy_from_slice(&99.0f32.to_le_bytes());
        let m = Mock { base: 0, bytes };
        // Both were candidates; only the first holds 10 now.
        let kept = refine(&m, ScanType::F32, 10.0, 0.5, &[0, 8]);
        assert_eq!(kept, vec![0]);
    }

    #[test]
    fn refine_drops_unreadable_addresses() {
        let m = Mock { base: 0, bytes: vec![0u8; 16] };
        // 0x9999 is outside the mock's memory entirely.
        assert!(refine(&m, ScanType::U32, 0.0, 0.0, &[0x9999]).is_empty());
    }

    #[test]
    fn forward_search_finds_a_static_path() {
        // A static at +0x20 points to an object at +0x400, whose field at
        // +0x10 points to the target. Backward search would work here too;
        // the point is that the emitted offsets resolve static → target.
        let base = 0x10_0000u64;
        let mut bytes = vec![0u8; 0x1000];
        let obj = base + 0x400;
        let target = base + 0x800;
        bytes[0x20..0x28].copy_from_slice(&obj.to_le_bytes());
        bytes[0x410..0x418].copy_from_slice(&target.to_le_bytes());
        let m = Mock { base, bytes };

        let paths = find_path_from_static(&m, target, 4, 0x100, 1000, 4, &mut |_, _, _| {});
        assert!(!paths.is_empty(), "should reach the target from a static");
        assert_eq!(paths[0].module_offset, 0x20);
        assert_eq!(paths[0].offsets, vec![0x0, 0x10]);
    }

    #[test]
    fn find_refs_reports_pointers_into_an_object() {
        let base = 0x10_0000u64;
        let mut bytes = vec![0u8; 0x1000];
        let target = base + 0x800;
        // One slot points exactly at the target; another points 0x40 before it,
        // i.e. at an object the target sits 0x40 inside.
        bytes[0x100..0x108].copy_from_slice(&target.to_le_bytes());
        bytes[0x200..0x208].copy_from_slice(&(target - 0x40).to_le_bytes());
        // A pointer well outside the window must not be reported.
        bytes[0x300..0x308].copy_from_slice(&(target - 0x900).to_le_bytes());
        let m = Mock { base, bytes };

        let hits = find_refs(&m, target, 0x80, &mut |_| {});
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0], RefHit { slot: base + 0x100, delta: 0 });
        assert_eq!(hits[1], RefHit { slot: base + 0x200, delta: 0x40 });
    }

    #[test]
    fn parallel_slot_finder_separates_hits_per_target() {
        let base = 0x10_0000u64;
        let mut bytes = vec![0u8; 0x1000];
        let (t1, t2) = (0xAAAA_0000u64, 0xBBBB_0000u64);
        // Two slots hold t1, one holds t2, and a near-miss (t1+8) holds neither.
        bytes[0x100..0x108].copy_from_slice(&t1.to_le_bytes());
        bytes[0x400..0x408].copy_from_slice(&t1.to_le_bytes());
        bytes[0x200..0x208].copy_from_slice(&t2.to_le_bytes());
        bytes[0x300..0x308].copy_from_slice(&(t1 + 8).to_le_bytes());
        let m = Mock { base, bytes };

        let results = find_ptr_slots_parallel(&m, &[t1, t2]);
        assert_eq!(results.len(), 2);
        assert_eq!(results[0], vec![base + 0x100, base + 0x400]);
        assert_eq!(results[1], vec![base + 0x200]);
    }

    #[test]
    fn parallel_slot_finder_agrees_with_find_refs_across_tile_boundaries() {
        // A slot in each of several chunk-sized strides, to exercise the
        // walk/merge logic rather than a single buffer.
        let base = 0x10_0000u64;
        let target = 0xCCCC_0000u64;
        let mut bytes = vec![0u8; 512 * 1024];
        let plants = [0x8u64, 0x10_000, 0x40_008, 0x7F_FF8];
        for &p in &plants {
            bytes[p as usize..p as usize + 8].copy_from_slice(&target.to_le_bytes());
        }
        let m = Mock { base, bytes };

        let refs: Vec<u64> =
            find_refs(&m, target, 0, &mut |_| {}).into_iter().map(|h| h.slot).collect();
        let parallel = find_ptr_slots_parallel(&m, &[target]).remove(0);
        let expected: Vec<u64> = plants.iter().map(|&p| base + p).collect();
        assert_eq!(parallel, expected);
        assert_eq!({ let mut r = refs; r.sort_unstable(); r }, expected);
    }

    #[test]
    fn finds_pointer_table_linking_two_far_records() {
        // Two "records" far apart in the buffer, and a table of two adjacent
        // slots pointing at them — the layout the real game uses.
        let base = 0x10_0000u64;
        let mut bytes = vec![0u8; 0x4000];
        let rec_a = base + 0x100;
        let rec_b = base + 0x3F00; // nowhere near rec_a
        bytes[0x2000..0x2008].copy_from_slice(&rec_a.to_le_bytes());
        bytes[0x2008..0x2010].copy_from_slice(&rec_b.to_le_bytes());
        let m = Mock { base, bytes };

        let found = find_pointer_tables(&m, rec_a, rec_b, 0x40, 0x200, &mut |_| {});
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].slot_a, base + 0x2000);
        assert_eq!(found[0].slot_b, base + 0x2008);
        assert_eq!(found[0].spacing, 8);
        assert_eq!(found[0].delta, 0);
    }

    #[test]
    fn pointer_table_reports_wrapper_delta() {
        // Slots point at wrappers; the records the operator confirmed sit
        // 0x10 inside them. The common delta must be reported.
        let base = 0x10_0000u64;
        let mut bytes = vec![0u8; 0x4000];
        let wrap_a = base + 0x100;
        let wrap_b = base + 0x3E00;
        bytes[0x2000..0x2008].copy_from_slice(&wrap_a.to_le_bytes());
        bytes[0x2010..0x2018].copy_from_slice(&wrap_b.to_le_bytes());
        let m = Mock { base, bytes };

        let found =
            find_pointer_tables(&m, wrap_a + 0x10, wrap_b + 0x10, 0x40, 0x200, &mut |_| {});
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].spacing, 0x10);
        assert_eq!(found[0].delta, 0x10);
    }

    #[test]
    fn pointer_table_rejects_mismatched_deltas() {
        // One slot points at rec_a exactly; another points 0x18 before rec_b.
        // Different deltas → different kinds of object → not a table.
        let base = 0x10_0000u64;
        let mut bytes = vec![0u8; 0x4000];
        let rec_a = base + 0x100;
        let rec_b = base + 0x3F00;
        bytes[0x2000..0x2008].copy_from_slice(&rec_a.to_le_bytes());
        bytes[0x2008..0x2010].copy_from_slice(&(rec_b - 0x18).to_le_bytes());
        let m = Mock { base, bytes };

        assert!(find_pointer_tables(&m, rec_a, rec_b, 0x40, 0x200, &mut |_| {}).is_empty());
    }

    #[test]
    fn chain_offsets_are_shifted_by_one() {
        // static -> hop(off 0x10) -> hop(off 0) -> target
        let path = vec![
            PtrNode { addr: 0x1000, offset: 0x10, parent: None },
            PtrNode { addr: 0x2000, offset: 0x0, parent: Some(0) },
        ];
        assert_eq!(chain_offsets(&path), vec![0x0, 0x10, 0x0]);
    }

    #[test]
    fn finds_reference_to_enclosing_global() {
        // Code loads &global, but the pointer search landed on &global.field.
        let base = 0x1_0000u64;
        let mut code = vec![0x90; 32];
        code[4] = 0x48;
        code[5] = 0x8D;
        code[6] = 0x05;
        let disp: i32 = 0x200;
        code[7..11].copy_from_slice(&disp.to_le_bytes());
        let global = base + 11 + 0x200;
        let field = global + 0x10;

        let found = build_rip_aobs_in_range(&code, base, field - 0x200, field, 4);
        assert_eq!(found.len(), 1);
        assert_eq!(field - found[0].1, 0x10, "gap to the enclosing global");
    }

    #[test]
    fn aob_wildcards_a_trailing_instructions_displacement_too() {
        // Primary `48 8B 0D <disp32>` followed by `48 8B 15 <disp32>`. The
        // trailing displacement moves on a rebuild exactly like the primary's,
        // so leaving it pinned would make the pattern break on the next patch.
        let base = 0u64;
        let mut code = vec![0x90u8; 32];
        code[0] = 0x48;
        code[1] = 0x8B;
        code[2] = 0x0D;
        code[3..7].copy_from_slice(&0x100i32.to_le_bytes());
        code[7] = 0x48;
        code[8] = 0x8B;
        code[9] = 0x15;
        code[10..14].copy_from_slice(&0x2222i32.to_le_bytes());
        let target = base + 7 + 0x100;

        let cands = build_rip_aobs_in_range(&code, base, target, target, 7);
        let toks: Vec<&str> = cands[0].0.pattern.split(' ').collect();
        assert_eq!(toks[0..3], ["48", "8B", "0D"], "opcode kept");
        assert_eq!(toks[3..7], ["??", "??", "??", "??"], "primary displacement masked");
        assert_eq!(toks[7..10], ["48", "8B", "15"], "trailing opcode kept");
        assert_eq!(
            toks[10..14],
            ["??", "??", "??", "??"],
            "trailing displacement must be masked too"
        );
    }

    #[test]
    fn aob_rejects_bytes_that_are_not_a_rip_relative_instruction() {
        // Four bytes of data that resolve into range, but the preceding byte
        // is ModRM 0xC0 (mod=11, a register operand) — not RIP-relative. This
        // is the shape that produced a nonsense "FA 7F ??…" pattern.
        let base = 0u64;
        let mut code = vec![0x90u8; 32];
        code[3] = 0xFA;
        code[4] = 0x7F;
        code[5] = 0xC0;
        code[6..10].copy_from_slice(&0x100i32.to_le_bytes());
        let target = base + 10 + 0x100;

        assert!(
            build_rip_aobs_in_range(&code, base, target, target, 4).is_empty(),
            "data that merely arithmetics into range must not be emitted as an instruction"
        );
    }

    #[test]
    fn aob_masks_a_later_rip_operand_past_intervening_instructions() {
        // The real Retold anchor shape: lea rcx,[rip+X] ; mov [rsp+0x50],rcx ;
        // sub rsi,[rip+Y]. The scan must walk past the middle instruction —
        // whose ModRM is *not* RIP-relative — and still mask Y.
        let base = 0u64;
        let mut code = vec![0x90u8; 40];
        code[0] = 0x48;
        code[1] = 0x8D;
        code[2] = 0x0D;
        code[3..7].copy_from_slice(&0x100i32.to_le_bytes());
        code[7] = 0x48;
        code[8] = 0x89;
        code[9] = 0x4C;
        code[10] = 0x24;
        code[11] = 0x50;
        code[12] = 0x48;
        code[13] = 0x2B;
        code[14] = 0x35;
        code[15..19].copy_from_slice(&0x11FEi32.to_le_bytes());
        let target = base + 7 + 0x100;

        let cands = build_rip_aobs_in_range(&code, base, target, target, 9);
        let toks: Vec<&str> = cands[0].0.pattern.split(' ').collect();
        assert_eq!(toks.len(), 16);
        assert_eq!(toks[12..15], ["48", "2B", "35"], "opcode kept");
        assert_eq!(toks[15], "??", "its displacement is cut short but still moves");
    }

    #[test]
    fn aob_masks_a_trailing_branch_target() {
        // `lea rcx,[rip+X]` followed by `jmp rel32`. A branch target is a
        // distance, so it moves on a rebuild exactly like a displacement.
        let base = 0u64;
        let mut code = vec![0x90u8; 32];
        code[0] = 0x48;
        code[1] = 0x8D;
        code[2] = 0x0D;
        code[3..7].copy_from_slice(&0x100i32.to_le_bytes());
        code[7] = 0xE9;
        code[8..12].copy_from_slice(&(-0x1234i32).to_le_bytes());
        let target = base + 7 + 0x100;

        let cands = build_rip_aobs_in_range(&code, base, target, target, 5);
        let toks: Vec<&str> = cands[0].0.pattern.split(' ').collect();
        assert_eq!(toks[7], "E9", "branch opcode kept");
        assert_eq!(toks[8..12], ["??", "??", "??", "??"], "branch target masked");
    }

    #[test]
    fn aob_masks_a_displacement_the_window_cuts_short() {
        // The real case: with only 5 trailing bytes the window ends partway
        // through the next instruction's displacement. Those visible bytes
        // still move on a rebuild, so they must not be pinned just because
        // the instruction does not fit whole.
        let base = 0u64;
        let mut code = vec![0x90u8; 32];
        code[0] = 0x48;
        code[1] = 0x8B;
        code[2] = 0x0D;
        code[3..7].copy_from_slice(&0x100i32.to_le_bytes());
        code[7] = 0x48;
        code[8] = 0x8B;
        code[9] = 0x15;
        code[10..14].copy_from_slice(&0x3E19i32.to_le_bytes());
        let target = base + 7 + 0x100;

        let cands = build_rip_aobs_in_range(&code, base, target, target, 5);
        let toks: Vec<&str> = cands[0].0.pattern.split(' ').collect();
        assert_eq!(toks.len(), 12);
        assert_eq!(toks[7..10], ["48", "8B", "15"], "trailing opcode kept");
        assert_eq!(toks[10..12], ["??", "??"], "truncated displacement must be masked");
    }

    #[test]
    fn aob_wildcards_only_the_displacement() {
        let base = 0u64;
        let mut code = vec![0xAAu8; 16];
        code[3] = 0x48;
        code[4] = 0x8D;
        code[5] = 0x0D;
        let disp: i32 = 0x10;
        code[6..10].copy_from_slice(&disp.to_le_bytes());
        let target = base + 10 + 0x10;
        let cands = build_rip_aobs_in_range(&code, base, target, target, 2);
        let tokens: Vec<&str> = cands[0].0.pattern.split(' ').collect();
        assert_eq!(tokens[0..3], ["48", "8D", "0D"]);
        assert_eq!(tokens[3..7], ["??", "??", "??", "??"]);
    }

    #[test]
    fn generated_aob_parameters_resolve_back_to_the_target() {
        let base = 0x1_0000u64;
        let mut code = vec![0x90; 32];
        code[4] = 0x48;
        code[5] = 0x8B;
        code[6] = 0x05;
        let disp: i32 = 0x120;
        code[7..11].copy_from_slice(&disp.to_le_bytes());
        let target = base + 11 + 0x120;

        let cands = build_rip_aobs_in_range(&code, base, target, target, 4);
        assert_eq!(cands.len(), 1);
        let c = &cands[0].0;
        // The emitted dispOffset/instrLen must reproduce the target exactly.
        let resolved = crate::scan::rip_target(c.match_addr, c.instr_offset, c.instr_len, disp);
        assert_eq!(resolved, target);
    }

    #[test]
    fn session_round_trips() {
        let dir = std::env::temp_dir().join("obelisk-cal-test");
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("s.json");
        let path = path.to_string_lossy().to_string();

        let s = Session {
            exe: "test-target.exe".into(),
            ty: ScanType::F32,
            tolerance: 1.0,
            aligned: true,
            history: vec![237.0, 402.0],
            candidates: vec![0x1000, 0x2000],
        };
        s.save(&path).unwrap();
        let back = Session::load(&path).unwrap();
        assert_eq!(back.ty, ScanType::F32);
        assert_eq!(back.candidates, vec![0x1000, 0x2000]);
        assert_eq!(back.history, vec![237.0, 402.0]);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn inspect_shows_stride_columns_per_record() {
        // Two records 0x10 apart holding different values.
        let mut bytes = vec![0u8; 64];
        bytes[0..4].copy_from_slice(&100.0f32.to_le_bytes());
        bytes[16..20].copy_from_slice(&200.0f32.to_le_bytes());
        let m = Mock { base: 0, bytes };
        let out = inspect(&m, 0, 4, Some(0x10), 2);
        assert!(out.contains("record 0"), "missing record header");
        assert!(out.contains("100.00"), "record 0 value missing");
        assert!(out.contains("200.00"), "record 1 value missing");
    }
}
