//! A dummy process with a KNOWN, stable memory layout so the entire helper
//! pipeline (AOB scan → absolute pointer → pointer chain → struct/array reads
//! → poll) can be verified on a machine without the game installed.
//!
//! Layout:
//!   static ANCHOR: { marker: [16 bytes unique], world_ptr: u64 }
//!   *world_ptr -> World { match_time: f64, player_count: u32, _pad,
//!                         players_ptr: u64, player_table_ptr: u64 }
//!   *players_ptr -> [Player; 2]              (inline, stride 0x40)
//!   *player_table_ptr -> [*PlayerAlloc; 2]   (pointer table, slots 8 apart)
//!   PlayerAlloc { header: [u8; 0x10], player: Player }
//!   Player { food:f32, wood:f32, gold:f32, favor:f32,
//!            villagers:u32, pop:u32, popCap:u32, military:u32,
//!            age:u32, score:u32, _pad[24] }
//!
//! Both player layouts are exposed on purpose. The **pointer table** is the
//! primary storage and models what Retold actually does: each player is a
//! separate heap allocation (they can land arbitrarily far apart — subtracting
//! two players' addresses gives garbage, not a stride), reached through a
//! table of pointers, each pointing at a wrapper whose record starts 0x10 in.
//! The **inline array** is a mirror refreshed every tick, kept for the classic
//! contiguous layout: `signatures/test-target.json` reads it, and
//! `signatures/test-target-ptr.json` reads the table.
//!
//! A background thread mutates the values on a curve so `--poll` shows motion.
//!
//! The ANCHOR lives in a module `static` (.data) — inside the scanned image
//! range, exactly like a real game's world-pointer global — so the AOB scan
//! finds it. World/players are heap-allocated and reached by dereferencing the
//! anchor's pointer (ReadProcessMemory is not limited to the module range).

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

#[repr(C)]
struct Anchor {
    marker: [u8; 16],
    /// Set at runtime to the address of the heap World. Interior mutability
    /// keeps ANCHOR a single immutable static (one marker copy in .data).
    world_ptr: AtomicU64,
}

/// The one anchor instance, in the module image. Its 16-byte marker is the
/// unique AOB the scanner locates; the u64 at +16 points to World.
#[used]
static ANCHOR: Anchor = Anchor {
    marker: [
        0x4F, 0x42, 0x4C, 0x53, 0x4B, 0xAB, 0xCD, 0xEF, 0x13, 0x37, 0xDE, 0xAD, 0xBE, 0xEF, 0x00,
        0x99,
    ],
    world_ptr: AtomicU64::new(0),
};

#[repr(C)]
struct World {
    match_time: f64,
    player_count: u32,
    _pad: u32,
    players_ptr: u64,
    /// -> [*PlayerAlloc; 2]: the pointer-table layout, at World+0x18.
    player_table_ptr: u64,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Player {
    food: f32,
    wood: f32,
    gold: f32,
    favor: f32,
    villagers: u32,
    pop: u32,
    pop_cap: u32,
    military: u32,
    age: u32,
    score: u32,
    _pad: [u8; 24],
}

impl Player {
    const fn zero() -> Self {
        Player {
            food: 0.0,
            wood: 0.0,
            gold: 0.0,
            favor: 0.0,
            villagers: 0,
            pop: 0,
            pop_cap: 0,
            military: 0,
            age: 0,
            score: 0,
            _pad: [0; 24],
        }
    }
}

/// A player as the pointer-table layout allocates it: its own heap object,
/// with the record starting past a header — so a table slot points 0x10
/// *before* the record, exercising the config's `recordOffset`.
#[repr(C)]
struct PlayerAlloc {
    header: [u8; 0x10],
    player: Player,
}

// std::mem::size_of::<Player>() must equal the stride in test-target.json (0x40).
const _: () = assert!(std::mem::size_of::<Player>() == 0x40);

fn main() {
    // Leak boxes so their addresses are stable for the lifetime of the
    // process. The two PlayerAllocs are deliberately separate allocations,
    // with a spacer between them so they cannot end up adjacent — like the
    // real game, no stride connects them.
    let alloc_a: &'static mut PlayerAlloc =
        Box::leak(Box::new(PlayerAlloc { header: [0xA1; 0x10], player: Player::zero() }));
    let _spacer: &'static mut [u8; 1 << 20] = Box::leak(Box::new([0u8; 1 << 20]));
    let alloc_b: &'static mut PlayerAlloc =
        Box::leak(Box::new(PlayerAlloc { header: [0xB2; 0x10], player: Player::zero() }));
    for a in [&mut *alloc_a, &mut *alloc_b] {
        a.player.food = 300.0;
        a.player.pop_cap = 20;
    }

    // The pointer table: two slots, 8 bytes apart, pointing at the wrappers.
    let table: &'static mut [u64; 2] = Box::leak(Box::new([
        alloc_a as *const PlayerAlloc as u64,
        alloc_b as *const PlayerAlloc as u64,
    ]));

    // The inline mirror, refreshed every tick.
    let players: &'static mut [Player; 2] = Box::leak(Box::new([Player::zero(); 2]));

    let world: &'static mut World = Box::leak(Box::new(World {
        match_time: 0.0,
        player_count: 2,
        _pad: 0,
        players_ptr: players.as_ptr() as u64,
        player_table_ptr: table.as_ptr() as u64,
    }));

    // Point the module-static anchor at the heap World.
    ANCHOR.world_ptr.store(world as *const World as u64, Ordering::SeqCst);

    let anchor_addr = &ANCHOR as *const Anchor as u64;
    println!("test-target running. anchor=0x{anchor_addr:X} pid={}", std::process::id());
    println!(
        "players are separate allocations 0x{:X} bytes apart, table at 0x{:X}",
        (alloc_a as *const PlayerAlloc as u64).abs_diff(alloc_b as *const PlayerAlloc as u64),
        table.as_ptr() as u64
    );
    println!("attach with: obelisk-helper --exe test-target.exe --config signatures/test-target.json --scan --poll 2");

    // Mutate the real (separately allocated) records on a curve so pollers
    // see motion, then refresh the inline mirror from them.
    let mut t = 0.0f64;
    loop {
        t += 0.25;
        world.match_time = t;
        for (i, a) in [&mut *alloc_a, &mut *alloc_b].into_iter().enumerate() {
            let p = &mut a.player;
            let rate = 4.0 + i as f32 * 0.5;
            p.food += rate;
            p.wood += rate * 0.7;
            p.gold += rate * 0.5;
            p.favor += 0.1;
            p.villagers = 3 + (t as u32 / 10);
            p.pop = p.villagers + p.military;
            if p.pop >= p.pop_cap {
                p.pop_cap += 10;
            }
            p.age = ((t as u32) / 120).min(4);
            p.military = ((t as u32) / 20).min(40);
            p.score = (p.food + p.wood + p.gold) as u32 / 10 + p.age * 500;
        }
        players[0] = alloc_a.player;
        players[1] = alloc_b.player;
        std::thread::sleep(Duration::from_millis(250));
    }
}
