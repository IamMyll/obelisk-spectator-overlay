//! `--queue-probe`: what the queue column needs, read live in one pass.
//!
//! Two halves, both anchored to the worldRoot static the resource, tech and
//! unit routes share (docs/retold-findings.md, "The queue column"):
//!
//! - **Research.** Every per-player tech record with a progress strictly
//!   between 0 and 100, named from the game's own id-ordered tech name table
//!   — the check that `techStatus.progressAll` reports the right techs.
//! - **Training.** The unit table `[[root+8]+0x138]` walked whole; for each
//!   unit with an action manager at `+0x98` and a current action at
//!   `[+0x98]+0x58`, the action's type byte at `+0x1C` (kbUnitGetActionType).
//!   A histogram of action types, then a dump of the action object and its
//!   manager for a few units of each type, so the train action — proto id,
//!   progress, queue — can be recognised by its contents. The function the
//!   game itself uses to answer "is this unit training" is in the protected
//!   part of the image and could not be decompiled, so this is the way.

use crate::memsource::MemSource;

const ROOT_STATIC: u64 = 0x542BD10;

fn tech_name(pm: &dyn MemSource, names: u64, id: u32) -> String {
    pm.read_u64(names + id as u64 * 0x18)
        .filter(|p| *p != 0)
        .and_then(|p| pm.read_utf16(p, 64))
        .unwrap_or_else(|| "?".into())
}

fn dump(pm: &dyn MemSource, at: u64, len: usize) {
    let Some(bytes) = pm.read_bytes(at, len) else {
        println!("      (unreadable)");
        return;
    };
    for (i, chunk) in bytes.chunks_exact(8).enumerate() {
        let off = i * 8;
        let q = u64::from_le_bytes(chunk.try_into().unwrap());
        let lo = u32::from_le_bytes(chunk[0..4].try_into().unwrap());
        let hi = u32::from_le_bytes(chunk[4..8].try_into().unwrap());
        let f_lo = f32::from_bits(lo);
        let f_hi = f32::from_bits(hi);
        let ptr = if q > 0x10000 && q < 0x7FFF_FFFF_FFFF { "ptr?" } else { "" };
        println!(
            "      +0x{off:03X}  {q:016X}  i32 {:>11} {:>11}  f32 {:>12.3} {:>12.3}  {ptr}",
            lo as i32,
            hi as i32,
            if f_lo.is_finite() && f_lo.abs() < 1e7 { f_lo } else { f32::NAN },
            if f_hi.is_finite() && f_hi.abs() < 1e7 { f_hi } else { f32::NAN }
        );
    }
}

/// The action manager's list: `[mgr+0x38]` is an array of action pointers,
/// `i32 [mgr+0x30]` its count (the dumps show count/capacity pairs at
/// +0x30/+0x34 and +0x48/+0x4C and pointers at +0x38/+0x40). Both candidate
/// arrays are walked; a pointer that does not look like a heap address is
/// skipped.
fn actions_of(pm: &dyn MemSource, mgr: u64) -> Vec<(u64, u64)> {
    let mut out = Vec::new();
    for (count_off, arr_off) in [(0x30u64, 0x38u64), (0x48, 0x40)] {
        let n = pm.read_i32(mgr + count_off).unwrap_or(0);
        let arr = pm.read_u64(mgr + arr_off).unwrap_or(0);
        if !(1..=64).contains(&n) || arr < 0x10000 {
            continue;
        }
        for i in 0..n as u64 {
            if let Some(p) = pm.read_u64(arr + i * 8).filter(|p| *p > 0x10000 && *p < 0x7FFF_FFFF_FFFF) {
                out.push((arr_off, p));
            }
        }
    }
    out
}

/// Every live unit: `(slot, unit, mgr)`.
fn live_units(pm: &dyn MemSource, world: u64) -> Result<Vec<(usize, u64, u64)>, String> {
    let table = pm.read_u64(world + 0x138).filter(|v| *v != 0).ok_or("unit table is null")?;
    let unit_count = pm.read_i32(world + 0x140).ok_or("cannot read the unit count")?;
    if !(0..=0x3FFFF).contains(&unit_count) {
        return Err(format!("unit count reads {unit_count} — offsets look wrong"));
    }
    let ptrs = pm.read_bytes(table, unit_count as usize * 8).ok_or("cannot read the unit table")?;
    let mut out = Vec::new();
    for (i, chunk) in ptrs.chunks_exact(8).enumerate() {
        let unit = u64::from_le_bytes(chunk.try_into().unwrap());
        if unit == 0 {
            continue;
        }
        let Some(id) = pm.read_u32(unit + 0x8) else { continue };
        if (id & 0x3FFFF) as usize != i {
            continue;
        }
        let mgr = pm.read_u64(unit + 0x98).unwrap_or(0);
        out.push((i, unit, mgr));
    }
    Ok(out)
}

/// `--queue-probe --value N`: every i32 slot equal to N inside any live
/// unit's action manager (0x100) or listed action (0x200) — with N a tech id
/// known to be mid-research, this finds the research action and its layout.
pub fn hunt(pm: &dyn MemSource, value: i32) -> Result<(), String> {
    let base = pm.module_base();
    let root = pm.read_u64(base + ROOT_STATIC).filter(|v| *v != 0).ok_or("root static is null")?;
    let world = pm.read_u64(root + 0x8).filter(|v| *v != 0).ok_or("world pointer is null")?;
    println!("hunting i32 {value} in action managers and actions");
    let needle = value.to_le_bytes();
    let mut hits = 0;
    for (slot, unit, mgr) in live_units(pm, world)? {
        if mgr == 0 {
            continue;
        }
        let mut objects = vec![("mgr", 0u64, mgr)];
        for (arr, a) in actions_of(pm, mgr) {
            objects.push(("action", arr, a));
        }
        for (what, arr, obj) in objects {
            let len = if what == "mgr" { 0x100 } else { 0x200 };
            let Some(bytes) = pm.read_bytes(obj, len) else { continue };
            for off in (0..len - 3).step_by(4) {
                if bytes[off..off + 4] == needle {
                    let ty = if what == "action" { pm.read_u8(obj + 0x1C).unwrap_or(0xFF) as i32 } else { -1 };
                    println!(
                        "  unit slot {slot} @0x{unit:X}: {what} 0x{obj:X} (via +0x{arr:X}, type {ty}) +0x{off:03X}"
                    );
                    hits += 1;
                }
            }
        }
    }
    println!("{hits} hit(s)");
    Ok(())
}

/// `--queue-probe --unit N`: one unit in full — the object, its manager and
/// every listed action, so a town center mid-research/mid-training can be
/// read field by field.
pub fn unit(pm: &dyn MemSource, slot: usize, dump_len: usize) -> Result<(), String> {
    let base = pm.module_base();
    let root = pm.read_u64(base + ROOT_STATIC).filter(|v| *v != 0).ok_or("root static is null")?;
    let world = pm.read_u64(root + 0x8).filter(|v| *v != 0).ok_or("world pointer is null")?;
    let table = pm.read_u64(world + 0x138).filter(|v| *v != 0).ok_or("unit table is null")?;
    let unit = pm.read_u64(table + slot as u64 * 8).filter(|v| *v != 0).ok_or("no unit in that slot")?;
    let id = pm.read_u32(unit + 0x8).unwrap_or(0);
    println!("unit slot {slot} @0x{unit:X}  id 0x{id:X}  workers(+0x470)={}", pm.read_i32(unit + 0x470).unwrap_or(-1));
    println!("  unit object:");
    dump(pm, unit, dump_len);
    let mgr = pm.read_u64(unit + 0x98).unwrap_or(0);
    if mgr == 0 {
        println!("  no action manager");
        return Ok(());
    }
    println!("  manager 0x{mgr:X}:");
    dump(pm, mgr, 0x100);
    for (arr, a) in actions_of(pm, mgr) {
        let ty = pm.read_u8(a + 0x1C).unwrap_or(0xFF);
        let current = pm.read_u64(mgr + 0x58) == Some(a);
        println!("  action 0x{a:X} (list at +0x{arr:X}, type {ty}{}):", if current { ", CURRENT" } else { "" });
        dump(pm, a, 0x200);
    }
    Ok(())
}

/// `--queue-probe --train`: every train action (type 13) and research
/// action (type 12) in the world, decoded by the layout the dumps settled:
/// total/elapsed/fraction at +0xD0/+0xD4/+0xD8 on a train action, tech id
/// and total/elapsed/fraction at +0xD4/+0xD8/+0xDC/+0xE0 on a research
/// action; the train queue array at [+0xF0] with its count at +0xF8, first
/// field of each entry the proto id. The array is also dumped raw so the
/// entry stride and the per-entry count can be read off a building with
/// several items queued.
pub fn train(pm: &dyn MemSource) -> Result<(), String> {
    let base = pm.module_base();
    let root = pm.read_u64(base + ROOT_STATIC).filter(|v| *v != 0).ok_or("root static is null")?;
    let world = pm.read_u64(root + 0x8).filter(|v| *v != 0).ok_or("world pointer is null")?;
    for (slot, unit, mgr) in live_units(pm, world)? {
        if mgr == 0 {
            continue;
        }
        let mut seen = std::collections::BTreeSet::new();
        for (_, a) in actions_of(pm, mgr) {
            if !seen.insert(a) {
                continue;
            }
            let ty = pm.read_u8(a + 0x1C).unwrap_or(0xFF);
            let owner = pm.read_i32(unit + 0x1B8).unwrap_or(-1);
            match ty {
                13 => {
                    let total = pm.read_f32(a + 0xD0).unwrap_or(f32::NAN);
                    let elapsed = pm.read_f32(a + 0xD4).unwrap_or(f32::NAN);
                    let frac = pm.read_f32(a + 0xD8).unwrap_or(f32::NAN);
                    let arr = pm.read_u64(a + 0xF0).unwrap_or(0);
                    let count = pm.read_i32(a + 0xF8).unwrap_or(-1);
                    let cap = pm.read_i32(a + 0xFC).unwrap_or(-1);
                    println!(
                        "unit {slot} @0x{unit:X} owner? {owner}: TRAIN action 0x{a:X}  total {total:.2}s elapsed {elapsed:.2}s frac {frac:.3}  queue 0x{arr:X} count {count} cap {cap}"
                    );
                    if arr != 0 && (1..=64).contains(&count) {
                        // Entry stride unknown until a multi-item queue shows it;
                        // dump enough for a few candidates.
                        dump(pm, arr, 0x40 * count.min(6) as usize);
                    }
                }
                12 => {
                    let tech = pm.read_i32(a + 0xD4).unwrap_or(-1);
                    let total = pm.read_f32(a + 0xD8).unwrap_or(f32::NAN);
                    let elapsed = pm.read_f32(a + 0xDC).unwrap_or(f32::NAN);
                    let frac = pm.read_f32(a + 0xE0).unwrap_or(f32::NAN);
                    println!(
                        "unit {slot} @0x{unit:X} owner? {owner}: RESEARCH action 0x{a:X}  tech {tech} elapsed {elapsed:.2}s total {total:.2}s frac {frac:.3}"
                    );
                }
                _ => {}
            }
        }
    }
    Ok(())
}

/// `--queue-probe --watch <slot> [--seconds N]`: sample one unit's train
/// action every two seconds — the action (0x400), its queue entries (0x40
/// each) and whatever the entry's +0x18 points at (0x100) — and print every
/// 32-bit word that changed between consecutive samples, as int and float.
/// For a building with a stacked queue: whatever counts down as units
/// finish is the queue depth.
pub fn watch(pm: &dyn MemSource, slot: usize, seconds: f64) -> Result<(), String> {
    let base = pm.module_base();
    let root = pm.read_u64(base + ROOT_STATIC).filter(|v| *v != 0).ok_or("root static is null")?;
    let world = pm.read_u64(root + 0x8).filter(|v| *v != 0).ok_or("world pointer is null")?;
    let _ = (root, world);
    let start = std::time::Instant::now();
    let mut prev: Vec<(String, u64, Vec<u8>)> = Vec::new();
    while start.elapsed().as_secs_f64() < seconds {
        let mut cur: Vec<(String, u64, Vec<u8>)> = Vec::new();
        // Re-resolved every sample: a restarted replay rebuilds the world.
        let unit = pm
            .read_u64(base + ROOT_STATIC)
            .and_then(|r| pm.read_u64(r + 0x8))
            .and_then(|w| pm.read_u64(w + 0x138))
            .and_then(|t| pm.read_u64(t + slot as u64 * 8))
            .unwrap_or(0);
        let mgr = if unit != 0 { pm.read_u64(unit + 0x98).unwrap_or(0) } else { 0 };
        if mgr != 0 {
            if let Some(b) = pm.read_bytes(mgr, 0x200) {
                cur.push((format!("manager 0x{mgr:X}"), mgr, b));
            }
        }
        if unit != 0 {
            // Chunked: the object may end near a page boundary, and a whole
            // 0x2000 read then fails where 0x400 pieces mostly succeed.
            let mut b = Vec::new();
            for c in 0..8u64 {
                match pm.read_bytes(unit + c * 0x400, 0x400) {
                    Some(part) => b.extend_from_slice(&part),
                    None => break,
                }
            }
            if !b.is_empty() {
                cur.push((format!("unit 0x{unit:X}"), unit, b));
            }
        }
        if mgr != 0 {
            for (_, a) in actions_of(pm, mgr) {
                if pm.read_u8(a + 0x1C) != Some(13) || cur.iter().any(|(_, at, _)| *at == a) {
                    continue;
                }
                if let Some(b) = pm.read_bytes(a, 0x800).or_else(|| pm.read_bytes(a, 0x400)) {
                    cur.push((format!("action 0x{a:X}"), a, b));
                }
                let arr = pm.read_u64(a + 0xF0).unwrap_or(0);
                let n = pm.read_i32(a + 0xF8).unwrap_or(0);
                if arr != 0 && (1..=16).contains(&n) {
                    for i in 0..n as u64 {
                        let e = arr + i * 0x40;
                        if let Some(b) = pm.read_bytes(e, 0x40) {
                            cur.push((format!("entry[{i}] 0x{e:X}"), e, b));
                        }
                        if let Some(x) = pm.read_u64(e + 0x18).filter(|p| *p > 0x10000 && *p < 0x7FFF_FFFF_FFFF) {
                            if let Some(b) = pm.read_bytes(x, 0x100) {
                                cur.push((format!("entry[{i}].+0x18 -> 0x{x:X}"), x, b));
                            }
                        }
                    }
                }
            }
        }
        let t = start.elapsed().as_secs_f64();
        if cur.is_empty() {
            println!("t={t:5.1}s  no train action on unit {slot}");
        }
        for (name, at, bytes) in &cur {
            let Some((_, _, old)) = prev.iter().find(|(_, pat, _)| pat == at) else {
                println!("t={t:5.1}s  {name}: NEW");
                let n = pm.read_i32(*at + 0xF8).unwrap_or(-1);
                if name.starts_with("action") {
                    println!("        entries {n}  total {:.2} elapsed {:.2} frac {:.3}  +0x150 {} +0x160 {}",
                        pm.read_f32(*at + 0xD0).unwrap_or(f32::NAN), pm.read_f32(*at + 0xD4).unwrap_or(f32::NAN),
                        pm.read_f32(*at + 0xD8).unwrap_or(f32::NAN), pm.read_i32(*at + 0x150).unwrap_or(-1), pm.read_i32(*at + 0x160).unwrap_or(-1));
                }
                continue;
            };
            for off in (0..bytes.len().min(old.len())).step_by(4) {
                let a = &old[off..off + 4];
                let b = &bytes[off..off + 4];
                if a == b {
                    continue;
                }
                let (ai, bi) = (i32::from_le_bytes(a.try_into().unwrap()), i32::from_le_bytes(b.try_into().unwrap()));
                let (af, bf) = (f32::from_bits(ai as u32), f32::from_bits(bi as u32));
                // Skip the two floats that always move: elapsed and fraction.
                if name.starts_with("action") && (off == 0xD4 || off == 0xD8) {
                    continue;
                }
                println!("t={t:5.1}s  {name} +0x{off:03X}: {ai} -> {bi}   (f32 {af:.3} -> {bf:.3})");
            }
        }
        for (name, at, _) in &prev {
            if !cur.iter().any(|(_, a, _)| a == at) {
                println!("t={t:5.1}s  {name}: GONE");
            }
        }
        if let Some((_, a, _)) = cur.iter().find(|(n, _, _)| n.starts_with("action")) {
            println!(
                "t={t:5.1}s  elapsed {:.2}/{:.2}  entries {}",
                pm.read_f32(*a + 0xD4).unwrap_or(f32::NAN),
                pm.read_f32(*a + 0xD0).unwrap_or(f32::NAN),
                pm.read_i32(*a + 0xF8).unwrap_or(-1)
            );
        }
        prev = cur;
        std::thread::sleep(std::time::Duration::from_secs(2));
    }
    Ok(())
}

pub fn run(pm: &dyn MemSource, dump_len: usize, examples: usize) -> Result<(), String> {
    let base = pm.module_base();
    let root = pm.read_u64(base + ROOT_STATIC).filter(|v| *v != 0).ok_or("root static is null — no game world")?;
    let world = pm.read_u64(root + 0x8).filter(|v| *v != 0).ok_or("world pointer is null")?;
    let player_count = pm.read_u32(world + 0x1E0).ok_or("cannot read the player count")?;
    if player_count > 64 {
        return Err(format!("player count reads {player_count} — offsets look wrong"));
    }
    println!("root 0x{root:X}  world 0x{world:X}  players {player_count}");

    // ---- research ----------------------------------------------------------
    let tech_data = pm.read_u64(root + 0x4E0).unwrap_or(0);
    let name_count = if tech_data != 0 { pm.read_u32(tech_data + 0x38A48).unwrap_or(0) } else { 0 };
    let names = if tech_data != 0 { pm.read_u64(tech_data + 0x38A58).unwrap_or(0) } else { 0 };
    println!("\n== research in flight ==  (tech name table: {name_count} names at 0x{names:X})");
    let trees = pm.read_u64(world + 0x250).filter(|v| *v != 0).ok_or("tech tree table is null")?;
    for p in 0..player_count as u64 {
        let Some(tree) = pm.read_u64(trees + p * 8).filter(|v| *v != 0) else { continue };
        let count = pm.read_u32(tree + 0x10).unwrap_or(0);
        let Some(records) = pm.read_u64(tree + 0x8).filter(|v| *v != 0) else { continue };
        let Some(ptrs) = pm.read_bytes(records, count as usize * 8) else { continue };
        let mut allocated = 0;
        let mut in_flight = Vec::new();
        for (id, chunk) in ptrs.chunks_exact(8).enumerate() {
            let rec = u64::from_le_bytes(chunk.try_into().unwrap());
            if rec == 0 {
                continue;
            }
            allocated += 1;
            let flags = pm.read_u8(rec + 0x10).unwrap_or(0);
            let pct = pm.read_f32(rec + 0x5C).unwrap_or(0.0);
            if pct > 0.0 && pct < 100.0 {
                let time = pm.read_f32(rec + 0x50).unwrap_or(f32::NAN);
                in_flight.push((id as u32, flags, pct, time, rec));
            }
        }
        println!("  player {p}: tree count {count}, {allocated} records allocated, {} in flight", in_flight.len());
        for (id, flags, pct, time, rec) in in_flight {
            println!(
                "    tech {id:>4} {:<32} flags 0x{flags:02X}  {pct:6.2}%   +0x50={time:.1}  rec 0x{rec:X}",
                tech_name(pm, names, id)
            );
        }
    }

    // ---- training ----------------------------------------------------------
    let table = pm.read_u64(world + 0x138).filter(|v| *v != 0).ok_or("unit table is null")?;
    let unit_count = pm.read_i32(world + 0x140).ok_or("cannot read the unit count")?;
    if !(0..=0x3FFFF).contains(&unit_count) {
        return Err(format!("unit count reads {unit_count} — offsets look wrong"));
    }
    println!("\n== units ==  table 0x{table:X}, {unit_count} slots");
    let Some(ptrs) = pm.read_bytes(table, unit_count as usize * 8) else {
        return Err("cannot read the unit table".into());
    };
    let mut live = 0;
    let mut with_mgr = 0;
    let mut with_action = 0;
    // action type -> (count, examples of (slot, unit, mgr, action))
    let mut by_type: std::collections::BTreeMap<u8, (usize, Vec<(usize, u64, u64, u64)>)> = Default::default();
    for (i, chunk) in ptrs.chunks_exact(8).enumerate() {
        let unit = u64::from_le_bytes(chunk.try_into().unwrap());
        if unit == 0 {
            continue;
        }
        let Some(id) = pm.read_u32(unit + 0x8) else { continue };
        if (id & 0x3FFFF) as usize != i {
            continue;
        }
        live += 1;
        let Some(mgr) = pm.read_u64(unit + 0x98).filter(|v| *v != 0) else { continue };
        with_mgr += 1;
        let Some(action) = pm.read_u64(mgr + 0x58).filter(|v| *v != 0) else { continue };
        with_action += 1;
        let ty = pm.read_u8(action + 0x1C).unwrap_or(0xFF);
        let e = by_type.entry(ty).or_default();
        e.0 += 1;
        if e.1.len() < examples {
            e.1.push((i, unit, mgr, action));
        }
    }
    println!("  {live} live units (id echoes slot), {with_mgr} with a manager at +0x98, {with_action} with a current action");
    println!("\n== current-action types ==");
    for (ty, (n, _)) in &by_type {
        println!("  type {ty:>3}: {n} units");
    }
    for (ty, (n, ex)) in &by_type {
        println!("\n== action type {ty} ({n} units) ==");
        for (slot, unit, mgr, action) in ex {
            let workers = pm.read_i32(unit + 0x470).unwrap_or(-1);
            println!("  unit slot {slot} @0x{unit:X}  workers(+0x470)={workers}  mgr 0x{mgr:X}  action 0x{action:X}");
            println!("    action object:");
            dump(pm, *action, dump_len);
            println!("    manager object:");
            dump(pm, *mgr, dump_len);
        }
    }
    Ok(())
}
