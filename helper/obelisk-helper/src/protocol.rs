//! NDJSON protocol types shared with the Electron main process. Mirrors
//! packages/shared/src/helperProtocol.ts and signatureSchema.ts.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

// ---- Signature config (subset consumed by the helper) ----

#[derive(Debug, Clone, Deserialize)]
pub struct SignatureFile {
    #[serde(rename = "schemaVersion")]
    pub schema_version: u32,
    pub game: GameInfo,
    pub signatures: BTreeMap<String, AobSignature>,
    pub chains: BTreeMap<String, PointerChain>,
    pub structs: BTreeMap<String, StructDef>,
    pub bindings: Bindings,
}

#[derive(Debug, Clone, Deserialize)]
pub struct GameInfo {
    #[serde(rename = "exeName")]
    pub exe_name: String,
    #[serde(rename = "buildVersion")]
    pub build_version: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AobSignature {
    /// Absent only for `module-offset`, which needs no scan.
    pub pattern: Option<String>,
    pub module: Option<String>,
    pub resolve: AobResolve,
    #[serde(rename = "expectUnique", default = "default_true")]
    pub expect_unique: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum AobResolve {
    Match,
    RipRelative {
        #[serde(rename = "instrOffset", default)]
        instr_offset: usize,
        #[serde(rename = "dispOffset")]
        disp_offset: usize,
        #[serde(rename = "instrLen")]
        instr_len: usize,
    },
    Absolute {
        #[serde(rename = "readAt")]
        read_at: i64,
    },
    /// moduleBase + offset, no scan. For when no code reference to the static
    /// could be found to anchor an AOB to.
    ModuleOffset { offset: String },
}

#[derive(Debug, Clone, Deserialize)]
pub struct PointerChain {
    pub base: String,
    /// Hex strings like "0x10"; parsed to i64 at load.
    pub offsets: Vec<String>,
    #[serde(rename = "finalIsAddress", default = "default_true")]
    pub final_is_address: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StructDef {
    pub stride: Option<String>,
    pub fields: BTreeMap<String, StructField>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StructField {
    pub offset: String,
    #[serde(rename = "type")]
    pub ty: FieldType,
    #[serde(rename = "maxLen")]
    pub max_len: Option<usize>,
    /// Added to the raw numeric value after reading, so per-build encoding
    /// quirks (an enum numbered from 1 where the UI indexes from 0, say) stay
    /// in the config rather than in code. Ignored for string fields.
    #[serde(default)]
    pub bias: f64,
    /// The slot at `offset` holds a POINTER to the value rather than the
    /// value itself — read the qword, then read the typed value at its
    /// target. Retold stores player names this way (wchar_t* at +0xE8).
    #[serde(default)]
    pub deref: bool,
    /// Added AFTER `deref`, before the typed read. Lets several fields share
    /// one pointer slot and differ only by their index into what it points
    /// at — Retold's gathered-resource totals are one array behind a single
    /// pointer, at `resourceId * 8`.
    #[serde(rename = "derefOffset", default = "default_zero_hex")]
    pub deref_offset: String,
    /// Extra hops between the first `deref` and the final `derefOffset`: each
    /// entry is added to the pointer and then dereferenced again.
    ///
    /// Retold needs this because the object carrying a value is often not the
    /// object a binding lands on. Current resources are the case that forced
    /// it: the statistics object holds a back-pointer to its player at `+0x20`
    /// and the resource array hangs off *that* at `+0x468`, so reaching it is
    /// `+0x20 → deref → +0x468 → deref → + resourceId*8`. One dereference
    /// cannot express that, and a field that cannot be expressed reads as
    /// nothing at all rather than as an error.
    #[serde(rename = "derefOffsets", default)]
    pub deref_offsets: Vec<String>,
    /// Undo an on-disk encoding before the value means anything. Retold
    /// obfuscates its gathered totals, and the raw dword is neither the
    /// number nor even the right type until this is applied.
    pub transform: Option<ValueTransform>,
    /// Translate the numeric value to a string through this table (keys are
    /// the number rendered in decimal). An unmapped value reads as an error,
    /// not a guess — the table is expected to grow by observation. Retold's
    /// major-god IDs use this.
    #[serde(rename = "valueMap")]
    pub value_map: Option<BTreeMap<String, String>>,
}

/// Bit-level decoding applied to a raw integer read, in this order: add, xor,
/// reinterpret, floor. Only integer field types can carry one — every step is
/// an operation on bits, not on a number.
///
/// Retold's per-player gathered totals need all four: the stored dword is
/// `(value + 0x5BFFCF66) ^ 0x723B74F9` reversed, the result is an `f32`'s bit
/// pattern rather than a count, and the game truncates it for display.
#[derive(Debug, Clone, Deserialize)]
pub struct ValueTransform {
    /// Added first, wrapping at the field's width.
    pub add: Option<String>,
    /// XORed after the add.
    pub xor: Option<String>,
    /// Reinterpret the resulting bits as this type — a bit cast, not a
    /// numeric conversion.
    pub reinterpret: Option<FieldType>,
    /// Truncate toward zero at the end. The game's own screens truncate
    /// rather than round, and an overlay that rounds disagrees with them on
    /// roughly half of all values.
    #[serde(default)]
    pub floor: bool,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum FieldType {
    F32,
    F64,
    I32,
    U32,
    U64,
    U8,
    Utf16,
    Utf8,
}

#[derive(Debug, Clone, Deserialize)]
pub struct Bindings {
    #[serde(rename = "playerArray")]
    pub player_array: PlayerArrayBinding,
    #[serde(rename = "matchTime")]
    pub match_time: Option<MatchTimeBinding>,
    /// Per-player unit counts read from the game's proto-indexed unit
    /// registries (see docs/retold-findings.md). Optional: absent means no
    /// manager sweep runs at all.
    #[serde(rename = "unitCounts")]
    pub unit_counts: Option<UnitCountsBinding>,
    /// A chain-reachable INLINE array of per-player stat rows (Retold's
    /// match-statistics tracker: resources gathered, peaks), merged into
    /// the player rows by the game's player number, which each row carries
    /// in `slotField`. Re-resolved every poll — the tracker is rebuilt per
    /// match and the chain is cheap.
    #[serde(rename = "statsArray")]
    pub stats_array: Option<StatsArrayBinding>,
    /// Per-player kill counts by victim proto, from the telemetry-statistics
    /// object. Optional: absent means kills are never read.
    #[serde(rename = "killCounts")]
    pub kill_counts: Option<KillCountsBinding>,
    /// Per-player upgrade-tech statuses from the game's per-player tech
    /// trees. Optional: absent means tech state is never read.
    #[serde(rename = "techStatus")]
    pub tech_status: Option<TechStatusBinding>,
    /// The observer gate. Optional ONLY so older configs and the test target
    /// keep loading; when a config declares it, it governs every snapshot.
    #[serde(rename = "observerGate")]
    pub observer_gate: Option<ObserverGateBinding>,
    /// Is the postgame report on screen? Optional: absent means the helper
    /// never says, and the app falls back to its frozen-clock heuristic.
    #[serde(rename = "postgameScreen")]
    pub postgame_screen: Option<PostgameScreenBinding>,
    /// WHICH relic every relic unit is, from the game's relic manager.
    /// Optional: absent means relics are named only once garrisoned.
    pub relics: Option<RelicsBinding>,
    /// Map size and per-player building positions — the app derives
    /// territory from them. Optional: absent means no positions are read.
    #[serde(rename = "mapControl")]
    pub map_control: Option<MapControlBinding>,
    /// Per-player training queues, read off each building's action list.
    /// Optional: absent means no training is read.
    #[serde(rename = "trainQueue")]
    pub train_queue: Option<TrainQueueBinding>,
}

/// The train-queue route (docs/retold-findings.md, "The queue column"):
/// a player's buildings come from their unit registry (like `mapControl`),
/// each handle's `+0x0` is the unit id, `[[world+unitTableOffset] + (id &
/// idMask)*8]` is the unit object (its `+unitIdOffset` echoes the id — the
/// liveness check, from kbUnitGetProtoUnitID's own walk), `[unit +
/// actionsOffset]` its action manager whose list (`+listCountOffset`,
/// `+listPtrOffset`) holds the actions; a train action (type byte at
/// `+actionTypeOffset` == `trainType`) carries total/elapsed/fraction floats
/// and a queue array (`[+queuePtrOffset]`, count at `+queueCountOffset`)
/// whose first entry's first u32 is the proto being trained. Every offset
/// is a per-build fact and lives here; the mechanism is the helper's.
#[derive(Debug, Clone, Deserialize)]
pub struct TrainQueueBinding {
    /// Chain resolving to the WORLD object (worldRoot -> +0x0 -> +0x8).
    pub chain: String,
    #[serde(rename = "unitTableOffset")]
    pub unit_table_offset: String,
    #[serde(rename = "unitCountOffset")]
    pub unit_count_offset: String,
    /// Offset on the unit object of the u32 unit id (generation bits included).
    #[serde(rename = "unitIdOffset")]
    pub unit_id_offset: String,
    /// Mask turning a unit id into its table slot.
    #[serde(rename = "idMask", default = "default_id_mask")]
    pub id_mask: String,
    #[serde(rename = "actionsOffset")]
    pub actions_offset: String,
    #[serde(rename = "listCountOffset")]
    pub list_count_offset: String,
    #[serde(rename = "listPtrOffset")]
    pub list_ptr_offset: String,
    #[serde(rename = "actionTypeOffset")]
    pub action_type_offset: String,
    #[serde(rename = "trainType")]
    pub train_type: u8,
    #[serde(rename = "totalOffset")]
    pub total_offset: String,
    #[serde(rename = "elapsedOffset")]
    pub elapsed_offset: String,
    #[serde(rename = "fractionOffset")]
    pub fraction_offset: String,
    #[serde(rename = "queuePtrOffset")]
    pub queue_ptr_offset: String,
    #[serde(rename = "queueCountOffset")]
    pub queue_count_offset: String,
    /// Offset within a queue entry of the proto id.
    #[serde(rename = "entryProtoOffset", default = "default_zero_hex")]
    pub entry_proto_offset: String,
    /// Byte distance between queue entries (0x28 — the game's own
    /// queue-size routine walks them at that stride).
    #[serde(rename = "entryStride", default = "default_entry_stride")]
    pub entry_stride: String,
    /// Offset within an entry of a flag byte the game's count SKIPS when
    /// set (+0x21). Absent = every entry counts.
    #[serde(rename = "entryFlagOffset", default)]
    pub entry_flag_offset: Option<String>,
    /// The protos whose units can train — the proto table's buildings.
    /// Only the ones a player owns cost a read.
    #[serde(rename = "trainerProtos")]
    pub trainer_protos: Vec<u32>,
    /// Upper bound on buildings of one proto per player (a registry entry
    /// claiming more is a misread).
    #[serde(rename = "maxPerProto", default = "default_max_per_proto")]
    pub max_per_proto: u32,
    #[serde(default)]
    pub notes: Option<String>,
}

fn default_id_mask() -> String {
    "0x3FFFF".into()
}
fn default_max_per_proto() -> u32 {
    256
}
fn default_entry_stride() -> String {
    "0x28".into()
}

/// One proto a player is training, aggregated across their buildings.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct TrainQueueItem {
    pub proto: u32,
    /// Items queued for this proto across every building training it.
    pub count: u32,
    /// Percent complete of the furthest-along one, 0..100.
    pub pct: f32,
}

/// Inputs for the app's territory ("map control") derivation: the map's
/// dimensions from the terrain object (the game's own kbGetMapXSize route:
/// `i32 tiles * f32 tileSize`), and each player's building positions from
/// their unit registry — the entry handles carry x/z at `posXOffset` /
/// `posZOffset`, and `buildingProtos` names which entries are buildings.
#[derive(Debug, Clone, Deserialize)]
pub struct MapControlBinding {
    #[serde(rename = "terrainChain")]
    pub terrain_chain: String,
    #[serde(rename = "tilesXOffset")]
    pub tiles_x_offset: String,
    #[serde(rename = "tilesZOffset")]
    pub tiles_z_offset: String,
    #[serde(rename = "tileSizeOffset")]
    pub tile_size_offset: String,
    #[serde(rename = "posXOffset")]
    pub pos_x_offset: String,
    #[serde(rename = "posZOffset")]
    pub pos_z_offset: String,
    #[serde(rename = "buildingProtos")]
    pub building_protos: Vec<u32>,
    /// Military (non-building) protos whose unit positions are reported as
    /// `RawPlayerData.army` — the army-presence half of map control.
    /// Empty means the helper reports no army positions at all.
    #[serde(rename = "armyProtos", default)]
    pub army_protos: Vec<u32>,
    /// An entry claiming more than this many units is a registry that did
    /// not resolve, not a real building list.
    #[serde(rename = "maxPerProto", default = "default_relic_cap")]
    pub max_per_proto: u32,
}

/// The relic manager, read out of the game's own `kbRelicGetTechID`
/// (docs/retold-findings.md, "Relic identity — the relic manager"): `chain`
/// resolves to the manager, which holds a relic TYPE table (stride
/// `typeStride`, tech id at `typeTechOffset`, count at `typeCountOffset`)
/// and a PLACED list of `{unitId, typeIndex}` pairs (stride `placedStride`,
/// count at `placedCountOffset`). A player's relic units come from their
/// unit registry's `relicProto` entry, whose element handles carry the unit
/// id at `+0x0` — so every relic a player owns, garrisoned or still on
/// someone's back, resolves to its tech and therefore its name.
#[derive(Debug, Clone, Deserialize)]
pub struct RelicsBinding {
    /// Chain resolving to the relic manager.
    pub chain: String,
    #[serde(rename = "typesOffset")]
    pub types_offset: String,
    #[serde(rename = "typeCountOffset")]
    pub type_count_offset: String,
    #[serde(rename = "typeStride")]
    pub type_stride: String,
    #[serde(rename = "typeTechOffset")]
    pub type_tech_offset: String,
    #[serde(rename = "placedOffset")]
    pub placed_offset: String,
    #[serde(rename = "placedCountOffset")]
    pub placed_count_offset: String,
    #[serde(rename = "placedStride")]
    pub placed_stride: String,
    /// The Relic proto id in the unit registry (601 on this build).
    #[serde(rename = "relicProto")]
    pub relic_proto: u32,
    /// Sanity caps: a count beyond these is a manager that did not resolve.
    #[serde(rename = "maxTypes", default = "default_relic_cap")]
    pub max_types: u32,
    #[serde(rename = "maxPlaced", default = "default_relic_cap")]
    pub max_placed: u32,
}

fn default_relic_cap() -> u32 {
    256
}

/// The postgame-screen probe, read out of the game's own mode manager
/// (docs/retold-findings.md, "The postgame screen — the mode stack"):
/// `chain` resolves to the manager, whose `stackOffset` holds a pointer to
/// the array of ACTIVE mode objects and `countOffset` its depth; each mode
/// object carries its id at `modeIdOffset`. The postgame report is a mode
/// pushed over the running game, so it is on that stack exactly while the
/// summary is up — including when the caster returns to the map view and
/// back, which pops and re-pushes it.
#[derive(Debug, Clone, Deserialize)]
pub struct PostgameScreenBinding {
    /// Chain resolving to the mode manager.
    pub chain: String,
    /// Offset within the manager of the pointer to the active-mode array.
    #[serde(rename = "stackOffset")]
    pub stack_offset: String,
    /// Offset within the manager of the i32 active-mode count.
    #[serde(rename = "countOffset")]
    pub count_offset: String,
    /// Offset within a mode object of its u32 id.
    #[serde(rename = "modeIdOffset")]
    pub mode_id_offset: String,
    /// The PostGame mode's id (0x12 on build 100.19.x).
    #[serde(rename = "postgameModeId")]
    pub postgame_mode_id: u32,
    /// Deepest stack the probe will walk; a count beyond it is treated as
    /// garbage (the manager was not resolved) rather than as a real depth.
    #[serde(rename = "maxDepth", default = "default_max_depth")]
    pub max_depth: u32,
}

fn default_max_depth() -> u32 {
    8
}

/// Obelisk exists to help people watch a match they can already see in full —
/// a caster observing, or a replay. It must not become a way for a PLAYER to
/// read an opponent's economy. This binding is that boundary: `chain` reads
/// the game's own state enum (what the local user is doing) and only
/// `allow_states` may produce data.
///
/// It lives in the helper, not the app, because the app is one consumer among
/// several (overlay, OBS clients, the state bus) and a UI-level check would
/// leave the data flowing behind it. Every failure mode denies: see
/// `gate_allows`.
#[derive(Debug, Clone, Deserialize)]
pub struct ObserverGateBinding {
    /// Chain resolving to the u32 game-state enum.
    pub chain: String,
    /// State values that may produce data. Everything else is blocked.
    #[serde(rename = "allowStates")]
    pub allow_states: Vec<u32>,
}

/// The tech-status route, read out of the game's own `kbTechGetStatus`
/// implementation (docs/retold-findings.md, "Tech status — the accessor
/// decoded"): `chain` resolves to a table of per-player TECH TREE pointers
/// indexed by the game's player number; each tree carries its tech count
/// (`countOffset`, checked against `expectedCount` so a stale tree reads as
/// nothing) and a per-tech record pointer array (`recordsOffset`, 8-byte
/// stride, indexed directly by tech id); each record's status flags byte sits
/// at `statusOffset` — bit 1 set = active/researched (2), else bit 0 =
/// obtainable (1) / unobtainable (0), the game's own cTechStatus encoding.
#[derive(Debug, Clone, Deserialize)]
pub struct TechStatusBinding {
    /// Chain resolving to the per-player tech-tree pointer table.
    pub chain: String,
    /// Offset within a tree of the per-tech record pointer array.
    #[serde(rename = "recordsOffset")]
    pub records_offset: String,
    /// Offset within a tree of the u32 tech count.
    #[serde(rename = "countOffset")]
    pub count_offset: String,
    /// The game's total tech count (1455 on build 100.19.x). A tree reading
    /// anything else is stale memory or another build; report nothing.
    #[serde(rename = "expectedCount")]
    pub expected_count: u32,
    /// Offset within a tech record of the status flags byte.
    #[serde(rename = "statusOffset")]
    pub status_offset: String,
    /// Offset within a tech record of the research-progress f32, on
    /// kbTechGetPercentComplete's own 0..100 scale (researched techs read
    /// exactly 100.0). Absent = progress is not read.
    #[serde(rename = "progressOffset", default)]
    pub progress_offset: Option<String>,
    /// Read research progress for EVERY tech in the tree, not just
    /// `tech_ids` — the research queue shows whatever is in flight. One
    /// bulk read of the record pointer array per player per tick, then one
    /// read per allocated record. Needs `progress_offset`.
    #[serde(rename = "progressAll", default)]
    pub progress_all: bool,
    /// Byte distance between consecutive tree-table slots.
    #[serde(rename = "slotStride", default = "default_slot_stride")]
    pub slot_stride: String,
    /// Tech ids to read — the proto table's `upgrades` indices.
    #[serde(rename = "techIds")]
    pub tech_ids: Vec<u32>,
}

/// The lookup no pointer chain can express: each player object carries a u32
/// INDEX (at `playerIndexOffset`) into a registry of records behind the
/// `registry` signature — "read an index here, look it up over there". The
/// record's object holds a per-proto kills array (`arrayOffset`) and a
/// total-units-killed counter (`totalOffset`). This is Retold's
/// telemetry-statistics route, documented in docs/retold-findings.md and
/// prototyped by `statsprobe.rs`; the offsets live in the config because they
/// are per-build facts, not properties of the mechanism.
#[derive(Debug, Clone, Deserialize)]
pub struct KillCountsBinding {
    /// Signature resolving to the static that holds the registry pointer.
    pub registry: String,
    /// Offset of the record-table pointer within the registry object.
    #[serde(rename = "recordsOffset")]
    pub records_offset: String,
    /// Offset of the record count within the registry object.
    #[serde(rename = "countOffset")]
    pub count_offset: String,
    #[serde(rename = "recordStride")]
    pub record_stride: String,
    /// Offset within a record of the stats-object pointer. A record whose
    /// first i32 is -1 holds nothing — the game's own empty-slot sentinel.
    #[serde(rename = "recordPtrOffset")]
    pub record_ptr_offset: String,
    /// Offset on the PLAYER object of the u32 registry index (0xFFFFFFFF =
    /// no record).
    #[serde(rename = "playerIndexOffset")]
    pub player_index_offset: String,
    /// Offset on the stats object of the per-proto kills array pointer.
    #[serde(rename = "arrayOffset")]
    pub array_offset: String,
    /// Offset on the stats object of the total-units-killed i32, emitted
    /// into `values.unitsKilled` when present.
    #[serde(rename = "totalOffset")]
    pub total_offset: Option<String>,
    /// Concrete proto entries to read from the array, 4 bytes each.
    pub entries: u32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StatsArrayBinding {
    pub chain: String,
    #[serde(rename = "struct")]
    pub struct_: String_,
    /// Required for `inline`, where a row must identify itself because its
    /// position proves nothing. A `pointer` table is indexed BY the game's
    /// player number, so the index is the identity and this is omitted.
    #[serde(rename = "slotField")]
    pub slot_field: Option<String>,
    #[serde(rename = "maxPlayers", default = "default_max_players")]
    pub max_players: usize,
    /// `inline` is a contiguous stride array of rows. `pointer` is a table of
    /// pointers to rows allocated wherever the heap put them — which is how
    /// Retold stores players, so the rows can be hundreds of MB apart.
    #[serde(default)]
    pub element: ElementKind,
    /// Pointer mode: byte distance between consecutive pointer slots.
    #[serde(rename = "slotStride", default = "default_slot_stride")]
    pub slot_stride: String,
    /// Pointer mode: a pointer chain walked from each table entry to reach the
    /// record. Every offset is added and then DEREFERENCED, so `["0x240"]`
    /// means "the record is the pointer stored at entry+0x240", not
    /// "entry+0x240". Empty means the table entry is already the record.
    ///
    /// Retold needs one hop: its table holds per-player objects, and the
    /// statistics are a separate object hanging off one.
    #[serde(rename = "recordOffsets", default)]
    pub record_offsets: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UnitCountsBinding {
    /// The game's proto count — the size every unit registry vector carries,
    /// and the structural needle the manager sweep anchors on. A property of
    /// the game's data files (5246 on build 100.19.17020.0); a patch that
    /// adds unit types changes it.
    #[serde(rename = "registryEntries")]
    pub registry_entries: u32,
    /// Output field name → registry index. Indexes below the proto count are
    /// concrete unit types; the 5000+ zone is the abstract-type lists (e.g.
    /// AbstractFishingShip), which cover every civilisation's variant of a
    /// unit in one entry.
    pub protos: BTreeMap<String, u32>,
    /// Report the WHOLE registry per player in `RawPlayerData.units`, not
    /// just the named `protos`. The registry is read as one buffer either
    /// way, so this costs nothing extra to produce; only nonzero entries are
    /// sent, which is on the order of a hundred per player.
    #[serde(rename = "reportAll", default)]
    pub report_all: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct PlayerArrayBinding {
    /// Required for `inline`/`pointer`; `vtable-scan` needs no chain.
    pub chain: Option<String>,
    #[serde(rename = "struct")]
    pub struct_: String_,
    #[serde(rename = "countChain")]
    pub count_chain: Option<String>,
    #[serde(rename = "maxPlayers", default = "default_max_players")]
    pub max_players: usize,
    #[serde(rename = "skipGaia", default = "default_true")]
    pub skip_gaia: bool,
    /// How the array stores its records. `inline` is the classic contiguous
    /// struct array (`base + idx * struct.stride`). `pointer` is a table of
    /// pointers to records allocated wherever the heap put them — Retold does
    /// this; the records can be hundreds of MB apart.
    #[serde(default)]
    pub element: ElementKind,
    /// Pointer mode: byte distance between consecutive pointer slots.
    #[serde(rename = "slotStride", default = "default_slot_stride")]
    pub slot_stride: String,
    /// Pointer mode: added to each dereferenced pointer to reach the record —
    /// non-zero when the pointer targets a containing wrapper object.
    #[serde(rename = "recordOffset", default = "default_zero_hex")]
    pub record_offset: String,
    /// `vtable-scan` only: signature resolving to the vtable *address*, which
    /// is the value every instance stores at `+0x0`.
    pub vtable: Option<String>,
    /// `vtable-scan` only: a chain to a table of pointers to the same records
    /// the sweep hunts, walked before sweeping so rows exist on the first poll.
    ///
    /// This does not replace the sweep — the sweep reaches instances no chain
    /// leads to, and other targets ride the same pass — but it takes the
    /// player rows off the critical path, which is most of what the overlay
    /// needs to draw. Seeded addresses are not trusted on the chain's word:
    /// each is checked against the vtable exactly like a swept one, so a stale
    /// or wrong entry drops out instead of showing a phantom player.
    #[serde(rename = "seedChain")]
    pub seed_chain: Option<String>,
    /// A chain that resolves to a record of the JOINED class only while
    /// someone is actually watching a match — the positive test for "show the
    /// overlay".
    ///
    /// It has to be a UI object, because Retold plays a real match behind its
    /// main menu as a backdrop. Every simulation-side signal — a resolvable
    /// world, a populated player table, objects carrying their vtable and
    /// their own player number, a running clock, growing resource totals — is
    /// true of that backdrop, since it genuinely is a game. What the backdrop
    /// has no use for is a HUD, so the viewed player's economy record is
    /// absent there and present whenever a match is really on screen.
    #[serde(rename = "matchChain")]
    pub match_chain: Option<String>,
    /// Name of a struct field carrying the game's own player number, used as
    /// the row's slot. Without it slots fall back to address order, which is
    /// stable within a match but says nothing about which player is which.
    #[serde(rename = "slotField")]
    pub slot_field: Option<String>,
    /// A second record class merged into every row. Retold splits what the
    /// overlay shows across two unrelated classes — one carries the player
    /// number and age, the other the economy — and they are matched by equal
    /// field values rather than by position, since neither is an array.
    pub join: Option<JoinBinding>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct JoinBinding {
    #[serde(rename = "struct")]
    pub struct_: String_,
    /// Signature resolving to the joined class's vtable.
    pub vtable: String,
    /// Fields that must be present and equal in both records for them to be
    /// the same player. Declare them in both structs, at their own offsets.
    pub on: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum ElementKind {
    #[default]
    Inline,
    Pointer,
    /// Find records by sweeping memory for their class vtable rather than by
    /// following a pointer chain. Slower (a full sweep) but it reaches *every*
    /// instance, and it depends only on a module-relative constant — which is
    /// why it survives the heap teardowns that broke every chain into this data.
    VtableScan,
}

// `struct` is a reserved word; accept the JSON key "struct".
#[derive(Debug, Clone, Deserialize)]
#[serde(transparent)]
pub struct String_(pub String);

impl PlayerArrayBinding {}

#[derive(Debug, Clone, Deserialize)]
pub struct MatchTimeBinding {
    pub chain: String,
    #[serde(rename = "type")]
    pub ty: FieldType,
}

fn default_true() -> bool {
    true
}
fn default_max_players() -> usize {
    8
}
fn default_slot_stride() -> String {
    "0x8".to_string()
}
fn default_zero_hex() -> String {
    "0x0".to_string()
}

// ---- Commands (app → helper) ----

#[derive(Debug, Deserialize)]
#[serde(tag = "cmd", rename_all = "camelCase")]
pub enum HelperCmd {
    /// Attach to a target. `source` selects the backend: omitted or "native"
    /// reads a process on this machine, "vmm" reads a process inside a VM
    /// guest from the host via MemProcFS. The extra fields are optional so
    /// callers that predate host-to-guest support keep working unchanged.
    Attach {
        #[serde(rename = "exeName")]
        exe_name: String,
        #[serde(default)]
        source: Option<String>,
        /// LeechCore device string, e.g. "hvmm" or "hvmm://id=3".
        #[serde(default)]
        device: Option<String>,
        #[serde(rename = "vmmDll", default)]
        vmm_dll: Option<String>,
    },
    LoadConfig { config: SignatureFile },
    Scan,
    Poll { hz: f64 },
    StopPoll,
    ReadProbe { address: String, #[serde(rename = "type")] ty: String },
    /// Report the attached game's window client area, for overlay docking.
    QueryWindow,
    Shutdown,
}

// ---- Events (helper → app) ----

#[derive(Debug, Serialize)]
#[serde(tag = "evt", rename_all = "camelCase")]
pub enum HelperEvt {
    Ready { version: String },
    Attached { pid: u32, #[serde(rename = "moduleBase")] module_base: String, #[serde(rename = "buildVersion")] build_version: String },
    Detached { reason: String },
    ConfigLoaded { #[serde(rename = "buildVersion")] build_version: String },
    ScanResult { signatures: BTreeMap<String, ScanResultEntry>, chains: BTreeMap<String, ScanResultEntry> },
    Snapshot { raw: RawSnapshot },
    /// The match clock jumped backward: the world is being torn down and
    /// rebuilt right now — a match is loading (or a replay was restarted or
    /// seeked). Emitted at the moment of detection, well before the rebuilt
    /// world's records are sweepable, so the app can show a loading state.
    WorldRebuilt,
    ProbeResult { address: String, value: Option<serde_json::Value>, error: Option<String> },
    /// The game window's client area in physical screen pixels. `found` false
    /// means no visible window (not running, or a guest-VM process); when
    /// `minimized` the coordinates are meaningless and must not be applied.
    /// `focused` reports whether the game is the foreground window.
    WindowRect { found: bool, minimized: bool, focused: bool, x: i32, y: i32, width: i32, height: i32 },
    /// A caster hotkey chord was pressed (see hotkeys.rs). `name` is the
    /// action, not the keys — the app decides what the action does.
    Hotkey { name: String },
    Error { fatal: bool, message: String },
}

#[derive(Debug, Serialize, Clone)]
pub struct ScanResultEntry {
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(rename = "matchCount", skip_serializing_if = "Option::is_none")]
    pub match_count: Option<usize>,
    #[serde(rename = "failedStep", skip_serializing_if = "Option::is_none")]
    pub failed_step: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl ScanResultEntry {
    pub fn ok(address: u64) -> Self {
        Self { status: "ok".into(), address: Some(format!("0x{address:X}")), match_count: None, failed_step: None, detail: None }
    }
    pub fn not_found() -> Self {
        Self { status: "not-found".into(), address: None, match_count: Some(0), failed_step: None, detail: None }
    }
    pub fn ambiguous(count: usize) -> Self {
        Self { status: "ambiguous".into(), address: None, match_count: Some(count), failed_step: None, detail: None }
    }
    pub fn deref_failed(step: usize, at: u64) -> Self {
        Self { status: "deref-failed".into(), address: None, match_count: None, failed_step: Some(step), detail: Some(format!("failed at 0x{at:X}")) }
    }
}

#[derive(Debug, Serialize)]
pub struct RawSnapshot {
    #[serde(rename = "matchTimeSec", skip_serializing_if = "Option::is_none")]
    pub match_time_sec: Option<f64>,
    /// The postgame report is on screen (`bindings.postgameScreen`). Omitted
    /// when the config has no such binding or the probe could not read, so
    /// absence means "unknown", never "no".
    #[serde(rename = "onPostgameScreen", skip_serializing_if = "Option::is_none")]
    pub on_postgame_screen: Option<bool>,
    /// Map dimensions in game units, `[x, z]` (`bindings.mapControl`).
    #[serde(rename = "mapSize", skip_serializing_if = "Option::is_none")]
    pub map_size: Option<(f32, f32)>,
    pub players: Vec<RawPlayerData>,
}

#[derive(Debug, Serialize)]
pub struct RawPlayerData {
    pub slot: u32,
    pub values: BTreeMap<String, serde_json::Value>,
    pub errors: BTreeMap<String, String>,
    /// Whole-registry unit counts, `protoId → count`, nonzero only. Present
    /// only when `unitCounts.reportAll` is set; omitted from the wire
    /// otherwise so existing consumers see the message shape they always did.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub units: Option<BTreeMap<String, u32>>,
    /// Kills by victim proto id, `protoId → kills`, nonzero only. Present
    /// only when `killCounts` is configured and this player's statistics
    /// object resolved — absence means "could not read", never "no kills".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kills: Option<BTreeMap<String, u32>>,
    /// Upgrade-tech statuses, `techId → 0/1/2` (the game's cTechStatus
    /// encoding), for the ids `techStatus.techIds` names. Present only when
    /// the player's tech tree resolved and its count matched the config —
    /// absence means "could not read", never "nothing researched". Lazily
    /// unallocated per-player records are left out of the map.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub techs: Option<BTreeMap<String, u32>>,
    /// The relic TECH id of every relic unit this player owns — garrisoned
    /// or carried — from the game's relic manager (`bindings.relics`).
    /// Present only when the manager and the player's registry both
    /// resolved; absence means "could not read", never "no relics".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relics: Option<Vec<u32>>,
    /// `(protoId, x, z)` of every building this player owns
    /// (`bindings.mapControl`) — the proto so the app can weight a town
    /// center above a house. Absence means "could not read", never "no
    /// buildings".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub buildings: Option<Vec<(u32, f32, f32)>>,
    /// `(protoId, x, z)` of every living military unit this player owns
    /// (`bindings.mapControl.armyProtos`). Absence means "could not read",
    /// never "no army".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub army: Option<Vec<(u32, f32, f32)>>,
    /// The distinct joined-record value-sets that all matched this player's
    /// join keys while the keys were ambiguous — present exactly then. The
    /// helper cannot tell them apart, but the app can: it holds evidence the
    /// records lack (the identity-keyed unit registry priced against the
    /// proto table), so attribution happens there. Absence means the join
    /// either resolved or found nothing.
    #[serde(rename = "joinCandidates", skip_serializing_if = "Option::is_none")]
    pub join_candidates: Option<Vec<BTreeMap<String, serde_json::Value>>>,
    /// Research progress for techs mid-research, `techId → percent`, strictly
    /// between 0 and 100 (the game's own kbTechGetPercentComplete scale).
    /// Present only when `techStatus.progressOffset` is configured and the
    /// player's tech tree resolved; techs not being researched are left out,
    /// so an empty map is a real "nothing in progress".
    #[serde(rename = "techProgress", skip_serializing_if = "Option::is_none")]
    pub tech_progress: Option<BTreeMap<String, f32>>,
    /// What this player is training, one entry per proto (`bindings.
    /// trainQueue`). Present when the world and every one of the player's
    /// building registries read cleanly — an empty list is a real "nothing
    /// training"; absence means "could not read".
    #[serde(rename = "trainQueue", skip_serializing_if = "Option::is_none")]
    pub train_queue: Option<Vec<TrainQueueItem>>,
    /// Match-average **effective** actions per minute, from the recording the
    /// game is writing rather than from memory — commands live in memory for
    /// under a microsecond, so no poll can count them, while the recording
    /// keeps every one with its owner.
    ///
    /// Absent means "no figure yet": no recording found, the match too young
    /// for the number to mean anything, or the walk desynchronised. Zero is a
    /// real reading — a player who has issued nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub eapm: Option<f64>,
    /// Cumulative effective actions this match — the counter `eapm` averages.
    /// Sent so the chart can differentiate it into a trailing rate rather than
    /// plotting an average, which flattens as a match goes on.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actions: Option<u32>,
}

/// Parse an unsigned hex string like "0x8BAB2AC3723B74F9". Separate from
/// [`parse_hex_i64`] because obfuscation constants routinely set the high bit,
/// where a signed parse overflows and fails.
pub fn parse_hex_u64(s: &str) -> Option<u64> {
    let s = s.trim();
    match s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        Some(rest) => u64::from_str_radix(rest, 16).ok(),
        None => s.parse::<u64>().ok(),
    }
}

/// Parse a hex string like "0x1A" or "-0x10" into i64.
pub fn parse_hex_i64(s: &str) -> Option<i64> {
    let s = s.trim();
    if let Some(rest) = s.strip_prefix("-0x").or_else(|| s.strip_prefix("-0X")) {
        i64::from_str_radix(rest, 16).ok().map(|v| -v)
    } else if let Some(rest) = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")) {
        i64::from_str_radix(rest, 16).ok()
    } else {
        s.parse::<i64>().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shipped config must actually parse into the bindings the helper
    /// reads. A section that fails to deserialize becomes `None` and the
    /// feature silently does nothing, which is indistinguishable from a bad
    /// offset when you are staring at an empty overlay.
    #[test]
    fn the_shipped_retold_config_parses_into_its_bindings() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../signatures/retold-draft.json");
        let text = std::fs::read_to_string(path).expect("read retold-draft.json");
        let f: SignatureFile = serde_json::from_str(&text).expect("parse retold-draft.json");

        let sa = f.bindings.stats_array.expect("statsArray binding");
        assert_eq!(sa.element, ElementKind::Pointer);
        // Dereferenced, not added: the entry is a player object and the stats
        // are a separate object hanging off it.
        assert_eq!(sa.record_offsets, vec!["0x240".to_string()]);
        assert!(f.chains.contains_key(&sa.chain), "chain {} must exist", sa.chain);
        // No slot-identity check belongs on this table. Its entries are not
        // the vtable'd player class and carry no player number at +0x8 — it
        // reads 0 for every slot in a live 1v1 — so checking one there passes
        // only for Gaia and silently deletes every real player's gathered
        // totals. A `verifySlotAt` knob doing exactly that shipped for one
        // commit before a live run caught it; both the knob and the config
        // entry are gone. Read the binding's notes before adding another.

        // The kill-counts route must parse AND point at a declared signature,
        // or kills silently never appear.
        let kc = f.bindings.kill_counts.as_ref().expect("killCounts binding");
        assert!(f.signatures.contains_key(&kc.registry), "signature {} must exist", kc.registry);
        assert!(kc.entries >= 1758, "entries must cover the concrete protos");
        assert_eq!(kc.player_index_offset, "0x2A8");

        // THE OBSERVER GATE. A stripped or mis-parsed binding here does not
        // fail loudly — it silently removes the only thing stopping this tool
        // from showing a player their opponent's economy. So: it must parse,
        // point at a declared chain, and permit ONLY observing and replay.
        let gate = f.bindings.observer_gate.as_ref().expect("observerGate binding");
        assert!(f.chains.contains_key(&gate.chain), "chain {} must exist", gate.chain);
        assert_eq!(gate.allow_states, vec![10, 11], "only observing (10) and replay (11)");
        for playing in [7, 8, 9] {
            assert!(!gate.allow_states.contains(&playing), "state {playing} is PLAYING and must be blocked");
        }

        // The tech-status route must parse, point at a declared chain, and
        // carry the tracked techs, or the armory row silently stays empty.
        let ts = f.bindings.tech_status.as_ref().expect("techStatus binding");
        assert!(f.chains.contains_key(&ts.chain), "chain {} must exist", ts.chain);
        // 33 tracked upgrade techs (armory, economy, Burning Pitch,
        // Fortified Town Center) + 114 relic techs (the relic tooltip).
        assert_eq!(ts.tech_ids.len(), 147, "all tracked upgrade and relic techs");
        assert_eq!(ts.expected_count, 1455, "the game's tech count on this build");
        assert_eq!(ts.status_offset, "0x10");
        // Anchors across all three id regions (verified live, 1455/1455):
        // Thor tier, economy, shared armory, Aztec armory — plus the first
        // and last relic techs (Ankh of Ra, Treasure of Mexicaltzingo).
        for id in [208, 352, 380, 390, 833, 841, 402, 874] {
            assert!(ts.tech_ids.contains(&id), "tech id {id} must be tracked");
        }

        let sdef = f.structs.get(&sa.struct_.0).expect("stats struct");
        let gold = sdef.fields.get("goldGathered").expect("goldGathered");
        assert!(gold.deref, "the totals sit behind one array pointer");
        let t = gold.transform.as_ref().expect("transform");
        assert_eq!(t.reinterpret, Some(FieldType::F32));
        assert!(t.floor, "the game truncates rather than rounds");

        // Every field the four resources use must differ only by its index.
        let food = sdef.fields.get("foodGathered").expect("foodGathered");
        assert_eq!(food.offset, gold.offset);
        assert_eq!(food.deref_offset, "0x10");
    }

    #[test]
    fn hex_parsing() {
        assert_eq!(parse_hex_i64("0x10"), Some(16));
        assert_eq!(parse_hex_i64("-0x10"), Some(-16));
        assert_eq!(parse_hex_i64("0X2A"), Some(42));
        assert_eq!(parse_hex_i64("bad"), None);
    }

    #[test]
    fn deserializes_signature_file() {
        let json = r#"{
          "schemaVersion": 1,
          "game": { "exeName": "test-target.exe", "buildVersion": "0.1.0" },
          "signatures": { "anchor": { "pattern": "AB CD", "resolve": { "kind": "absolute", "readAt": 16 } } },
          "chains": { "c": { "base": "anchor", "offsets": ["0x10"], "finalIsAddress": false } },
          "structs": { "player": { "stride": "0x40", "fields": { "food": { "offset": "0x0", "type": "f32" } } } },
          "bindings": { "playerArray": { "chain": "c", "struct": "player", "maxPlayers": 2 } }
        }"#;
        let f: SignatureFile = serde_json::from_str(json).unwrap();
        assert_eq!(f.schema_version, 1);
        assert_eq!(f.bindings.player_array.struct_.0, "player");
        assert!(matches!(f.signatures["anchor"].resolve, AobResolve::Absolute { read_at: 16 }));
        // Older configs say nothing about element layout and must stay inline.
        assert_eq!(f.bindings.player_array.element, ElementKind::Inline);
        assert_eq!(f.bindings.player_array.slot_stride, "0x8");
        // A field with no `bias` must not be shifted.
        assert_eq!(f.structs["player"].fields["food"].bias, 0.0);
    }

    #[test]
    fn reads_a_field_bias() {
        let json = r#"{ "offset": "0x4", "type": "u32", "bias": -2 }"#;
        let fld: StructField = serde_json::from_str(json).unwrap();
        assert_eq!(fld.bias, -2.0);
        // Fields written before `deref` existed must stay direct reads.
        assert!(!fld.deref);
    }

    #[test]
    fn reads_a_value_map_field() {
        let json = r#"{ "offset": "0x638", "type": "u32", "valueMap": { "8": "Odin", "10": "Kronos" } }"#;
        let fld: StructField = serde_json::from_str(json).unwrap();
        let map = fld.value_map.expect("valueMap");
        assert_eq!(map.get("10").map(String::as_str), Some("Kronos"));
        // A plain field must carry no map, so numbers pass through untouched.
        let plain: StructField = serde_json::from_str(r#"{ "offset": "0x0", "type": "u32" }"#).unwrap();
        assert!(plain.value_map.is_none());
    }

    #[test]
    fn reads_a_deref_string_field() {
        let json = r#"{ "offset": "0xE8", "type": "utf16", "deref": true, "maxLen": 32 }"#;
        let fld: StructField = serde_json::from_str(json).unwrap();
        assert!(fld.deref);
        assert_eq!(fld.max_len, Some(32));
    }

    #[test]
    fn deserializes_pointer_element_binding() {
        let json = r#"{
          "chain": "c", "struct": "player",
          "element": "pointer", "slotStride": "0x10", "recordOffset": "0x20"
        }"#;
        let b: PlayerArrayBinding = serde_json::from_str(json).unwrap();
        assert_eq!(b.element, ElementKind::Pointer);
        assert_eq!(b.slot_stride, "0x10");
        assert_eq!(b.record_offset, "0x20");
        assert_eq!(b.chain.as_deref(), Some("c"));
    }

    #[test]
    fn window_protocol_round_trips_in_camel_case() {
        // The TS side sends/reads camelCase; a casing drift here would make
        // the overlay silently never dock.
        let cmd: HelperCmd = serde_json::from_str(r#"{"cmd":"queryWindow"}"#).unwrap();
        assert!(matches!(cmd, HelperCmd::QueryWindow));
        let evt = HelperEvt::WindowRect {
            found: true,
            minimized: false,
            focused: true,
            x: -8,
            y: 31,
            width: 2560,
            height: 1381,
        };
        let json = serde_json::to_string(&evt).unwrap();
        assert!(json.contains(r#""evt":"windowRect""#), "{json}");
        assert!(json.contains(r#""minimized":false"#), "{json}");
        assert!(json.contains(r#""focused":true"#), "{json}");
        assert!(json.contains(r#""x":-8"#), "{json}");
    }

    #[test]
    fn deserializes_a_slot_field_and_join() {
        let json = r#"{
          "struct": "player", "element": "vtable-scan", "vtable": "playerObjectVtable",
          "slotField": "playerNumber",
          "join": { "struct": "hud", "vtable": "playerRecordVtable", "on": ["pop", "popCap"] }
        }"#;
        let b: PlayerArrayBinding = serde_json::from_str(json).unwrap();
        assert_eq!(b.slot_field.as_deref(), Some("playerNumber"));
        let j = b.join.expect("join");
        assert_eq!(j.struct_.0, "hud");
        assert_eq!(j.vtable, "playerRecordVtable");
        assert_eq!(j.on, vec!["pop".to_string(), "popCap".to_string()]);
    }

    #[test]
    fn a_binding_without_a_join_stays_unjoined() {
        // Every config predating the join must keep loading untouched.
        let json = r#"{ "struct": "player", "element": "vtable-scan", "vtable": "v" }"#;
        let b: PlayerArrayBinding = serde_json::from_str(json).unwrap();
        assert!(b.join.is_none());
        assert!(b.slot_field.is_none());
    }

    #[test]
    fn deserializes_vtable_scan_binding_without_a_chain() {
        // The kebab-case spelling has to match the TS schema's enum, and the
        // binding must load with no `chain` at all — a vtable scan needs none.
        let json = r#"{
          "struct": "player", "element": "vtable-scan", "vtable": "playerRecordVtable"
        }"#;
        let b: PlayerArrayBinding = serde_json::from_str(json).unwrap();
        assert_eq!(b.element, ElementKind::VtableScan);
        assert_eq!(b.vtable.as_deref(), Some("playerRecordVtable"));
        assert!(b.chain.is_none());
    }
}
