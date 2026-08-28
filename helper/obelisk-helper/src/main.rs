//! obelisk-helper: attaches to a game process, resolves AOB signatures and
//! pointer chains from a JSON config, and streams read-only memory snapshots
//! as NDJSON over stdout.
//!
//! With `--features calibration` it ALSO runs as a standalone CLI for manual
//! offset discovery. That feature is off by default, so the shipping binary
//! speaks only the app's stdio protocol: the calibration commands read memory
//! directly, which would bypass the observer gate that lives on the protocol's
//! poll path.

// Without the calibration feature the discovery half of `calibrate.rs` (value
// scans, pointer scans, inspection) has no caller. It is left in the source
// rather than split out — one module, one story — and the optimiser drops
// what nothing references.
#![cfg_attr(not(feature = "calibration"), allow(dead_code))]

mod chains;
mod memsource;
mod protocol;
mod replay;
mod scan;

#[cfg(windows)]
mod apmfeed;
#[cfg(windows)]
mod calibrate;

#[cfg(windows)]
mod cmdprobe;
#[cfg(windows)]
mod dump;
#[cfg(windows)]
mod gamewin;
#[cfg(windows)]
mod hotkeys;
#[cfg(windows)]
mod gathered;
#[cfg(windows)]
mod procmem;
#[cfg(windows)]
mod replaypath;
#[cfg(windows)]
mod statsprobe;
#[cfg(all(windows, feature = "calibration"))]
mod queueprobe;
#[cfg(windows)]
mod vmm;

use std::collections::{BTreeMap, VecDeque};
use std::io::{BufRead, Write};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use protocol::*;

#[cfg(windows)]
use memsource::MemSource;

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn emit(evt: &HelperEvt) {
    if let Ok(s) = serde_json::to_string(evt) {
        let stdout = std::io::stdout();
        let mut lock = stdout.lock();
        let _ = writeln!(lock, "{s}");
        let _ = lock.flush();
    }
}

#[cfg(windows)]
fn main() {
    // Window coordinates are only physical pixels if we say so before any
    // UI-adjacent API runs; on scaled displays an unaware process gets
    // virtualized coordinates and the overlay docks to the wrong place.
    gamewin::become_dpi_aware();

    // The command-line modes exist only in a `--features calibration` build.
    // They read memory directly — around the observer gate, which lives on
    // the stdio protocol's poll path — so a shipping binary must not carry
    // them at all. Without the feature this whole block compiles out and the
    // only thing the binary can do is speak to the app.
    #[cfg(feature = "calibration")]
    {
        // CLI mode: `obelisk-helper --exe X --config file.json --scan [--poll HZ]`
        let args: Vec<String> = std::env::args().collect();
        if args.iter().any(|a| a == "--find-field") {
            find_field_mode(&args);
            return;
        }
        // Read files, not a process, so they run before any attach.
        if args.iter().any(|a| a == "--parse-replay") {
            parse_replay_mode(&args);
            return;
        }
        if args.iter().any(|a| a == "--watch-recording") {
            watch_recording_mode(&args);
            return;
        }
        if args.iter().any(|a| a == "--apm-probe") {
            apm_probe_mode();
            return;
        }
        // Manual calibration commands must be checked before the generic
        // --exe/--config form, since they take --exe too.
        if CALIBRATE_FLAGS.iter().any(|f| args.iter().any(|a| a == f)) {
            calibrate_mode(&args);
            return;
        }
        if args.iter().any(|a| a == "--exe" || a == "--config") {
            cli_mode(&args);
            return;
        }
    }
    stdio_mode();
}

#[cfg(not(windows))]
fn main() {
    eprintln!("obelisk-helper only runs on Windows");
    std::process::exit(1);
}

#[cfg(windows)]
fn stdio_mode() {
    emit(&HelperEvt::Ready { version: VERSION.to_string() });

    // Caster hotkeys, watched rather than claimed (see hotkeys.rs).
    hotkeys::spawn();

    // stdin reader thread → command channel, so the main thread can time-slice
    // between commands and the poll interval.
    let (tx, rx) = mpsc::channel::<HelperCmd>();
    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        for line in stdin.lock().lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            match serde_json::from_str::<HelperCmd>(trimmed) {
                Ok(cmd) => {
                    if tx.send(cmd).is_err() {
                        break;
                    }
                }
                Err(e) => emit(&HelperEvt::Error { fatal: false, message: format!("bad command: {e}") }),
            }
        }
    });

    let mut engine = Engine::new();
    let mut poll_interval: Option<Duration> = None;

    loop {
        let timeout = poll_interval.unwrap_or_else(|| Duration::from_secs(3600));
        match rx.recv_timeout(timeout) {
            Ok(cmd) => match cmd {
                HelperCmd::Attach { exe_name, source, device, vmm_dll } => {
                    // Backend defaults to native, so an app that knows nothing
                    // about host-to-guest keeps working unchanged.
                    let spec = SourceSpec {
                        kind: match source.as_deref() {
                            Some("vmm") | Some("guest") | Some("vm") => SourceKind::Vmm,
                            _ => SourceKind::Native,
                        },
                        vmm: vmm::VmmOptions {
                            device: device.unwrap_or_else(|| {
                                vmm::VmmOptions::default().device
                            }),
                            dll_path: vmm_dll,
                            extra_args: Vec::new(),
                        },
                    };
                    match open_source(&exe_name, &spec) {
                        Ok(pm) => {
                            emit(&HelperEvt::Attached {
                                pid: pm.pid(),
                                module_base: format!("0x{:X}", pm.module_base()),
                                build_version: build_version_from_path(pm.exe_path()),
                            });
                            engine.proc = Some(pm);
                        }
                        Err(e) => emit(&HelperEvt::Error { fatal: false, message: e }),
                    }
                }
                HelperCmd::LoadConfig { config } => {
                    let bv = config.game.build_version.clone();
                    engine.config = Some(config);
                    emit(&HelperEvt::ConfigLoaded { build_version: bv });
                }
                HelperCmd::Scan => engine.scan_and_emit(),
                HelperCmd::Poll { hz } => {
                    let hz = hz.clamp(0.5, 30.0);
                    poll_interval = Some(Duration::from_secs_f64(1.0 / hz));
                }
                HelperCmd::StopPoll => poll_interval = None,
                HelperCmd::ReadProbe { address, ty } => engine.probe(&address, &ty),
                HelperCmd::QueryWindow => engine.query_window_and_emit(),
                HelperCmd::Shutdown => break,
            },
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if poll_interval.is_some() {
                    // Detect the game closing.
                    if engine.proc.is_some() && !engine.still_attached() {
                        emit(&HelperEvt::Detached { reason: "process exited".into() });
                        engine.proc = None;
                        poll_interval = None;
                    } else {
                        engine.poll_and_emit();
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
}

/// The exe's PE file version ("100.19.17020.0"), read from its version
/// resource on disk — the same field a signature config records as
/// `game.buildVersion`, which is what lets the app auto-select the config
/// matching the build that is actually running. "unknown" on any failure;
/// the TS loader treats that as "no build info" and falls back to newest.
#[cfg(windows)]
fn build_version_from_path(path: &str) -> String {
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW, VS_FIXEDFILEINFO,
    };
    if path.is_empty() {
        return "unknown".to_string();
    }
    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    // The root block "\" yields VS_FIXEDFILEINFO, whose numeric file version
    // is locale-independent (the string tables are per-language and can lag
    // the numbers, so they are not consulted).
    let root: [u16; 2] = ['\\' as u16, 0];
    unsafe {
        let mut handle = 0u32;
        let size = GetFileVersionInfoSizeW(wide.as_ptr(), &mut handle);
        if size == 0 {
            return "unknown".to_string();
        }
        let mut buf = vec![0u8; size as usize];
        if GetFileVersionInfoW(wide.as_ptr(), 0, size, buf.as_mut_ptr().cast()) == 0 {
            return "unknown".to_string();
        }
        let mut info: *mut VS_FIXEDFILEINFO = std::ptr::null_mut();
        let mut len = 0u32;
        if VerQueryValueW(
            buf.as_ptr().cast(),
            root.as_ptr(),
            std::ptr::addr_of_mut!(info).cast(),
            &mut len,
        ) == 0
            || info.is_null()
            || (len as usize) < std::mem::size_of::<VS_FIXEDFILEINFO>()
        {
            return "unknown".to_string();
        }
        let fi = &*info;
        format!(
            "{}.{}.{}.{}",
            fi.dwFileVersionMS >> 16,
            fi.dwFileVersionMS & 0xFFFF,
            fi.dwFileVersionLS >> 16,
            fi.dwFileVersionLS & 0xFFFF
        )
    }
}

/// Where a backend should read from: this machine, or a VM guest seen from
/// the host.
#[cfg(windows)]
#[derive(Debug, Clone, Copy, PartialEq)]
enum SourceKind {
    Native,
    Vmm,
}

#[cfg(windows)]
struct SourceSpec {
    kind: SourceKind,
    vmm: vmm::VmmOptions,
}

#[cfg(windows)]
impl Default for SourceSpec {
    fn default() -> Self {
        SourceSpec { kind: SourceKind::Native, vmm: vmm::VmmOptions::default() }
    }
}

/// Parse the backend-selection flags shared by every CLI mode.
#[cfg(windows)]
fn parse_source(args: &[String]) -> Result<SourceSpec, String> {
    let get = |flag: &str| -> Option<String> {
        args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
    };

    let mut opts = vmm::VmmOptions::default();
    if let Some(d) = get("--vmm-device") {
        opts.device = d;
    }
    if let Some(p) = get("--vmm-dll") {
        opts.dll_path = Some(p);
    }
    // Repeatable: each --vmm-arg contributes one raw MemProcFS argument.
    opts.extra_args = args
        .iter()
        .enumerate()
        .filter(|(_, a)| a.as_str() == "--vmm-arg")
        .filter_map(|(i, _)| args.get(i + 1).cloned())
        .collect();

    // Supplying any --vmm-* flag implies host-to-guest mode, so the common
    // case needs a single flag rather than two that must agree.
    let implied = args.iter().any(|a| a.starts_with("--vmm-"));
    let kind = match get("--source").as_deref() {
        Some("vmm") | Some("guest") | Some("vm") => SourceKind::Vmm,
        Some("native") | Some("local") => SourceKind::Native,
        Some(other) => {
            return Err(format!("unknown --source '{other}' (expected 'native' or 'vmm')"))
        }
        None if implied => SourceKind::Vmm,
        None => SourceKind::Native,
    };
    Ok(SourceSpec { kind, vmm: opts })
}

/// Attach to `exe` through the selected backend.
#[cfg(windows)]
fn open_source(exe: &str, spec: &SourceSpec) -> Result<Box<dyn MemSource>, String> {
    match spec.kind {
        SourceKind::Native => {
            procmem::ProcMem::attach(exe).map(|p| Box::new(p) as Box<dyn MemSource>)
        }
        SourceKind::Vmm => {
            vmm::VmmSource::attach(exe, &spec.vmm).map(|v| Box::new(v) as Box<dyn MemSource>)
        }
    }
}

#[cfg(windows)]
/// The only game states a signature config may permit: `InMPAsObserverGame`
/// and `InReplayGame` (docs/retold-findings.md, "Observer gate"). The three
/// playing states can never be allowed, whatever a config says — this list is
/// the policy and it lives in the binary, where a user-supplied file cannot
/// reach it.
const GATE_ALLOWED_STATES: &[u32] = &[10, 11];

/// The one process that may be read without a gate: the dev test target, a
/// fake process with invented numbers and no game state to read. Matched
/// against the ATTACHED process's own file name.
const UNGATED_TARGET: &str = "test-target.exe";

/// Does this config's `allowStates` stay inside what the BINARY permits?
///
/// Split out so the policy is testable on its own and reads as one claim:
/// a config may not widen the gate. Refuses wholesale rather than
/// intersecting — a config asking to show data while someone is playing is
/// not a config to half-honour — and refuses an empty list, which permits
/// nothing anyway and is more likely a mistake than an intent.
fn states_are_permitted(allow: &[u32]) -> bool {
    !allow.is_empty() && allow.iter().all(|s| GATE_ALLOWED_STATES.contains(s))
}

/// Walk a mode manager's active-mode stack and say whether a mode with
/// `wanted` id is on it. Mirrors the game's own "is mode X active" routine:
/// `[mgr + stack_off]` is the array of mode-object pointers, `[mgr +
/// count_off]` its depth, and each mode carries its id at `id_off`.
///
/// `None` means "could not tell" — an unreadable pointer, a depth outside
/// `0..=max_depth` (a manager that did not resolve reads garbage there), or
/// an entry whose id will not read. Only a fully walked stack answers, so a
/// half-read one cannot pass for "not postgame".
#[allow(clippy::too_many_arguments)]
fn mode_stack_holds(
    read_u64: impl Fn(u64) -> Option<u64>,
    read_u32: impl Fn(u64) -> Option<u32>,
    mgr: u64,
    stack_off: u64,
    count_off: u64,
    id_off: u64,
    wanted: u32,
    max_depth: u32,
) -> Option<bool> {
    if mgr == 0 {
        return None;
    }
    let count = read_u32(mgr.wrapping_add(count_off))?;
    if count > max_depth {
        return None;
    }
    if count == 0 {
        return Some(false);
    }
    let stack = read_u64(mgr.wrapping_add(stack_off)).filter(|p| *p != 0)?;
    for i in 0..count as u64 {
        let mode = read_u64(stack.wrapping_add(i * 8)).filter(|p| *p != 0)?;
        if read_u32(mode.wrapping_add(id_off))? == wanted {
            return Some(true);
        }
    }
    Some(false)
}

struct Engine {
    proc: Option<Box<dyn MemSource>>,
    config: Option<SignatureFile>,
    /// Resolved signature name → absolute address.
    sig_addrs: BTreeMap<String, u64>,
    /// Resolved chain name → value address.
    chain_addrs: BTreeMap<String, u64>,
    /// Per-player APM, followed from the recording the game is writing. Not a
    /// memory read at all: commands are reachable in the process for under a
    /// microsecond, so the only place they can be counted is the file.
    apm: apmfeed::ApmFeed,
    /// `vtable-scan` binding: cached instance addresses. Sweeping all of memory
    /// takes seconds, so it happens on scan (and when the cache goes stale),
    /// never per poll.
    vtable_records: Vec<u64>,
    /// The vtable value those instances must still carry at `+0x0`. Checking it
    /// is how a stale cache is detected: after a match ends the old addresses
    /// usually remain *readable*, so "the read succeeded" proves nothing.
    vtable_addr: Option<u64>,
    /// The same two caches for the joined class, when the binding declares one.
    join_records: Vec<u64>,
    join_vtable: Option<u64>,
    /// Primary record address → its joined record, decided once and then held
    /// by ADDRESS. The join keys are live game values (pop, popCap) that the
    /// two objects update at slightly different moments, so re-matching every
    /// poll made fields flicker in and out whenever the values moved. A held
    /// pair is only dropped after sustained key disagreement (see
    /// `JOIN_MISS_LIMIT`), which is what pairing to the observer's
    /// view-following record looks like after the view switches.
    join_pairs: BTreeMap<u64, JoinPair>,
    /// When the last vtable sweep ran. Polling re-sweeps whenever it sees no
    /// live records — which between matches is *every* tick — so sweeps are
    /// rate-limited to keep an idle menu from costing a full memory pass per
    /// poll.
    last_sweep: Option<Instant>,
    /// Consecutive join-driven sweeps that still left a player unpaired.
    /// Each fruitless attempt doubles that trigger's cooldown (capped), so a
    /// record that is genuinely never coming — a resigned player, an odd
    /// game mode — degrades to an occasional retry instead of a full memory
    /// pass every `SWEEP_COOLDOWN`.
    join_sweep_misses: u32,
    /// Cached per-player unit managers (`bindings.unitCounts`), found in the
    /// same parallel sweep as the vtable records. Several managers exist per
    /// player — one per world state — and a fogged world only undercounts,
    /// so reads take the max across a player's live managers.
    unit_managers: Vec<calibrate::UnitManager>,
    /// Last match-clock reading, for the backward-jump watchdog: the clock
    /// only counts up while a world exists, so a backward jump means the
    /// world was torn down and rebuilt (new match, restarted replay, or a
    /// replay seek) and every cache above is stale.
    last_match_time: Option<f64>,
    /// ~1Hz samples of the target's committed private bytes, for the
    /// loading-screen watchdog: a match load allocates hundreds of MB
    /// within seconds of starting, while an idle menu sits flat. Only
    /// sampled while no live player records exist.
    commit_samples: VecDeque<(Instant, u64)>,
    /// The commit watchdog only fires after a stable stretch (hysteresis):
    /// armed by a flat window, disarmed by the trigger and by records
    /// appearing, so one long load cannot fire it repeatedly and a game
    /// booting up (surging from its first sample) cannot fire it at all.
    commit_surge_armed: bool,
    /// While set and in the future, poll-loop sweeps use the eager cooldown.
    /// Opened for a bounded window on a clock reset and on config load, so
    /// match-start latency gets fast retries without an idle menu paying a
    /// full memory pass every couple of seconds forever.
    eager_until: Option<Instant>,
}

#[derive(Clone, Copy)]
#[cfg(windows)]
struct JoinPair {
    addr: u64,
    /// Consecutive polls where the partner's keys disagreed. One or two are
    /// the read racing a live game mid-update; hitting the limit means the
    /// record genuinely shows another player now.
    misses: u32,
}

/// A transient key disagreement lasts one poll; a view switch is permanent.
/// Five polls (~0.6s at 8Hz) cleanly separates the two.
#[cfg(windows)]
const JOIN_MISS_LIMIT: u32 = 5;

/// The join error a player carries when no joined record matched its keys —
/// also the poll loop's signal that a recovery sweep could help (unlike an
/// *ambiguous* join, where the records exist and only the keys need to
/// diverge).
#[cfg(windows)]
const JOIN_NO_MATCH: &str = "no matching record";

/// `join_sweep_misses` cap: 4s cooldown backing off to 4·2⁴ = 64s.
#[cfg(windows)]
const JOIN_SWEEP_BACKOFF_CAP: u32 = 4;

/// Minimum gap between vtable sweeps triggered from the poll loop. Low enough
/// that entering a match puts numbers up within a few seconds, high enough
/// that sitting in a menu isn't a continuous full-memory scan.
#[cfg(windows)]
const SWEEP_COOLDOWN: Duration = Duration::from_secs(4);

/// Sweep cooldown while the eager window is open. The records the sweeps are
/// hunting appear piecemeal over the first seconds of a match load (players
/// first, economy records later, per player at different moments), so during
/// that window the retries come as fast as the sweep cost itself allows.
#[cfg(windows)]
const EAGER_SWEEP_COOLDOWN: Duration = Duration::from_millis(1500);

/// How long sweeps stay eager after a match-clock reset or a config load.
/// Long enough to cover the slowest observed match-load stretch; bounded so
/// the steady-state (and the idle menu) always returns to `SWEEP_COOLDOWN`.
#[cfg(windows)]
const EAGER_WINDOW: Duration = Duration::from_secs(30);

/// Backward clock movement below this many seconds is read jitter; above it,
/// a genuine reset.
#[cfg(windows)]
const CLOCK_RESET_EPSILON: f64 = 1.0;

/// Cadence of the commit-size samples for the loading-screen watchdog. A
/// region walk costs little natively and the watchdog only runs while no
/// match is up, but there is no reason to pay it per poll tick.
#[cfg(windows)]
const COMMIT_SAMPLE_INTERVAL: Duration = Duration::from_secs(1);

/// Samples older than this fall out of the window.
#[cfg(windows)]
const COMMIT_WINDOW: Duration = Duration::from_secs(8);

/// The window must span at least this long before its verdict counts —
/// two samples half a second apart prove nothing about stability.
#[cfg(windows)]
const COMMIT_MIN_SPAN: Duration = Duration::from_secs(4);

/// Growth across the window below this is an idle menu (arms the watchdog)…
#[cfg(windows)]
const COMMIT_STABLE_BYTES: u64 = 48 * 1024 * 1024;

/// …and growth at or above this is a match load streaming its world in
/// (fires it). Retold allocates gigabytes over a load; a menu animating or
/// caching UI stays two orders of magnitude below this.
#[cfg(windows)]
const COMMIT_SURGE_BYTES: u64 = 256 * 1024 * 1024;

#[cfg(windows)]
impl Engine {
    fn new() -> Self {
        Engine {
            proc: None,
            config: None,
            sig_addrs: BTreeMap::new(),
            chain_addrs: BTreeMap::new(),
            apm: apmfeed::ApmFeed::new(),
            vtable_records: Vec::new(),
            vtable_addr: None,
            join_records: Vec::new(),
            join_vtable: None,
            join_pairs: BTreeMap::new(),
            last_sweep: None,
            join_sweep_misses: 0,
            unit_managers: Vec::new(),
            last_match_time: None,
            eager_until: None,
            commit_samples: VecDeque::new(),
            commit_surge_armed: false,
        }
    }

    /// The poll loop's base sweep cooldown right now: eager inside the
    /// bounded post-reset window, the steady rate otherwise.
    fn sweep_base_cooldown(&self) -> Duration {
        if self.eager_until.is_some_and(|until| Instant::now() < until) {
            EAGER_SWEEP_COOLDOWN
        } else {
            SWEEP_COOLDOWN
        }
    }

    /// Whether the poll loop may run another full sweep yet.
    fn sweep_cooldown_over(&self) -> bool {
        self.last_sweep.is_none_or(|t| t.elapsed() >= self.sweep_base_cooldown())
    }

    /// True when the binding declares a join whose signature resolved, but
    /// some scanned player still failed to pair with a joined record — its
    /// economy record either does not exist yet or appeared after the last
    /// sweep, and another sweep could pick it up. This deliberately looks at
    /// EACH player rather than "are any join records alive": the joined
    /// records are created per player at slightly different moments while a
    /// match loads, so one player joining says nothing about the others.
    /// False when the signature itself never resolved (sweeping cannot help)
    /// and for ambiguous joins (the records exist; the keys need to diverge).
    fn join_incomplete(&self, players: &[RawPlayerData]) -> bool {
        let Some(config) = self.config.as_ref() else { return false };
        let Some(join) = config.bindings.player_array.join.as_ref() else { return false };
        if !self.sig_addrs.contains_key(&join.vtable) {
            return false;
        }
        players.iter().any(|p| p.errors.get("join").is_some_and(|e| e == JOIN_NO_MATCH))
    }

    /// Cooldown for join-driven recovery sweeps: the base cooldown, doubled
    /// per consecutive fruitless attempt (capped).
    fn join_sweep_cooldown_over(&self) -> bool {
        let factor = 1u32 << self.join_sweep_misses.min(JOIN_SWEEP_BACKOFF_CAP);
        self.last_sweep.is_none_or(|t| t.elapsed() >= self.sweep_base_cooldown() * factor)
    }

    /// Read the match clock, when the config binds one.
    fn read_match_time(&self, pm: &dyn MemSource) -> Option<f64> {
        let mt = self.config.as_ref()?.bindings.match_time.as_ref()?;
        let addr = self.chain_addrs.get(&mt.chain)?;
        match mt.ty {
            FieldType::F32 => pm.read_f32(*addr).map(|v| v as f64),
            FieldType::F64 => pm.read_f64(*addr),
            FieldType::U32 => pm.read_u32(*addr).map(|v| v as f64),
            _ => None,
        }
    }

    /// The match-clock watchdog, run once per poll BEFORE the sweep
    /// decisions. The clock is a module static that only counts up while a
    /// world exists (and freezes on pause), so a backward jump can only mean
    /// the world was torn down and rebuilt — a new match, a restarted
    /// replay, or a replay seek. Every record cache is stale at that moment
    /// and the next records to find are seconds away, so this drops the
    /// caches (making the next poll's empty-cache sweep fire with no
    /// cooldown, since `last_sweep` is cleared) and opens the eager window
    /// for the follow-up sweeps that catch the late-appearing records.
    fn watch_match_clock(&mut self) {
        let Some(t) = self.proc.as_deref().and_then(|pm| self.read_match_time(pm)) else {
            return;
        };
        if self.last_match_time.is_some_and(|prev| prev - t > CLOCK_RESET_EPSILON) {
            self.vtable_records.clear();
            self.join_records.clear();
            self.join_pairs.clear();
            self.unit_managers.clear();
            self.last_sweep = None;
            self.join_sweep_misses = 0;
            self.eager_until = Some(Instant::now() + EAGER_WINDOW);
            // Tell the app immediately: this fires during the loading
            // screen, seconds before the new records can be swept.
            emit(&HelperEvt::WorldRebuilt);
        }
        self.last_match_time = Some(t);
    }

    /// The loading-screen watchdog, run once per poll alongside the clock
    /// watchdog. A match load starts streaming the world in the instant the
    /// loading screen appears — hundreds of MB of fresh commit within
    /// seconds — which is observable from outside the process long before
    /// anything is sweepable and regardless of what any in-game counter
    /// does. Watching for that surge from a flat baseline detects
    /// loading-screen ENTRY; the clock watchdog stays as the belt-and-
    /// braces signal for rebuilds this cannot see (a replay seek reuses
    /// already-committed memory).
    ///
    /// Runs only while no live player records exist: in a match the numbers
    /// are already on screen and a big fight allocating must not blank them
    /// (a false rebuild would drop healthy caches).
    fn watch_commit_surge(&mut self) {
        if !self.vtable_records.is_empty() {
            self.commit_samples.clear();
            self.commit_surge_armed = false;
            return;
        }
        let now = Instant::now();
        if self.commit_samples.back().is_some_and(|&(t, _)| now.duration_since(t) < COMMIT_SAMPLE_INTERVAL) {
            return;
        }
        let commit: u64 = {
            let Some(pm) = self.proc.as_deref() else { return };
            pm.readable_regions().iter().filter(|r| !r.is_image).map(|r| r.size as u64).sum()
        };
        self.commit_samples.push_back((now, commit));
        while self.commit_samples.front().is_some_and(|&(t, _)| now.duration_since(t) > COMMIT_WINDOW) {
            self.commit_samples.pop_front();
        }
        let Some(&(oldest_t, oldest)) = self.commit_samples.front() else { return };
        if now.duration_since(oldest_t) < COMMIT_MIN_SPAN {
            return;
        }
        // Growth only: memory being RELEASED (a match tearing down) is not a
        // load, and must not disturb the armed state either way.
        let growth = commit.saturating_sub(oldest);
        if growth < COMMIT_STABLE_BYTES {
            self.commit_surge_armed = true;
        } else if self.commit_surge_armed && growth >= COMMIT_SURGE_BYTES {
            self.commit_surge_armed = false;
            self.commit_samples.clear();
            // Same consequences as a clock reset: sweep as soon and as
            // eagerly as possible, and tell the app a match is loading.
            self.last_sweep = None;
            self.join_sweep_misses = 0;
            self.eager_until = Some(now + EAGER_WINDOW);
            emit(&HelperEvt::WorldRebuilt);
        }
    }

    fn still_attached(&self) -> bool {
        // A cheap liveness probe: re-read the first byte of the module image.
        self.proc.as_deref().is_some_and(|pm| pm.is_live())
    }

    fn resolve_signature(&self, pm: &dyn MemSource, sig: &AobSignature) -> Result<u64, ScanResultEntry> {
        // module-offset needs no scan at all: it is moduleBase + offset.
        if let AobResolve::ModuleOffset { offset } = &sig.resolve {
            let Some(off) = parse_hex_i64(offset) else {
                return Err(ScanResultEntry {
                    status: "not-found".into(),
                    address: None,
                    match_count: Some(0),
                    failed_step: None,
                    detail: Some("invalid module offset".into()),
                });
            };
            return Ok((pm.module_base() as i64 + off) as u64);
        }

        let Some(pattern_str) = sig.pattern.as_deref() else {
            return Err(ScanResultEntry {
                status: "not-found".into(),
                address: None,
                match_count: Some(0),
                failed_step: None,
                detail: Some("signature has no pattern".into()),
            });
        };
        let pattern = scan::parse_pattern(pattern_str).map_err(|_| ScanResultEntry {
            status: "not-found".into(),
            address: None,
            match_count: Some(0),
            failed_step: None,
            detail: Some("invalid pattern".into()),
        })?;
        let hits = pm.scan_module(&pattern);
        if hits.is_empty() {
            return Err(ScanResultEntry::not_found());
        }
        if sig.expect_unique && hits.len() > 1 {
            return Err(ScanResultEntry::ambiguous(hits.len()));
        }
        let match_addr = hits[0];
        let resolved = match &sig.resolve {
            AobResolve::Match => match_addr,
            AobResolve::RipRelative { instr_offset, disp_offset, instr_len } => {
                let disp_addr = match_addr + *instr_offset as u64 + *disp_offset as u64;
                let Some(disp) = pm.read_i32(disp_addr) else {
                    return Err(ScanResultEntry::deref_failed(0, disp_addr));
                };
                scan::rip_target(match_addr, *instr_offset, *instr_len, disp)
            }
            AobResolve::Absolute { read_at } => {
                let at = (match_addr as i64 + *read_at) as u64;
                match pm.read_u64(at) {
                    Some(v) => v,
                    None => return Err(ScanResultEntry::deref_failed(0, at)),
                }
            }
            // Handled above, before any scanning.
            AobResolve::ModuleOffset { .. } => unreachable!(),
        };
        Ok(resolved)
    }

    /// Resolve everything without emitting protocol events (used by
    /// `--find-field`, which needs the player-array chain resolved but has no
    /// protocol peer to report to).
    fn scan_and_emit_quiet(&mut self) {
        let (Some(pm), Some(config)) = (self.proc.as_deref(), self.config.as_ref()) else { return };
        let mut sig_addrs = BTreeMap::new();
        for (name, sig) in &config.signatures {
            if let Ok(addr) = self.resolve_signature(pm, sig) {
                sig_addrs.insert(name.clone(), addr);
            }
        }
        self.sig_addrs = sig_addrs;
        let mut chain_addrs = BTreeMap::new();
        for (name, chain) in &config.chains {
            if let Ok(addr) = self.resolve_chain_addr(pm, chain) {
                chain_addrs.insert(name.clone(), addr);
            }
        }
        self.chain_addrs = chain_addrs;
    }

    fn resolve_chain_addr(&self, pm: &dyn MemSource, chain: &PointerChain) -> Result<u64, ScanResultEntry> {
        let base = *self
            .sig_addrs
            .get(&chain.base)
            .ok_or_else(|| ScanResultEntry { status: "deref-failed".into(), address: None, match_count: None, failed_step: Some(0), detail: Some(format!("base signature '{}' unresolved", chain.base)) })?;
        let offsets: Vec<i64> = chain.offsets.iter().filter_map(|s| parse_hex_i64(s)).collect();
        chains::resolve_chain(base, &offsets, chain.final_is_address, |addr| pm.read_u64(addr))
            .map_err(|e| ScanResultEntry::deref_failed(e.step, e.at))
    }

    fn scan_and_emit(&mut self) {
        let Some(pm) = self.proc.as_deref() else {
            emit(&HelperEvt::Error { fatal: false, message: "not attached".into() });
            return;
        };
        let Some(config) = self.config.as_ref() else {
            emit(&HelperEvt::Error { fatal: false, message: "no config loaded".into() });
            return;
        };

        let mut sig_results = BTreeMap::new();
        let mut new_sig_addrs = BTreeMap::new();
        for (name, sig) in &config.signatures {
            match self.resolve_signature(pm, sig) {
                Ok(addr) => {
                    new_sig_addrs.insert(name.clone(), addr);
                    sig_results.insert(name.clone(), ScanResultEntry::ok(addr));
                }
                Err(entry) => {
                    sig_results.insert(name.clone(), entry);
                }
            }
        }
        self.sig_addrs = new_sig_addrs;

        let mut chain_results = BTreeMap::new();
        let mut new_chain_addrs = BTreeMap::new();
        for (name, chain) in &config.chains {
            match self.resolve_chain_addr(pm, chain) {
                Ok(addr) => {
                    new_chain_addrs.insert(name.clone(), addr);
                    chain_results.insert(name.clone(), ScanResultEntry::ok(addr));
                }
                Err(entry) => {
                    chain_results.insert(name.clone(), entry);
                }
            }
        }
        self.chain_addrs = new_chain_addrs;

        // The vtable sweep belongs here rather than in the poll loop: it costs
        // a full pass over memory, and the instances it finds are stable for
        // the rest of the match.
        self.refresh_vtable_records();
        // A fresh config load is the other moment (besides a clock reset)
        // when the records may be seconds from appearing — attaching to a
        // game mid-load looks exactly like a match start. Eager retries,
        // bounded the same way.
        self.eager_until = Some(Instant::now() + EAGER_WINDOW);

        emit(&HelperEvt::ScanResult { signatures: sig_results, chains: chain_results });
    }

    fn read_field_value(&self, pm: &dyn MemSource, addr: u64, field: &StructField) -> Option<serde_json::Value> {
        use serde_json::Value;
        // A deref field's slot holds a pointer to the value, not the value.
        // Null is "no value yet" (empty seat, name not assigned) — a clean
        // None, distinct from a wild pointer, which fails at the typed read.
        let addr = if field.deref {
            let mut ptr = pm.read_u64(addr)?;
            if ptr == 0 {
                return None;
            }
            // Extra hops for a value that lives on an object the binding does
            // not land on: add, dereference, repeat.
            for hop in &field.deref_offsets {
                let at = (ptr as i64).wrapping_add(parse_hex_i64(hop).unwrap_or(0)) as u64;
                ptr = pm.read_u64(at)?;
                if ptr == 0 {
                    return None;
                }
            }
            // The index into whatever the pointer points at, so several
            // fields can share one pointer slot.
            (ptr as i64).wrapping_add(parse_hex_i64(&field.deref_offset).unwrap_or(0)) as u64
        } else {
            addr
        };
        // An encoded field is neither the right number nor necessarily the
        // right type until it is decoded, so this runs before everything else
        // that interprets the read.
        if let Some(t) = &field.transform {
            return read_transformed(pm, addr, field, t);
        }
        // Integer fields stay integers after biasing — an age of 1.0 would
        // still index correctly but reads badly in diagnostics and logs.
        let int = |v: i64| Value::from(v + field.bias as i64);
        // A value map turns a numeric read into its declared string. An
        // unmapped value is an error (None), never a pass-through number: the
        // consumer expects a name, and a wrong guess would display as truth.
        if let Some(map) = &field.value_map {
            let v = match field.ty {
                FieldType::U8 => pm.read_u8(addr).map(|v| v as i64),
                FieldType::I32 => pm.read_i32(addr).map(|v| v as i64),
                _ => pm.read_u32(addr).map(|v| v as i64),
            }?;
            let key = (v + field.bias as i64).to_string();
            return map.get(&key).map(|s| Value::from(s.clone()));
        }
        match field.ty {
            FieldType::F32 => pm.read_f32(addr).map(|v| Value::from(v as f64 + field.bias)),
            FieldType::F64 => pm.read_f64(addr).map(|v| Value::from(v + field.bias)),
            FieldType::I32 => pm.read_i32(addr).map(|v| int(v as i64)),
            FieldType::U32 => pm.read_u32(addr).map(|v| int(v as i64)),
            FieldType::U64 => pm.read_u64(addr).map(|v| {
                // A biased u64 can exceed i64; only narrow when it is safe to.
                if field.bias == 0.0 { Value::from(v) } else { Value::from(v as f64 + field.bias) }
            }),
            FieldType::U8 => pm.read_u8(addr).map(|v| int(v as i64)),
            FieldType::Utf16 => pm.read_utf16(addr, field.max_len.unwrap_or(32)).map(Value::from),
            FieldType::Utf8 => pm.read_utf8(addr, field.max_len.unwrap_or(32)).map(Value::from),
        }
    }

    /// Read one record's declared fields.
    fn read_record(
        &self,
        pm: &dyn MemSource,
        sdef: &StructDef,
        base: u64,
    ) -> (BTreeMap<String, serde_json::Value>, BTreeMap<String, String>) {
        let mut values = BTreeMap::new();
        let mut errors = BTreeMap::new();
        for (fname, field) in &sdef.fields {
            let faddr = (base as i64 + parse_hex_i64(&field.offset).unwrap_or(0)) as u64;
            match self.read_field_value(pm, faddr, field) {
                Some(v) => {
                    values.insert(fname.clone(), v);
                }
                None => {
                    errors.insert(fname.clone(), format!("read failed @ 0x{faddr:X}"));
                }
            }
        }
        (values, errors)
    }

    /// Players located by scanning for their class vtable.
    ///
    /// The sweep is far too slow to run per poll, so the instance addresses are
    /// cached and only re-swept when none of them still read — which is what a
    /// match ending or changing looks like. Records are stable within a match,
    /// so the cache is correct for as long as it is usable.
    fn vtable_scan_players(&mut self, sdef: &StructDef) -> Vec<RawPlayerData> {
        let Some(pm) = self.proc.as_deref() else { return Vec::new() };
        let Some(vtable) = self.vtable_addr else { return Vec::new() };

        let live: Vec<(u64, BTreeMap<String, serde_json::Value>, BTreeMap<String, String>)> = self
            .vtable_records
            .iter()
            // A cached address surviving a match change is normal — the memory
            // is usually still mapped, just reused or zeroed. Requiring the
            // vtable to still be there is what separates a live record from
            // rubble that happens to be readable. Without this the overlay
            // showed phantom players with every value zero.
            .filter(|&&addr| pm.read_u64(addr) == Some(vtable))
            .map(|&addr| {
                let (v, e) = self.read_record(pm, sdef, addr);
                (addr, v, e)
            })
            .filter(|(_, v, _)| !v.is_empty())
            .collect();

        if live.is_empty() {
            return Vec::new();
        }

        let binding = self.config.as_ref().map(|c| &c.bindings.player_array);
        let slot_field: Option<String> = binding.and_then(|b| b.slot_field.clone());
        let skip_gaia = binding.is_some_and(|b| b.skip_gaia);
        let join_on: Option<Vec<String>> = binding.and_then(|b| b.join.as_ref()).map(|j| j.on.clone());
        let joined = self.join_rows(pm);

        // The pair cache is edited while iterating; take it out so the borrow
        // checker sees the disjointness.
        let mut pairs = std::mem::take(&mut self.join_pairs);

        let deduped = dedupe_by_field_values(live.iter().map(|(a, v, _)| (*a, v.clone())).collect());
        let out = deduped
            .into_iter()
            .enumerate()
            .filter_map(|(i, (addr, mut values))| {
                // Prefer the game's own player number when the record carries
                // one. Falling back to address order keeps older configs
                // working, but such a slot is only a stable handle for this
                // session — it says nothing about which player is which.
                let slot = match slot_field.as_deref().and_then(|f| values.get(f)).and_then(|v| v.as_i64()) {
                    Some(n) => n as u32,
                    None => (i + 1) as u32,
                };
                // Gaia is a real record with player number 0, so it can only be
                // dropped by number — never by position.
                if skip_gaia && slot_field.is_some() && slot == 0 {
                    return None;
                }
                let mut errors = live
                    .iter()
                    .find(|(a, _, _)| *a == addr)
                    .map(|(_, _, e)| e.clone())
                    .unwrap_or_default();

                let mut join_candidates: Option<Vec<BTreeMap<String, serde_json::Value>>> = None;
                if let Some(on) = &join_on {
                    // A held pair is used by address, with its keys checked for
                    // drift: agreement resets the miss counter, disagreement
                    // increments it, and only sustained disagreement — a view
                    // switch, not a mid-update read — evicts the pair.
                    let mut partner: Option<&BTreeMap<String, serde_json::Value>> = None;
                    if let Some(pair) = pairs.get(&addr).copied() {
                        match joined.iter().find(|(a, _)| *a == pair.addr) {
                            Some((_, jvals)) => {
                                let agree = matches_on(on, jvals, &values);
                                let misses = if agree { 0 } else { pair.misses + 1 };
                                if misses >= JOIN_MISS_LIMIT {
                                    pairs.remove(&addr);
                                } else {
                                    pairs.insert(addr, JoinPair { addr: pair.addr, misses });
                                    partner = Some(jvals);
                                }
                            }
                            None => {
                                // Partner unreadable or dead (match ended).
                                pairs.remove(&addr);
                            }
                        }
                    }
                    if partner.is_none() {
                        let taken: Vec<u64> = pairs.values().map(|p| p.addr).collect();
                        match pick_join_partner(on, &values, &joined, &taken) {
                            JoinPick::Unique(jaddr) => {
                                pairs.insert(addr, JoinPair { addr: jaddr, misses: 0 });
                                partner = joined.iter().find(|(a, _)| *a == jaddr).map(|(_, v)| v);
                            }
                            JoinPick::NoMatch => {
                                errors.insert("join".into(), JOIN_NO_MATCH.into());
                            }
                            JoinPick::Ambiguous { n, agreed, candidates } => {
                                // Pairing on ambiguous keys would stick a wrong
                                // partner for the whole match; waiting a few
                                // polls until the players' values diverge is
                                // strictly better. But a field EVERY matching
                                // record agrees on is correct under any pairing,
                                // so it merges in now — a paused early replay
                                // (all players at the starting pop, keys frozen)
                                // otherwise never shows villagers at all. No
                                // pair is held: the next divergent poll pairs
                                // for real.
                                errors.insert(
                                    "join".into(),
                                    format!("{n} distinct records match — waiting for keys to diverge"),
                                );
                                for (k, v) in agreed {
                                    values.entry(k).or_insert(v);
                                }
                                join_candidates = Some(candidates);
                            }
                        }
                    }
                    if let Some(j) = partner {
                        // The primary record wins any collision: the join keys
                        // exist in both, and its copy is the one the slot
                        // number was taken from.
                        for (k, v) in j {
                            values.entry(k.clone()).or_insert_with(|| v.clone());
                        }
                    }
                }
                for (name, value) in self.unit_counts_for(pm, slot) {
                    values.entry(name).or_insert(value);
                }
                for (name, value) in self.stats_for(pm, slot) {
                    values.entry(name).or_insert(value);
                }
                let units = self.unit_registry_for(pm, slot);
                // Kills hang off the PLAYER OBJECT (its +playerIndexOffset
                // selects the statistics record), so they need the record's
                // address rather than the slot number.
                let (kills, units_killed) = self.kills_for(pm, addr);
                if let Some(total) = units_killed {
                    values.entry("unitsKilled".into()).or_insert_with(|| serde_json::Value::from(total));
                }
                let (techs, tech_progress) = self.techs_for(pm, slot);
                let relics = self.relics_for(pm, slot);
                let buildings = self.buildings_for(pm, slot);
                let army = self.army_for(pm, slot);
                let train_queue = self.train_queue_for(pm, slot);
                Some(RawPlayerData { slot, values, errors, units, kills, techs, relics, buildings, army, tech_progress, train_queue, join_candidates, eapm: None, actions: None })
            })
            .collect();
        self.join_pairs = pairs;
        out
    }

    /// The relic manager's `unitId → techId` map (`bindings.relics`), read
    /// the way the game's own `kbRelicGetTechID` reads it: a placed-relic
    /// list of `{unitId, typeIndex}` pairs indexing a relic-type table whose
    /// entries carry the tech id. `None` on any unreadable step or a count
    /// past the config's caps — a manager that did not resolve reads garbage
    /// there, and a half map would name the wrong relic.
    fn relic_map(&self, pm: &dyn MemSource) -> Option<BTreeMap<u32, u32>> {
        let config = self.config.as_ref()?;
        let b = config.bindings.relics.as_ref()?;
        let chain = config.chains.get(&b.chain)?;
        let mgr = self.resolve_chain_addr(pm, chain).ok()?;
        let off = |s: &str| parse_hex_i64(s).unwrap_or(0) as u64;
        let types = pm.read_u64(mgr + off(&b.types_offset)).filter(|p| *p != 0)?;
        let type_count = pm.read_u32(mgr + off(&b.type_count_offset))?;
        if type_count > b.max_types {
            return None;
        }
        let type_stride = off(&b.type_stride).max(4);
        let techs: Vec<u32> = (0..type_count as u64)
            .map(|i| pm.read_u32(types + i * type_stride + off(&b.type_tech_offset)))
            .collect::<Option<_>>()?;
        let placed_count = pm.read_u32(mgr + off(&b.placed_count_offset))?;
        if placed_count > b.max_placed {
            return None;
        }
        if placed_count == 0 {
            return Some(BTreeMap::new());
        }
        let placed = pm.read_u64(mgr + off(&b.placed_offset)).filter(|p| *p != 0)?;
        let placed_stride = off(&b.placed_stride).max(8);
        let mut map = BTreeMap::new();
        for k in 0..placed_count as u64 {
            let unit = pm.read_u32(placed + k * placed_stride)?;
            let ti = pm.read_u32(placed + k * placed_stride + 4)?;
            let tech = *techs.get(ti as usize)?;
            map.insert(unit, tech);
        }
        Some(map)
    }

    /// Every relic this player owns, as relic TECH ids: the Relic entry of
    /// their unit registry lists the units (handles whose `+0x0` is the unit
    /// id), and the relic manager names each one. Garrisoned and carried
    /// alike — the registry counts both, which is exactly what makes this
    /// the route for the carried ones. Merged across the player's live
    /// managers by taking the fullest list, like the counts. `None` when
    /// the manager, the map or any handle could not be read.
    fn relics_for(&self, pm: &dyn MemSource, slot: u32) -> Option<Vec<u32>> {
        let config = self.config.as_ref()?;
        let b = config.bindings.relics.as_ref()?;
        let uc = config.bindings.unit_counts.as_ref()?;
        let map = self.relic_map(pm)?;
        let mut best: Option<Vec<u32>> = None;
        for m in self.unit_managers.iter().filter(|m| m.player == slot) {
            if !calibrate::unit_manager_alive(pm, m, uc.registry_entries) {
                continue;
            }
            let Some(list) = calibrate::unit_handles_for_proto(pm, m, b.relic_proto, b.max_placed) else { continue };
            let mut techs = Vec::with_capacity(list.len());
            let mut complete = true;
            for handle in list {
                let Some(id) = pm.read_u32(handle) else { complete = false; break };
                let Some(&tech) = map.get(&id) else { complete = false; break };
                techs.push(tech);
            }
            if !complete {
                continue;
            }
            if best.as_ref().is_none_or(|b| b.len() < techs.len()) {
                best = Some(techs);
            }
        }
        best
    }

    /// Declared unit counts (`bindings.unitCounts`) for one player: for each
    /// configured registry entry, the max across that player's live managers
    /// — several exist, one per world state, and a fogged world only
    /// undercounts. No live manager means no value at all: the field drops
    /// out of the row, the same shape as a failed join.
    fn unit_counts_for(&self, pm: &dyn MemSource, slot: u32) -> Vec<(String, serde_json::Value)> {
        let Some(uc) = self.config.as_ref().and_then(|c| c.bindings.unit_counts.as_ref()) else {
            return Vec::new();
        };
        let live: Vec<&calibrate::UnitManager> = self
            .unit_managers
            .iter()
            .filter(|m| m.player == slot)
            .filter(|m| calibrate::unit_manager_alive(pm, m, uc.registry_entries))
            .collect();
        if live.is_empty() {
            return Vec::new();
        }
        uc.protos
            .iter()
            .filter_map(|(name, &proto)| {
                live.iter()
                    .filter_map(|m| calibrate::unit_count_for_proto(pm, m, proto))
                    .max()
                    .map(|n| (name.clone(), serde_json::Value::from(n)))
            })
            .collect()
    }

    /// The player's WHOLE unit registry as `protoId → count`, nonzero entries
    /// only — what the overlay's per-unit breakdown and its army value are
    /// built from. Emitted only when the config asks for it (`reportAll`),
    /// because it costs one bulk read of the registry per player per tick
    /// (`registryEntries * 0x10` bytes) against the four-byte reads the named
    /// protos above need.
    ///
    /// Merged across the player's live managers by max, for the same reason
    /// the named counts are: several exist, one per world state, and a fogged
    /// one only undercounts. No live manager means no map at all rather than
    /// an empty one — an empty map would read as "this player owns nothing",
    /// which is a claim, while absence is the truth (we could not see).
    fn unit_registry_for(&self, pm: &dyn MemSource, slot: u32) -> Option<BTreeMap<String, u32>> {
        let uc = self.config.as_ref()?.bindings.unit_counts.as_ref()?;
        if !uc.report_all {
            return None;
        }
        let mut merged: BTreeMap<String, u32> = BTreeMap::new();
        let mut saw_manager = false;
        for m in self.unit_managers.iter().filter(|m| m.player == slot) {
            if !calibrate::unit_manager_alive(pm, m, uc.registry_entries) {
                continue;
            }
            saw_manager = true;
            for (proto, count) in calibrate::registry_breakdown(pm, m, uc.registry_entries) {
                let entry = merged.entry(proto.to_string()).or_insert(0);
                *entry = (*entry).max(count);
            }
        }
        saw_manager.then_some(merged)
    }

    /// This player's kills by victim proto (`bindings.killCounts`), plus the
    /// total-units-killed counter when the config declares one.
    ///
    /// The route is the registry lookup docs/retold-findings.md left as "the
    /// piece to build": a u32 index on the player object selects a record in
    /// a registry behind a static, and the record's object carries the
    /// per-proto kills array. Every guard is the game's own — an index of
    /// 0xFFFFFFFF or a record tagged -1 means "no statistics for this seat" —
    /// and any failure returns `(None, None)` rather than an empty map, since
    /// "could not read" and "no kills" are different answers.
    fn kills_for(&self, pm: &dyn MemSource, player: u64) -> (Option<BTreeMap<String, u32>>, Option<i32>) {
        let Some(kc) = self.config.as_ref().and_then(|c| c.bindings.kill_counts.as_ref()) else {
            return (None, None);
        };
        let Some(&reg_static) = self.sig_addrs.get(&kc.registry) else { return (None, None) };
        let off = |s: &str| parse_hex_i64(s).unwrap_or(0) as u64;

        let Some(idx) = pm.read_u32(player + off(&kc.player_index_offset)) else {
            return (None, None);
        };
        if idx == u32::MAX {
            return (None, None);
        }
        let Some(reg) = pm.read_u64(reg_static).filter(|p| *p != 0) else { return (None, None) };
        let (Some(recs), Some(count)) =
            (pm.read_u64(reg + off(&kc.records_offset)), pm.read_u32(reg + off(&kc.count_offset)))
        else {
            return (None, None);
        };
        if recs == 0 || idx >= count {
            return (None, None);
        }
        let rec = recs + idx as u64 * off(&kc.record_stride).max(1);
        // The record's first i32 reading -1 is the game's own empty-slot tag.
        if pm.read_i32(rec).is_none_or(|tag| tag == -1) {
            return (None, None);
        }
        let Some(stats) = pm.read_u64(rec + off(&kc.record_ptr_offset)).filter(|p| *p != 0) else {
            return (None, None);
        };

        let total = kc.total_offset.as_deref().and_then(|t| pm.read_i32(stats + off(t)));

        // A null array pointer on a RESOLVED statistics object is "no kills
        // recorded yet" — an answer, reported as an empty map — while an
        // unreadable slot stays None (we could not see).
        let array = match pm.read_u64(stats + off(&kc.array_offset)) {
            None => return (None, total),
            Some(0) => return (Some(BTreeMap::new()), total),
            Some(p) => p,
        };
        let Some(buf) = pm.read_bytes(array, kc.entries as usize * 4) else { return (None, total) };
        let mut kills = BTreeMap::new();
        for proto in 0..kc.entries as usize {
            let n = u32::from_le_bytes(buf[proto * 4..proto * 4 + 4].try_into().unwrap());
            if n > 0 {
                kills.insert(proto.to_string(), n);
            }
        }
        (Some(kills), total)
    }

    /// May this session produce data at all?
    ///
    /// Obelisk is for watching a match you can already see in full — casting
    /// as an observer, or a replay. It must not become a way for a PLAYER to
    /// read an opponent's economy, so the game's own state enum gates every
    /// snapshot: only the configured `allowStates` (observing, replay) pass.
    ///
    /// FAILS CLOSED, deliberately and at every step. A config with no gate on
    /// a build that has one, a chain that will not resolve, an unreadable
    /// static, a value the config does not list — all deny. The only way to
    /// see data is for the game to affirmatively say the local user is
    /// watching rather than playing, which is exactly the claim being made.
    ///
    /// **The policy is CODE, not config.** A signature file may say WHERE the
    /// game's state lives — that is an offset, and offsets move with patches
    /// — but never WHO may see data. So a config is not trusted to declare
    /// the gate away, nor to widen it:
    ///
    /// - a config with no gate at all is refused outright, except against the
    ///   dev test target, which is a fake process with fake numbers and no
    ///   game state to read;
    /// - a config whose `allowStates` names anything outside
    ///   [`GATE_ALLOWED_STATES`] is refused wholesale, rather than
    ///   intersected — a config asking to show data while someone is PLAYING
    ///   is not a config to half-honour.
    ///
    /// Which process this is comes from the ATTACHED PROCESS's own path, not
    /// from the config's `game.exeName`, so a file cannot claim to be the
    /// test target while pointed at the game.
    fn gate_allows(&self, pm: &dyn MemSource) -> bool {
        let Some(config) = self.config.as_ref() else { return false };
        let is_test_target = std::path::Path::new(pm.exe_path())
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case(UNGATED_TARGET));
        let Some(gate) = config.bindings.observer_gate.as_ref() else {
            return is_test_target;
        };
        if !states_are_permitted(&gate.allow_states) {
            return false;
        }
        let Some(chain) = config.chains.get(&gate.chain) else { return false };
        let Ok(addr) = self.resolve_chain_addr(pm, chain) else { return false };
        let Some(state) = pm.read_u32(addr) else { return false };
        gate.allow_states.contains(&state)
    }

    /// This player's upgrade-tech statuses (`bindings.techStatus`): tech id →
    /// 0/1/2, the game's own cTechStatus encoding, for the configured ids —
    /// plus, when `progressOffset` is configured, the research progress of
    /// techs currently mid-research (percent strictly between 0 and 100).
    ///
    /// The route is `kbTechGetStatus`'s own (docs/retold-findings.md): a table
    /// of per-player tech-tree pointers, each tree holding a per-tech record
    /// pointer array indexed directly by tech id, each record a flags byte —
    /// bit 1 = researched, else bit 0 = obtainable — and a progress f32 on
    /// kbTechGetPercentComplete's own 0..100 scale (researched techs read
    /// exactly 100.0, so only obtainable techs strictly inside the range are
    /// researching). The chain re-resolves on every call like the stats
    /// route, and the tree must carry the game's exact tech count: a stale or
    /// foreign-build tree fails that and reads as nothing rather than as
    /// plausible garbage. `(None, None)` means "could not read"; a
    /// lazily-unallocated per-tech record is skipped, not an error.
    fn techs_for(
        &self,
        pm: &dyn MemSource,
        slot: u32,
    ) -> (Option<BTreeMap<String, u32>>, Option<BTreeMap<String, f32>>) {
        let inner = || -> Option<(BTreeMap<String, u32>, Option<BTreeMap<String, f32>>)> {
            let config = self.config.as_ref()?;
            let ts = config.bindings.tech_status.as_ref()?;
            let chain = config.chains.get(&ts.chain)?;
            let base = self.resolve_chain_addr(pm, chain).ok()?;
            let off = |s: &str| parse_hex_i64(s).unwrap_or(0) as u64;

            let slot_stride = parse_hex_i64(&ts.slot_stride).unwrap_or(8).max(1) as u64;
            let tree = pm.read_u64(base + slot as u64 * slot_stride).filter(|p| *p != 0)?;
            // The liveness check: the game's own per-tree tech count. Anything
            // but an exact match means reused heap or a patched build whose ids
            // this config cannot name.
            if pm.read_u32(tree + off(&ts.count_offset)) != Some(ts.expected_count) {
                return None;
            }
            let records = pm.read_u64(tree + off(&ts.records_offset)).filter(|p| *p != 0)?;

            let status_off = off(&ts.status_offset);
            let progress_off = ts.progress_offset.as_deref().map(off);
            let mut techs = BTreeMap::new();
            // Allocated exactly when progress reads are configured, so the
            // wire key appears iff the config asks for it — an empty map is a
            // real "nothing in progress", absence is "not read".
            let mut progress = progress_off.map(|_| BTreeMap::new());
            for &id in &ts.tech_ids {
                if id >= ts.expected_count {
                    continue;
                }
                // A null record slot is the game's lazy allocation, not an error:
                // that tech was never touched for this player. Skip it — the app
                // treats absence from the map as tier-not-researched anyway.
                let Some(rec) = pm.read_u64(records + id as u64 * 8).filter(|p| *p != 0) else {
                    continue;
                };
                let Some(flags) = pm.read_u8(rec + status_off) else { continue };
                let status = if flags & 2 != 0 { 2 } else { (flags & 1) as u32 };
                techs.insert(id.to_string(), status);
                // Only an obtainable tech can be researching: researched ones
                // read exactly 100.0 and locked ones 0.0, both excluded by the
                // strict bounds anyway.
                if let (Some(p_off), Some(map), 1) = (progress_off, progress.as_mut(), status) {
                    if let Some(pct) = pm.read_f32(rec + p_off) {
                        if pct.is_finite() && pct > 0.0 && pct < 100.0 {
                            map.insert(id.to_string(), pct);
                        }
                    }
                }
            }
            // The research queue wants EVERY tech in flight, not just the
            // tracked ids: one bulk read of the whole record pointer array,
            // then one read per allocated record spanning its flags byte and
            // progress float. Records are allocated lazily, so the per-record
            // reads scale with the techs a player has touched, not with the
            // tree. The tracked ids above are skipped — already read.
            if let (true, Some(p_off), Some(map)) = (ts.progress_all, progress_off, progress.as_mut()) {
                let tracked: std::collections::HashSet<u32> = ts.tech_ids.iter().copied().collect();
                if let Some(bytes) = pm.read_bytes(records, ts.expected_count as usize * 8) {
                    let lo = status_off.min(p_off);
                    let hi = status_off.max(p_off) + 4;
                    for (id, chunk) in bytes.chunks_exact(8).enumerate() {
                        let id = id as u32;
                        if tracked.contains(&id) {
                            continue;
                        }
                        let rec = u64::from_le_bytes(chunk.try_into().unwrap());
                        if rec == 0 {
                            continue;
                        }
                        let Some(span) = pm.read_bytes(rec + lo, (hi - lo) as usize) else { continue };
                        let flags = span[(status_off - lo) as usize];
                        // Only an obtainable tech can be researching (see above).
                        if flags & 2 != 0 || flags & 1 == 0 {
                            continue;
                        }
                        let at = (p_off - lo) as usize;
                        let pct = f32::from_le_bytes(span[at..at + 4].try_into().unwrap());
                        if pct.is_finite() && pct > 0.0 && pct < 100.0 {
                            map.insert(id.to_string(), pct);
                        }
                    }
                }
            }
            Some((techs, progress))
        };
        match inner() {
            Some((techs, progress)) => (Some(techs), progress),
            None => (None, None),
        }
    }

    /// Declared per-player stat rows (`bindings.statsArray`) for one player.
    /// The chain is re-resolved on every call: the stats tracker is rebuilt
    /// per match, the chain is a couple of dereferences, and a stale base
    /// must read as "no stats" rather than another world's numbers. Rows
    /// are matched by the player number each row carries — position is not
    /// trusted — and no match simply yields no values, the same shape as a
    /// failed join.
    fn stats_for(&self, pm: &dyn MemSource, slot: u32) -> Vec<(String, serde_json::Value)> {
        let Some(config) = self.config.as_ref() else { return Vec::new() };
        let Some(sa) = config.bindings.stats_array.as_ref() else { return Vec::new() };
        let Some(chain) = config.chains.get(&sa.chain) else { return Vec::new() };
        let Some(sdef) = config.structs.get(&sa.struct_.0) else { return Vec::new() };
        let Ok(base) = self.resolve_chain_addr(pm, chain) else { return Vec::new() };

        // A table of pointers, indexed BY the game's player number — so the
        // index is the row's identity and there is nothing to match on. Used
        // for Retold's per-player stats, whose records are separate heap
        // allocations rather than an array.
        if sa.element == ElementKind::Pointer {
            if slot as usize > sa.max_players {
                return Vec::new();
            }
            let slot_stride = parse_hex_i64(&sa.slot_stride).unwrap_or(8).max(1) as u64;
            let Some(ptr) = pm.read_u64(base + slot as u64 * slot_stride) else {
                return Vec::new();
            };
            // An empty seat is a null slot, which is ordinary rather than an
            // error — that player simply has no stats to merge.
            if ptr == 0 {
                return Vec::new();
            }
            // Walk from the table entry to the record. Each offset is added
            // and then dereferenced: the entry holds a player object, and the
            // statistics are a separate object hanging off it.
            let mut record = ptr;
            for off in &sa.record_offsets {
                let at = (record as i64).wrapping_add(parse_hex_i64(off).unwrap_or(0)) as u64;
                match pm.read_u64(at) {
                    Some(0) | None => return Vec::new(),
                    Some(next) => record = next,
                }
            }
            return self.read_record(pm, sdef, record).0.into_iter().collect();
        }

        let Some(stride) = sdef.stride.as_deref().and_then(parse_hex_i64).filter(|&s| s > 0) else {
            return Vec::new();
        };
        let Some(slot_off) = sa
            .slot_field
            .as_ref()
            .and_then(|f| sdef.fields.get(f))
            .and_then(|f| parse_hex_i64(&f.offset))
        else {
            return Vec::new();
        };
        // Structure check before trusting ANY row: the first rows must read
        // consecutive player numbers from 0 (Gaia). A resolved-but-stale
        // chain lands in reused heap where a lone row can hold a plausible
        // number by accident; three consecutive ones do not happen there.
        for i in 0..3u64 {
            let at = (base as i64 + i as i64 * stride + slot_off) as u64;
            if pm.read_u32(at) != Some(i as u32) {
                return Vec::new();
            }
        }
        // Row 0 is Gaia; player numbers count from 1. Scan one row past
        // maxPlayers to cover the Gaia offset without trusting positions.
        for i in 0..=sa.max_players {
            let row = base + i as u64 * stride as u64;
            let Some(num) = pm.read_u32((row as i64 + slot_off) as u64) else { continue };
            if num == slot {
                return self.read_record(pm, sdef, row).0.into_iter().collect();
            }
        }
        Vec::new()
    }

    /// Live records of the joined class, with their addresses. Duplicates are
    /// kept: a cached pairing may point at any copy, and the copies carry
    /// identical declared fields anyway.
    fn join_rows(&self, pm: &dyn MemSource) -> Vec<(u64, BTreeMap<String, serde_json::Value>)> {
        let Some(config) = self.config.as_ref() else { return Vec::new() };
        let Some(join) = config.bindings.player_array.join.as_ref() else { return Vec::new() };
        let Some(jdef) = config.structs.get(&join.struct_.0) else { return Vec::new() };
        let Some(jvtable) = self.join_vtable else { return Vec::new() };

        self.join_records
            .iter()
            .filter(|&&addr| pm.read_u64(addr) == Some(jvtable))
            .map(|&addr| (addr, self.read_record(pm, jdef, addr).0))
            .filter(|(_, v)| !v.is_empty())
            .collect()
    }

    /// Re-run the vtable sweep and cache the instances.
    /// Is a match actually in progress?
    ///
    /// Deliberately a POSITIVE test. The obvious negative ones do not work: a
    /// torn-down world keeps a resolvable root, a populated player table and
    /// statistics that still decode — into the *previous* match's numbers —
    /// so "the chain broke" cannot tell "no match" apart from "wrong offsets",
    /// and "the chain resolved" is not evidence of a match at all. What a
    /// freed object cannot keep is its header, so requiring a live player
    /// object to carry both its vtable and its own player number is the
    /// cheapest thing that is true only during a match.
    fn match_is_live(&self) -> bool {
        if self.live_player_objects().is_empty() {
            return false;
        }
        let (Some(config), Some(pm)) = (self.config.as_ref(), self.proc.as_deref()) else {
            return false;
        };
        let binding = &config.bindings.player_array;
        // Without a matchChain this is simulation-only evidence, which cannot
        // tell a watched match from the menu's backdrop game. Configs that do
        // not declare one keep the old behaviour rather than silently gaining
        // a gate that would be wrong.
        let Some(name) = binding.match_chain.as_ref() else { return true };
        let Some(chain) = config.chains.get(name) else { return true };
        let Ok(addr) = self.resolve_chain_addr(pm, chain) else { return false };
        if addr == 0 {
            return false;
        }
        // Resolving is most of the answer — the chain deref-fails outright at
        // a menu — but a stale pointer would resolve too, so the target must
        // still prove it is of the joined class.
        match binding.join.as_ref().and_then(|j| self.sig_addrs.get(&j.vtable)) {
            Some(&vt) => pm.read_u64(addr) == Some(vt),
            None => true,
        }
    }

    /// Player objects from `seedChain` that prove themselves live.
    fn live_player_objects(&self) -> Vec<u64> {
        let (Some(config), Some(pm)) = (self.config.as_ref(), self.proc.as_deref()) else {
            return Vec::new();
        };
        let binding = &config.bindings.player_array;
        let (Some(cname), Some(vname)) = (binding.seed_chain.as_ref(), binding.vtable.as_ref())
        else {
            return Vec::new();
        };
        let (Some(chain), Some(&vtable)) = (config.chains.get(cname), self.sig_addrs.get(vname))
        else {
            return Vec::new();
        };
        let Ok(table) = self.resolve_chain_addr(pm, chain) else { return Vec::new() };
        (0..=binding.max_players)
            .filter_map(|i| pm.read_u64(table + i as u64 * 8).map(|p| (i as u32, p)))
            .filter(|&(i, p)| {
                p != 0 && pm.read_u64(p) == Some(vtable) && pm.read_u32(p + 8) == Some(i)
            })
            .map(|(_, p)| p)
            .collect()
    }

    /// Fill the record cache from `seedChain` instead of a sweep.
    ///
    /// The chain reaches a pointer table indexed by player number, so walking
    /// it is a handful of reads. Every candidate is still required to carry
    /// the class vtable — the same check a swept address faces — which is what
    /// makes trusting a chain here safe: a stale table, a torn-down world or a
    /// wrong offset yields addresses that fail the check and are dropped,
    /// leaving the sweep to do its job as before.
    fn seed_vtable_records(&mut self) {
        let sig_name = {
            let Some(config) = self.config.as_ref() else { return };
            let binding = &config.bindings.player_array;
            if binding.element != ElementKind::VtableScan {
                return;
            }
            let Some(v) = binding.vtable.clone() else { return };
            v
        };
        let Some(&vtable) = self.sig_addrs.get(&sig_name) else { return };
        // Slot 0 is Gaia and is a real record; the row builder drops it by
        // player number, so it is seeded like any other.
        let found = self.live_player_objects();
        if found.is_empty() {
            return;
        }
        self.vtable_records = found;
        self.vtable_addr = Some(vtable);
        // Deliberately NOT stamping `last_sweep`: seeding satisfies the player
        // rows but finds neither the joined economy records nor the unit
        // managers, and pretending a sweep just ran would delay the pass that
        // does find them by a full cooldown.
    }

    fn refresh_vtable_records(&mut self) {
        let (sig_name, join_sig, unit_entries) = {
            let Some(config) = self.config.as_ref() else { return };
            let binding = &config.bindings.player_array;
            if binding.element != ElementKind::VtableScan {
                return;
            }
            let Some(sig_name) = binding.vtable.clone() else { return };
            (
                sig_name,
                binding.join.as_ref().map(|j| j.vtable.clone()),
                config.bindings.unit_counts.as_ref().map(|u| u.registry_entries),
            )
        };
        let Some(&vtable_addr) = self.sig_addrs.get(&sig_name) else { return };
        let join_addr = join_sig.and_then(|n| self.sig_addrs.get(&n).copied());
        let Some(pm) = self.proc.as_deref() else { return };
        // Everything found by sweeping — both record classes and the unit
        // managers' structural needle — rides ONE parallel pass over memory:
        // the sweep is the dominant cost of getting numbers on screen after
        // attach, and its price is per pass, not per target.
        let mut targets = vec![vtable_addr];
        let join_idx = join_addr.map(|addr| {
            targets.push(addr);
            targets.len() - 1
        });
        let unit_idx = unit_entries.map(|entries| {
            targets.push(calibrate::unit_manager_needle(entries));
            targets.len() - 1
        });
        let found = calibrate::find_ptr_slots_parallel(pm, &targets);
        self.vtable_records = found.first().cloned().unwrap_or_default();
        self.vtable_addr = Some(vtable_addr);
        if let (Some(addr), Some(i)) = (join_addr, join_idx) {
            self.join_records = found.get(i).cloned().unwrap_or_default();
            self.join_vtable = Some(addr);
        }
        if let (Some(entries), Some(i)) = (unit_entries, unit_idx) {
            // The needle only anchors; each hit must prove it is a manager.
            self.unit_managers = found
                .get(i)
                .map(|hits| {
                    hits.iter()
                        .filter_map(|&h| calibrate::validate_unit_manager(pm, h, entries))
                        .collect()
                })
                .unwrap_or_default();
        }
        // A re-sweep means the world was rebuilt; held pairings are stale.
        self.join_pairs.clear();
        self.last_sweep = Some(Instant::now());
    }

    fn build_snapshot(
        &self,
        pm: &dyn MemSource,
        config: &SignatureFile,
        scanned: Option<Vec<RawPlayerData>>,
    ) -> RawSnapshot {
        let mut players = scanned.unwrap_or_default();

        let binding = &config.bindings.player_array;
        let array_base = binding.chain.as_ref().and_then(|c| self.chain_addrs.get(c)).copied();
        let struct_def = config.structs.get(&binding.struct_.0);

        if binding.element == ElementKind::VtableScan {
            // Records already came from the sweep.
        } else if let (Some(base), Some(sdef)) = (array_base, struct_def) {
            let stride = sdef.stride.as_deref().and_then(parse_hex_i64).unwrap_or(0) as u64;

            // Determine player count.
            let mut count = binding.max_players;
            if let Some(cc) = &binding.count_chain {
                if let Some(caddr) = self.chain_addrs.get(cc) {
                    if let Some(n) = pm.read_u32(*caddr) {
                        count = (n as usize).min(binding.max_players + if binding.skip_gaia { 1 } else { 0 });
                    }
                }
            }

            for idx in 0..count {
                if binding.skip_gaia && idx == 0 {
                    continue;
                }
                let slot = if binding.skip_gaia { idx as u32 } else { (idx + 1) as u32 };
                let Some(player_base) = record_base(pm, binding, base, stride, idx) else {
                    // Pointer mode: a null or unreadable slot is an empty
                    // player seat, not an error — report nothing for it.
                    continue;
                };
                let mut values = BTreeMap::new();
                let mut errors = BTreeMap::new();
                for (fname, field) in &sdef.fields {
                    let faddr = (player_base as i64 + parse_hex_i64(&field.offset).unwrap_or(0)) as u64;
                    match self.read_field_value(pm, faddr, field) {
                        Some(v) => {
                            values.insert(fname.clone(), v);
                        }
                        None => {
                            errors.insert(fname.clone(), format!("read failed @ 0x{faddr:X}"));
                        }
                    }
                }
                // No unit registry, kills or techs on this path: it is the
                // inline/pointer table route (the test target), which has no
                // unit managers and no telemetry-statistics objects.
                players.push(RawPlayerData {
                    slot,
                    values,
                    errors,
                    units: None,
                    kills: None,
                    techs: None,
                    relics: None,
                    buildings: None,
                    army: None,
                    tech_progress: None,
                    train_queue: None,
                    join_candidates: None,
                    eapm: None,
                    actions: None,
                });
            }
        }

        let match_time_sec = self.read_match_time(pm);
        let on_postgame_screen = self.on_postgame_screen(pm);
        let map_size = self.map_size(pm);

        RawSnapshot { match_time_sec, on_postgame_screen, map_size, players }
    }

    /// Map dimensions in game units (`bindings.mapControl`): the terrain
    /// object's tile counts times its tile size — the exact arithmetic of
    /// the game's own kbGetMapXSize. `None` when unconfigured, unresolvable,
    /// or implausible (a dead world can leave the chain readable but the
    /// numbers garbage; no real map is that small or that large).
    fn map_size(&self, pm: &dyn MemSource) -> Option<(f32, f32)> {
        let config = self.config.as_ref()?;
        let b = config.bindings.map_control.as_ref()?;
        let chain = config.chains.get(&b.terrain_chain)?;
        let terrain = self.resolve_chain_addr(pm, chain).ok()?;
        let off = |s: &str| parse_hex_i64(s).unwrap_or(0) as u64;
        let tiles_x = pm.read_i32(terrain + off(&b.tiles_x_offset))?;
        let tiles_z = pm.read_i32(terrain + off(&b.tiles_z_offset))?;
        let tile = pm.read_f32(terrain + off(&b.tile_size_offset))?;
        let (x, z) = (tiles_x as f32 * tile, tiles_z as f32 * tile);
        (x.is_finite() && z.is_finite() && (16.0..=8192.0).contains(&x) && (16.0..=8192.0).contains(&z))
            .then_some((x, z))
    }

    /// Every building this player owns, as `(proto, x, z)`
    /// (`bindings.mapControl`): one bulk registry read names the protos
    /// with units, the building list filters them, and each entry's handles
    /// carry the position. Taken from whichever of the player's live
    /// managers sees the most buildings — a fogged world only omits.
    fn buildings_for(&self, pm: &dyn MemSource, slot: u32) -> Option<Vec<(u32, f32, f32)>> {
        let config = self.config.as_ref()?;
        let b = config.bindings.map_control.as_ref()?;
        let uc = config.bindings.unit_counts.as_ref()?;
        let pos_x = parse_hex_i64(&b.pos_x_offset).unwrap_or(8) as u64;
        let pos_z = parse_hex_i64(&b.pos_z_offset).unwrap_or(0xC) as u64;
        let wanted: std::collections::BTreeSet<u32> = b.building_protos.iter().copied().collect();
        let mut best: Option<Vec<(u32, f32, f32)>> = None;
        for m in self.unit_managers.iter().filter(|m| m.player == slot) {
            if !calibrate::unit_manager_alive(pm, m, uc.registry_entries) {
                continue;
            }
            let mut out = Vec::new();
            let mut complete = true;
            for (proto, count) in calibrate::registry_breakdown(pm, m, uc.registry_entries) {
                if !wanted.contains(&proto) || count == 0 {
                    continue;
                }
                let Some(handles) = calibrate::unit_handles_for_proto(pm, m, proto, b.max_per_proto) else {
                    complete = false;
                    break;
                };
                for h in handles {
                    let (Some(x), Some(z)) = (pm.read_f32(h + pos_x), pm.read_f32(h + pos_z)) else {
                        complete = false;
                        break;
                    };
                    // A building under construction or being deleted can sit
                    // at the engine's nowhere; only on-map positions claim
                    // territory.
                    if x.is_finite() && z.is_finite() && x >= 0.0 && z >= 0.0 {
                        out.push((proto, x, z));
                    }
                }
                if !complete {
                    break;
                }
            }
            if complete && best.as_ref().is_none_or(|b| b.len() < out.len()) {
                best = Some(out);
            }
        }
        best
    }

    /// What this player is training right now (`bindings.trainQueue`), one
    /// entry per proto: their buildings from the unit registry (the same
    /// handles `buildings_for` reads, every building proto rather than the
    /// attacking ones), each handle's unit id looked up in the world's unit
    /// table, the unit's action list walked for train actions, and those
    /// aggregated per proto — items queued summed, the furthest-along
    /// fraction kept. Read live off the game's own action objects; see
    /// docs/retold-findings.md, "The queue column".
    ///
    /// `None` when the world or a registry could not be read whole — an
    /// incomplete answer would show a player training less than they are.
    /// An empty list is a real "nothing training". Action objects are
    /// POOLED by the game (the same action address was seen moving between
    /// buildings as they finished and started), so every read goes through
    /// the unit's current list and nothing is cached across ticks.
    fn train_queue_for(&self, pm: &dyn MemSource, slot: u32) -> Option<Vec<TrainQueueItem>> {
        let config = self.config.as_ref()?;
        let b = config.bindings.train_queue.as_ref()?;
        let uc = config.bindings.unit_counts.as_ref()?;
        let chain = config.chains.get(&b.chain)?;
        let world = self.resolve_chain_addr(pm, chain).ok().filter(|w| *w != 0)?;
        let off = |s: &str| parse_hex_i64(s).unwrap_or(0) as u64;
        let table = pm.read_u64(world + off(&b.unit_table_offset)).filter(|p| *p != 0)?;
        let unit_count = pm.read_i32(world + off(&b.unit_count_offset))?;
        if !(0..=0x3FFFF).contains(&unit_count) {
            return None;
        }
        let id_mask = off(&b.id_mask);
        let wanted: std::collections::BTreeSet<u32> = b.trainer_protos.iter().copied().collect();

        // Per proto: (queued, best fraction). Buildings of one proto are
        // read from whichever of the player's live managers sees the most
        // of them, like buildings_for; the aggregate is then per player.
        let mut best: Option<BTreeMap<u32, (u32, f32)>> = None;
        let mut best_buildings = 0usize;
        for m in self.unit_managers.iter().filter(|m| m.player == slot) {
            if !calibrate::unit_manager_alive(pm, m, uc.registry_entries) {
                continue;
            }
            let mut agg: BTreeMap<u32, (u32, f32)> = BTreeMap::new();
            let mut buildings = 0usize;
            let mut complete = true;
            'protos: for (proto, count) in calibrate::registry_breakdown(pm, m, uc.registry_entries) {
                if !wanted.contains(&proto) || count == 0 {
                    continue;
                }
                let Some(handles) = calibrate::unit_handles_for_proto(pm, m, proto, b.max_per_proto) else {
                    complete = false;
                    break;
                };
                for h in handles {
                    let Some(id) = pm.read_u32(h) else {
                        complete = false;
                        break 'protos;
                    };
                    let slot_index = (id as u64) & id_mask;
                    if slot_index >= unit_count as u64 {
                        continue;
                    }
                    // A null slot or a stale id is a unit mid-teardown, not a
                    // misread: skip it, as the game's own lookup does.
                    let Some(unit) = pm.read_u64(table + slot_index * 8).filter(|p| *p != 0) else { continue };
                    if pm.read_u32(unit + off(&b.unit_id_offset)) != Some(id) {
                        continue;
                    }
                    buildings += 1;
                    let Some(mgr) = pm.read_u64(unit + off(&b.actions_offset)).filter(|p| *p != 0) else { continue };
                    let n = pm.read_i32(mgr + off(&b.list_count_offset)).unwrap_or(0);
                    let Some(list) = pm.read_u64(mgr + off(&b.list_ptr_offset)).filter(|p| *p != 0) else { continue };
                    if !(1..=64).contains(&n) {
                        continue;
                    }
                    let Some(ptrs) = pm.read_bytes(list, n as usize * 8) else { continue };
                    // A stacked queue is one train action PER ITEM (seen live:
                    // five Axemen shift-queued = five type-13 actions, gone one
                    // by one as each finished). The list is rewritten as items
                    // complete, and a read torn across that rewrite can show
                    // an action twice — dedup by address so a torn tick never
                    // doubles a count.
                    let mut seen = std::collections::HashSet::new();
                    for chunk in ptrs.chunks_exact(8) {
                        let action = u64::from_le_bytes(chunk.try_into().unwrap());
                        if action == 0 || !seen.insert(action) {
                            continue;
                        }
                        if pm.read_u8(action + off(&b.action_type_offset)) != Some(b.train_type) {
                            continue;
                        }
                        let queued = pm.read_i32(action + off(&b.queue_count_offset)).unwrap_or(0);
                        let Some(queue) = pm.read_u64(action + off(&b.queue_ptr_offset)).filter(|p| *p != 0) else { continue };
                        if !(1..=64).contains(&queued) {
                            continue;
                        }
                        // The game's own count (kbUnitGetCurrentQueueSize's
                        // routine): every entry of the array, `entryStride`
                        // apart, whose flag byte is clear. The first entry is
                        // the one in progress and carries the action's
                        // fraction; the rest wait at 0.
                        let stride = off(&b.entry_stride).max(4) as usize;
                        let Some(entries) = pm.read_bytes(queue, stride * queued as usize) else { continue };
                        let frac = pm.read_f32(action + off(&b.fraction_offset)).unwrap_or(0.0);
                        let frac = if frac.is_finite() { frac.clamp(0.0, 1.0) } else { 0.0 };
                        let proto_at = off(&b.entry_proto_offset) as usize;
                        let flag_at = b.entry_flag_offset.as_deref().map(off).map(|o| o as usize);
                        for (i, entry) in entries.chunks_exact(stride).enumerate() {
                            if flag_at.is_some_and(|f| f < stride && entry[f] != 0) {
                                continue;
                            }
                            if proto_at + 4 > stride {
                                break;
                            }
                            let trained = u32::from_le_bytes(entry[proto_at..proto_at + 4].try_into().unwrap());
                            if trained as usize >= uc.registry_entries as usize {
                                continue;
                            }
                            let e = agg.entry(trained).or_insert((0, 0.0));
                            e.0 += 1;
                            if i == 0 && frac > e.1 {
                                e.1 = frac;
                            }
                        }
                    }
                }
            }
            if complete && (best.is_none() || buildings > best_buildings) {
                best = Some(agg);
                best_buildings = buildings;
            }
        }
        best.map(|agg| {
            agg.into_iter()
                .map(|(proto, (count, frac))| TrainQueueItem { proto, count, pct: frac * 100.0 })
                .collect()
        })
    }

    /// Every living military unit this player owns, as `(proto, x, z)`
    /// (`bindings.mapControl.armyProtos`), read exactly the way
    /// `buildings_for` reads buildings: the same registry, the same
    /// handles, a different proto list. Positions are the units' own, so an
    /// army in the middle of the map reads as being there. `None` when the
    /// config names no army protos or the registry could not be read whole.
    fn army_for(&self, pm: &dyn MemSource, slot: u32) -> Option<Vec<(u32, f32, f32)>> {
        let config = self.config.as_ref()?;
        let b = config.bindings.map_control.as_ref()?;
        if b.army_protos.is_empty() {
            return None;
        }
        let uc = config.bindings.unit_counts.as_ref()?;
        let pos_x = parse_hex_i64(&b.pos_x_offset).unwrap_or(8) as u64;
        let pos_z = parse_hex_i64(&b.pos_z_offset).unwrap_or(0xC) as u64;
        let wanted: std::collections::BTreeSet<u32> = b.army_protos.iter().copied().collect();
        let mut best: Option<Vec<(u32, f32, f32)>> = None;
        for m in self.unit_managers.iter().filter(|m| m.player == slot) {
            if !calibrate::unit_manager_alive(pm, m, uc.registry_entries) {
                continue;
            }
            let mut out = Vec::new();
            let mut complete = true;
            for (proto, count) in calibrate::registry_breakdown(pm, m, uc.registry_entries) {
                if !wanted.contains(&proto) || count == 0 {
                    continue;
                }
                let Some(handles) = calibrate::unit_handles_for_proto(pm, m, proto, b.max_per_proto) else {
                    complete = false;
                    break;
                };
                for h in handles {
                    let (Some(x), Some(z)) = (pm.read_f32(h + pos_x), pm.read_f32(h + pos_z)) else {
                        complete = false;
                        break;
                    };
                    // Units in transports or mid-spawn can sit at the
                    // engine's nowhere; only on-map positions project.
                    if x.is_finite() && z.is_finite() && x >= 0.0 && z >= 0.0 {
                        out.push((proto, x, z));
                    }
                }
                if !complete {
                    break;
                }
            }
            if complete && best.as_ref().is_none_or(|b| b.len() < out.len()) {
                best = Some(out);
            }
        }
        best
    }

    /// Is the postgame report on screen? `None` when the config carries no
    /// `postgameScreen` binding or the probe could not read.
    ///
    /// The route is the game's own mode manager: the postgame report is a
    /// MODE pushed over the running game rather than a state of its own —
    /// the state enum stays at "in game", the world stays loaded and every
    /// player record keeps resolving, which is why nothing else the helper
    /// reads can tell the summary apart from the match it summarises. The
    /// manager keeps the active modes on a stack, so the question is just
    /// whether the PostGame mode's id is on it. Re-resolved every poll: the
    /// chain is three reads and the manager outlives every match.
    fn on_postgame_screen(&self, pm: &dyn MemSource) -> Option<bool> {
        let config = self.config.as_ref()?;
        let b = config.bindings.postgame_screen.as_ref()?;
        let chain = config.chains.get(&b.chain)?;
        let mgr = self.resolve_chain_addr(pm, chain).ok()?;
        let off = |s: &str| parse_hex_i64(s).unwrap_or(0) as u64;
        mode_stack_holds(
            |a| pm.read_u64(a),
            |a| pm.read_u32(a),
            mgr,
            off(&b.stack_offset),
            off(&b.count_offset),
            off(&b.mode_id_offset),
            b.postgame_mode_id,
            b.max_depth,
        )
    }

    fn poll_and_emit(&mut self) {
        self.watch_match_clock();
        self.watch_commit_surge();
        // The observer gate comes FIRST, before any binding is read: while the
        // local user is playing, this tool reports nothing at all. Cached
        // records are dropped too, so a snapshot taken while observing cannot
        // survive into a game the same person then plays.
        if let Some(pm) = self.proc.as_deref() {
            if !self.gate_allows(pm) {
                self.vtable_records.clear();
                self.join_records.clear();
                self.unit_managers.clear();
                self.join_pairs.clear();
                emit(&HelperEvt::Snapshot {
                    raw: RawSnapshot { match_time_sec: None, on_postgame_screen: None, map_size: None, players: Vec::new() },
                });
                return;
            }
        } else {
            return;
        }
        let Some(config) = self.config.as_ref() else { return };
        let binding = &config.bindings.player_array;

        let scanned = if binding.element == ElementKind::VtableScan {
            let Some(sdef) = config.structs.get(&binding.struct_.0).cloned() else { return };
            // Cheap first: a chain to the same records the sweep hunts. It
            // costs three dereferences against a multi-second memory pass, so
            // the rows are up on the first poll and the sweep runs behind
            // them for the targets no chain reaches.
            // No match, no rows. The seed chain doubles as a positive
            // match-in-progress test — it is the one signal that distinguishes
            // a running match from the freed remains of the last one — so
            // when it says nothing is live, cached records from the previous
            // match are dropped rather than left to read plausibly at a menu.
            if binding.seed_chain.is_some() && !self.match_is_live() {
                self.vtable_records.clear();
                self.join_records.clear();
                self.unit_managers.clear();
                self.join_pairs.clear();
                let (Some(pm), Some(config)) = (self.proc.as_deref(), self.config.as_ref()) else {
                    return;
                };
                let raw = self.build_snapshot(pm, config, Some(Vec::new()));
                emit(&HelperEvt::Snapshot { raw });
                return;
            }
            let seeded = if self.vtable_records.is_empty() {
                self.seed_vtable_records();
                !self.vtable_records.is_empty()
            } else {
                false
            };
            if self.vtable_records.is_empty() && self.sweep_cooldown_over() {
                self.refresh_vtable_records();
                self.join_sweep_misses = 0; // fresh match context: retry joins eagerly
            }
            let mut found = self.vtable_scan_players(&sdef);
            // Nothing readable means the match ended or changed and the cached
            // instances are gone. A re-sweep recovers; if that finds nothing
            // either, there is genuinely no match and the empty result is
            // correct rather than an error. Both this and the empty-cache
            // sweep above are rate-limited: without the cooldown, every poll
            // tick between matches would run a full memory pass.
            if found.is_empty() && !self.vtable_records.is_empty() && self.sweep_cooldown_over() {
                self.refresh_vtable_records();
                found = self.vtable_scan_players(&sdef);
                self.join_sweep_misses = 0; // fresh match context: retry joins eagerly
            }
            // The joined (economy) records appear LATER than the player
            // objects while a match loads — and per player, at different
            // moments — so a sweep can catch the players and miss some or
            // all of the joined class. The empty-`found` recovery above
            // never fires then, because the primary records are fine. Any
            // player left unpaired is that exact state; one more sweep picks
            // the late records up. Fruitless attempts back the cadence off,
            // so a record that is never coming does not cost a full memory
            // pass every few seconds all match.
            // On the poll that seeded, the join is incomplete by construction —
            // seeding finds players and nothing else. Sweeping here would put
            // the whole point of seeding back on the critical path, so this
            // snapshot goes out with players and resources and the sweep runs
            // on the next poll, filling villagers and unit counts in behind it.
            if !seeded
                && !found.is_empty()
                && self.join_incomplete(&found)
                && self.join_sweep_cooldown_over()
            {
                self.refresh_vtable_records();
                found = self.vtable_scan_players(&sdef);
                self.join_sweep_misses =
                    if self.join_incomplete(&found) { self.join_sweep_misses + 1 } else { 0 };
            }
            Some(found)
        } else {
            None
        };

        // Follow the recording before the snapshot goes out, so the APM in it
        // is as fresh as everything else. Cheap: only bytes appended since the
        // last poll are read, and with no match running it finds no file and
        // does nothing.
        self.apm.poll();

        let (Some(pm), Some(config)) = (self.proc.as_deref(), self.config.as_ref()) else {
            return;
        };
        let mut raw = self.build_snapshot(pm, config, scanned);
        self.attach_apm(&mut raw);
        emit(&HelperEvt::Snapshot { raw });
    }

    /// Put each player's APM on the snapshot.
    ///
    /// Matched by the game's own player number, which is what the recording
    /// stores and what the overlay uses as a slot — the two numbering schemes
    /// are the same one. A slot the recording has never seen act keeps no
    /// figure rather than being handed a zero, since "not in this match" and
    /// "has done nothing" are different things and only the second is worth
    /// showing.
    fn attach_apm(&self, raw: &mut RawSnapshot) {
        if !self.apm.is_following() {
            return;
        }
        // Bounded by the match clock, which is what makes a replay work: its
        // recording holds the whole match from the first read, so counting all
        // of it would report the final figures during the opening minute and
        // give the chart a constant to differentiate to zero.
        let now = raw.match_time_sec;
        let seen = self.apm.players();
        for p in raw.players.iter_mut() {
            if seen.contains(&p.slot) {
                p.eapm = self.apm.eapm(p.slot, now);
                p.actions = Some(self.apm.actions(p.slot, now));
            }
        }
    }

    /// Answer `queryWindow`: where is the game's client area right now?
    fn query_window_and_emit(&self) {
        let none = HelperEvt::WindowRect {
            found: false,
            minimized: false,
            focused: false,
            x: 0,
            y: 0,
            width: 0,
            height: 0,
        };
        let evt = match self.proc.as_deref() {
            // A guest-VM pid has no window on this desktop; find_game_window
            // correctly reports nothing for it.
            Some(pm) => match gamewin::find_game_window(pm.pid()) {
                Some(r) => HelperEvt::WindowRect {
                    found: true,
                    minimized: r.minimized,
                    focused: r.focused,
                    x: r.x,
                    y: r.y,
                    width: r.width,
                    height: r.height,
                },
                None => none,
            },
            None => none,
        };
        emit(&evt);
    }

    fn probe(&self, address: &str, ty: &str) {
        let Some(pm) = self.proc.as_deref() else {
            emit(&HelperEvt::ProbeResult { address: address.into(), value: None, error: Some("not attached".into()) });
            return;
        };
        let addr = parse_hex_i64(address).map(|v| v as u64);
        let Some(addr) = addr else {
            emit(&HelperEvt::ProbeResult { address: address.into(), value: None, error: Some("bad address".into()) });
            return;
        };
        use serde_json::Value;
        let value = match ty {
            "f32" => pm.read_f32(addr).map(|v| Value::from(v as f64)),
            "f64" => pm.read_f64(addr).map(Value::from),
            "u32" => pm.read_u32(addr).map(Value::from),
            "i32" => pm.read_i32(addr).map(Value::from),
            "u64" => pm.read_u64(addr).map(Value::from),
            "u8" => pm.read_u8(addr).map(Value::from),
            _ => None,
        };
        emit(&HelperEvt::ProbeResult {
            address: address.into(),
            value: value.clone(),
            error: if value.is_none() { Some("read failed".into()) } else { None },
        });
    }
}

/// Locate one extra field inside an already-known player record.
///
/// Resolve the base address of record `idx` of the player array.
///
/// `inline` is the classic contiguous layout: `base + idx * stride`. In
/// `pointer` mode the array holds pointers to records the heap placed
/// anywhere (in Retold they land hundreds of MB apart), so each slot is
/// dereferenced individually; `None` means an empty seat (null slot) or an
/// unreadable one.
#[cfg(windows)]
fn record_base(
    pm: &dyn MemSource,
    binding: &PlayerArrayBinding,
    base: u64,
    stride: u64,
    idx: usize,
) -> Option<u64> {
    match binding.element {
        ElementKind::Inline => Some(base + idx as u64 * stride),
        ElementKind::Pointer => {
            let slot_stride = parse_hex_i64(&binding.slot_stride).unwrap_or(8) as u64;
            let record_offset = parse_hex_i64(&binding.record_offset).unwrap_or(0);
            let ptr = pm.read_u64(base + idx as u64 * slot_stride)?;
            if ptr == 0 {
                return None;
            }
            Some((ptr as i64).wrapping_add(record_offset) as u64)
        }
        // Records come from a cached sweep, not from arithmetic on a base.
        ElementKind::VtableScan => None,
    }
}

/// Drop records whose declared fields are byte-identical to an earlier one.
///
/// The same player can own several records — Retold keeps one per HUD panel
/// plus one for the observer's current view, and they carry identical player
/// data. Deduplicating on the *declared fields* rather than the whole object is
/// what separates "the same player twice" from "two players", since the parts
/// that differ between copies are per-panel UI state outside the struct.
fn dedupe_by_field_values(records: Vec<(u64, BTreeMap<String, serde_json::Value>)>) -> Vec<(u64, BTreeMap<String, serde_json::Value>)> {
    let mut seen: Vec<String> = Vec::new();
    let mut out = Vec::new();
    for (addr, values) in records {
        let key = serde_json::to_string(&values).unwrap_or_default();
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        out.push((addr, values));
    }
    out
}

/// Outcome of trying to find a primary record's join partner.
#[cfg(windows)]
#[derive(Debug, PartialEq, Eq)]
enum JoinPick {
    Unique(u64),
    NoMatch,
    /// N *distinct value-sets* match, so the keys cannot tell the players
    /// apart yet (a fresh match often starts everyone at the same pop).
    /// `agreed` holds the fields every matching candidate carries the same
    /// value for: those are correct under ANY pairing — a mirrored match
    /// start has both players at the same villager count — so they can be
    /// shown while the disagreeing fields wait for the keys to diverge.
    /// `candidates` carries each distinct value-set, for the app to
    /// attribute with evidence the helper lacks (the identity-keyed unit
    /// registry priced against the proto table).
    Ambiguous {
        n: usize,
        agreed: BTreeMap<String, serde_json::Value>,
        candidates: Vec<BTreeMap<String, serde_json::Value>>,
    },
}

/// Choose the joined record whose keys agree with `primary`.
///
/// Identical copies of one record (a player owns one HUD record per panel)
/// count as ONE candidate — ambiguity means *different* value-sets both
/// match, not the same values seen at several addresses. `taken` excludes
/// partners already claimed by other primaries.
#[cfg(windows)]
fn pick_join_partner(
    on: &[String],
    primary: &BTreeMap<String, serde_json::Value>,
    candidates: &[(u64, BTreeMap<String, serde_json::Value>)],
    taken: &[u64],
) -> JoinPick {
    let mut first: Option<u64> = None;
    let mut distinct: Vec<String> = Vec::new();
    // One representative value-set per distinct serialization, in the order
    // first seen — identical copies collapse, same as `distinct`.
    let mut sets: Vec<BTreeMap<String, serde_json::Value>> = Vec::new();
    for (addr, vals) in candidates {
        if taken.contains(addr) || !matches_on(on, vals, primary) {
            continue;
        }
        let key = serde_json::to_string(vals).unwrap_or_default();
        if !distinct.contains(&key) {
            distinct.push(key);
            sets.push(vals.clone());
        }
        if first.is_none() {
            first = Some(*addr);
        }
    }
    match (first, distinct.len()) {
        (None, _) => JoinPick::NoMatch,
        (Some(addr), 1) => JoinPick::Unique(addr),
        (_, n) => {
            // The intersection of the matching records: keep a field only
            // while every candidate reads the same value for it.
            let mut agreed = sets[0].clone();
            for vals in &sets[1..] {
                agreed.retain(|k, v| vals.get(k) == Some(v));
            }
            JoinPick::Ambiguous { n, agreed, candidates: sets }
        }
    }
}

/// Whether two records agree on every join key.
///
/// A key missing from either side is a non-match, never a wildcard: joining on
/// absent evidence would pair arbitrary players. An empty key list is likewise
/// a non-match, so a misconfigured join reports nothing rather than merging the
/// first record it happens to see into every row.
#[cfg(windows)]
fn matches_on(
    on: &[String],
    a: &BTreeMap<String, serde_json::Value>,
    b: &BTreeMap<String, serde_json::Value>,
) -> bool {
    !on.is_empty()
        && on.iter().all(|k| match (a.get(k), b.get(k)) {
            (Some(x), Some(y)) => x == y,
            _ => false,
        })
}

/// Read an encoded integer field and undo its encoding.
///
/// Order is add, xor, reinterpret, floor — the inverse of how the value was
/// written, so it has to run before anything interprets the number. Only
/// integer types get here: every step operates on bits, and applying them to
/// a float or a string would be meaningless rather than merely wrong.
#[cfg(windows)]
fn read_transformed(
    pm: &dyn MemSource,
    addr: u64,
    field: &StructField,
    t: &ValueTransform,
) -> Option<serde_json::Value> {
    let (raw, mask) = match field.ty {
        FieldType::U8 => (pm.read_u8(addr)? as u64, 0xFFu64),
        FieldType::I32 => (pm.read_i32(addr)? as u32 as u64, 0xFFFF_FFFF),
        FieldType::U32 => (pm.read_u32(addr)? as u64, 0xFFFF_FFFF),
        FieldType::U64 => (pm.read_u64(addr)?, u64::MAX),
        // Floats and strings carry no bit encoding worth undoing.
        _ => return None,
    };

    Some(transform_value(raw, mask, field.bias, t))
}

/// The bit math behind [`read_transformed`], separated from the memory read so
/// the decoding can be tested against known encodings.
#[cfg(windows)]
fn transform_value(raw: u64, mask: u64, bias: f64, t: &ValueTransform) -> serde_json::Value {
    use serde_json::Value;

    let mut bits = raw & mask;
    if let Some(add) = t.add.as_deref().and_then(parse_hex_u64) {
        bits = bits.wrapping_add(add) & mask;
    }
    if let Some(xor) = t.xor.as_deref().and_then(parse_hex_u64) {
        bits = (bits ^ xor) & mask;
    }

    match t.reinterpret {
        // A bit cast, not a conversion: these dwords ARE floats, which is why
        // reading them as counts produced billions.
        Some(FieldType::F32) => {
            let v = f32::from_bits(bits as u32) as f64;
            let v = if t.floor { v.trunc() } else { v };
            Value::from(v + bias)
        }
        Some(FieldType::F64) => {
            let v = f64::from_bits(bits);
            let v = if t.floor { v.trunc() } else { v };
            Value::from(v + bias)
        }
        // No reinterpretation: the decoded bits are the number, and staying
        // integral keeps it exact.
        _ => Value::from(bits as i64 + bias as i64),
    }
}

/// Subcommands of the manual calibration workflow. Listed here so `main` can
/// route to it before the generic `--exe`/`--config` handling.
#[cfg(all(windows, feature = "calibration"))]
const CALIBRATE_FLAGS: &[&str] = &[
    "--scan-value",
    "--scan-next",
    "--scan-list",
    "--inspect",
    "--find-refs",
    "--find-path",
    "--find-array",
    "--pointer-scan",
    "--make-aob",
    "--unit-counts",
    "--scan-from",
    "--scan-to",
    "--dump-module",
    "--gathered-totals",
    "--stats-probe",
    "--queue-probe",
    "--command-probe",
    "--find-replay-path",
    "--find-command-buffer",
    "--find-commands",
    "--record-dump",
    "--apm-probe",
];

/// Watch for an in-progress recording while a live game is being observed.
///
/// Answers the one question that decides whether live casting gets APM: the
/// client records what it observes, but `recordgame.cpp` only *moves* the file
/// into place at the end, so it is written somewhere else meanwhile — if it is
/// flushed continuously at all. A file that grows steadily is the answer; one
/// that appears at full size at the end means live APM is not available from
/// this route no matter how the parser is written.
#[cfg(all(windows, feature = "calibration"))]
fn watch_recording_mode(args: &[String]) {
    let get = |flag: &str| -> Option<String> {
        args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
    };
    let secs = get("--seconds").and_then(|s| s.parse::<f64>().ok()).unwrap_or(120.0).clamp(5.0, 3600.0);

    let dirs = replaypath::watch_dirs();
    if dirs.is_empty() {
        eprintln!("the game's user folder was not found");
        std::process::exit(1);
    }
    println!("\nwatching {} folder(s) for {secs:.0}s:", dirs.len());
    for d in &dirs {
        println!("  {}", d.display());
    }
    println!("\nStart observing a live game now. Growth is what matters — a file");
    println!("that only appears at full size when the match ends means live APM");
    println!("cannot come from the recording.\n");

    let mut on_tick = |elapsed: f64, movers: usize| {
        println!("  … {elapsed:.0}s, {movers} file(s) growing");
    };
    let grown = replaypath::watch(&dirs, secs, &mut on_tick);

    if grown.is_empty() {
        println!("\nNOTHING GREW. Either no game was being observed, or the recording");
        println!("is buffered in memory and written once at the end.");
        return;
    }

    println!("\n{} file(s) grew:", grown.len());
    for g in &grown {
        println!(
            "\n  {}{}",
            g.path.display(),
            if g.appeared { "   [NEW]" } else { "" }
        );
        println!(
            "    {} -> {} bytes  (+{})",
            g.first,
            g.last,
            g.gained()
        );
    }

    // The decisive follow-up: does the biggest grower parse as a command log
    // *while still being written*? Truncation is expected and is not failure.
    if let Some(g) = grown.first() {
        println!("\nparsing the fastest-growing file as a recording …");
        match replay::parse_file(&g.path.to_string_lossy()) {
            Ok(r) => {
                println!("  batches read: {} of {} expected", r.ticks, r.expected_ticks);
                println!("  commands: {}", r.commands.len());
                match &r.stop {
                    replay::Stop::Truncated => println!(
                        "  TRUNCATED — exactly right for a file still being written.\n  \
                         LIVE APM IS POSSIBLE from this file."
                    ),
                    replay::Stop::Complete => println!("  complete — the match had already ended."),
                    replay::Stop::Desync(why) => println!("  desynced: {why}"),
                }
                for p in r.players() {
                    let show =
                        |v: Option<f64>| v.map(|x| format!("{x:.1}")).unwrap_or_else(|| "-".into());
                    println!(
                        "    player {p}: APM {} eAPM {}",
                        show(r.apm(p, false)),
                        show(r.apm(p, true))
                    );
                }
            }
            Err(e) => println!("  not a recording, or not yet readable: {e}"),
        }
    }
}

/// Explain why the bar has no APM on it.
///
/// Reads files rather than memory, so it runs with the game closed as well —
/// the replay case can be diagnosed from the recording alone.
#[cfg(all(windows, feature = "calibration"))]
fn apm_probe_mode() {
// ---- why is there no APM on the bar? ---------------------------------
    // Each route reported separately, because "no figure" has several
    // causes that look identical on the overlay: no recording found, a
    // recording with nothing in it, a walk that desynchronised, or player
    // numbers that do not line up with the overlay's slots.
    println!("\nin-progress recording (live match):");
    match replaypath::live_recording() {
        Some(p) => println!(
            "  {}  ({} bytes)",
            p.display(),
            std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0)
        ),
        None => println!("  none"),
    }
    println!("\nreplay named by the game's log:");
    match replaypath::from_log() {
        Ok(f) => {
            println!("  last loaded: {}", f.loaded);
            match (&f.replay, f.is_replay()) {
                (Some(p), _) => println!("  resolved: {}", p.display()),
                (None, true) => println!("  ! named a replay but no account folder holds it"),
                (None, false) => println!("  (not a replay — a menu or scenario)"),
            }
        }
        Err(e) => println!("  unavailable: {e}"),
    }

    let mut feed = apmfeed::ApmFeed::new();
    feed.poll();
    println!("\nthe feed:");
    match feed.path() {
        Some(p) => println!("  following: {}", p.display()),
        None => {
            println!("  FOLLOWING NOTHING — neither route produced a file.");
            return;
        }
    }
    if let Some(why) = feed.desync_reason() {
        println!("  DESYNCED: {why}");
        return;
    }
    println!("  {:.1}s of match, {} command(s)", feed.seconds(), feed.command_count());
    let players = feed.players();
    if players.is_empty() {
        println!("  no player has issued a command — nothing to attribute.");
    }
    for p in &players {
        let e = feed.eapm(*p, None).map(|v| format!("{v:.1}")).unwrap_or_else(|| "-".into());
        println!("    player {p}: eAPM {e}, {} action(s)", feed.actions(*p, None));
    }
    println!("\nThe overlay publishes a figure only for slots this list names.");
    println!("If the game shows different player numbers than these, that");
    println!("mismatch is the bug rather than anything about the parsing.");
}

/// Parse a `.mythrec` and print per-player APM.
///
/// The check that matters is the batch walk reaching the file's own final
/// batch: a wrong payload length desynchronises the cursor within a few
/// batches, so a clean walk to the end is worth more than any single number
/// looking plausible. That verdict is printed first for that reason.
#[cfg(all(windows, feature = "calibration"))]
fn parse_replay_mode(args: &[String]) {
    let get = |flag: &str| -> Option<String> {
        args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
    };
    let Some(path) = get("--parse-replay") else {
        eprintln!("--parse-replay needs a path to a .mythrec file");
        std::process::exit(1);
    };

    let r = match replay::parse_file(&path) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("parse failed: {e}");
            std::process::exit(1);
        }
    };

    println!("\n{path}");
    match &r.stop {
        replay::Stop::Complete => println!(
            "  WALKED CLEANLY: all {} batches, {} commands",
            r.expected_ticks,
            r.commands.len()
        ),
        replay::Stop::Truncated => println!(
            "  TRUNCATED at batch {} of {} — a recording still being written looks\n  \
             like this; a finished replay should not.",
            r.ticks, r.expected_ticks
        ),
        replay::Stop::Desync(why) => println!(
            "  DESYNCED at batch {} of {}: {why}\n  \
             Nothing past this point is trustworthy. Most likely a game patch\n  \
             changed a command's payload length.",
            r.ticks, r.expected_ticks
        ),
    }
    println!(
        "  game length {:.1} min ({} ticks @ {}Hz), stopped at byte 0x{:X}",
        r.duration_secs() / 60.0,
        r.ticks,
        replay::TICKS_PER_SECOND,
        r.next_offset
    );

    for p in r.players() {
        let total = r.commands.iter().filter(|c| c.player == p).count();
        let show = |v: Option<f64>| v.map(|x| format!("{x:.1}")).unwrap_or_else(|| "-".into());
        println!(
            "\n  player {p}: {total} commands   APM {}   eAPM {}",
            show(r.apm(p, false)),
            show(r.apm(p, true))
        );
        let mut kinds: BTreeMap<u8, usize> = BTreeMap::new();
        for c in r.commands.iter().filter(|c| c.player == p) {
            *kinds.entry(c.kind).or_insert(0) += 1;
        }
        let mut top: Vec<(u8, usize)> = kinds.into_iter().collect();
        top.sort_by(|a, b| b.1.cmp(&a.1));
        let line: Vec<String> = top
            .iter()
            .take(8)
            .map(|(k, n)| {
                format!("{k}{}:{n}", if replay::is_spam(*k) { "*" } else { "" })
            })
            .collect();
        println!("     types {}   (* = excluded from eAPM)", line.join(" "));

        // The trailing-minute figure an overlay would actually show, sampled
        // across the match so a flat or implausible curve is visible here
        // rather than after it is on a broadcast.
        let mut marks = Vec::new();
        for m in 1..=(r.duration_secs() / 60.0).floor() as u32 {
            let at = m as f64 * 60.0;
            marks.push(format!("{}m {}", m, show(r.apm_window(p, at, 60.0, true))));
        }
        if !marks.is_empty() {
            println!("     rolling eAPM  {}", marks.join("  "));
        }
    }
}

/// Print the command probe, and state the verdict rather than leaving it to
/// be inferred: the whole command exists to answer two yes/no questions, and a
/// table of slot statistics that stops short of answering them would just get
/// misread as "it works".
#[cfg(all(windows, feature = "calibration"))]
fn print_command_probe(r: &cmdprobe::Report) {
    println!("\nroot   0x{:X}", r.route_root);
    println!("world  0x{:X}", r.route_world);
    println!("cmdMgr 0x{:X}   window +0x0..+0x{:X}", r.cmd_mgr, r.window_len);
    match r.player_count {
        Some(n) => println!("player slots: {n}"),
        None => println!("player slots: (unreadable — id candidates fall back to 12)"),
    }
    println!(
        "\n{} samples in {:.1}s ({:.0}/s), {} failed read(s)",
        r.samples,
        r.elapsed.as_secs_f64(),
        r.samples as f64 / r.elapsed.as_secs_f64().max(0.001),
        r.read_failures
    );

    if let Some(to) = r.mgr_moved_to {
        println!("\n!! the command manager MOVED mid-run (now 0x{to:X}).");
        println!("   The match ended or restarted under the probe, so phase one");
        println!("   watched two different objects. Re-run inside one match.");
    }

    // ---- phase one: what the count did -----------------------------------
    match r.count_slot() {
        Some(c) => {
            println!(
                "\ncount  cmdMgr+0x{:X}: first {} last {} min {} max {}  rises {} falls {}",
                c.offset, c.first, c.last, c.min, c.max, c.rises, c.falls
            );
            if c.falls > 0 {
                println!(
                    "  SAWTOOTH — the list is rebuilt per update. Sum of the rises seen\n  \
                     is {}, which is a FLOOR on the commands issued, not a total:\n  \
                     anything that rose and fell back between two samples was missed.",
                    c.gain
                );
            } else if c.rises > 0 {
                println!("  MONOTONIC over this run — polling can count from it directly.");
            } else {
                println!("  NEVER CHANGED — either nothing was commanded, or the offset is wrong.");
            }
        }
        None => println!("\n!! the count slot was never read"),
    }

    // ---- the thing actually worth finding --------------------------------
    let mono: Vec<_> = r.monotonic_slots().into_iter().filter(|s| s.max > 0).collect();
    println!("\nslots that only ever rose ({}):", mono.len());
    if mono.is_empty() {
        println!("  (none) — nothing in this window is a cumulative counter, so a");
        println!("  polling reader cannot count commands without loss. Widen with");
        println!("  --window, or fall back to the live .mythrec.");
    }
    for s in &mono {
        println!(
            "  +0x{:<4X} {:>10} -> {:<10} (+{}, {} step(s))",
            s.offset, s.first, s.last, s.gain, s.rises
        );
    }

    // ---- phase two: the command objects ----------------------------------
    println!("\ncaptured {} command object(s)", r.captured.len());
    if !r.types_seen.is_empty() {
        let types: Vec<String> = r.types_seen.iter().map(|t| format!("0x{t:02X}")).collect();
        println!("  type ids at +0x{:X}: {}", cmdprobe::CMD_TYPE_OFF, types.join(" "));
    }
    for c in r.captured.iter().take(4) {
        println!(
            "\n  command 0x{:X} (stamp {}) type 0x{:02X}",
            c.addr,
            c.stamp,
            c.type_id().unwrap_or(0)
        );
        for row in 0..6 {
            let off = row * 16;
            let hex: Vec<String> =
                c.bytes[off..off + 16].iter().map(|b| format!("{b:02X}")).collect();
            println!("    +0x{off:03X}  {}", hex.join(" "));
        }
    }

    println!("\nplayer-id candidates ({} offsets):", r.id_candidates.len());
    if r.captured.len() < 2 {
        println!("  (needs at least two commands — none can vary in a set of one)");
    } else if r.id_candidates.is_empty() {
        println!("  (none) — no offset both varied and stayed in the player range.");
        println!("  If the capture set is all one player's commands, that is expected;");
        println!("  re-run during a stretch where both players are active.");
    }
    for c in r.id_candidates.iter().take(24) {
        let vals: Vec<String> = c.values.iter().map(|v| v.to_string()).collect();
        println!(
            "  +0x{:<4X} {:>3}  values: {}",
            c.offset,
            if c.width == 1 { "u8" } else { "u32" },
            vals.join(" ")
        );
    }
    println!("\nA candidate is only a hypothesis: confirm one by watching a single");
    println!("player idle while the other commands, and checking the field stops");
    println!("taking the idle player's number.");

    // ---- phase three: is per-player attribution pollable? -----------------
    let d = &r.dwell;
    println!(
        "\ndwell: {} command(s) over {:.1}s at {:.0} samples/s",
        d.commands,
        d.elapsed.as_secs_f64(),
        d.achieved_hz()
    );
    match (d.min_ms(), d.median_ms(), d.max_ms()) {
        (Some(lo), Some(mid), Some(hi)) => {
            println!("  shortest {lo:.1}ms   median {mid:.1}ms   longest {hi:.1}ms")
        }
        _ => println!("  (no command was seen in two consecutive samples)"),
    }
    if d.reappeared > 0 {
        println!(
            "  {} command(s) vanished and came back — the entry array holds stale",
            d.reappeared
        );
        println!("  pointers, so these spans are contiguous runs, not first-to-last.");
    }
    if d.single_sighting > 0 {
        println!(
            "  !! {} of {} command(s) never appeared in two consecutive samples,",
            d.single_sighting, d.commands
        );
        println!("     so they were reachable for less than one sampling interval");
        println!("     ({:.1}µs here). No safe poll rate can be quoted.", 1e6 / d.achieved_hz());
    }
    match d.implied_hz() {
        Some(hz) => {
            println!("  a {hz:.0} Hz poll would have caught every command in this run.");
            println!("  Ship well under that — the shortest dwell is a sample, not a bound.");
        }
        None if d.single_sighting == 0 && d.commands == 0 => {
            println!("  nothing was commanded during this phase — re-run over a busier stretch.")
        }
        None => {}
    }

    if !d.by_id.is_empty() {
        println!("\ncommands by id at +0x{:X}:", d.id_offset);
        for (id, n) in &d.by_id {
            println!("  player {id:>3}: {n}");
        }
        println!("  Check this split against who was actually busier. A field that is");
        println!("  the player id cannot credit a player who was idle.");
    }

    // ---- phase four: a per-player counter? --------------------------------
    let p = &r.per_player;
    println!(
        "\nper-player hunt: {} object(s), {} samples over {:.1}s, global +{}",
        p.players.len(),
        p.samples,
        p.elapsed.as_secs_f64(),
        p.global_gain
    );
    if p.global_gain == 0 {
        println!("  no commands were issued during this phase — the sum test cannot run.");
    }
    if !p.matches.is_empty() {
        println!("\n  *** OFFSETS WHOSE PER-PLAYER GAINS SUM TO THE GLOBAL COUNT ***");
        for m in &p.matches {
            let parts: Vec<String> =
                m.per_player.iter().map(|(id, g)| format!("p{id} +{g}")).collect();
            println!(
                "  {:<20} +0x{:<4X}  {}  = {}",
                m.kind.name(),
                m.offset,
                parts.join("  "),
                m.sum
            );
        }
        println!("  Two independent measures of the same events. Confirm across a");
        println!("  second run before wiring: one coincidence per window is possible.");
    } else if p.global_gain > 0 {
        println!(
            "  no offset rose on every player and summed to {} ({} tested).",
            p.global_gain, p.tested
        );
        if p.near_misses.is_empty() {
            println!("  Nothing came close either. Widen with --player-window, or the");
            println!("  counter is not kept per player at all.");
        }
    }
    if !p.near_misses.is_empty() {
        println!("\n  near misses (sum close to {}, NOT a finding):", p.global_gain);
        for n in p.near_misses.iter().take(10) {
            println!("    {:<20} +0x{:<4X} sum {}", n.kind.name(), n.offset, n.sum);
        }
    }
    for row in &p.players {
        println!(
            "\n  player {} {} (0x{:X}) — {} slot(s) that only rose:",
            row.player,
            row.kind.name(),
            row.addr,
            row.slots.len()
        );
        for s in row.slots.iter().take(12) {
            println!("    +0x{:<4X} {} -> {} (+{})", s.offset, s.first, s.last, s.gain);
        }
        if row.slots.len() > 12 {
            println!("    … and {} more", row.slots.len() - 12);
        }
    }

    // ---- the match-wide total, read the way an overlay would --------------
    if let (Some(a), Some(b)) = (r.total_first, r.total_last) {
        println!(
            "\ncmdMgr+0x{:X} over the whole run: {} -> {} (+{})",
            cmdprobe::TOTAL_OFF,
            a,
            b,
            b.saturating_sub(a)
        );
    }
}

/// Print the stats probe. Every number is shown with the address it came from
/// and the game's own name for it, because the point of the command is to be
/// checked against a post-game screen value by value.
#[cfg(all(windows, feature = "calibration"))]
fn print_stats_probe(r: &statsprobe::Report) {
    use statsprobe::RESOURCES;
    let show = |v: Option<f32>| match v {
        Some(f) => format!("{f:>12.2}"),
        None => "           -".to_string(),
    };
    let showi = |v: Option<i32>| match v {
        Some(n) => format!("{n:>12}"),
        None => "           -".to_string(),
    };

    println!("\nworld 0x{:X}  table 0x{:X}  ({} slots)", r.world, r.table, r.player_count);
    println!(
        "match in progress: {}",
        if r.match_in_progress() {
            "YES"
        } else {
            "NO — the chain resolves but every player object is freed"
        }
    );
    for row in &r.rows {
        println!(
            "\n=== player {} — object 0x{:X}  resStats 0x{:X}  telStats 0x{:X} (idx {})",
            row.index,
            row.player_addr,
            row.res_stats,
            row.tel_stats,
            row.tel_index.map(|i| i.to_string()).unwrap_or_else(|| "-".into())
        );
        println!(
            "    alt table entry 0x{:X}  vtable 0x{:X}  number {}{}",
            row.alt_addr,
            row.alt_vtable.unwrap_or(0),
            row.alt_number.map(|n| n.to_string()).unwrap_or_else(|| "-".into()),
            if row.alt_addr == row.player_addr && row.alt_addr != 0 { "   [SAME OBJECT]" } else { "" }
        );
        println!(
            "    resStats+0x20 back-pointer 0x{:X}{}",
            row.res_back.unwrap_or(0),
            if row.res_back == Some(row.player_addr) { "   [matches this entry]" } else { "" }
        );
        let alt_quad = |vals: &[Option<f32>]| -> String {
            (0..RESOURCES.len()).map(|i| show(vals.get(i).copied().flatten())).collect()
        };
        let vw: String = row
            .villager_window
            .iter()
            .map(|(o, v)| format!(" +{o:X}={v}"))
            .collect();
        println!("    player fields:{vw}");
        println!("    alt stats 0x{:X}", row.alt_stats);
        println!("    alt gathered{}", alt_quad(&row.alt_gathered));
        println!("    alt current {}", alt_quad(&row.alt_current));
        match &row.liveness {
            Some(statsprobe::Liveness::Live) => {}
            Some(statsprobe::Liveness::Empty) => {
                println!("  (empty seat)");
                continue;
            }
            Some(statsprobe::Liveness::Dead(why)) => println!("  ! NOT LIVE: {why}"),
            None => {}
        }
        println!("            {}", RESOURCES.iter().map(|s| format!("{s:>12}")).collect::<Vec<_>>().join(""));
        let quad_line = |label: &str, vals: &[Option<f32>]| {
            let cells: String = (0..RESOURCES.len())
                .map(|i| show(vals.get(i).copied().flatten()))
                .collect();
            println!("  {label:<9}{cells}");
        };
        quad_line("gathered", &row.gathered);
        quad_line("current", &row.current);
        // If these match `gathered`, the overlay could read them without the
        // obfuscation step; if they do not, they are a different measure and
        // must not be substituted.
        quad_line("E_Total*", &row.plain_totals);

        match (row.sample_count, row.sample_base) {
            (Some(n), Some(b)) => println!(
                "  samples: {n} at 0x{b:X}, stride 0xB0{}",
                row.last_sample.map(|l| format!(", last 0x{l:X}")).unwrap_or_default()
            ),
            _ => println!("  samples: (unreadable)"),
        }
        if row.last_sample.is_some() {
            quad_line("+0x38", &row.sample_a);
            quad_line("+0x50", &row.sample_b);
        }
        let spent_s: String = (0..RESOURCES.len()).map(|i| showi(row.spent_from_samples(i))).collect();
        let spent_l: String = (0..RESOURCES.len()).map(|i| showi(row.spent_from_live(i))).collect();
        println!("  spent(sample){spent_s}");
        println!("  spent(live)  {spent_l}");

        println!();
        for (name, off, vals) in &row.quads {
            let cells: String =
                (0..RESOURCES.len()).map(|i| show(vals.get(i).copied().flatten())).collect();
            println!("  tel   +0x{off:<5X}{cells}  {name}");
        }
        for (name, off, v) in &row.counters {
            println!("  tel   +0x{off:<5X} {} {name}", showi(*v));
        }
        for (name, off, v) in &row.scores {
            println!("  player+0x{off:<5X} {} {name}", showi(*v));
        }
        // The verification for the killCounts binding: the nonzero entries
        // should decode (via the proto table) to units the opponent actually
        // lost, and their sum should land on M_UnitsKilled above.
        if !row.kills.is_empty() {
            let sum: u64 = row.kills.iter().map(|(_, n)| *n as u64).sum();
            let cells: Vec<String> =
                row.kills.iter().map(|(proto, n)| format!("{proto}:{n}")).collect();
            println!(
                "  kills [tel+0x180], nonzero of first {} protos (sum {sum}): {}",
                statsprobe::KILL_PROTO_SPAN,
                cells.join(" ")
            );
        }
    }

    match &r.viewed {
        Some(v) => {
            println!("\n=== HUD villager panel — obj 0x{:X}  src 0x{:X}", v.obj, v.src);
            for (off, val) in &v.fields {
                let name = match off {
                    0x24 => "VillagerAmount (view model +0x4C)",
                    0x28 => "IdleVillagerAmount (view model +0x50)",
                    _ => "(view model +0x48)",
                };
                println!("  src +0x{off:<3X} {} {name}", showi(*val));
            }
            println!("  window:");
            for chunk in v.window.chunks(8) {
                let cells: String =
                    chunk.iter().map(|(_, v)| format!("{v:>11}")).collect::<Vec<_>>().join("");
                println!("    +0x{:<4X}{cells}", chunk[0].0);
            }
        }
        None => println!("\n=== HUD villager panel: chain did not resolve"),
    }

    match &r.records {
        Some(h) => {
            println!(
                "\n=== HUD economy records — manager 0x{:X}  viewed 0x{:X}  vtable 0x{:X}",
                h.manager, h.viewed, h.vtable
            );
            if h.found.is_empty() {
                println!("  none reachable from the manager (the sweep stays)");
            }
            for (off, addr, pop, vills) in &h.found {
                let where_ = if off & 0x1000 != 0 {
                    format!("+0x{:<4X} -> [+0x{:X}]", off & 0xFFF, (off & 0xFFF0) ^ 0x1000)
                } else {
                    format!("+0x{off:<4X}")
                };
                println!(
                    "  {where_}  record 0x{addr:X}  pop {}  villagers {}",
                    pop.map(|v| v.to_string()).unwrap_or_else(|| "-".into()),
                    vills.map(|v| v.to_string()).unwrap_or_else(|| "-".into())
                );
            }
        }
        None => println!("\n=== HUD economy records: manager chain did not resolve"),
    }

    println!("\nCheck these against the post-game Economy and Overview screens.");
    println!("Two questions this run is meant to settle:");
    println!("  * does E_Total* equal gathered, or is it a different measure?");
    println!("  * does spent(live) equal spent(sample)? if so, 'resources spent'");
    println!("    needs no new reads — it is gathered minus current.");
}

/// Manual calibration: value scanning and pointer mapping, driven from outside the
/// process. Nothing here decides what a value means — the operator supplies
/// every number and judges every result.
#[cfg(all(windows, feature = "calibration"))]
fn calibrate_mode(args: &[String]) {
    use calibrate::{
        default_tolerance, find_unique_aob, first_scan, inspect, pointer_paths, refine, ScanType,
        Session, MAX_CANDIDATES,
    };

    let get = |flag: &str| -> Option<String> {
        args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
    };
    let has = |flag: &str| args.iter().any(|a| a == flag);
    let num = |flag: &str| -> Option<f64> { get(flag).and_then(|s| s.trim().parse::<f64>().ok()) };
    let addr = |flag: &str| -> Option<u64> {
        get(flag).and_then(|s| parse_hex_i64(&s)).map(|v| v as u64)
    };
    let size = |flag: &str, default: usize| -> usize {
        get(flag).and_then(|s| parse_hex_i64(&s)).map(|v| v as usize).unwrap_or(default)
    };

    let exe = get("--exe").unwrap_or_else(|| "AoMRT_s.exe".to_string());
    let session_path = get("--session").unwrap_or_else(|| "calibration.json".to_string());

    let spec = match parse_source(args) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
    };

    // --scan-list needs no target process at all.
    if has("--scan-list") {
        match Session::load(&session_path) {
            Ok(s) => {
                println!(
                    "session {session_path}: {} as {}, tolerance {}, {} candidate(s)",
                    s.exe,
                    s.ty.name(),
                    s.tolerance,
                    s.candidates.len()
                );
                let shown: Vec<String> =
                    s.history.iter().map(|v| format!("{v}")).collect();
                println!("scanned for: {}", shown.join(" → "));
                for a in s.candidates.iter().take(64) {
                    println!("  0x{a:X}");
                }
                if s.candidates.len() > 64 {
                    println!("  … and {} more", s.candidates.len() - 64);
                }
            }
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        return;
    }

    let pm = match open_source(&exe, &spec) {
        Ok(pm) => {
            println!("attached to {exe} in {} (pid {})", pm.describe(), pm.pid());
            pm
        }
        Err(e) => {
            eprintln!("attach failed: {e}");
            std::process::exit(1);
        }
    };
    let slow = spec.kind == SourceKind::Vmm;

    // ---- validate the gathered-totals route ------------------------------
    if has("--gathered-totals") {
        let max_resources = size("--resources", 8);
        match gathered::read(pm.as_ref(), max_resources) {
            Ok(r) => {
                println!("\nroot   0x{:X}", r.root);
                println!("world  0x{:X}", r.world);
                println!("table  0x{:X}  ({} player slot(s))", r.table, r.player_count);
                match r.resource_count {
                    Some(n) => println!("resource types: {n}"),
                    None => println!("resource types: (count static unreadable)"),
                }
                for row in &r.rows {
                    println!(
                        "\nplayer {}  object 0x{:X}  stats 0x{:X}  array 0x{:X}",
                        row.index, row.player_addr, row.stats_addr, row.array_addr
                    );
                    if let Some(note) = &row.note {
                        println!("  ! {note}");
                    }
                    for (i, (raw, value)) in row.entries.iter().enumerate() {
                        // The accessor returns in XMM0, so the decoded dword is
                        // a float's bit pattern rather than an integer count.
                        println!(
                            "  [{i}] raw 0x{raw:08X}  ->  0x{value:08X}  =  {}",
                            f32::from_bits(*value)
                        );
                    }
                }
                println!("\nCompare these against the in-game numbers. The index order");
                println!("(which slot is gold/wood/food/favor) is what this run settles.");
            }
            Err(e) => {
                eprintln!("route failed: {e}");
                std::process::exit(1);
            }
        }
        return;
    }

    // ---- every stat the telemetry emitter reads, per player --------------
    // ---- the queue column's inputs: research in flight, unit actions ------
    if has("--queue-probe") {
        let dump_len = size("--length", 0x100) as usize;
        let examples = num("--records").unwrap_or(3.0) as usize;
        let r = if let Some(u) = num("--watch") {
            queueprobe::watch(pm.as_ref(), u as usize, num("--seconds").unwrap_or(120.0))
        } else if has("--train") {
            queueprobe::train(pm.as_ref())
        } else if let Some(v) = num("--value") {
            queueprobe::hunt(pm.as_ref(), v as i32)
        } else if let Some(u) = num("--unit") {
            queueprobe::unit(pm.as_ref(), u as usize, dump_len)
        } else {
            queueprobe::run(pm.as_ref(), dump_len, examples)
        };
        if let Err(e) = r {
            eprintln!("route failed: {e}");
            std::process::exit(1);
        }
        return;
    }

    if has("--stats-probe") {
        match statsprobe::read(pm.as_ref()) {
            Ok(r) => print_stats_probe(&r),
            Err(e) => {
                eprintln!("route failed: {e}");
                std::process::exit(1);
            }
        }
        return;
    }

    // ---- the whole record-game structure, in one pass ---------------------
    if has("--record-dump") {
        let r = match cmdprobe::record_game(pm.as_ref()) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("route failed: {e}");
                std::process::exit(1);
            }
        };
        let hex = |b: &[u8], base: u64, rows: usize| {
            for row in 0..rows {
                let off = row * 16;
                if off + 16 > b.len() {
                    break;
                }
                let cells: Vec<String> =
                    b[off..off + 16].iter().map(|x| format!("{x:02X}")).collect();
                println!("    +0x{off:03X}  {}   (0x{:X})", cells.join(" "), base + off as u64);
            }
        };

        println!("\nrecordGame 0x{:X}   [worldRoot + 0x{:X}]", r.addr, cmdprobe::RECORD_GAME);
        match &r.file_stem {
            Some(s) => println!("  FILE IT THINKS IT IS WRITING: {s}.mythrec"),
            None => println!("  no filename at +0x48 — recording not started"),
        }
        println!("\n  record game, first 0x80:");
        hex(&r.header, r.addr, 8);

        println!(
            "\n  stream 0x{:X}   playback count {} array 0x{:X}",
            r.stream_addr,
            r.play_count.map(|c| c.to_string()).unwrap_or_else(|| "-".into()),
            r.play_array.unwrap_or(0)
        );
        hex(&r.stream, r.stream_addr, 8);

        println!("\n  the serializer's write chain:");
        for (label, v, win) in &r.chain {
            println!("    {label:<22} 0x{v:X}");
            if let Some(w) = win {
                hex(w, *v, 2);
            }
        }
        println!("  A chain that ends in zeros or -1 means nothing is being serialised;");
        println!("  a live sink is the buffer the recording accumulates into.");

        println!(
            "\n  collected this tick: {} command(s)",
            r.collected_count.map(|c| c.to_string()).unwrap_or_else(|| "-".into())
        );
        for (a, b) in r.collected.iter().take(3) {
            let player = u32::from_le_bytes(b[0x38..0x3C].try_into().unwrap());
            let seq = u32::from_le_bytes(b[0x3C..0x40].try_into().unwrap());
            println!("    0x{a:X}  player {player}  seq {seq}  type 0x{:02X}", b[0xAC]);
        }
        return;
    }

    // ---- are the command objects retained? -------------------------------
    if has("--find-commands") {
        let route = match cmdprobe::resolve(pm.as_ref()) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("route failed: {e}");
                std::process::exit(1);
            }
        };
        let total = pm.read_u32(route.cmd_mgr + cmdprobe::TOTAL_OFF).unwrap_or(0);
        let players = route.player_count.unwrap_or(12).saturating_sub(1).max(1);
        println!(
            "\ncmdMgr 0x{:X}   commands so far: {}   player slots: {}",
            route.cmd_mgr, total, players
        );
        println!("sweeping the heap for retained command objects …");
        let mut on_progress = |scanned: u64, found: usize| {
            println!("  … {} MiB, {found} so far", scanned / (1024 * 1024));
        };
        let found = cmdprobe::find_retained(pm.as_ref(), players, total, &mut on_progress);

        println!("\n{} command object(s) found against a counter of {}", found.len(), total);
        if total > 0 {
            let ratio = found.len() as f64 / total as f64;
            println!("  ratio {ratio:.2}");
            if ratio > 0.8 && ratio < 1.5 {
                println!("  *** THE MATCH'S COMMANDS ARE RETAINED. Two independent measures");
                println!("  agree, so this is the set the recording is written from — and");
                println!("  each one carries its player. LIVE PER-PLAYER APM IS POSSIBLE.");
            } else if found.len() < 20 {
                println!("  Far too few: these are the in-flight commands, not a retained");
                println!("  history. The match's commands are not kept as objects.");
            } else {
                println!("  Neither close to the counter nor obviously in-flight — treat as");
                println!("  unexplained rather than as either answer.");
            }
        }
        let mut by_player: BTreeMap<u32, usize> = BTreeMap::new();
        let mut by_kind: BTreeMap<u8, usize> = BTreeMap::new();
        for f in &found {
            *by_player.entry(f.player).or_insert(0) += 1;
            *by_kind.entry(f.kind).or_insert(0) += 1;
        }
        for (p, n) in &by_player {
            println!("  player {p}: {n}");
        }
        let kinds: Vec<String> = by_kind.iter().map(|(k, n)| format!("{k}:{n}")).collect();
        if !kinds.is_empty() {
            println!("  types {}", kinds.join(" "));
        }
        let assigned = found.iter().filter(|f| f.seq != u32::MAX).count();
        println!("  {assigned} carry a sequence number, {} do not", found.len() - assigned);

        // Where the sequence numbers sit decides what this set IS. Clustered
        // just below the counter means a live window of recent commands — poll
        // it, dedupe by sequence, and per-player APM follows. Scattered across
        // the whole match means freed objects the allocator has not reused,
        // which is luck and cannot be counted on.
        let mut seqs: Vec<u32> =
            found.iter().map(|f| f.seq).filter(|s| *s != u32::MAX).collect();
        seqs.sort_unstable();
        if let (Some(&lo), Some(&hi)) = (seqs.first(), seqs.last()) {
            println!("\n  sequence numbers: {lo} … {hi}   (counter now {total})");
            println!("  span {} of {} commands issued", hi - lo + 1, total);
            let recent = seqs.iter().filter(|s| total.saturating_sub(**s) < 200).count();
            println!("  {recent} of {} are within the last 200 commands", seqs.len());
            if lo > total.saturating_sub(300) {
                println!("  CLUSTERED NEAR THE COUNTER — this looks like a live window.");
                println!("  Run again in a few seconds: if the range advances, it is one.");
            } else {
                println!("  SPREAD ACROSS THE MATCH — freed objects not yet reused, most");
                println!("  likely, which is luck rather than a structure to read.");
            }
        }
        return;
    }

    // ---- is the recording buffered in memory? ----------------------------
    if has("--find-command-buffer") {
        let min = size("--min-batches", 40);
        println!("\nsweeping private memory for a command log ({min}+ consecutive batches) …");
        let mut best: Option<(u64, usize, usize)> = None;
        let mut scanned = 0u64;
        let mut last = 0u64;
        // Chunked, not one read per region: `read_bytes` is all-or-nothing, so
        // a single unreadable page would silently skip a whole region — which
        // is exactly how a buffer could be missed and reported as absent.
        // Private commit, and — with --include-mapped — file mappings too.
        // Those are skipped by default on the assumption that they never hold
        // game state, which is exactly the assumption a recording written
        // through a mapping would break.
        let mut regions: Vec<_> =
            pm.readable_regions().into_iter().filter(|r| !r.is_image).collect();
        if has("--include-mapped") {
            let mapped = pm.mapped_regions();
            println!("  including {} file mapping(s)", mapped.len());
            regions.extend(mapped);
        }
        for region in regions {
            pm.for_each_chunk(&region, 8 * 1024 * 1024, 256 * 1024, &mut |addr, buf| {
                scanned += buf.len() as u64;
                if scanned - last >= 512 * 1024 * 1024 {
                    last = scanned;
                    println!("  … {} MiB", scanned / (1024 * 1024));
                }
                // Effectively every candidate, not the first handful: the
                // footer is the integer 25, which occurs thousands of times in
                // any 8 MB of heap, so a cap of 64 would exhaust itself on
                // garbage long before reaching a real buffer. A failed walk
                // aborts on its first batch, so the candidates are cheap.
                if let Some((off, n)) = replay::find_log(buf, min, 1_000_000) {
                    if best.is_none_or(|(_, _, bn)| n > bn) {
                        best = Some((addr + off as u64, off, n));
                        println!("  candidate at 0x{:X}: {n} batches", addr + off as u64);
                    }
                }
            });
        }
        match best {
            Some((addr, _, n)) => {
                println!("\nCOMMAND LOG IN MEMORY at 0x{addr:X} — {n} consecutive batches.");
                println!("That is the recording, buffered. Live per-player APM is possible:");
                println!("read this buffer and parse it the way --parse-replay does.");
                println!("\nNext: --pointer-scan 0x{addr:X} --depth 4  for a stable route.");
            }
            None => {
                println!("\nno command log found in memory.");
                println!("Either observing does not record, or the buffer is not a flat");
                println!("copy of the file format.");
            }
        }
        return;
    }

    // ---- which replay is the game playing? -------------------------------
    if has("--find-replay-path") {
        // A match in progress beats everything else: its recording is being
        // written right now and carries every command with its player, which
        // is the only route to per-player APM during a LIVE cast.
        match replaypath::live_recording() {
            Some(p) => {
                let len = std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
                println!("\nIN-PROGRESS RECORDING ({} bytes)", len);
                println!("  {}", p.display());
                println!("  Parse it while the match runs — this is live per-player APM:");
                println!("  obelisk-helper --parse-replay \"{}\"", p.display());
            }
            None => println!("\nno in-progress recording (no match running)"),
        }

        // The game logs the answer, which beats sweeping several GB for it and
        // cannot be moved by a patch. The sweep runs only as a fallback, or on
        // request, since it is what proved the log's answer correct.
        match replaypath::from_log() {
            Ok(f) => {
                println!("\n{}", f.log.display());
                println!("  last loaded: {}", f.loaded);
                if !f.is_replay() {
                    println!("  NOT a replay — the game is in a menu or a scenario.");
                } else {
                    match &f.replay {
                        Some(p) => {
                            println!("  replay: {}", p.display());
                            println!("\n  obelisk-helper --parse-replay \"{}\"", p.display());
                        }
                        None => println!(
                            "  ! named a replay but no account folder holds it — moved or deleted."
                        ),
                    }
                }
            }
            Err(e) => println!("\nlog route unavailable: {e}"),
        }
        if !has("--sweep") {
            println!("\n(add --sweep to also search memory, the fallback route)");
            return;
        }

        println!("\nsweeping for UTF-16 paths ending in .mythrec …");
        let mut last = 0u64;
        let mut on_progress = |scanned: u64| {
            if scanned - last >= 512 * 1024 * 1024 {
                last = scanned;
                println!("  … {} MiB", scanned / (1024 * 1024));
            }
        };
        let hits = replaypath::find(pm.as_ref(), &mut on_progress);
        if hits.is_empty() {
            println!("\nno .mythrec path found.");
            println!("Either no replay is loaded, or the path is not held as UTF-16.");
        }
        // Heap hits only: a path in a mapped image is a literal in the binary
        // and cannot be the file currently open.
        let (heap, image): (Vec<_>, Vec<_>) = hits.iter().partition(|h| !h.in_image);

        // Grouped by path, most-copied first. The browser lists every file in
        // the folder once; the one actually LOADED gets copied around as it is
        // opened, resolved and handed between subsystems, so a path with many
        // more copies than its neighbours is the likely answer. That is a
        // heuristic and is labelled as one — the address to trust is the one
        // matching the replay you know you loaded.
        let mut groups: BTreeMap<&str, Vec<u64>> = BTreeMap::new();
        for h in &heap {
            groups.entry(h.path.as_str()).or_default().push(h.addr);
        }
        let mut ranked: Vec<(&str, Vec<u64>)> = groups.into_iter().collect();
        ranked.sort_by(|a, b| b.1.len().cmp(&a.1.len()).then(a.0.cmp(b.0)));

        println!("\n{} heap path(s), most copies first:", ranked.len());
        for (path, addrs) in &ranked {
            println!("\n  {} copy(ies)  {}", addrs.len(), path);
            for a in addrs.iter().take(8) {
                println!("      0x{a:X}");
            }
            if addrs.len() > 8 {
                println!("      … and {} more", addrs.len() - 8);
            }
        }
        if !image.is_empty() {
            println!("\n{} literal(s) in mapped images, ignored.", image.len());
        }
        if let Some((path, addrs)) = ranked.first() {
            if ranked.len() > 1 && addrs.len() > ranked[1].1.len() {
                println!("\nMost copied by a clear margin, so probably the loaded replay:");
                println!("  {path}");
            }
            println!("\nConfirm it is the file you loaded, then find a stable route:");
            println!("  --pointer-scan 0x{:X} --depth 4", addrs[0]);
        }
        return;
    }

    // ---- can commands be counted from outside? ---------------------------
    if has("--command-probe") {
        let seconds = num("--seconds").unwrap_or(20.0).clamp(1.0, 600.0);
        let window = size("--window", 0x200);
        if slow {
            println!("every read crosses the hypervisor — the sample rate will be low,");
            println!("which weakens phase one's verdict rather than invalidating it.");
        }
        let opts = cmdprobe::Options {
            seconds,
            window_len: window,
            id_offset: addr("--id-offset").unwrap_or(cmdprobe::DEFAULT_ID_OFF),
            player_window: size("--player-window", 0x800),
        };
        println!("\nwatching for {seconds:.0}s — drive a busy stretch of the replay now.");
        let mut on_progress = |p: cmdprobe::Progress| match p {
            cmdprobe::Progress::Watch { samples, elapsed } => println!(
                "  … {samples} samples in {:.0}s ({:.0}/s)",
                elapsed.as_secs_f64(),
                samples as f64 / elapsed.as_secs_f64().max(0.001)
            ),
            cmdprobe::Progress::Capture { commands } => {
                println!("  … {commands} command(s) captured")
            }
            cmdprobe::Progress::Dwell { commands, elapsed } => {
                println!("  … {commands} command(s) timed over {:.0}s", elapsed.as_secs_f64())
            }
            cmdprobe::Progress::PerPlayer { samples, elapsed } => println!(
                "  … {samples} player sample(s) over {:.0}s",
                elapsed.as_secs_f64()
            ),
        };
        match cmdprobe::run(pm.as_ref(), &opts, &mut on_progress) {
            Ok(r) => print_command_probe(&r),
            Err(e) => {
                eprintln!("route failed: {e}");
                std::process::exit(1);
            }
        }
        return;
    }

    // ---- dump the module image -----------------------------------------
    if let Some(out_path) = get("--dump-module") {
        println!(
            "\ndumping {} ({} MiB) from 0x{:X}",
            exe,
            pm.module_size() / (1024 * 1024),
            pm.module_base()
        );
        if slow {
            println!("every read crosses the hypervisor — this will take a while.");
        }
        let mut last_report = 0usize;
        let mut progress = |done: usize, total: usize| {
            if done - last_report >= 16 * 1024 * 1024 || done == total {
                last_report = done;
                println!("  … {} / {} MiB", done / (1024 * 1024), total / (1024 * 1024));
            }
        };
        match dump::dump_module(pm.as_ref(), &out_path, &mut progress) {
            Ok(r) => {
                println!("\nwrote {out_path} ({} bytes)", r.size);
                println!("  image base 0x{:X}", r.base);
                if r.missing_pages > 0 {
                    println!(
                        "  ! {} page(s) could not be read and are zero-filled",
                        r.missing_pages
                    );
                }
                println!("\n  section        RVA        vsize      raw size");
                for s in &r.sections {
                    println!(
                        "  {:<12} 0x{:<8X} 0x{:<8X} 0x{:X}",
                        s.name, s.vaddr, s.vsize, s.raw_size
                    );
                }
                println!("\nImport into Ghidra as a normal PE. Its ImageBase is now the");
                println!("address above, so every RVA in docs/retold-findings.md still");
                println!("applies unchanged.");
            }
            Err(e) => {
                eprintln!("dump failed: {e}");
                std::process::exit(1);
            }
        }
        return;
    }

    // ---- scan / refine -------------------------------------------------
    if let Some(value) = num("--scan-value") {
        let ty = match get("--type").as_deref() {
            Some(t) => match ScanType::parse(t) {
                Some(t) => t,
                None => {
                    eprintln!("unknown --type (use f32, f64, i32, u32, u64 or u8)");
                    std::process::exit(2);
                }
            },
            None => ScanType::F32,
        };
        let tolerance = num("--tolerance").unwrap_or_else(|| default_tolerance(ty));
        let aligned = !has("--unaligned");

        println!(
            "\nscanning all readable memory for {} == {value} (±{tolerance}){}",
            ty.name(),
            if aligned { "" } else { ", unaligned" }
        );
        if slow {
            println!("every read crosses the hypervisor — this will take a while.");
        }

        let mut last_report = 0u64;
        let hits = first_scan(pm.as_ref(), ty, value, tolerance, aligned, &mut |scanned| {
            if scanned - last_report >= 512 * 1024 * 1024 {
                last_report = scanned;
                println!("  … {} MiB scanned", scanned / (1024 * 1024));
            }
        });

        if hits.len() >= MAX_CANDIDATES {
            println!(
                "\n! stopped at the {MAX_CANDIDATES} candidate cap — the value is too common."
            );
            println!("  Pick a field with a more distinctive number and start again.");
        }
        println!("\n{} candidate(s)", hits.len());
        let session = Session {
            exe: exe.clone(),
            ty,
            tolerance,
            aligned,
            history: vec![value],
            candidates: hits,
        };
        if let Err(e) = session.save(&session_path) {
            eprintln!("{e}");
            std::process::exit(1);
        }
        println!("saved to {session_path}");
        println!("\nNow let the value change in game, then narrow it:");
        println!("  --scan-next <new value> --session {session_path}");
        return;
    }

    if let Some(value) = num("--scan-next") {
        let mut session = match Session::load(&session_path) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("{e}");
                eprintln!("run --scan-value first to start a session.");
                std::process::exit(1);
            }
        };
        if !session.exe.eq_ignore_ascii_case(&exe) {
            eprintln!(
                "session was scanned against '{}' but --exe is '{}' — refusing to mix them.",
                session.exe, exe
            );
            std::process::exit(2);
        }
        let before = session.candidates.len();
        let kept = refine(
            pm.as_ref(),
            session.ty,
            value,
            session.tolerance,
            &session.candidates,
        );
        println!(
            "\n{} == {value}: {before} → {} candidate(s)",
            session.ty.name(),
            kept.len()
        );
        session.history.push(value);
        session.candidates = kept;
        if let Err(e) = session.save(&session_path) {
            eprintln!("{e}");
            std::process::exit(1);
        }

        match session.candidates.len() {
            0 => {
                println!("\nNothing survived. The value may be stored differently — try");
                println!("another --type, a wider --tolerance, or --unaligned.");
            }
            1..=16 => {
                for a in &session.candidates {
                    let now = pm
                        .read_bytes(*a, session.ty.width())
                        .and_then(|b| session.ty.read(&b));
                    match now {
                        Some(v) => println!("  0x{a:X}  = {v}"),
                        None => println!("  0x{a:X}  (unreadable)"),
                    }
                }
                println!("\nWhen one address is left and it tracks the HUD, inspect around it:");
                println!("  --inspect 0x<addr> --length 0x40");
            }
            n => println!("\n{n} left — let the value change again and repeat --scan-next."),
        }
        return;
    }

    // ---- differential scan ------------------------------------------------
    // For values too small to scan for directly: mark where the old value is,
    // let it change, then keep only the places that made that exact transition.
    let scan_type = || -> ScanType {
        match get("--type").as_deref() {
            Some(t) => ScanType::parse(t).unwrap_or(ScanType::U32),
            None => ScanType::U32,
        }
    };
    let transition_path =
        get("--transition-file").unwrap_or_else(|| "calibration-transition.bin".to_string());

    if let Some(from) = num("--scan-from") {
        let ty = scan_type();
        let tol = num("--tolerance").unwrap_or(0.0);
        println!("\nmarking every aligned {} slot holding {from}", ty.name());
        println!("(a bitmap, so this costs the same however common the value is)");
        let mut last = 0u64;
        let snap = calibrate::capture_transition(pm.as_ref(), ty, from, tol, &mut |scanned| {
            if scanned - last >= 1024 * 1024 * 1024 {
                last = scanned;
                println!("  … {} MiB scanned", scanned / (1024 * 1024));
            }
        });
        println!("\n{} slot(s) marked", snap.marked());
        match snap.save(&transition_path) {
            Ok(()) => println!("saved to {transition_path}"),
            Err(e) => {
                eprintln!("{e}");
                std::process::exit(1);
            }
        }
        println!("\nNow let the value change in game, then:");
        println!("  --scan-to <new value> --type {}", ty.name());
        return;
    }

    if let Some(to) = num("--scan-to") {
        let ty = scan_type();
        let tol = num("--tolerance").unwrap_or(0.0);
        let snap = match calibrate::TransitionSnapshot::load(&transition_path) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("{e}");
                eprintln!("run --scan-from <old value> first.");
                std::process::exit(1);
            }
        };
        println!(
            "\nkeeping slots that held {} and now hold {to}",
            snap.from_value
        );
        let mut last = 0u64;
        let hits = calibrate::match_transition(pm.as_ref(), &snap, ty, to, tol, &mut |scanned| {
            if scanned - last >= 1024 * 1024 * 1024 {
                last = scanned;
                println!("  … {} MiB scanned", scanned / (1024 * 1024));
            }
        });

        println!("\n{} address(es) made that transition", hits.len());
        for a in hits.iter().take(64) {
            println!("  0x{a:X}");
        }
        if hits.len() > 64 {
            println!("  … and {} more", hits.len() - 64);
        }

        // A transition should be rare. A huge result means the two values were
        // not actually a before/after pair — the same number on both sides, say
        // — and writing millions of candidates to the session helps nobody.
        let mut hits = hits;
        if hits.len() > MAX_CANDIDATES {
            println!("\n! that is not a transition — {} addresses matched.", hits.len());
            println!("  Check the two values really are before and after a change.");
            println!("  Keeping the first {MAX_CANDIDATES}.");
            hits.truncate(MAX_CANDIDATES);
        }

        // Hand off to the ordinary session so --scan-next can narrow further.
        let session = calibrate::Session {
            exe: exe.clone(),
            ty,
            tolerance: tol,
            aligned: true,
            history: vec![snap.from_value, to],
            candidates: hits,
        };
        if let Err(e) = session.save(&session_path) {
            eprintln!("{e}");
            std::process::exit(1);
        }
        println!("\nsaved to {session_path} — narrow further with --scan-next <value>");
        return;
    }

    // ---- per-player unit counts -----------------------------------------
    if has("--unit-counts") {
        let entries = num("--registry-entries").unwrap_or(5246.0) as u32;
        let only_proto = num("--proto").map(|p| p as u32);
        let show_abstract = has("--abstract");

        println!("\nscanning for per-player unit managers ({entries} registry entries)");
        if slow {
            println!("this sweeps all memory once — expect minutes over a hypervisor link.");
        }
        let mut last_report = 0u64;
        let managers = calibrate::find_unit_managers(pm.as_ref(), entries, &mut |scanned| {
            if scanned - last_report >= 1024 * 1024 * 1024 {
                last_report = scanned;
                println!("  … {} MiB scanned", scanned / (1024 * 1024));
            }
        });

        if managers.is_empty() {
            println!("\nNo unit managers found. If the game has been patched the proto");
            println!("count may have changed — try --registry-entries <n>. Otherwise there");
            println!("may be no match in progress.");
            return;
        }

        println!("\n{} manager(s):", managers.len());
        for m in &managers {
            let who = if m.player == 0 { "Gaia/nature".to_string() } else { format!("player {}", m.player) };
            println!(
                "\n  {who}  —  {} unit(s)   manager 0x{:X}  registry 0x{:X}",
                m.unit_count, m.address, m.registry
            );
            if let Some(proto) = only_proto {
                match calibrate::unit_count_for_proto(pm.as_ref(), m, proto) {
                    Some(n) => println!("    proto {proto}: {n}"),
                    None => println!("    proto {proto}: (unreadable)"),
                }
                continue;
            }
            let rows = calibrate::registry_breakdown(pm.as_ref(), m, entries);
            // Concrete protos are the useful half; the high indices are the
            // abstract-type lists, which overlap and would double-count.
            let (concrete, abstract_): (Vec<_>, Vec<_>) =
                rows.iter().partition(|(proto, _)| *proto < 1000);
            for (proto, n) in &concrete {
                println!("    proto {proto:>4}: {n}");
            }
            let total: u32 = concrete.iter().map(|(_, n)| *n).sum();
            print!("    ── {total} unit(s) across {} proto(s)", concrete.len());
            // The manager's own tally and its registry should agree. When they
            // do not, say so rather than picking one: it means the two are
            // counting different things (a building under construction is the
            // known case) and which one a feature wants is not yet settled.
            if total != m.unit_count {
                print!("   ** disagrees with the manager's own count of {} **", m.unit_count);
            }
            println!();
            if show_abstract {
                println!("    abstract types: {}", abstract_.len());
                for (proto, n) in &abstract_ {
                    println!("      {proto}: {n}");
                }
            }
        }

        // Every player has one manager per world state, so a flat list is
        // ambiguous. Grouping them into their player-indexed tables is what
        // makes it possible to say which numbers are the real ones.
        println!("\ngrouping managers into player tables");
        let mut last_report = 0u64;
        let tables = calibrate::group_managers_into_tables(pm.as_ref(), &managers, &mut |scanned| {
            if scanned - last_report >= 2 * 1024 * 1024 * 1024 {
                last_report = scanned;
                println!("  … {} MiB scanned", scanned / (1024 * 1024));
            }
        });

        if tables.is_empty() {
            println!("\nNo player-indexed tables found — treat the managers above as unranked.");
            return;
        }

        // The full simulation state holds every player's units; a player's own
        // world holds only what that player has seen, which zeroes out their
        // opponents. So the widest table is the real one.
        let totals: Vec<u32> = tables
            .iter()
            .map(|t| t.slots.iter().map(|&(_, i)| managers[i].unit_count).sum())
            .collect();
        let best = totals
            .iter()
            .enumerate()
            .max_by_key(|(_, t)| **t)
            .map(|(i, _)| i)
            .unwrap_or(0);

        println!("\n{} world(s):", tables.len());
        for (i, t) in tables.iter().enumerate() {
            let role = if i == best {
                "FULL SIMULATION STATE — use this one".to_string()
            } else {
                // A player's own world is the one where only they own anything.
                let owners: Vec<u32> = t
                    .slots
                    .iter()
                    .filter(|&&(p, idx)| p != 0 && managers[idx].unit_count > 0)
                    .map(|&(p, _)| p)
                    .collect();
                match owners.as_slice() {
                    [p] => format!("what player {p} has seen (fog of war)"),
                    _ => "partial world".to_string(),
                }
            };
            println!("\n  table 0x{:X}  total {} unit(s)  — {}", t.base, totals[i], role);
            for &(player, idx) in &t.slots {
                let m = &managers[idx];
                let who = if player == 0 { "Gaia".to_string() } else { format!("player {player}") };
                println!(
                    "    [{player}] {who:<9} {:>5} unit(s)   manager 0x{:X}",
                    m.unit_count, m.address
                );
            }
        }

        let unplaced = managers.len() - tables.iter().map(|t| t.slots.len()).sum::<usize>();
        if unplaced > 0 {
            println!("\n! {unplaced} manager(s) belong to no table — not accounted for.");
        }

        println!("\nEntry index IS the proto ID, so one count is a single u32 read at");
        println!("registry + proto*0x10 + 8. Pass --proto <n> to read just one.");
        return;
    }

    // ---- inspect --------------------------------------------------------
    if let Some(at) = addr("--inspect") {
        let length = size("--length", 0x40);
        let stride = get("--stride").and_then(|s| parse_hex_i64(&s)).map(|v| v as u64);
        let records = size("--records", 4);
        print!("\n{}", inspect(pm.as_ref(), at, length, stride, records));
        if stride.is_none() {
            println!("\nTip: --stride 0x<n> --records 4 shows the same offsets across");
            println!("consecutive records, which is how you confirm a player array.");
        }
        return;
    }

    // ---- who points here -------------------------------------------------
    if let Some(target) = addr("--find-refs") {
        let window = get("--window")
            .and_then(|s| parse_hex_i64(&s))
            .map(|v| v as u64)
            .unwrap_or(0x200);
        let limit = size("--max-results", 40);

        println!("\nslots pointing at 0x{target:X}, or up to 0x{window:X} before it");
        if slow {
            println!("this sweeps all memory once — expect minutes over a hypervisor link.");
        }
        let mut last_report = 0u64;
        let hits = calibrate::find_refs(pm.as_ref(), target, window, &mut |scanned| {
            if scanned - last_report >= 1024 * 1024 * 1024 {
                last_report = scanned;
                println!("  … {} MiB scanned", scanned / (1024 * 1024));
            }
        });

        if hits.is_empty() {
            println!("\nNothing points into that range. Widen it (--window 0x1000), or the");
            println!("object may only be reachable through an index rather than a pointer.");
            return;
        }
        println!("\n{} slot(s), closest first:\n", hits.len());
        let mut last_delta = u64::MAX;
        for (i, h) in hits.iter().enumerate() {
            if i >= limit {
                println!("\n  … and {} more (raise --max-results)", hits.len() - i);
                break;
            }
            if h.delta != last_delta {
                println!("  target sits +0x{:X} inside the pointed-at object:", h.delta);
                last_delta = h.delta;
            }
            println!("    0x{:X}", h.slot);
        }
        println!("\nInspect a slot's owner to see what it is, then repeat on that object:");
        println!("  --inspect 0x{:X} --length 0x40", hits[0].slot.saturating_sub(0x20));
        println!("Anything landing in the module image is a static — stop there and");
        println!("anchor it with --make-aob.");
        return;
    }

    // ---- forward path from a static --------------------------------------
    if let Some(target) = addr("--find-path") {
        let max_depth = size("--max-depth", 5);
        let window = size("--window", 0x400);
        let max_nodes = size("--max-nodes", 400_000);
        let max_results = size("--max-results", 10);

        println!("\nsearching forward from module statics for a path to 0x{target:X}");
        println!("(depth ≤ {max_depth}, {window:#X} bytes examined per object)");
        let paths = calibrate::find_path_from_static(
            pm.as_ref(),
            target,
            max_depth,
            window,
            max_nodes,
            max_results,
            &mut |depth, level, found| {
                println!("  depth {}: expanding {} object(s), {} path(s) so far", depth + 1, level, found);
            },
        );

        if paths.is_empty() {
            println!("\nNo path found. Try --max-depth 6, a larger --window (a pointer");
            println!("beyond it is invisible), or raise --max-nodes.");
            return;
        }
        println!("\n{} path(s), shortest first:\n", paths.len());
        for (i, p) in paths.iter().enumerate() {
            let offs: Vec<String> = p.offsets.iter().map(|o| format!("\"0x{o:X}\"")).collect();
            println!(
                "  [{}] {}+0x{:X}   {} hop(s)   offsets [{}]",
                i + 1,
                exe,
                p.module_offset,
                p.depth,
                offs.join(", ")
            );
        }
        println!("\nRestart the game, redo the hunt, and re-run: keep the paths that appear");
        println!("both times. Then anchor the static:  --make-aob 0x{:X}", paths[0].static_addr);
        return;
    }

    // ---- pointer-table find ----------------------------------------------
    if let Some(spec) = get("--find-array") {
        let parts: Vec<u64> = spec
            .split(',')
            .filter_map(|s| parse_hex_i64(s.trim()))
            .map(|v| v as u64)
            .collect();
        if parts.len() != 2 {
            eprintln!("--find-array needs two confirmed record addresses, e.g.");
            eprintln!("  --find-array \"0x1F8A804BEF0,0x2ABF3C21A30\"");
            eprintln!("(the same field — usually food — found separately for two players)");
            std::process::exit(2);
        }
        let (rec_a, rec_b) = (parts[0], parts[1]);
        let max_delta = get("--max-delta")
            .and_then(|s| parse_hex_i64(&s))
            .map(|v| v as u64)
            .unwrap_or(0x200);
        let max_span = get("--max-span")
            .and_then(|s| parse_hex_i64(&s))
            .map(|v| v as u64)
            .unwrap_or(0x200);

        println!("\nlooking for a pointer table with slots for both 0x{rec_a:X} and 0x{rec_b:X}");
        println!("(records are 0x{:X} bytes apart — separate allocations)", rec_a.abs_diff(rec_b));
        if slow {
            println!("this sweeps all memory once — expect minutes over a hypervisor link.");
        }

        let mut last_report = 0u64;
        let found = calibrate::find_pointer_tables(
            pm.as_ref(),
            rec_a,
            rec_b,
            max_delta,
            max_span,
            &mut |scanned| {
                if scanned - last_report >= 512 * 1024 * 1024 {
                    last_report = scanned;
                    println!("  … {} MiB scanned", scanned / (1024 * 1024));
                }
            },
        );

        if found.is_empty() {
            println!("\nNo table found. Widen the search (--max-delta 0x400, --max-span 0x1000),");
            println!("and double-check both addresses still hold the values you confirmed.");
            return;
        }
        println!("\n{} candidate table(s), tightest first:\n", found.len());
        for (i, c) in found.iter().take(16).enumerate() {
            println!(
                "  [{}] slots 0x{:X} and 0x{:X}   spacing 0x{:X}   recordOffset 0x{:X}",
                i + 1,
                c.slot_a,
                c.slot_b,
                c.spacing,
                c.delta
            );
        }
        if found.len() > 16 {
            println!("  … and {} more", found.len() - 16);
        }
        let best = &found[0];
        let lo = best.slot_a.min(best.slot_b);
        println!("\nSome of these are transient copies of the same pair (a thread's stack,");
        println!("a temporary) — re-run this command and keep only the slots that persist.");
        println!("\nNext: inspect around the surviving slots — a run of similar pointers");
        println!("marks the table, and where the run starts is the array base (slot 0):");
        println!("  --inspect 0x{:X} --length 0x80", lo.saturating_sub(0x20));
        println!("Then find a stable path to that base:  --pointer-scan 0x<array base>");
        println!("\nIn the config this becomes, under bindings.playerArray:");
        println!(
            "  \"element\": \"pointer\", \"slotStride\": \"0x{:X}\", \"recordOffset\": \"0x{:X}\"",
            best.spacing, best.delta
        );
        println!("(spacing is the slot stride only if the two players sit in adjacent");
        println!(" seats — check against the slot run you inspect.)");
        return;
    }

    // ---- pointer scan ---------------------------------------------------
    if let Some(target) = addr("--pointer-scan") {
        let max_depth = size("--max-depth", 4);
        let max_offset = get("--max-offset")
            .and_then(|s| parse_hex_i64(&s))
            .map(|v| v as u64)
            .unwrap_or(0x2000);
        let max_results = size("--max-results", 12);

        println!("\nwalking pointers back from 0x{target:X} (depth ≤ {max_depth})");
        if slow {
            println!("this sweeps all memory once per level — expect several minutes.");
        }
        let paths = pointer_paths(
            pm.as_ref(),
            target,
            max_depth,
            max_offset,
            max_results,
            &mut |depth, found| println!("  depth {depth}: {found} path(s) so far"),
        );

        if paths.is_empty() {
            println!("\nNo path to a module static found. Try --max-depth 5, or a larger");
            println!("--max-offset. A shorter chain is always preferable if one exists.");
            return;
        }
        println!("\n{} path(s), nearest hop first:\n", paths.len());
        for (i, p) in paths.iter().enumerate() {
            let offs: Vec<String> = p.offsets.iter().map(|o| format!("\"0x{o:X}\"")).collect();
            println!(
                "  [{}] {}+0x{:X}  depth {}  offsets [{}]",
                i + 1,
                exe,
                p.module_offset,
                p.depth,
                offs.join(", ")
            );
        }
        println!("\nRestart the game, redo the scan, and re-run this: keep only the paths");
        println!("that appear both times. Then anchor the static to code:");
        println!("  --make-aob 0x{:X}", paths[0].static_addr);
        return;
    }

    // ---- AOB ------------------------------------------------------------
    if let Some(static_addr) = addr("--make-aob") {
        println!("\nlooking for code that references 0x{static_addr:X}…");
        match find_unique_aob(pm.as_ref(), static_addr, &mut |m| println!("  {m}")) {
            Some((cand, delta)) => {
                println!("\nunique pattern found (+0x{delta:X} from it to your static):\n");
                let json = serde_json::json!({
                    "pattern": cand.pattern,
                    "resolve": {
                        "kind": "rip-relative",
                        "instrOffset": cand.instr_offset,
                        "dispOffset": cand.disp_offset,
                        "instrLen": cand.instr_len
                    },
                    "expectUnique": true,
                    "discoveredBy": "manual"
                });
                println!("{}", serde_json::to_string_pretty(&json).unwrap());
                if delta != 0 {
                    println!(
                        "\nNote: the code references an address 0x{delta:X} before your static,"
                    );
                    println!("so your chain's FIRST offset must be 0x{delta:X}, not 0x0.");
                }
            }
            None => {
                println!("\nNo unique code reference. You can fall back to a raw module offset:");
                println!(
                    "  {{ \"resolve\": {{ \"kind\": \"module-offset\", \"offset\": \"0x{:X}\" }} }}",
                    static_addr - pm.module_base()
                );
                println!("That works but will break on the next game patch.");
            }
        }
        return;
    }

    eprintln!("no calibration subcommand recognised; see docs/calibration.md");
    std::process::exit(2);
}

/// Given a config whose player-array chain already resolves, this finds a
/// *specific* value inside the record — idle villagers, a unit count, anything
/// you can read off the HUD. Run it twice with different values and take the
/// offset that appears both times: one reading is a coincidence, two is a
/// field.
#[cfg(all(windows, feature = "calibration"))]
fn find_field_mode(args: &[String]) {
    let get = |flag: &str| -> Option<String> {
        args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
    };

    let exe = get("--exe").unwrap_or_else(|| "AoMRT_s.exe".to_string());
    let Some(config_path) = get("--config") else {
        eprintln!("--find-field needs --config <signature file> whose playerArray chain");
        eprintln!("already resolves — see docs/calibration.md to build one.");
        std::process::exit(2);
    };
    let Some(value) = get("--value").and_then(|v| v.parse::<f64>().ok()) else {
        eprintln!("--find-field needs --value <number you can see in game>");
        std::process::exit(2);
    };
    let slot: u32 = get("--slot").and_then(|s| s.parse().ok()).unwrap_or(1);

    let spec = match parse_source(args) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
    };
    let pm = match open_source(&exe, &spec) {
        Ok(pm) => pm,
        Err(e) => {
            eprintln!("attach failed: {e}");
            std::process::exit(1);
        }
    };
    let cfg: SignatureFile = match std::fs::read_to_string(&config_path)
        .map_err(|e| e.to_string())
        .and_then(|s| serde_json::from_str(&s).map_err(|e| e.to_string()))
    {
        Ok(c) => c,
        Err(e) => {
            eprintln!("could not load {config_path}: {e}");
            std::process::exit(1);
        }
    };

    let stride = cfg
        .structs
        .get(&cfg.bindings.player_array.struct_.0)
        .and_then(|s| s.stride.as_deref())
        .and_then(parse_hex_i64)
        .unwrap_or(0x400) as usize;

    let mut engine = Engine::new();
    engine.config = Some(cfg.clone());
    engine.proc = Some(pm);
    engine.scan_and_emit_quiet();

    let Some(chain_name) = cfg.bindings.player_array.chain.as_ref() else {
        eprintln!("this config locates players by vtable scan, not by a chain, so there is");
        eprintln!("no single record base to search around. Use --find-refs on the vtable.");
        std::process::exit(1);
    };
    let Some(&array_base) = engine.chain_addrs.get(chain_name) else {
        eprintln!("the config's player-array chain did not resolve — fix the signature or");
        eprintln!("chain first (--scan shows which step fails), then re-run.");
        std::process::exit(1);
    };
    let index = if cfg.bindings.player_array.skip_gaia { slot } else { slot - 1 };
    let pm = engine.proc.as_deref().unwrap();
    let Some(record) =
        record_base(pm, &cfg.bindings.player_array, array_base, stride as u64, index as usize)
    else {
        eprintln!("player {slot}'s slot is empty (null pointer) — is that seat occupied?");
        std::process::exit(1);
    };

    let Some(buf) = pm.read_bytes(record, stride) else {
        eprintln!("could not read player record at 0x{record:X}");
        std::process::exit(1);
    };

    println!("player {slot} record at 0x{record:X} (stride 0x{stride:X})");
    println!("offsets currently holding {value}:\n");
    let mut hits = 0;
    let mut off = 0usize;
    while off + 4 <= buf.len() {
        let as_u32 = u32::from_le_bytes(buf[off..off + 4].try_into().unwrap());
        let as_f32 = f32::from_le_bytes(buf[off..off + 4].try_into().unwrap());
        if (as_u32 as f64 - value).abs() < 0.5 {
            println!("  +0x{off:<4X}  u32  {as_u32}");
            hits += 1;
        } else if (as_f32 as f64 - value).abs() < 0.5 && as_f32.is_finite() {
            println!("  +0x{off:<4X}  f32  {as_f32}");
            hits += 1;
        }
        off += 4;
    }
    if hits == 0 {
        println!("  (nothing matched — check the number, or the value may live outside the record)");
    } else {
        println!("\n{hits} candidate(s). Change the value in game, re-run, and keep the offset");
        println!("that matches both times — that is your field.");
    }
}

/// Standalone calibration CLI: attach, load config, scan, optionally poll and
/// pretty-print snapshots. Shares the same Engine.
#[cfg(all(windows, feature = "calibration"))]
fn cli_mode(args: &[String]) {
    let get = |flag: &str| -> Option<String> {
        args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
    };
    let exe = get("--exe").unwrap_or_else(|| "AoMRT_s.exe".to_string());
    let config_path = get("--config");
    let do_scan = args.iter().any(|a| a == "--scan");
    let poll_hz: Option<f64> = get("--poll").and_then(|s| s.parse().ok());

    let spec = match parse_source(args) {
        Ok(s) => s,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
    };

    let mut engine = Engine::new();
    match open_source(&exe, &spec) {
        Ok(pm) => {
            println!(
                "attached: {} pid={} module_base=0x{:X} size=0x{:X}",
                pm.describe(),
                pm.pid(),
                pm.module_base(),
                pm.module_size()
            );
            engine.proc = Some(pm);
        }
        Err(e) => {
            eprintln!("attach failed: {e}");
            std::process::exit(1);
        }
    }

    if let Some(path) = config_path {
        match std::fs::read_to_string(&path).map_err(|e| e.to_string()).and_then(|s| serde_json::from_str::<SignatureFile>(&s).map_err(|e| e.to_string())) {
            Ok(cfg) => {
                println!("loaded config for build {}", cfg.game.build_version);
                engine.config = Some(cfg);
            }
            Err(e) => {
                eprintln!("config load failed: {e}");
                std::process::exit(1);
            }
        }
    }

    if do_scan {
        if let (Some(pm), Some(cfg)) = (engine.proc.as_deref(), engine.config.as_ref()) {
            println!("\n== signatures ==");
            let mut sig_addrs = BTreeMap::new();
            for (name, sig) in &cfg.signatures {
                match engine.resolve_signature(pm, sig) {
                    Ok(a) => {
                        println!("  {name:<20} OK    0x{a:X}");
                        sig_addrs.insert(name.clone(), a);
                    }
                    Err(e) => println!("  {name:<20} {}   {}", e.status, e.detail.clone().unwrap_or_default()),
                }
            }
            engine.sig_addrs = sig_addrs;
            println!("\n== chains ==");
            let mut chain_addrs = BTreeMap::new();
            for (name, chain) in &cfg.chains {
                match engine.resolve_chain_addr(pm, chain) {
                    Ok(a) => {
                        println!("  {name:<20} OK    0x{a:X}");
                        chain_addrs.insert(name.clone(), a);
                    }
                    Err(e) => println!("  {name:<20} {}   step {:?} {}", e.status, e.failed_step, e.detail.clone().unwrap_or_default()),
                }
            }
            engine.chain_addrs = chain_addrs;
        }
    }

    if let Some(hz) = poll_hz {
        let interval = Duration::from_secs_f64(1.0 / hz.clamp(0.5, 30.0));
        println!("\n== polling @ {hz} Hz (Ctrl+C to stop) ==");
        loop {
            // Same path the app takes, so the CLI shows exactly what it would.
            let scanned = engine
                .config
                .as_ref()
                .filter(|c| c.bindings.player_array.element == ElementKind::VtableScan)
                .and_then(|c| c.structs.get(&c.bindings.player_array.struct_.0).cloned())
                .map(|sdef| {
                    if engine.vtable_records.is_empty() {
                        engine.refresh_vtable_records();
                    }
                    engine.vtable_scan_players(&sdef)
                });
            if let (Some(pm), Some(cfg)) = (engine.proc.as_deref(), engine.config.as_ref()) {
                let raw = engine.build_snapshot(pm, cfg, scanned);
                if let Some(t) = raw.match_time_sec {
                    print!("t={t:>7.1}  ");
                }
                if let Some(pg) = raw.on_postgame_screen {
                    print!("postgame={pg}  ");
                }
                for p in &raw.players {
                    let food = p.values.get("food").and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
                    let pop = p.values.get("pop").and_then(|v| v.as_u64()).unwrap_or(0);
                    print!("P{} food={:.0} pop={}", p.slot, food, pop);
                    if let Some(f) = p.values.get("fishingShips").and_then(|v| v.as_u64()) {
                        print!(" fish={f}");
                    }
                    // Gathered totals come from a different binding than the
                    // rest of the row, so showing them here is what proves
                    // that merge actually happened.
                    let gathered = |k: &str| {
                        p.values.get(k).and_then(|v| v.as_f64()).map(|v| format!("{v:.0}"))
                    };
                    let quad: Vec<String> = ["foodGathered", "woodGathered", "goldGathered", "favorGathered"]
                        .iter()
                        .map(|k| gathered(k).unwrap_or_else(|| "-".into()))
                        .collect();
                    if quad.iter().any(|s| s != "-") {
                        print!(" gathered={}", quad.join("/"));
                    }
                    for (k, e) in p.errors.iter().filter(|(k, _)| k.ends_with("Gathered")) {
                        print!(" [{k}: {e}]");
                    }
                    // The queue column's two halves, so a live run shows them
                    // arriving on the same wire the app reads.
                    if let Some(tp) = &p.tech_progress {
                        let items: Vec<String> = tp.iter().map(|(id, pct)| format!("{id}@{pct:.0}%")).collect();
                        print!(" research=[{}]", items.join(" "));
                    }
                    if let Some(tq) = &p.train_queue {
                        let items: Vec<String> =
                            tq.iter().map(|q| format!("{}x{}@{:.0}%", q.proto, q.count, q.pct)).collect();
                        print!(" train=[{}]", items.join(" "));
                    }
                    print!("  ");
                }
                println!();
            }
            std::thread::sleep(interval);
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// A mode manager at 0x1000 whose active stack (at 0x2000) holds the
    /// given mode objects, each an 0x40-byte block at 0x3000 + i*0x40 with
    /// its id at +0x28 — the game's own layout.
    fn mode_world(ids: &[u32], count: u32) -> BTreeMap<u64, u64> {
        let mut m = BTreeMap::new();
        m.insert(0x1000 + 0x20, 0x2000);
        m.insert(0x1000 + 0x28, count as u64);
        for (i, id) in ids.iter().enumerate() {
            let mode = 0x3000 + i as u64 * 0x40;
            m.insert(0x2000 + i as u64 * 8, mode);
            m.insert(mode + 0x28, *id as u64);
        }
        m
    }

    fn probe(m: &BTreeMap<u64, u64>) -> Option<bool> {
        mode_stack_holds(
            |a| m.get(&a).copied(),
            |a| m.get(&a).map(|v| *v as u32),
            0x1000,
            0x20,
            0x28,
            0x28,
            0x12,
            8,
        )
    }

    #[test]
    fn postgame_is_found_anywhere_on_the_mode_stack() {
        // The report is pushed over the running game: [RandomMapGame, PostGame].
        assert_eq!(probe(&mode_world(&[7, 0x12], 2)), Some(true));
        // Mid-match: only the game mode is active.
        assert_eq!(probe(&mode_world(&[7], 1)), Some(false));
        // An empty stack is a definite "no", not an unknown.
        assert_eq!(probe(&mode_world(&[], 0)), Some(false));
    }

    #[test]
    fn a_half_read_mode_stack_does_not_answer() {
        // Depth says two, but the second entry's id is unreadable — the
        // walk must not conclude "not postgame" from the entry it did read.
        let mut m = mode_world(&[7, 0x12], 2);
        m.remove(&(0x3040 + 0x28));
        assert_eq!(probe(&m), None);
        // A depth no real stack reaches is a manager that did not resolve.
        assert_eq!(probe(&mode_world(&[7], 200)), None);
        // No manager at all.
        assert_eq!(mode_stack_holds(|_| None, |_| None, 0, 0x20, 0x28, 0x28, 0x12, 8), None);
    }

    fn rec(pairs: &[(&str, i64)]) -> BTreeMap<String, serde_json::Value> {
        pairs.iter().map(|(k, v)| ((*k).to_string(), serde_json::json!(v))).collect()
    }

    /// Retold's gathered-total encoding, as read out of the game's own
    /// accessor.
    fn retold_gathered() -> ValueTransform {
        ValueTransform {
            add: Some("0x5BFFCF66".into()),
            xor: Some("0x723B74F9".into()),
            reinterpret: Some(FieldType::F32),
            floor: true,
        }
    }

    /// The stored dwords and the numbers the postgame Economy table showed
    /// for them, captured together from one replay.
    #[test]
    fn decodes_the_observed_gathered_totals() {
        let t = retold_gathered();
        for (raw, expected) in [
            (0xDBD07261u64, 7526.0), // gold, table read 7526
            (0xDBE0BAAD, 7039.0),    // wood
            (0xD822B5D7, 9852.0),    // food
            (0xD50EA51B, 181.0),     // favor
            (0xDBF11847, 6514.0),    // the opponent's gold
            (0xD833A6B1, 8704.0),
        ] {
            assert_eq!(
                transform_value(raw, 0xFFFF_FFFF, 0.0, &t),
                serde_json::json!(expected),
                "raw 0x{raw:X}"
            );
        }
    }

    /// Gaia's entries decode to exactly zero, which is what proved the
    /// arithmetic rather than merely fitting it.
    #[test]
    fn decodes_gaias_zero_exactly() {
        assert_eq!(
            transform_value(0x163BA593, 0xFFFF_FFFF, 0.0, &retold_gathered()),
            serde_json::json!(0.0)
        );
    }

    /// The game truncates rather than rounds; three of the six values above
    /// only match under truncation.
    #[test]
    fn floor_truncates_instead_of_rounding() {
        let mut t = retold_gathered();
        t.floor = false;
        let exact = transform_value(0xDBD07261, 0xFFFF_FFFF, 0.0, &t);
        let v = exact.as_f64().unwrap();
        assert!(v > 7526.6 && v < 7526.7, "{v}");
        // Rounding would show 7527 and disagree with the game's own screen.
        assert_eq!(
            transform_value(0xDBD07261, 0xFFFF_FFFF, 0.0, &retold_gathered()),
            serde_json::json!(7526.0)
        );
    }

    /// Without `reinterpret` the decoded bits are the number itself, and must
    /// stay integral rather than drifting through f64.
    #[test]
    fn an_untyped_transform_stays_an_integer() {
        let t = ValueTransform {
            add: Some("0x1".into()),
            xor: None,
            reinterpret: None,
            floor: false,
        };
        assert_eq!(transform_value(41, 0xFFFF_FFFF, 0.0, &t), serde_json::json!(42));
    }

    /// The add must wrap at the field's width, not at 64 bits — every
    /// observed encoding relies on the carry being discarded.
    #[test]
    fn the_add_wraps_at_the_field_width() {
        let t = ValueTransform {
            add: Some("0x2".into()),
            xor: None,
            reinterpret: None,
            floor: false,
        };
        assert_eq!(
            transform_value(0xFFFF_FFFF, 0xFFFF_FFFF, 0.0, &t),
            serde_json::json!(1)
        );
    }

    #[test]
    fn join_partner_treats_identical_copies_as_one_candidate() {
        // A player owns several HUD records with identical declared fields
        // (one per panel, plus the observer's view). They are one candidate,
        // not an ambiguity.
        let on = vec!["pop".to_string(), "popCap".to_string()];
        let primary = rec(&[("pop", 87), ("popCap", 235), ("age", 4)]);
        let a = rec(&[("pop", 87), ("popCap", 235), ("food", 300)]);
        let candidates = vec![(0x1000u64, a.clone()), (0x2000u64, a.clone()), (0x3000u64, rec(&[("pop", 206), ("popCap", 205)]))];
        assert_eq!(pick_join_partner(&on, &primary, &candidates, &[]), JoinPick::Unique(0x1000));
    }

    #[test]
    fn join_partner_reports_ambiguity_for_distinct_matching_records() {
        // A fresh match starts every player at the same pop; pairing then
        // would stick a possibly-wrong partner for the whole match. The
        // disagreeing field (food) must NOT ride along in the consensus.
        let on = vec!["pop".to_string(), "popCap".to_string()];
        let primary = rec(&[("pop", 3), ("popCap", 15)]);
        let candidates = vec![
            (0x1000u64, rec(&[("pop", 3), ("popCap", 15), ("food", 300)])),
            (0x2000u64, rec(&[("pop", 3), ("popCap", 15), ("food", 250)])),
        ];
        assert_eq!(
            pick_join_partner(&on, &primary, &candidates, &[]),
            JoinPick::Ambiguous {
                n: 2,
                agreed: rec(&[("pop", 3), ("popCap", 15)]),
                candidates: vec![candidates[0].1.clone(), candidates[1].1.clone()],
            }
        );
    }

    #[test]
    fn ambiguous_join_still_serves_the_fields_the_twins_agree_on() {
        // A paused early replay: both players frozen at the same pop, their
        // records differing only in the gatherer split. The villager count is
        // the same number under either pairing, so it is served; the split is
        // not. (This is what puts a villager count on a paused replay at all —
        // frozen keys can never diverge.)
        let on = vec!["pop".to_string(), "popCap".to_string()];
        let primary = rec(&[("pop", 6), ("popCap", 15)]);
        let candidates = vec![
            (0x1000u64, rec(&[("pop", 6), ("popCap", 15), ("villagers", 6), ("foodGatherers", 4)])),
            (0x2000u64, rec(&[("pop", 6), ("popCap", 15), ("villagers", 6), ("foodGatherers", 3)])),
        ];
        let JoinPick::Ambiguous { n, agreed, candidates: sets } =
            pick_join_partner(&on, &primary, &candidates, &[])
        else {
            panic!("expected an ambiguous pick");
        };
        assert_eq!(n, 2);
        assert_eq!(agreed.get("villagers"), Some(&serde_json::json!(6)));
        assert_eq!(agreed.get("foodGatherers"), None);
        // Both distinct value-sets ride along for the app to attribute.
        assert_eq!(sets.len(), 2);
    }

    #[test]
    fn join_partner_skips_partners_already_claimed() {
        let on = vec!["pop".to_string()];
        let primary = rec(&[("pop", 87)]);
        let candidates = vec![(0x1000u64, rec(&[("pop", 87)])), (0x2000u64, rec(&[("pop", 87)]))];
        // Copy at 0x1000 is claimed; the identical copy at 0x2000 serves.
        assert_eq!(pick_join_partner(&on, &primary, &candidates, &[0x1000]), JoinPick::Unique(0x2000));
        // Everything claimed → no partner, not a false ambiguity.
        assert_eq!(pick_join_partner(&on, &primary, &candidates, &[0x1000, 0x2000]), JoinPick::NoMatch);
    }

    #[test]
    fn join_matches_only_on_every_declared_key() {
        let on = vec!["pop".to_string(), "popCap".to_string()];
        let player = rec(&[("pop", 87), ("popCap", 235), ("age", 4)]);
        let hud = rec(&[("pop", 87), ("popCap", 235), ("food", 300)]);
        let other = rec(&[("pop", 87), ("popCap", 200), ("food", 12)]);
        assert!(matches_on(&on, &hud, &player));
        // Agreeing on one key but not the other is not a match — two players
        // sharing a population is ordinary, sharing both is what identifies.
        assert!(!matches_on(&on, &other, &player));
    }

    #[test]
    fn join_refuses_to_match_on_missing_or_empty_keys() {
        let on = vec!["pop".to_string()];
        let player = rec(&[("age", 4)]);
        let hud = rec(&[("pop", 87)]);
        // The key is absent from one side: a wildcard here would pair players
        // arbitrarily, so it must count as a non-match.
        assert!(!matches_on(&on, &hud, &player));
        // A join declaring no keys must never match either.
        assert!(!matches_on(&[], &hud, &hud));
    }

    #[test]
    fn dedupe_keeps_distinct_players_and_drops_repeated_records() {
        // Retold gives one player a record per HUD panel plus one for the
        // observer's view, all carrying identical field values. Only the
        // distinct value sets are real players.
        let a = rec(&[("food", 70), ("pop", 16)]);
        let b = rec(&[("food", 10), ("pop", 12)]);
        let out = dedupe_by_field_values(vec![
            (0x1000, a.clone()),
            (0x2000, b.clone()),
            (0x3000, a.clone()),
        ]);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].0, 0x1000);
        assert_eq!(out[1].0, 0x2000);
    }

    #[test]
    fn dedupe_keeps_players_whose_values_differ_in_one_field() {
        // Two players can legitimately look almost identical early in a match;
        // a single differing field still makes them two players.
        let a = rec(&[("food", 70), ("pop", 16)]);
        let b = rec(&[("food", 70), ("pop", 15)]);
        assert_eq!(dedupe_by_field_values(vec![(0x1000, a), (0x2000, b)]).len(), 2);
    }

    #[test]
    fn dedupe_preserves_address_order() {
        let a = rec(&[("food", 1)]);
        let b = rec(&[("food", 2)]);
        let out = dedupe_by_field_values(vec![(0x9000, a), (0x1000, b)]);
        // Order is the caller's; dedupe must not reorder, because slot numbers
        // are assigned from it.
        assert_eq!(out[0].0, 0x9000);
        assert_eq!(out[1].0, 0x1000);
    }
}

#[cfg(test)]
mod gate_tests {
    use super::*;

    /// The gate's policy lives in the BINARY, not in the signature file. A
    /// config supplies the state's address — an offset, which patches move —
    /// and nothing else. These assertions are the boundary: if one of them is
    /// ever relaxed, a config becomes able to show a player their opponent's
    /// economy, which is the single thing this tool must not do.
    #[test]
    fn a_config_may_not_widen_the_gate() {
        // The shipped pairing, and each half alone.
        assert!(states_are_permitted(&[10, 11]));
        assert!(states_are_permitted(&[11]));
        assert!(states_are_permitted(&[10]));

        // Every playing state, alone or smuggled in beside a legitimate one.
        for playing in [7u32, 8, 9] {
            assert!(!states_are_permitted(&[playing]), "state {playing} is PLAYING");
            assert!(
                !states_are_permitted(&[10, 11, playing]),
                "a config must not widen the gate by appending {playing}"
            );
        }
        // Unknown values are refused too: the enum's meaning is per build, and
        // a value nobody has read is not one to trust.
        assert!(!states_are_permitted(&[0]));
        assert!(!states_are_permitted(&[12]));
        // An empty list permits nothing; treat it as a malformed config.
        assert!(!states_are_permitted(&[]));
    }
}
