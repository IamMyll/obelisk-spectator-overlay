//! Per-player APM for the overlay, followed live from the recording.
//!
//! The game writes a recording of whatever it is showing — a match being
//! observed, or a replay being watched — and that file carries every command
//! with the player who issued it. `replay.rs` reads the format; this follows
//! the file as it grows and keeps the running figures the bar shows.
//!
//! Everything the memory side could not do, this does trivially. Commands in
//! memory are reachable for under a microsecond, so no poll catches them; in
//! the file they are permanent. The cost is a file read per poll of only the
//! bytes that appeared since the last one.
//!
//! # Which file
//!
//! Observing writes to the **system** temp folder while the match runs and
//! renames the file into the user's replays folder at the end; watching a
//! replay reads a finished file the game's log names. Both are handled, the
//! in-progress recording first, because during a live cast it is the only one
//! that exists.
//!
//! # What the bar shows
//!
//! **Match-average eAPM**, not a rolling window. It is the figure players know
//! their own number for and the one post-game screens quote, so it is what a
//! caster can compare against; a trailing minute swings hard enough during a
//! fight to be unreadable on a broadcast. `Replay::apm_window` is there for a
//! rolling reading if that is ever wanted.
//!
//! "Effective" drops the six command types restoration classes as spam — held
//! keys and drags rather than decisions — which is most of the difference
//! between a number people trust and one they argue with.

#![cfg(windows)]

use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use crate::replay::{self, Command, Stop, TICKS_PER_SECOND};
use crate::replaypath;

/// Never read more than this from the file in one poll. A long match's first
/// poll would otherwise read the whole file in the middle of the game loop;
/// the rest arrives on the next poll a fraction of a second later.
const MAX_TAIL: usize = 8 * 1024 * 1024;

/// Below this the figure is not published at all. A match a few seconds old
/// divides a handful of commands by almost no time and produces a number in
/// the hundreds, which is worse than a blank.
const MIN_SECONDS: f64 = 20.0;

pub struct ApmFeed {
    path: Option<PathBuf>,
    /// Absolute offset of the next unread byte.
    offset: u64,
    /// Batch index expected next.
    next_tick: u32,
    /// Every command seen so far. A long match holds a few thousand, six bytes
    /// each — small enough that keeping them all is simpler than bucketing,
    /// and it leaves the door open to a rolling window later.
    commands: Vec<Command>,
    last_tick: u32,
    /// Set when the walk desynchronised. The figures stop updating rather than
    /// drifting: past a bad cursor every command is misattributed, and a
    /// wrong APM on a broadcast is worse than none.
    desynced: Option<String>,
}

impl Default for ApmFeed {
    fn default() -> Self {
        Self::new()
    }
}

impl ApmFeed {
    pub fn new() -> Self {
        Self {
            path: None,
            offset: 0,
            next_tick: 1,
            commands: Vec::new(),
            last_tick: 0,
            desynced: None,
        }
    }

    /// Recordings worth trying, best first.
    ///
    /// Both routes are returned rather than just the first that names a file,
    /// because naming one is not the same as it being readable. A recording
    /// the game has created but not yet written a command log into parses to
    /// nothing, and preferring it unconditionally would sit on a dead file
    /// while a perfectly good replay went unread — which is precisely how APM
    /// worked for live matches and not for replays.
    fn candidates() -> Vec<PathBuf> {
        let mut out = Vec::new();
        if let Some(p) = replaypath::live_recording() {
            out.push(p);
        }
        if let Some(p) = replaypath::from_log().ok().and_then(|f| f.replay) {
            if !out.contains(&p) {
                out.push(p);
            }
        }
        out
    }

    /// Has this file yielded anything? The cursor only leaves zero once a
    /// batch has been read, so it doubles as "is this recording readable".
    fn productive(&self) -> bool {
        self.offset > 0
    }

    fn reset(&mut self, path: Option<PathBuf>) {
        self.path = path;
        self.offset = 0;
        self.next_tick = 1;
        self.commands.clear();
        self.last_tick = 0;
        self.desynced = None;
    }

    /// Read whatever has been appended and fold it in.
    ///
    /// Cheap to call often and safe to call when nothing is happening: with no
    /// match running it finds no file and does nothing.
    pub fn poll(&mut self) {
        let candidates = Self::candidates();
        if candidates.is_empty() {
            self.reset(None);
            return;
        }

        // Stay on the current file while it is still offered and still
        // yielding: switching would throw away the match's history, and a
        // different file means a different match — including the moment an
        // observed game ends and its recording is renamed out of the temp
        // folder.
        if let Some(current) = self.path.clone() {
            if candidates.contains(&current) && self.productive() {
                self.follow(&current);
                return;
            }
        }

        // Otherwise try each in turn and keep the first that actually reads.
        for candidate in candidates {
            if self.path.as_ref() != Some(&candidate) {
                self.reset(Some(candidate.clone()));
            }
            self.follow(&candidate);
            if self.productive() {
                return;
            }
        }
    }

    /// Read whatever has been appended to one known file.
    ///
    /// Split from [`Self::poll`] so that locating a recording and following
    /// one are separable: the locating half depends on a match being under way
    /// on this machine, and this half can then be exercised against any
    /// recording that exists.
    fn follow(&mut self, path: &std::path::Path) {
        if self.desynced.is_some() {
            return;
        }

        let Ok(len) = std::fs::metadata(path).map(|m| m.len()) else { return };
        if len < self.offset {
            // The file shrank: the same name reused for a new match.
            self.reset(Some(path.to_path_buf()));
        }

        if self.offset == 0 {
            // First sight of this file. The command log starts partway in,
            // after a compressed header whose size is not known in advance, so
            // the opening walk is a full parse; every poll after this one
            // reads only the tail.
            let Ok(bytes) = std::fs::read(path) else { return };
            let Ok(r) = replay::parse(&bytes) else { return };
            if let Stop::Desync(why) = &r.stop {
                self.desynced = Some(why.clone());
                return;
            }
            self.commands = r.commands;
            self.last_tick = r.ticks;
            self.next_tick = r.ticks + 1;
            self.offset = r.next_offset as u64;
            return;
        }

        if len <= self.offset {
            return;
        }

        // A recording does not end at its last batch: a finished one carries a
        // trailing section after the command log — 155 KB of it on a 5 MB
        // replay. Reading past the batches the header promises therefore hands
        // `parse_tail` bytes that are not a batch and never will be, so the
        // stop condition has to come from the header's own count rather than
        // from the end of the file. Re-read per poll because the count GROWS
        // while a match is being recorded.
        if let Some(expected) = replay::expected_batches_at(path) {
            if self.next_tick > expected {
                return;
            }
        }

        let want = ((len - self.offset) as usize).min(MAX_TAIL);
        let mut buf = vec![0u8; want];
        let Ok(mut f) = std::fs::File::open(path) else { return };
        if f.seek(SeekFrom::Start(self.offset)).is_err() {
            return;
        }
        if f.read_exact(&mut buf).is_err() {
            return;
        }

        // A tail that will not parse is never fatal here, unlike the opening
        // walk. The bytes after the last whole batch are either a batch still
        // being written or the file's trailing section, and neither is a
        // reason to condemn a cursor that has been correct all match. Whatever
        // parsed is taken; anything else waits. A cursor that really had gone
        // wrong would simply stop consuming, which stalls the figures instead
        // of corrupting them — the safe direction.
        let tail = replay::parse_tail(&buf, self.next_tick);
        if tail.consumed == 0 {
            return;
        }
        self.commands.extend_from_slice(&tail.commands);
        self.offset += tail.consumed as u64;
        self.last_tick = tail.last_tick;
        self.next_tick = tail.last_tick + 1;
    }

    pub fn seconds(&self) -> f64 {
        self.last_tick as f64 / TICKS_PER_SECOND
    }

    /// The file being followed, for diagnostics — "which recording is this
    /// reading?" is the first question when a figure fails to appear, and it
    /// cannot be answered from the outside.
    pub fn path(&self) -> Option<&std::path::Path> {
        self.path.as_deref()
    }

    /// Commands read so far, all players, spam included. A count of zero with
    /// a file being followed separates "found nothing to read" from "found no
    /// file", which look identical on the bar.
    pub fn command_count(&self) -> usize {
        self.commands.len()
    }

    pub fn is_following(&self) -> bool {
        self.path.is_some() && self.desynced.is_none()
    }

    pub fn desync_reason(&self) -> Option<&str> {
        self.desynced.as_deref()
    }

    /// How far into the match the figures should count, and divide by.
    ///
    /// **This is the whole difference between a live match and a replay.**
    /// Live, the recording only contains what has already happened, so the
    /// file's own length is the elapsed time. A replay's recording is complete
    /// from the first read — the rest of the match is already in it — so
    /// counting the whole file reports the final numbers from the opening
    /// seconds, and a cumulative count that never moves differentiates to a
    /// flat zero on the chart.
    ///
    /// The match clock settles it: count only what has happened by the moment
    /// being shown. With no clock, fall back to the file, which is right for
    /// live and merely premature for a replay.
    fn horizon(&self, match_time_sec: Option<f64>) -> f64 {
        match match_time_sec {
            Some(t) if t > 0.0 => t,
            _ => self.seconds(),
        }
    }

    fn count_upto(&self, player: u32, horizon: f64) -> usize {
        self.commands
            .iter()
            .filter(|c| c.player as u32 == player && !replay::is_spam(c.kind))
            .filter(|c| c.secs() <= horizon)
            .count()
    }

    /// Match-average effective APM for one player as of `match_time_sec`, or
    /// `None` while the match is too young for the figure to mean anything.
    ///
    /// A player who has issued nothing reports `0.0`, not `None`: zero is a
    /// real and interesting reading once a match is under way, and hiding it
    /// would make an idle player look like a broken readout.
    pub fn eapm(&self, player: u32, match_time_sec: Option<f64>) -> Option<f64> {
        let secs = self.horizon(match_time_sec);
        if secs < MIN_SECONDS {
            return None;
        }
        Some(self.count_upto(player, secs) as f64 / (secs / 60.0))
    }

    /// Cumulative effective actions for one player as of `match_time_sec`.
    ///
    /// Published from the first command rather than waiting out
    /// [`MIN_SECONDS`] like [`Self::eapm`]: a count is meaningful immediately,
    /// and it is the average that needs a divisor big enough to trust.
    ///
    /// Bounded by the same horizon, which is what lets the chart work on a
    /// replay: the series has to GROW as playback advances for its derivative
    /// to mean anything, and the whole-file count never moves.
    pub fn actions(&self, player: u32, match_time_sec: Option<f64>) -> u32 {
        self.count_upto(player, self.horizon(match_time_sec)) as u32
    }

    /// Every player the recording has seen act, so a caller can tell "no
    /// commands yet" from "this slot is not in this match".
    pub fn players(&self) -> Vec<u32> {
        let mut v: Vec<u32> = self.commands.iter().map(|c| c.player as u32).collect();
        v.sort_unstable();
        v.dedup();
        v
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(commands: Vec<Command>, last_tick: u32) -> ApmFeed {
        ApmFeed {
            path: Some(PathBuf::from("x")),
            offset: 1,
            next_tick: last_tick + 1,
            commands,
            last_tick,
            desynced: None,
        }
    }

    fn cmd(tick: u32, player: u8, kind: u8) -> Command {
        Command { tick, player, kind }
    }

    #[test]
    fn a_young_match_publishes_nothing() {
        // Ten commands in the first five seconds is 120 APM, which is an
        // artefact of the divisor rather than a reading.
        let cs = (1..=10).map(|i| cmd(i * 10, 1, 0)).collect();
        assert_eq!(feed(cs, 100).eapm(1, None), None);
    }

    #[test]
    fn match_average_is_commands_over_minutes() {
        // 60 commands over exactly one minute.
        let cs = (1..=60).map(|i| cmd(i * 20, 1, 0)).collect();
        assert_eq!(feed(cs, 1200).eapm(1, None), Some(60.0));
    }

    #[test]
    fn spam_types_do_not_count() {
        let mut cs: Vec<Command> = (1..=30).map(|i| cmd(i * 20, 1, 0)).collect();
        cs.extend((1..=30).map(|i| cmd(i * 20, 1, 35)));
        assert_eq!(feed(cs, 1200).eapm(1, None), Some(30.0));
    }

    #[test]
    fn an_idle_player_reads_zero_not_absent() {
        // Zero is a real reading once a match is running; None would look
        // like a broken readout rather than a quiet player.
        let cs = (1..=60).map(|i| cmd(i * 20, 1, 0)).collect();
        assert_eq!(feed(cs, 1200).eapm(2, None), Some(0.0));
    }

    /// Any finished replay on this machine, for the continuity test below.
    /// Skips rather than fails when there is none: the same rule the live
    /// memory test follows, since a fixture cannot be committed for a format
    /// that changes with the game.
    fn some_replay_path() -> Option<PathBuf> {
        let root = replaypath::game_user_root()?;
        for account in std::fs::read_dir(&root).ok()?.flatten() {
            let dir = account.path().join("replays");
            let Ok(entries) = std::fs::read_dir(&dir) else { continue };
            for e in entries.flatten() {
                let p = e.path();
                if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("mythrec")) {
                    return Some(p);
                }
            }
        }
        None
    }

    fn some_replay() -> Option<Vec<u8>> {
        std::fs::read(some_replay_path()?).ok()
    }

    #[test]
    fn an_unreadable_candidate_does_not_block_a_good_one() {
        // The live-vs-replay bug in miniature: the preferred file parses to
        // nothing, so the feed must move on rather than sit on it.
        let Some(good) = some_replay_path() else {
            eprintln!("no .mythrec on this machine — skipping");
            return;
        };
        let dud = std::env::temp_dir().join("obelisk-apmfeed-dud.mythrec");
        std::fs::write(&dud, b"not a recording").expect("write dud");

        let mut feed = ApmFeed::new();
        for candidate in [dud.clone(), good.clone()] {
            if feed.path.as_ref() != Some(&candidate) {
                feed.reset(Some(candidate.clone()));
            }
            feed.follow(&candidate);
            if feed.productive() {
                break;
            }
        }
        let _ = std::fs::remove_file(&dud);

        assert_eq!(feed.path(), Some(good.as_path()), "settled on the wrong file");
        assert!(feed.productive());
        assert!(!feed.players().is_empty());
    }

    #[test]
    fn following_a_real_file_produces_figures_and_then_settles() {
        // The arithmetic tests above use synthetic commands; this drives the
        // actual IO path — locate, full first parse, then a second poll that
        // must find nothing new and change nothing.
        let Some(path) = some_replay_path() else {
            eprintln!("no .mythrec on this machine — skipping");
            return;
        };
        let mut feed = ApmFeed::new();
        feed.reset(Some(path.clone()));
        feed.follow(&path);

        assert!(feed.is_following(), "desynced: {:?}", feed.desync_reason());
        assert!(feed.seconds() > 60.0, "a finished replay should be minutes long");
        let players = feed.players();
        assert!(!players.is_empty(), "no player issued a command");
        for p in &players {
            let e = feed.eapm(*p, None).expect("a minutes-long match publishes a figure");
            assert!(e > 0.0 && e < 1000.0, "player {p} eAPM {e} is not a plausible figure");
            assert!(feed.actions(*p, None) > 0);
        }

        // A finished file has no tail: polling again must be a no-op rather
        // than re-reading and double-counting, which is the failure that would
        // make a live figure climb without anyone doing anything.
        let before: Vec<u32> = players.iter().map(|p| feed.actions(*p, None)).collect();
        let offset = feed.offset;
        for _ in 0..3 {
            feed.follow(&path);
        }
        let after: Vec<u32> = players.iter().map(|p| feed.actions(*p, None)).collect();
        assert_eq!(before, after, "a later poll double-counted");
        assert_eq!(offset, feed.offset, "a later poll moved the cursor");
        // The one this test used to miss. A finished recording carries a
        // trailing section after its last batch, and reading into it made the
        // feed condemn itself — the cursor never moved, so checking only the
        // cursor and the counts passed while APM silently stopped after the
        // very first poll.
        assert!(feed.is_following(), "later polls desynced: {:?}", feed.desync_reason());
        for p in &players {
            assert!(feed.eapm(*p, None).is_some(), "player {p} lost its figure");
        }
    }

    #[test]
    fn resuming_midway_reads_the_same_commands_as_one_pass() {
        // The whole point of following a live match is that a walk can stop at
        // a byte boundary and continue later. If resumption drifted by even
        // one batch every command after it would be misattributed, so this
        // checks a real recording read in two pieces against the same
        // recording read in one.
        let Some(bytes) = some_replay() else {
            eprintln!("no .mythrec on this machine — skipping");
            return;
        };
        let whole = replay::parse(&bytes).expect("parse");
        assert!(whole.commands.len() > 10, "replay has too few commands to be a test");

        let start = replay::command_log_start(&bytes).expect("command log");
        // Walk a prefix, then resume from exactly where it stopped.
        let cut = start + (whole.next_offset - start) / 2;
        let first = replay::parse_tail(&bytes[start..cut], 1);
        assert!(first.consumed > 0, "prefix yielded no batches");
        let resumed = replay::parse_tail(&bytes[start + first.consumed..], first.last_tick + 1);

        let mut both = first.commands;
        both.extend(resumed.commands);
        assert_eq!(both.len(), whole.commands.len(), "resumed walk lost or gained commands");
        assert_eq!(both, whole.commands, "resumed walk read different commands");
    }

    #[test]
    fn a_replay_counts_only_what_has_been_played_so_far() {
        // The live-vs-replay bug. A replay's recording holds the whole match
        // from the first read, so without a horizon the bar shows the final
        // average during the opening minute and the chart's cumulative series
        // never moves — differentiating to a flat zero.
        // 120 commands spread evenly over two minutes.
        let cs: Vec<Command> = (1..=120).map(|i| cmd(i * 20, 1, 0)).collect();
        let f = feed(cs, 2400);

        // One minute in: half the commands, over one minute.
        assert_eq!(f.actions(1, Some(60.0)), 60);
        assert_eq!(f.eapm(1, Some(60.0)), Some(60.0));
        // Two minutes in: all of them, still 60/min.
        assert_eq!(f.actions(1, Some(120.0)), 120);
        assert_eq!(f.eapm(1, Some(120.0)), Some(60.0));
        // The count must GROW between those two moments, or the chart has
        // nothing to differentiate.
        assert!(f.actions(1, Some(120.0)) > f.actions(1, Some(60.0)));
    }

    #[test]
    fn without_a_clock_the_file_itself_is_the_horizon() {
        // Which is right for a live match, where the recording only holds what
        // has already happened.
        let cs: Vec<Command> = (1..=60).map(|i| cmd(i * 20, 1, 0)).collect();
        assert_eq!(feed(cs, 1200).eapm(1, None), Some(60.0));
    }

    #[test]
    fn players_lists_only_those_that_acted() {
        let f = feed(vec![cmd(20, 2, 0), cmd(40, 1, 0), cmd(60, 2, 0)], 1200);
        assert_eq!(f.players(), vec![1, 2]);
    }

    #[test]
    fn a_desync_stops_the_feed_rather_than_reporting_on() {
        let mut f = feed((1..=60).map(|i| cmd(i * 20, 1, 0)).collect(), 1200);
        assert!(f.is_following());
        f.desynced = Some("bad batch".into());
        assert!(!f.is_following());
        assert_eq!(f.desync_reason(), Some("bad batch"));
    }
}
