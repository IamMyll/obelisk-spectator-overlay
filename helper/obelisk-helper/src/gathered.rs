//! Walk the per-player "total resources gathered" route and decode it.
//!
//! The route was read out of the game's own `kbGetTotalResourceAmount`
//! implementation (see `docs/retold-findings.md`), and this exists to check
//! that derivation against a running match before anything is wired into a
//! signature file:
//!
//! ```text
//! root   = [AoMRT_s.exe + 0x542BD10]     module static
//! world  = [root + 0x8]
//! count  =  u32 [world + 0x1E0]          player count
//! table  = [world + 0x1D8]               player POINTER table, 8-byte stride
//! stats  = [table + playerId*8] + 0x240
//! array  = [stats + 0x2E8]
//! raw    =  u32 [array + resourceId*8]
//! value  = (raw + 0x5BFFCF66) ^ 0x723B74F9
//! ```
//!
//! Every hop is reported with its address so a failure says *where* it broke
//! rather than just that it did — the offsets are only as good as the build
//! they were read from.

#![cfg(windows)]

use crate::memsource::MemSource;

/// Module-relative offsets, all from the decompiled accessor.
const ROOT_STATIC: u64 = 0x542BD10;
/// Bounds every indexed read; the game refuses an index at or past it.
const RESOURCE_COUNT_STATIC: u64 = 0x542C580;

const ROOT_TO_WORLD: u64 = 0x8;
const WORLD_TO_TABLE: u64 = 0x1D8;
const WORLD_TO_COUNT: u64 = 0x1E0;
const PLAYER_TO_STATS: u64 = 0x240;
const STATS_TO_ARRAY: u64 = 0x2E8;
/// Entries are 8 bytes apart even though only the low dword is used.
const ENTRY_STRIDE: u64 = 8;

/// The stored value is obfuscated; this is the accessor's arithmetic, taken
/// at 32 bits (the game masks to 32 anyway, and a carry cannot propagate
/// downward into the low half).
pub fn decode(raw: u32) -> u32 {
    raw.wrapping_add(0x5BFF_CF66) ^ 0x723B_74F9
}

/// A player's row, or the hop that stopped it.
pub struct PlayerRow {
    pub index: usize,
    pub player_addr: u64,
    pub stats_addr: u64,
    pub array_addr: u64,
    /// `(raw, decoded)` per resource index.
    pub entries: Vec<(u32, u32)>,
    pub note: Option<String>,
}

pub struct Report {
    pub root: u64,
    pub world: u64,
    pub table: u64,
    pub player_count: u32,
    pub resource_count: Option<u32>,
    pub rows: Vec<PlayerRow>,
}

pub fn read(pm: &dyn MemSource, max_resources: usize) -> Result<Report, String> {
    let base = pm.module_base();

    let root_slot = base + ROOT_STATIC;
    let root = pm
        .read_u64(root_slot)
        .ok_or_else(|| format!("cannot read the root static at 0x{root_slot:X}"))?;
    if root == 0 {
        return Err(format!("root static at 0x{root_slot:X} is null — no game world"));
    }

    let world = pm
        .read_u64(root + ROOT_TO_WORLD)
        .ok_or_else(|| format!("cannot read world pointer at 0x{:X}", root + ROOT_TO_WORLD))?;
    if world == 0 {
        return Err("world pointer is null — no match in progress".to_string());
    }

    let player_count = pm
        .read_u32(world + WORLD_TO_COUNT)
        .ok_or_else(|| format!("cannot read player count at 0x{:X}", world + WORLD_TO_COUNT))?;
    let table = pm
        .read_u64(world + WORLD_TO_TABLE)
        .ok_or_else(|| format!("cannot read player table at 0x{:X}", world + WORLD_TO_TABLE))?;
    if table == 0 {
        return Err("player table pointer is null".to_string());
    }
    // A wild count means a wrong offset, not 4 billion players; refuse rather
    // than walking a table that far.
    if player_count > 64 {
        return Err(format!(
            "player count reads {player_count} at 0x{:X} — offsets look wrong for this build",
            world + WORLD_TO_COUNT
        ));
    }

    let resource_count = pm.read_u32(base + RESOURCE_COUNT_STATIC);
    let limit = resource_count
        .filter(|n| *n as usize <= max_resources)
        .map(|n| n as usize)
        .unwrap_or(max_resources);

    let mut rows = Vec::new();
    for index in 0..player_count as usize {
        let mut row = PlayerRow {
            index,
            player_addr: 0,
            stats_addr: 0,
            array_addr: 0,
            entries: Vec::new(),
            note: None,
        };
        let slot = table + index as u64 * 8;
        match pm.read_u64(slot) {
            None => row.note = Some(format!("player slot at 0x{slot:X} unreadable")),
            Some(0) => row.note = Some("empty slot".to_string()),
            Some(player) => {
                row.player_addr = player;
                match pm.read_u64(player + PLAYER_TO_STATS) {
                    None | Some(0) => {
                        row.note = Some(format!(
                            "no stats object at 0x{:X}",
                            player + PLAYER_TO_STATS
                        ))
                    }
                    Some(stats) => {
                        row.stats_addr = stats;
                        match pm.read_u64(stats + STATS_TO_ARRAY) {
                            None | Some(0) => {
                                row.note = Some(format!(
                                    "no gathered array at 0x{:X}",
                                    stats + STATS_TO_ARRAY
                                ))
                            }
                            Some(array) => {
                                row.array_addr = array;
                                for r in 0..limit {
                                    match pm.read_u32(array + r as u64 * ENTRY_STRIDE) {
                                        Some(raw) => row.entries.push((raw, decode(raw))),
                                        None => {
                                            row.note = Some(format!("entry {r} unreadable"));
                                            break;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        rows.push(row);
    }

    Ok(Report { root, world, table, player_count, resource_count, rows })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The 64-bit form the accessor actually executes, for cross-checking the
    /// 32-bit shortcut this module uses.
    fn decode64(raw: u64) -> u32 {
        ((raw.wrapping_add(0x00E2_793B_5BFF_CF66)) ^ 0x8BAB_2AC3_723B_74F9) as u32
    }

    #[test]
    fn decode_matches_the_full_width_arithmetic() {
        for raw in [0u32, 1, 0xFFFF_FFFF, 0x5BFF_CF66, 0x1234_5678, 0xDEAD_BEEF] {
            assert_eq!(decode(raw), decode64(raw as u64), "raw 0x{raw:X}");
        }
    }

    /// The high half of the stored qword must not change the answer — that is
    /// what licenses reading these entries as u32.
    #[test]
    fn decode_ignores_the_high_dword() {
        for high in [0u64, 1, 0xFFFF_FFFF] {
            let raw = (high << 32) | 0x1234_5678;
            assert_eq!(decode64(raw), decode(0x1234_5678), "high 0x{high:X}");
        }
    }

    /// Round-tripping proves the transform is a bijection, so a decoded value
    /// is never ambiguous.
    #[test]
    fn decode_is_reversible() {
        let encode = |v: u32| (v ^ 0x723B_74F9).wrapping_sub(0x5BFF_CF66);
        for v in [0u32, 7, 1234, 9852, u32::MAX] {
            assert_eq!(decode(encode(v)), v);
        }
    }
}
