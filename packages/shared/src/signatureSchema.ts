import { z } from 'zod'

/**
 * Signature/offset config for one game build. These files are DATA, not code:
 * after a game patch, a calibrator produces a new `signatures/<build>.json`
 * and drops it in (user dir takes precedence over bundled) — no reinstall.
 */

const hexString = z.string().regex(/^0x[0-9a-fA-F]+$/, 'hex string like 0x1A')

/** AOB pattern: hex byte pairs separated by spaces, `??` wildcards allowed. */
const aobPattern = z
  .string()
  .regex(/^([0-9a-fA-F]{2}|\?\?)( ([0-9a-fA-F]{2}|\?\?))*$/, 'AOB like "48 8B 05 ?? ?? ?? ??"')

export const aobResolveSchema = z.discriminatedUnion('kind', [
  /** The address of the pattern match itself. */
  z.object({ kind: z.literal('match') }),
  /**
   * x64 RIP-relative operand: address = matchAddr + instrOffset + instrLen + disp32,
   * where disp32 is read at matchAddr + instrOffset + dispOffset.
   * instrOffset lets the pattern start before the instruction of interest.
   */
  z.object({
    kind: z.literal('rip-relative'),
    instrOffset: z.number().int().min(0).default(0),
    dispOffset: z.number().int().min(1),
    instrLen: z.number().int().min(2)
  }),
  /** Read a 64-bit absolute pointer embedded at matchAddr + readAt. */
  z.object({ kind: z.literal('absolute'), readAt: z.number().int() }),
  /**
   * moduleBase + offset, with no pattern scan at all. Use this only when no
   * usable code reference exists to anchor an AOB to. It works, but it is the
   * least patch-resilient form: a rebuild of the game shifts the offset,
   * whereas instruction bytes often survive. Prefer rip-relative otherwise.
   */
  z.object({ kind: z.literal('module-offset'), offset: hexString })
])

export const aobSignatureSchema = z
  .object({
    /** Required for every kind except `module-offset`, which does not scan. */
    pattern: aobPattern.optional(),
    /** Module to scan; default = main game module. */
    module: z.string().optional(),
    resolve: aobResolveSchema,
    /** Diagnostics warns when a pattern matches more than once. */
    expectUnique: z.boolean().default(true),
    notes: z.string().optional(),
    /**
     * Provenance. `confidence` is an optional 0..1 self-assessment recorded by
     * whoever found the offset. `autocalibrate` is historical — it was written
     * by an automatic discovery tool that has since been removed, and is still
     * accepted so configs produced by it keep loading. New work is `manual`.
     */
    confidence: z.number().min(0).max(1).optional(),
    discoveredBy: z.enum(['manual', 'autocalibrate']).optional()
  })
  .refine((s) => s.resolve.kind === 'module-offset' || s.pattern !== undefined, {
    message: 'pattern is required unless resolve.kind is "module-offset"',
    path: ['pattern']
  })

export const pointerChainSchema = z.object({
  /** Name of the signature providing the base address. */
  base: z.string(),
  /**
   * Offsets applied step-by-step. For each step: deref current address, then
   * add offset. An empty array means "just deref the base once".
   */
  offsets: z.array(hexString),
  /** Skip the final dereference (address itself is the value location). */
  finalIsAddress: z.boolean().default(true),
  notes: z.string().optional()
})

export const fieldTypeSchema = z.enum(['f32', 'f64', 'i32', 'u32', 'u64', 'u8', 'utf16', 'utf8'])

export const structFieldSchema = z.object({
  offset: hexString,
  type: fieldTypeSchema,
  /** Max chars for string fields. */
  maxLen: z.number().int().positive().optional(),
  /**
   * Added to the raw numeric value after reading, for fields whose stored
   * encoding is offset from what the overlay expects — an enum numbered from 1
   * where the UI indexes from 0, for instance. Keeping the adjustment in the
   * config rather than in code means a per-build quirk stays data.
   * Ignored for string fields.
   */
  bias: z.number().default(0),
  /**
   * The slot at `offset` holds a POINTER to the value rather than the value
   * itself: the reader follows the qword there, then reads the typed value at
   * its target. Retold stores player names this way (wchar_t* at +0xE8).
   */
  deref: z.boolean().default(false),
  /**
   * Added AFTER `deref`, before the typed read. Lets several fields share one
   * pointer slot and differ only by their index into what it points at —
   * Retold's gathered-resource totals are one array behind a single pointer,
   * at `resourceId * 8`.
   */
  derefOffset: hexString.default('0x0'),
  /**
   * Extra hops between the first `deref` and the final `derefOffset`: each
   * entry is added to the pointer and then dereferenced again.
   *
   * Needed when the object carrying a value is not the object the binding
   * lands on — Retold's current resources hang off a back-pointer, reached as
   * `+0x20 → deref → +0x468 → deref → + resourceId*8`.
   */
  derefOffsets: z.array(hexString).default([]),
  /**
   * Undo an on-disk encoding before the value means anything, in the order
   * add → xor → reinterpret → floor. Only integer field types can carry one:
   * every step operates on bits rather than on a number.
   *
   * Retold's per-player gathered totals need all four. The stored dword is
   * the value obfuscated, what comes out is an f32's BIT PATTERN rather than
   * a count, and the game's own screens truncate it — an overlay that rounds
   * instead disagrees with them on roughly half of all values.
   */
  transform: z
    .object({
      /** Added first, wrapping at the field's width. */
      add: hexString.optional(),
      /** XORed after the add. */
      xor: hexString.optional(),
      /** Reinterpret the resulting bits as this type: a bit cast, not a conversion. */
      reinterpret: fieldTypeSchema.optional(),
      /** Truncate toward zero at the end. */
      floor: z.boolean().default(false)
    })
    .optional(),
  /**
   * Translate the numeric value to a string via this table (keys are the
   * number in decimal, after bias). An unmapped value reads as an error, not
   * a pass-through — the table grows by observation, and a wrong guess would
   * display as truth. Retold's major-god IDs use this.
   */
  valueMap: z.record(z.string(), z.string()).optional()
})

export const structDefSchema = z.object({
  /** Byte stride between consecutive array elements (per-player stride). */
  stride: hexString.optional(),
  fields: z.record(z.string(), structFieldSchema)
})

export const bindingsSchema = z.object({
  playerArray: z
    .object({
      /** Required for `inline`/`pointer`; unused by `vtable-scan`. */
      chain: z.string().optional(),
      struct: z.string(),
      /** Chain resolving the live player count; falls back to maxPlayers probing. */
      countChain: z.string().optional(),
      maxPlayers: z.number().int().min(1).max(12).default(8),
      /** Whether slot 0 is gaia (skip it). */
      skipGaia: z.boolean().default(true),
      /**
       * How the records are located. `inline` is a contiguous struct array
       * (`base + idx * struct.stride`). `pointer` is a table of pointers to
       * records allocated wherever the heap put them — Retold does this; the
       * records can be hundreds of MB apart, so no stride can reach them.
       * `vtable-scan` finds the records by sweeping memory for objects whose
       * first qword is a known class vtable, which reaches every record rather
       * than only the one a pointer chain happens to lead to.
       */
      element: z.enum(['inline', 'pointer', 'vtable-scan']).default('inline'),
      /**
       * `vtable-scan` only: a chain to a table of pointers to the same records
       * the sweep hunts, walked before sweeping so rows exist on the first
       * poll rather than after a multi-second memory pass.
       *
       * It does not replace the sweep — that still runs for records no chain
       * reaches and for the other targets riding the same pass — and seeded
       * addresses are checked against the vtable exactly like swept ones, so a
       * stale entry drops out rather than showing a phantom player.
       */
      seedChain: z.string().optional(),
      /**
       * A chain resolving to a record of the JOINED class only while a match
       * is actually being watched — the positive test for showing the overlay.
       *
       * It must be a UI object. Retold plays a real match behind its main menu
       * as a backdrop, so every simulation-side signal (world resolves, player
       * table populated, objects carrying their own player number, clock
       * running, totals growing) is true there too. The backdrop has no HUD,
       * so the viewed player's economy record is the thing that differs.
       */
      matchChain: z.string().optional(),
      /**
       * `vtable-scan` only: name of the signature resolving to the vtable
       * *address*, which is the value stored at `+0x0` of every instance.
       */
      vtable: z.string().optional(),
      /**
       * Name of a struct field holding the game's own player number, used as
       * the row's slot. Without it slots are assigned by address order, which
       * is stable within a match but does not say which player is which.
       */
      slotField: z.string().optional(),
      /**
       * A second record class merged into every row. Retold splits what the
       * overlay shows across two unrelated classes — one carries the player
       * number and age, the other the economy — so they are matched by equal
       * field values rather than by position, neither being an array.
       * `on` names fields that must be declared in BOTH structs, at their own
       * offsets, and be equal for the two records to be the same player.
       */
      join: z
        .object({ struct: z.string(), vtable: z.string(), on: z.array(z.string()).min(1) })
        .optional(),
      /** Pointer mode: byte distance between consecutive pointer slots. */
      slotStride: hexString.default('0x8'),
      /**
       * Pointer mode: added to each dereferenced pointer to reach the record —
       * non-zero when the pointer targets a containing wrapper object.
       */
      recordOffset: hexString.default('0x0')
    })
    .refine((b) => b.element === 'vtable-scan' || b.chain !== undefined, {
      message: 'chain is required unless element is "vtable-scan"',
      path: ['chain']
    })
    .refine((b) => b.element !== 'vtable-scan' || b.vtable !== undefined, {
      message: 'vtable is required when element is "vtable-scan"',
      path: ['vtable']
    })
    // Only the vtable-scan path can locate a second class to join against, so
    // a join declared elsewhere would silently do nothing.
    .refine((b) => b.join === undefined || b.element === 'vtable-scan', {
      message: 'join is only supported when element is "vtable-scan"',
      path: ['join']
    })
    .refine((b) => b.slotField === undefined || b.element === 'vtable-scan', {
      message: 'slotField is only supported when element is "vtable-scan"',
      path: ['slotField']
    }),
  matchTime: z.object({ chain: z.string(), type: z.enum(['f32', 'f64', 'u32']) }).optional(),
  /**
   * A chain-reachable array of per-player stat rows, merged into the player
   * rows by slot. Unlike `playerArray.join` (value-matched records of a
   * second vtable class), these rows are reached by index.
   *
   * `inline` rows live in one contiguous stride array and must self-identify
   * via `slotField`, because a row's position proves nothing about whose it
   * is. `pointer` rows sit behind a table of pointers indexed BY the game's
   * player number — there the index IS the identity, so no `slotField`
   * exists to declare. Retold's live per-player statistics have the latter
   * shape; its post-game tracker had the former.
   *
   * Re-resolved every poll, so a rebuilt world reads as "no stats" rather
   * than as the previous match's numbers.
   */
  statsArray: z
    .object({
      chain: z.string(),
      struct: z.string(),
      /** Required for `inline`; a `pointer` table is indexed by player number. */
      slotField: z.string().optional(),
      maxPlayers: z.number().int().min(1).max(12).default(8),
      element: z.enum(['inline', 'pointer']).default('inline'),
      /** Pointer mode: byte distance between consecutive pointer slots. */
      slotStride: hexString.default('0x8'),
      /**
       * Pointer mode: a pointer chain walked from each table entry to reach
       * the record. Every offset is added and then DEREFERENCED, so
       * `["0x240"]` means "the record is the pointer stored at entry+0x240",
       * not "entry+0x240". Empty means the entry is already the record.
       */
      recordOffsets: z.array(hexString).default([]),
      notes: z.string().optional()
    })
    .refine((b) => b.element !== 'inline' || b.slotField !== undefined, {
      message: 'slotField is required when element is "inline": an inline row must identify itself',
      path: ['slotField']
    })
    .optional(),
  /**
   * Per-player unit counts read from the game's proto-indexed unit
   * registries. `protos` maps output field name → registry index (indexes in
   * the 5000+ zone are the abstract-type lists covering every civ's variant).
   */
  unitCounts: z
    .object({
      registryEntries: z.number().int().positive(),
      protos: z.record(z.string(), z.number().int().min(0)),
      /**
       * Report the WHOLE registry per player (`RawPlayerData.units`), not
       * just the named protos above. One bulk read either way; the named
       * entries stay because the overlay's fishing-ship and special-worker
       * pills are wired to them by name.
       */
      reportAll: z.boolean().optional(),
      notes: z.string().optional()
    })
    .optional(),
  /**
   * Per-player KILL counts from the game's kill-statistics object, reported
   * as `RawPlayerData.kills` (victim proto id → kills). The object is not
   * chain-reachable: each player object carries a u32 INDEX (at
   * `playerIndexOffset`) into a registry of stride-`recordStride` records
   * behind the `registry` signature — "read an index here, look it up over
   * there", which no chain expresses, hence a binding of its own. The
   * per-proto array pointer sits at `arrayOffset` on the record's object; a
   * total-units-killed counter at `totalOffset` rides along into
   * `values.unitsKilled`.
   */
  /**
   * The observer gate: Obelisk must not show one player an opponent's
   * economy. `chain` resolves to the game's own u32 state enum (what the
   * LOCAL user is doing), and only the states in `allowStates` may produce
   * data — observing and replay-watching, never playing.
   *
   * Enforced in the helper rather than the UI, so no binding can leak around
   * it, and it FAILS CLOSED: an unreadable state, an unknown value, or a
   * missing chain all yield no players at all.
   */
  observerGate: z
    .object({
      /** Chain resolving to the u32 game-state enum. */
      chain: z.string(),
      /** State values that may produce data. Everything else is blocked. */
      allowStates: z.array(z.number().int().min(0)).min(1),
      /** Names for diagnostics, keyed by state value in decimal. */
      stateNames: z.record(z.string(), z.string()).optional(),
      notes: z.string().optional()
    })
    .optional(),
  /**
   * The postgame-screen probe, reported as `RawSnapshot.onPostgameScreen`.
   * The postgame report is a MODE the game pushes over the running match —
   * the state enum never changes, the world stays loaded and every record
   * keeps reading — so the only thing that says the numbers are a summary
   * is the game's own mode manager: `chain` resolves to it, `stackOffset`
   * holds the pointer to its active-mode array and `countOffset` the depth,
   * and each mode carries its id at `modeIdOffset`; the probe reads true
   * while a mode with `postgameModeId` is on that stack (see
   * docs/retold-findings.md, "The postgame screen — the mode stack").
   *
   * This schema STRIPS unknown keys, so a binding the helper understands
   * still has to be declared here or the app silently drops it from the
   * config it sends — which is exactly how this one went missing once.
   */
  postgameScreen: z
    .object({
      /** Chain resolving to the mode manager. */
      chain: z.string(),
      /** Offset within the manager of the pointer to the active-mode array. */
      stackOffset: hexString,
      /** Offset within the manager of the i32 active-mode count. */
      countOffset: hexString,
      /** Offset within a mode object of its u32 id. */
      modeIdOffset: hexString,
      /** The PostGame mode's id (18 on build 100.19.x). */
      postgameModeId: z.number().int().min(0),
      /** Deepest stack the probe walks; a larger count reads as garbage. */
      maxDepth: z.number().int().min(1).optional(),
      notes: z.string().optional()
    })
    .optional(),
  /**
   * The relic manager, reported as `RawPlayerData.relics` (the relic tech id
   * of every relic unit a player owns). Read the way the game's own
   * `kbRelicGetTechID` reads it (docs/retold-findings.md, "Relic identity —
   * the relic manager"): `chain` resolves to the manager, holding a relic
   * TYPE table (tech id per entry) and a PLACED list of `{unitId, typeIndex}`
   * pairs; a player's relic units come from the `relicProto` entry of their
   * unit registry. This is what names a relic still being carried.
   */
  /**
   * Map size and per-player building positions, reported as
   * `RawSnapshot.mapSize` and `RawPlayerData.buildings` — the inputs the
   * app derives territory ("map control") from. Terrain route read out of
   * the game's own kbGetMapXSize; positions are the registry handles'
   * `+posXOffset/+posZOffset`, for every proto in `buildingProtos`.
   */
  mapControl: z
    .object({
      terrainChain: z.string(),
      tilesXOffset: hexString,
      tilesZOffset: hexString,
      tileSizeOffset: hexString,
      posXOffset: hexString,
      posZOffset: hexString,
      buildingProtos: z.array(z.number().int().min(0)).min(1),
      /** Military protos whose unit positions feed army presence; optional. */
      armyProtos: z.array(z.number().int().min(0)).optional(),
      maxPerProto: z.number().int().min(1).optional(),
      notes: z.string().optional()
    })
    .optional(),
  relics: z
    .object({
      chain: z.string(),
      typesOffset: hexString,
      typeCountOffset: hexString,
      typeStride: hexString,
      typeTechOffset: hexString,
      placedOffset: hexString,
      placedCountOffset: hexString,
      placedStride: hexString,
      relicProto: z.number().int().min(0),
      maxTypes: z.number().int().min(1).optional(),
      maxPlaced: z.number().int().min(1).optional(),
      notes: z.string().optional()
    })
    .optional(),
  /**
   * Per-player upgrade-tech statuses from the game's per-player tech trees,
   * reported as `RawPlayerData.techs` (tech id → status 0/1/2, the game's own
   * cTechStatus encoding: 0 unobtainable, 1 obtainable, 2 active/researched).
   * The route was read out of the game's own `kbTechGetStatus` (see
   * docs/retold-findings.md, "Tech status — the accessor decoded"): a table
   * of per-player tree pointers behind `chain`, each tree carrying its tech
   * count and a per-tech record pointer array, each record its status flags.
   */
  techStatus: z
    .object({
      /** Chain resolving to the per-player tech-tree pointer table. */
      chain: z.string(),
      /** Offset within a tree of the per-tech record pointer array (8-byte stride). */
      recordsOffset: hexString,
      /** Offset within a tree of the u32 tech count. */
      countOffset: hexString,
      /**
       * The game's total tech count. A tree whose count reads anything else
       * is stale memory or another build — its statuses are not touched.
       */
      expectedCount: z.number().int().positive(),
      /** Offset within a tech record of the status flags byte. */
      statusOffset: hexString,
      /**
       * Offset within a tech record of the research-progress f32, on
       * kbTechGetPercentComplete's own 0..100 scale (researched techs read
       * exactly 100.0). Absent = progress is not read and the overlay never
       * sees a researching state.
       */
      progressOffset: hexString.optional(),
      /**
       * Read research progress for EVERY tech in the tree, not just
       * `techIds` — the research queue shows whatever is in flight, unit
       * upgrades and age-ups included. One bulk read of the record pointer
       * array per player per tick, then one read per allocated record.
       * Needs `progressOffset`.
       */
      progressAll: z.boolean().default(false),
      /** Byte distance between consecutive tree-table slots. */
      slotStride: hexString.default('0x8'),
      /**
       * Tech ids to read — the proto table's `upgrades` indices, verified
       * against the game's own id-ordered tech name table (tools/proto).
       */
      techIds: z.array(z.number().int().min(0)).min(1),
      notes: z.string().optional()
    })
    .optional(),
  /**
   * The train-queue route: a player's buildings (from their unit registry)
   * looked up in the world's unit table by unit id, each building's action
   * list walked for train actions, which carry the proto in flight, how
   * many are queued and the progress fraction. Every offset is a per-build
   * fact; docs/retold-findings.md "The queue column" records how each was
   * found. Optional: absent means training is never read.
   */
  trainQueue: z
    .object({
      /** Chain resolving to the WORLD object. */
      chain: z.string(),
      unitTableOffset: hexString,
      unitCountOffset: hexString,
      /** Offset on the unit object of the u32 unit id it echoes. */
      unitIdOffset: hexString,
      /** Mask turning a unit id into its table slot. */
      idMask: hexString.default('0x3FFFF'),
      /** Offset on the unit object of the action manager pointer. */
      actionsOffset: hexString,
      listCountOffset: hexString,
      listPtrOffset: hexString,
      /** Offset on an action of its type byte, and the type of a train action. */
      actionTypeOffset: hexString,
      trainType: z.number().int().min(0).max(255),
      totalOffset: hexString,
      elapsedOffset: hexString,
      fractionOffset: hexString,
      queuePtrOffset: hexString,
      queueCountOffset: hexString,
      entryProtoOffset: hexString.default('0x0'),
      /** Byte distance between queue entries (the game walks them at 0x28). */
      entryStride: hexString.default('0x28'),
      /** Offset in an entry of a flag byte the game's count skips when set. */
      entryFlagOffset: hexString.optional(),
      /** The protos whose units can train — the proto table's buildings. */
      trainerProtos: z.array(z.number().int().min(0)).min(1),
      maxPerProto: z.number().int().positive().default(256),
      notes: z.string().optional()
    })
    .optional(),
  killCounts: z
    .object({
      /** Signature resolving to the static that holds the registry pointer. */
      registry: z.string(),
      /** Offset of the record table pointer within the registry object. */
      recordsOffset: hexString,
      /** Offset of the record count within the registry object. */
      countOffset: hexString,
      recordStride: hexString,
      /** Offset within a record of the stats-object pointer. */
      recordPtrOffset: hexString,
      /** Offset on the PLAYER object of the u32 registry index. */
      playerIndexOffset: hexString,
      /** Offset on the stats object of the per-proto kills array pointer. */
      arrayOffset: hexString,
      /** Offset on the stats object of the total-units-killed i32. */
      totalOffset: hexString.optional(),
      /** Concrete proto entries to read (4 bytes each, victim-proto-indexed). */
      entries: z.number().int().positive(),
      notes: z.string().optional()
    })
    .optional()
})

// The parsed object — not the raw file — is what reaches the helper over
// loadConfig, and zod strips unknown keys by default. So any config section
// the helper understands MUST also be declared here, or it silently vanishes
// in transit (this shipped once: `unitCounts` was helper-only and fishing
// ships never appeared). `.passthrough()` keeps unknown top-level keys as a
// safety net for future data-only sections; the explicit declarations above
// remain the source of typing.
export const signatureFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    game: z.object({
      exeName: z.string(),
      /** PE product/file version this config was calibrated against, e.g. "17.5.121". */
      buildVersion: z.string()
    }),
    notes: z.string().optional(),
    signatures: z.record(z.string(), aobSignatureSchema),
    chains: z.record(z.string(), pointerChainSchema),
    structs: z.record(z.string(), structDefSchema),
    bindings: bindingsSchema
  })
  .passthrough()

export type AobResolve = z.infer<typeof aobResolveSchema>
export type AobSignature = z.infer<typeof aobSignatureSchema>
export type PointerChain = z.infer<typeof pointerChainSchema>
export type FieldType = z.infer<typeof fieldTypeSchema>
export type StructDef = z.infer<typeof structDefSchema>
export type Bindings = z.infer<typeof bindingsSchema>
export type SignatureFile = z.infer<typeof signatureFileSchema>

/** Parse + validate a signature file; throws ZodError with details on failure. */
export function parseSignatureFile(json: unknown): SignatureFile {
  return signatureFileSchema.parse(json)
}
