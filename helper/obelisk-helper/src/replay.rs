//! Per-player APM from the recorded-game command log.
//!
//! The memory route gives a match-wide command total (`cmdprobe`'s
//! `cmdMgr + 0x128`, confirmed four times) but cannot attribute commands to
//! players: they are reachable for under a microsecond, so no poll catches
//! them. The command log has no such problem — it holds every command with its
//! owner, and it cannot miss one.
//!
//! The format is decoded by [jerkeeler/restoration] (MIT), and this is a port
//! of the subset APM needs: the command-log walk. None of the expensive half
//! is here — no XMB lookup tables, no name resolution, no formatting — because
//! counting actions needs a command's **tick, player and type**, nothing else.
//!
//! [jerkeeler/restoration]: https://github.com/jerkeeler/restoration
//!
//! # File shape
//!
//! Verified on this build's own replays rather than taken from the spec:
//!
//! ```text
//! 0        273-byte preamble beginning 07 00 00 00 "RG"
//! +23      u32 command-list count
//! "sv"+2   u32 offset hint for the command log
//! 273      "l33t", then u32 inflated length, then a zlib stream (the header,
//!          player names, map, XMB tables — none of which APM needs)
//! ~4.27M   the zlib stream ENDS, and the command log follows UNCOMPRESSED
//!          to the end of the file
//! ```
//!
//! That last line is what makes live tailing tractable later: the command log
//! is appended in the clear as the match runs, so following it needs no
//! incremental inflate. [`parse`] takes a byte slice and reports where it
//! stopped for exactly that reason.
//!
//! # The walk
//!
//! The log is a sequence of per-tick batches — the simulation runs at 20 Hz,
//! so a batch is 50ms and its index IS the game time. Each batch holds zero or
//! more commands. A command has a fixed, length-prefixed prologue (type,
//! player, selected units, source vectors, pre-argument bytes) followed by a
//! **type-specific payload whose length is not encoded anywhere**. Walking the
//! log therefore requires knowing every command type's payload size, which is
//! what [`payload_len`] is; an unknown type stops the walk rather than
//! guessing, because a wrong length desynchronises the cursor and every
//! command after it is garbage.
//!
//! The batch index is the check that this is working: it must increase by
//! exactly one per batch, all the way to the end. A single wrong payload
//! length breaks that within a few batches, which is why a clean walk to the
//! final batch is worth more than any single value looking plausible.

use std::collections::BTreeSet;

/// The simulation's tick rate. One command batch per tick, so a batch index
/// divided by this is the game time in seconds.
pub const TICKS_PER_SECOND: f64 = 20.0;

/// Batch separator, and the anchor the walk starts from.
const FOOTER: [u8; 4] = [0x19, 0x00, 0x00, 0x00];

/// Command types excluded from **effective** APM, following restoration's
/// choices — these fire in bursts that reflect a held key or a drag rather
/// than a decision, and counting them is most of the difference between an APM
/// figure people trust and one they argue with.
///
/// `setGatherPoint` is the clearest case: it immediately triggers a `task`
/// command as well, so counting both double-counts one action.
const SPAM: [u8; 6] = [
    4,  // setGatherPoint
    16, // resign
    35, // autoScout
    37, // changeControlGroup
    53, // startUnitTransform
    69, // buildWallConnector
];

/// Payload length per command type, in bytes, after the fixed prologue.
///
/// Type 78 is the only variable one and is handled in [`parse_command`].
/// `None` means the type is unknown to this build of the parser — the walk
/// stops there rather than guessing a length.
fn payload_len(kind: u8) -> Option<usize> {
    Some(match kind {
        0 => 44,  // task
        1 => 12,  // research
        2 => 18,  // train
        3 => 52,  // build
        4 => 32,  // setGatherPoint
        7 => 9,   // delete
        9 => 8,   // stop
        12 => 57, // useProtoPower
        13 => 20, // marketBuySell
        14 => 8,  // ungarrison
        16 => 21, // resign
        18 => 12, // unknown
        19 => 25, // tribute
        23 => 18, // finishUnitTransform
        25 => 14, // setUnitStance
        26 => 13, // changeDiplomacy
        34 => 8,  // townBell
        35 => 12, // autoScout
        37 => 13, // changeControlGroup
        38 => 12, // repair
        39 => 12, // unknown
        41 => 45, // taunt
        44 => 16, // cheat
        45 => 20, // cancelQueuedItem
        48 => 16, // setFormation
        53 => 12, // startUnitTransform
        55 => 20, // unknown
        66 => 12, // autoqueue
        67 => 9,  // toggleAutoUnitAbility
        68 => 32, // timeShift
        69 => 36, // buildWallConnector
        71 => 12, // seekShelter
        72 => 16, // prequeueTech
        73 => 8,  // unknown
        75 => 16, // prebuyGodPower
        _ => return None,
    })
}

/// Is this a command type this build knows? Used to sift memory: a byte that
/// is not a registered type is not a command's type byte.
pub fn is_known_type(kind: u8) -> bool {
    kind == 78 || payload_len(kind).is_some()
}

pub fn is_spam(kind: u8) -> bool {
    SPAM.contains(&kind)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Command {
    /// The batch index this command arrived in — game time at 20 Hz.
    pub tick: u32,
    pub player: u8,
    pub kind: u8,
}

impl Command {
    pub fn secs(&self) -> f64 {
        self.tick as f64 / TICKS_PER_SECOND
    }
}

/// Why the walk stopped. A live recording being tailed ends `Truncated` at its
/// current tail, which is normal and not an error; a finished replay ends
/// `Complete`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Stop {
    /// Every batch the header promised was read.
    Complete,
    /// Ran out of bytes mid-batch — the expected end of a growing file.
    Truncated,
    /// The walk desynchronised. The cursor is not trustworthy past this point
    /// and neither is anything parsed after it.
    Desync(String),
}

pub struct Replay {
    pub commands: Vec<Command>,
    /// Batches actually read, which is the game's length in ticks.
    pub ticks: u32,
    /// Batches the header said to expect.
    pub expected_ticks: u32,
    /// Byte offset the walk reached, so a growing file can resume from it.
    pub next_offset: usize,
    pub stop: Stop,
}

impl Replay {
    pub fn duration_secs(&self) -> f64 {
        self.ticks as f64 / TICKS_PER_SECOND
    }

    /// Player numbers that issued at least one command.
    pub fn players(&self) -> Vec<u8> {
        self.commands.iter().map(|c| c.player).collect::<BTreeSet<_>>().into_iter().collect()
    }

    /// Actions per minute for one player over the whole match.
    ///
    /// `effective` drops the spam types. A match shorter than a second reports
    /// `None` rather than a number divided by almost zero — early-game APM is
    /// meaningless and an overlay showing 4000 would be worse than a blank.
    pub fn apm(&self, player: u8, effective: bool) -> Option<f64> {
        self.apm_window(player, self.duration_secs(), self.duration_secs(), effective)
    }

    /// Actions per minute for one player over the `window` seconds ending at
    /// `at_secs` — what a live bar shows.
    ///
    /// The window is clamped to the match so far, so the first minute reports
    /// the rate over the time actually elapsed instead of dividing a handful of
    /// commands by a full minute and reading low.
    pub fn apm_window(
        &self,
        player: u8,
        at_secs: f64,
        window: f64,
        effective: bool,
    ) -> Option<f64> {
        let span = window.min(at_secs);
        if span < 1.0 {
            return None;
        }
        let from = at_secs - span;
        // Half-open `(from, at]` so consecutive rolling windows never count a
        // command twice — except at the match start, where tick 0 is a real
        // command and there is no earlier window for it to belong to.
        let from_start = from <= 0.0;
        let n = self
            .commands
            .iter()
            .filter(|c| c.player == player)
            .filter(|c| !effective || !is_spam(c.kind))
            .filter(|c| {
                let t = c.secs();
                (if from_start { t >= from } else { t > from }) && t <= at_secs
            })
            .count();
        Some(n as f64 / (span / 60.0))
    }
}

fn u16_at(b: &[u8], off: usize) -> Option<u16> {
    b.get(off..off + 2).map(|s| u16::from_le_bytes(s.try_into().unwrap()))
}

fn u32_at(b: &[u8], off: usize) -> Option<u32> {
    b.get(off..off + 4).map(|s| u32::from_le_bytes(s.try_into().unwrap()))
}

/// One command: fixed prologue, then a type-specific payload skipped by table.
fn parse_command(b: &[u8], mut off: usize, tick: u32) -> Result<(Command, usize), Stop> {
    let kind = *b.get(off + 1).ok_or(Stop::Truncated)?;
    let ten = off;
    off += 10;
    // Type 14 carries twelve more bytes here than everything else.
    off += if kind == 14 { 20 } else { 8 };

    let three = u32_at(b, off).ok_or(Stop::Truncated)?;
    off += 4;
    if three != 3 {
        return Err(Stop::Desync(format!("expected 3 before type {kind}, got {three}")));
    }

    let player;
    if kind == 19 {
        // Tribute names its player back in the prologue instead.
        player = *b.get(ten + 7).ok_or(Stop::Truncated)?;
        off += 4;
    } else {
        let one = u16_at(b, off).ok_or(Stop::Truncated)?;
        if one != 1 {
            return Err(Stop::Desync(format!("expected 1 in type {kind}, got {one}")));
        }
        off += 4;
        let raw = u16_at(b, off).ok_or(Stop::Truncated)?;
        if raw > 12 {
            return Err(Stop::Desync(format!("player id {raw} out of range")));
        }
        player = raw as u8;
        off += 4;
    }
    off += 4;

    let units = u16_at(b, off).ok_or(Stop::Truncated)? as usize;
    off += 4 + units * 4;
    let vectors = u16_at(b, off).ok_or(Stop::Truncated)? as usize;
    off += 4 + vectors * 12;
    let pre = 13 + u16_at(b, off).ok_or(Stop::Truncated)? as usize;
    off += 4 + pre;

    let len = match kind {
        // The one variable-length type: a count at +0xC of trailing dwords.
        78 => 16 + u32_at(b, off + 12).ok_or(Stop::Truncated)? as usize * 4,
        _ => payload_len(kind)
            .ok_or_else(|| Stop::Desync(format!("no payload length for command type {kind}")))?,
    };
    let end = off + len;
    if end > b.len() {
        return Err(Stop::Truncated);
    }
    Ok((Command { tick, player, kind }, end))
}

/// Skip the batch separator, whose length is itself encoded in it.
fn footer_end(b: &[u8], mut off: usize) -> Result<usize, Stop> {
    let extra = *b.get(off).ok_or(Stop::Truncated)? as usize;
    off += 1 + extra;
    let unk = *b.get(off).ok_or(Stop::Truncated)?;
    off += 1;
    match unk {
        0 => off += 8,
        1 => {}
        _ => return Err(Stop::Desync(format!("footer marker {unk} is neither 0 nor 1"))),
    }
    let quarter = u16_at(b, off).ok_or(Stop::Truncated)? as usize;
    off += 4;
    Ok(off + 4 * quarter)
}

/// One tick's batch. The leading bitmask says which optional sections follow.
fn parse_batch(b: &[u8], mut off: usize, tick: u32) -> Result<(u32, Vec<Command>, usize), Stop> {
    let entry_type = u32_at(b, off).ok_or(Stop::Truncated)?;
    off += 5;
    if entry_type & 225 != entry_type {
        return Err(Stop::Desync(format!("batch type {entry_type} has bits outside the mask")));
    }
    if entry_type & 96 == 96 {
        return Err(Stop::Desync("batch type claims both count widths".into()));
    }
    off += if entry_type & 1 == 0 { 4 } else { 1 };

    let mut cmds = Vec::new();
    if entry_type & 96 != 0 {
        let n = if entry_type & 32 != 0 {
            let v = *b.get(off).ok_or(Stop::Truncated)? as usize;
            off += 1;
            v
        } else {
            let v = u32_at(b, off).ok_or(Stop::Truncated)? as usize;
            off += 4;
            v
        };
        for _ in 0..n {
            let (cmd, end) = parse_command(b, off, tick)?;
            cmds.push(cmd);
            off = end;
        }
    }
    // The selected-unit list: skipped, since APM counts commands, not what
    // they were aimed at.
    if entry_type & 128 != 0 {
        let n = *b.get(off).ok_or(Stop::Truncated)? as usize;
        off += 1 + n * 4;
    }

    off = footer_end(b, off)?;
    let idx = u32_at(b, off).ok_or(Stop::Truncated)?;
    off += 4;
    match b.get(off) {
        None => return Err(Stop::Truncated),
        Some(0) => {}
        Some(v) => return Err(Stop::Desync(format!("batch terminator is {v}, not 0"))),
    }
    Ok((idx, cmds, off + 1))
}

/// Find where the command log begins: a hint near the `sv` token, then the
/// first batch separator at or after it, backed up over the batch header.
pub fn command_log_start(b: &[u8]) -> Option<usize> {
    let sv = b.windows(2).position(|w| w == [0x73, 0x76])?;
    let hint = u32_at(b, sv + 2)? as usize;
    let at = b.get(hint..)?.windows(4).position(|w| w == FOOTER)? + hint;
    at.checked_sub(19)
}

/// Batches the file's header says to expect.
pub fn expected_batches(b: &[u8]) -> Option<u32> {
    u32_at(b, 23)
}

/// The same count, read from a file without loading it.
///
/// Four bytes near the front, so a follower can ask "is there more?" every
/// poll without touching the megabytes behind them.
pub fn expected_batches_at(path: &std::path::Path) -> Option<u32> {
    use std::io::Read;
    let mut f = std::fs::File::open(path).ok()?;
    let mut head = [0u8; 27];
    f.read_exact(&mut head).ok()?;
    expected_batches(&head)
}

/// Walk the command log.
///
/// Stops at the first sign of trouble rather than continuing: past a
/// desynchronised cursor every field is misread, and a parser that keeps going
/// produces confident nonsense. A truncated tail is not trouble — it is what a
/// recording still being written looks like.
pub fn parse(b: &[u8]) -> Result<Replay, String> {
    let expected_ticks = expected_batches(b).ok_or("file is too short to hold a header")?;
    let mut off = command_log_start(b).ok_or("no command log found")?;

    let mut commands = Vec::new();
    let mut ticks = 0u32;
    let mut stop = Stop::Complete;

    for i in 1..=expected_ticks {
        match parse_batch(b, off, i) {
            Ok((idx, mut cmds, end)) => {
                if idx != i {
                    stop = Stop::Desync(format!("batch index {idx} where {i} was due"));
                    break;
                }
                commands.append(&mut cmds);
                ticks = idx;
                off = end;
            }
            Err(e) => {
                stop = e;
                break;
            }
        }
    }

    Ok(Replay { commands, ticks, expected_ticks, next_offset: off, stop })
}

/// Try to find a command log inside an arbitrary block of bytes.
///
/// The recording is not written to disk while a match runs, so if it exists at
/// all it is a buffer in the process — and a buffer holding this format is
/// recognisable by the only property that is hard to fake: **batches whose
/// indices run consecutively**. Random bytes produce a batch or two by
/// accident; they do not produce fifty in a row that count 1, 2, 3.
///
/// Returns the offset of the first batch and how many walked, for the
/// candidate that walked furthest.
pub fn find_log(b: &[u8], min_batches: usize, max_candidates: usize) -> Option<(usize, usize)> {
    let mut best: Option<(usize, usize)> = None;
    let mut tried = 0usize;
    let mut from = 0usize;

    while tried < max_candidates {
        let Some(rel) = b.get(from..).and_then(|s| s.windows(4).position(|w| w == FOOTER)) else {
            break;
        };
        let at = from + rel;
        from = at + 4;
        let Some(start) = at.checked_sub(19) else { continue };
        tried += 1;

        // Walk without knowing the expected count: the sequence itself is the
        // evidence, so follow it until it stops making sense.
        let mut off = start;
        let mut n = 0usize;
        let mut expect: Option<u32> = None;
        loop {
            match parse_batch(b, off, expect.unwrap_or(1)) {
                Ok((idx, _, end)) => {
                    if let Some(want) = expect {
                        if idx != want {
                            break;
                        }
                    }
                    expect = Some(idx + 1);
                    off = end;
                    n += 1;
                }
                Err(_) => break,
            }
        }
        if n >= min_batches && best.is_none_or(|(_, bn)| n > bn) {
            best = Some((start, n));
        }
    }
    best
}

/// The result of continuing a walk into freshly appended bytes.
pub struct Tail {
    pub commands: Vec<Command>,
    /// Bytes of the slice consumed by whole batches. The caller adds this to
    /// its absolute file offset; the remainder is a partial batch that will be
    /// complete once more of the file is written.
    pub consumed: usize,
    /// Index of the last batch read, or the caller's `expect` minus one if
    /// none were.
    pub last_tick: u32,
    pub stop: Stop,
}

/// Continue a walk at a byte boundary, expecting batch `expect` next.
///
/// This is what makes following a match affordable: the recording of a long
/// game is megabytes, and re-reading it every poll to learn about the last
/// fifty milliseconds would be absurd. Only the newly written tail is read,
/// and only whole batches are consumed — a batch cut in half by the end of the
/// file is left for the next poll rather than guessed at.
pub fn parse_tail(b: &[u8], expect: u32) -> Tail {
    let mut commands = Vec::new();
    let mut off = 0usize;
    let mut tick = expect;
    let mut consumed = 0usize;
    let stop = loop {
        match parse_batch(b, off, tick) {
            Ok((idx, mut cmds, end)) => {
                if idx != tick {
                    break Stop::Desync(format!("batch index {idx} where {tick} was due"));
                }
                commands.append(&mut cmds);
                off = end;
                consumed = end;
                tick += 1;
            }
            Err(e) => break e,
        }
    };
    Tail { commands, consumed, last_tick: tick.saturating_sub(1), stop }
}

pub fn parse_file(path: &str) -> Result<Replay, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("cannot read {path}: {e}"))?;
    parse(&bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn replay(commands: Vec<Command>, ticks: u32) -> Replay {
        Replay {
            commands,
            ticks,
            expected_ticks: ticks,
            next_offset: 0,
            stop: Stop::Complete,
        }
    }

    fn cmd(tick: u32, player: u8, kind: u8) -> Command {
        Command { tick, player, kind }
    }

    #[test]
    fn a_tick_is_a_twentieth_of_a_second() {
        assert_eq!(cmd(20, 1, 0).secs(), 1.0);
        assert_eq!(cmd(1200, 1, 0).secs(), 60.0);
    }

    #[test]
    fn effective_apm_drops_the_spam_types() {
        // Ten real actions and ten auto-scout events over one minute.
        let mut cs = Vec::new();
        for i in 0..10 {
            cs.push(cmd(i * 100, 1, 0));
            cs.push(cmd(i * 100, 1, 35));
        }
        let r = replay(cs, 1200);
        assert_eq!(r.apm(1, false), Some(20.0));
        assert_eq!(r.apm(1, true), Some(10.0));
    }

    #[test]
    fn control_groups_and_gather_points_are_spam_but_training_is_not() {
        assert!(is_spam(4) && is_spam(37) && is_spam(35));
        assert!(!is_spam(0) && !is_spam(2) && !is_spam(3));
    }

    #[test]
    fn a_command_on_the_first_tick_still_counts() {
        // Half-open windows would drop it, and there is no earlier window for
        // it to have been counted in.
        let r = replay(vec![cmd(0, 1, 0)], 1200);
        assert_eq!(r.apm(1, false), Some(1.0));
    }

    #[test]
    fn consecutive_rolling_windows_never_double_count() {
        // One command exactly on the boundary belongs to the earlier window.
        let r = replay(vec![cmd(1200, 1, 0)], 2400);
        assert_eq!(r.apm_window(1, 60.0, 60.0, false), Some(1.0));
        assert_eq!(r.apm_window(1, 120.0, 60.0, false), Some(0.0));
    }

    #[test]
    fn a_window_counts_only_what_falls_inside_it() {
        // One command a second for two minutes; the last minute holds 60.
        let cs = (1..=120).map(|s| cmd(s * 20, 1, 0)).collect();
        let r = replay(cs, 2400);
        assert_eq!(r.apm_window(1, 120.0, 60.0, false), Some(60.0));
    }

    #[test]
    fn an_early_window_is_clamped_to_the_match_so_far() {
        // Ten actions in the first ten seconds is 60 APM, not 10: dividing by a
        // full minute that has not happened yet would read low.
        let cs = (1..=10).map(|s| cmd(s * 20, 1, 0)).collect();
        let r = replay(cs, 200);
        assert_eq!(r.apm_window(1, 10.0, 60.0, false), Some(60.0));
    }

    #[test]
    fn too_short_a_span_reports_nothing_rather_than_a_huge_number() {
        let r = replay(vec![cmd(1, 1, 0)], 2);
        assert_eq!(r.apm_window(1, 0.1, 60.0, false), None);
    }

    #[test]
    fn players_are_listed_once_each_in_order() {
        let r = replay(vec![cmd(1, 2, 0), cmd(2, 1, 0), cmd(3, 2, 0)], 3);
        assert_eq!(r.players(), vec![1, 2]);
    }

    #[test]
    fn every_registered_command_type_has_a_length() {
        // The walk desynchronises on a missing length, so this is the guard
        // that keeps the table complete as types are added.
        for kind in [0u8, 1, 2, 3, 4, 7, 9, 12, 13, 14, 16, 18, 19, 23, 25, 26, 34, 35, 37,
                     38, 39, 41, 44, 45, 48, 53, 55, 66, 67, 68, 69, 71, 72, 73, 75] {
            assert!(payload_len(kind).is_some(), "no payload length for type {kind}");
        }
        // 78 is deliberately absent: it is variable and handled by the parser.
        assert!(payload_len(78).is_none());
    }

    #[test]
    fn a_truncated_file_is_not_an_error() {
        // What a recording still being written looks like.
        assert!(matches!(parse_command(&[0u8; 4], 0, 1), Err(Stop::Truncated)));
    }

    #[test]
    fn garbage_reports_no_command_log_rather_than_parsing_it() {
        assert!(parse(&[0u8; 64]).is_err());
    }
}
