//! Which `.mythrec` is the game playing?
//!
//! `replay.rs` turns a recorded game into per-player APM, but an overlay in
//! observer state 11 has to know *which file* is on screen before it can parse
//! anything. The three ways to answer that are the path held in the game's own
//! memory, the process's open file handles, and the newest file in the replays
//! folder. Only the first is actually correct — the newest file is wrong
//! exactly when a caster has been downloading replays before a broadcast, and
//! handle enumeration is heavier machinery than anything else here uses.
//!
//! This finds it the way every other route in this project was found: sweep
//! for the string, then look for a stable way back to it.
//!
//! The game stores paths as UTF-16LE, so the needle is `.mythrec` with a zero
//! byte between every character. A sweep turns up several hits — the replay
//! browser's list, the shell's recent-files cache, whatever the last dialog
//! touched — so this reports **all** of them with their addresses rather than
//! guessing which is live. Deciding between them is the caller's job, and the
//! honest input to that decision is the whole list.

//! # The log beats the sweep
//!
//! The memory sweep below works and found the loaded replay on its first live
//! run. It is no longer the recommended route, because the game **writes the
//! answer to a text file**: `MythLog.txt` carries a `Loading game file:` line
//! naming every scenario and replay as it loads. Reading that needs no sweep,
//! no pointer chain, and — unlike every offset in this project — nothing that a
//! game patch can move. The sweep is kept as the fallback for a build that
//! stops logging, and because it is what proved the log's answer was right.

#![cfg(windows)]

use std::path::{Path, PathBuf};

use crate::memsource::{MemSource, CHUNK};

/// The line the game logs as it opens a scenario or a replay.
const LOADING: &str = "Loading game file: ";

/// The **last** file the game logged itself loading, whatever its extension.
///
/// Deliberately not "the last `.mythrec`": once the user leaves a replay the
/// menu loads a `.mythscn` background, and reporting the stale replay then
/// would put APM on a bar for a match nobody is watching. The caller decides
/// what a non-replay answer means.
pub fn last_loaded_in(log: &str) -> Option<&str> {
    log.lines()
        .filter_map(|l| l.split_once(LOADING))
        .map(|(_, rest)| rest.trim())
        .filter(|s| !s.is_empty())
        .next_back()
}

/// `%USERPROFILE%\Games\Age of Mythology Retold`, where the game keeps logs,
/// replays and per-account data.
pub fn game_user_root() -> Option<PathBuf> {
    let profile = std::env::var("USERPROFILE").ok()?;
    let root = Path::new(&profile).join("Games").join("Age of Mythology Retold");
    root.is_dir().then_some(root)
}

pub fn log_path() -> Option<PathBuf> {
    let p = game_user_root()?.join("temp").join("Logs").join("MythLog.txt");
    p.is_file().then_some(p)
}

/// Turn a bare replay name from the log into a full path.
///
/// Replays live under a per-Steam-account folder, and which account is in use
/// is not in the log — so every account's `replays` folder is checked. That is
/// the same shape as the clean-spectator mod install, which also has to find
/// each account without being told which one.
pub fn resolve_replay(name: &str) -> Option<PathBuf> {
    let root = game_user_root()?;
    for entry in std::fs::read_dir(&root).ok()?.flatten() {
        let candidate = entry.path().join("replays").join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Where the game writes the recording of a match **while it is running**:
/// `%TEMP%\Age of Mythology Retold\replays`.
///
/// The record-game object calls the file `Record Game.mythrec` with no slot
/// number (`--record-dump` reads that name out of `recordGame + 0x48`), and
/// the end-of-match move renames it into `replays\Record Game0..9.mythrec`
/// under the user's profile. That is what `recordgame.cpp`'s "moving from %s
/// to %s" does.
///
/// This cost hours to find because it is under the **system** temp directory
/// rather than the game's own, and every search that missed it missed it the
/// same way: by looking one level down inside `Games\Age of Mythology
/// Retold\temp` and only at the top level of `%TEMP%`. The file is not hidden
/// and was never hard to read — it was simply never looked at.
pub fn live_recording_dir() -> Option<PathBuf> {
    let temp = std::env::var("TEMP").ok()?;
    let d = Path::new(&temp).join("Age of Mythology Retold").join("replays");
    d.is_dir().then_some(d)
}

/// The in-progress recording, if a match is being played or observed.
///
/// Returns the largest `.mythrec` in that folder rather than assuming the
/// name: the name comes from the game and could gain a suffix, and if several
/// are ever present the one being written is the one that has grown.
pub fn live_recording() -> Option<PathBuf> {
    let dir = live_recording_dir()?;
    let mut best: Option<(u64, PathBuf)> = None;
    for e in std::fs::read_dir(&dir).ok()?.flatten() {
        let p = e.path();
        if p.extension().is_some_and(|x| x.eq_ignore_ascii_case("mythrec")) {
            let len = e.metadata().map(|m| m.len()).unwrap_or(0);
            if best.as_ref().is_none_or(|(b, _)| len > *b) {
                best = Some((len, p));
            }
        }
    }
    best.map(|(_, p)| p)
}

pub struct FromLog {
    pub log: PathBuf,
    /// Whatever the game last logged loading — a replay only if it ends
    /// `.mythrec`.
    pub loaded: String,
    /// The file on disk, when the loaded entry is a replay that could be found.
    pub replay: Option<PathBuf>,
}

impl FromLog {
    pub fn is_replay(&self) -> bool {
        self.loaded.to_ascii_lowercase().ends_with(".mythrec")
    }
}

/// Ask the game's own log which replay is playing.
pub fn from_log() -> Result<FromLog, String> {
    let log = log_path().ok_or("MythLog.txt not found under the game's user folder")?;
    let text = std::fs::read_to_string(&log)
        .map_err(|e| format!("cannot read {}: {e}", log.display()))?;
    let loaded = last_loaded_in(&text)
        .ok_or("the log has no 'Loading game file:' line yet")?
        .to_string();
    let replay = if loaded.to_ascii_lowercase().ends_with(".mythrec") {
        resolve_replay(&loaded)
    } else {
        None
    };
    Ok(FromLog { log, loaded, replay })
}

/// How far back from the extension to look for the start of the path. Long
/// enough for a replays folder under a deep user profile.
const MAX_PATH_CHARS: usize = 320;

/// Stop after this many; a sweep that finds hundreds has found a pattern in
/// heap garbage, not a path, and printing them all helps nobody.
const MAX_HITS: usize = 64;

pub struct Hit {
    /// Address of the first character of the reconstructed path.
    pub addr: u64,
    pub path: String,
    /// Whether the bytes sat in a mapped image (a static) rather than private
    /// commit (the heap). An image hit is a literal in the binary, not a live
    /// value, and cannot be the answer.
    pub in_image: bool,
}

// =========================================================================
// Watching for an in-progress recording
// =========================================================================

/// A file that appeared or grew while being watched.
pub struct Growth {
    pub path: PathBuf,
    pub first: u64,
    pub last: u64,
    /// Did not exist when the watch started.
    pub appeared: bool,
}

impl Growth {
    pub fn gained(&self) -> u64 {
        self.last.saturating_sub(self.first)
    }
}

/// Where an in-progress recording might be written.
///
/// `recordgame.cpp` logs `moving from %s to %s` when it finishes, so the file
/// is somewhere else while the match runs and only reaches `replays` at the
/// end. Everything plausible is watched rather than guessed at: each account's
/// `replays` folder (in case it is written in place under a temporary name),
/// the `temp` tree the logs live in, and the account roots themselves.
pub fn watch_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    if let Some(root) = game_user_root() {
        dirs.push(root.clone());
        // Each Steam account's folder and its replays.
        if let Ok(entries) = std::fs::read_dir(&root) {
            for e in entries.flatten() {
                let p = e.path();
                if p.is_dir() {
                    dirs.push(p.join("replays"));
                    dirs.push(p);
                }
            }
        }
        // `temp` and one level under it: the destination is known, the source
        // is not, and a folder is cheap to watch.
        let temp = root.join("temp");
        if let Ok(entries) = std::fs::read_dir(&temp) {
            for e in entries.flatten() {
                if e.path().is_dir() {
                    dirs.push(e.path());
                }
            }
        }
        dirs.push(temp);
    }

    // The system temp dir **and one level under it**. The in-progress
    // recording lives at `%TEMP%\Age of Mythology Retold\replays`, and every
    // earlier search missed it by watching only the top level here — the file
    // was never hidden, just never looked at.
    if let Ok(t) = std::env::var("TEMP") {
        let temp = PathBuf::from(t);
        if let Ok(entries) = std::fs::read_dir(&temp) {
            for e in entries.flatten() {
                let p = e.path();
                if p.is_dir() {
                    dirs.push(p.join("replays"));
                    dirs.push(p);
                }
            }
        }
        dirs.push(temp);
    }

    dirs.retain(|d| d.is_dir());
    dirs.sort();
    dirs.dedup();
    dirs
}

fn snapshot(dirs: &[PathBuf]) -> std::collections::BTreeMap<PathBuf, u64> {
    let mut out = std::collections::BTreeMap::new();
    for d in dirs {
        let Ok(entries) = std::fs::read_dir(d) else { continue };
        for e in entries.flatten() {
            if let Ok(md) = e.metadata() {
                if md.is_file() {
                    out.insert(e.path(), md.len());
                }
            }
        }
    }
    out
}

/// Poll `dirs` for the length of the watch, reporting every file that appeared
/// or grew.
///
/// Polling rather than a filesystem notification: the question is not *that* a
/// file changed but *how much and how steadily*, which is a size series, and a
/// recording flushed once at the end looks identical to one never written
/// until you have that series.
pub fn watch(
    dirs: &[PathBuf],
    secs: f64,
    tick: &mut dyn FnMut(f64, usize),
) -> Vec<Growth> {
    let start = std::time::Instant::now();
    let dur = std::time::Duration::from_secs_f64(secs);
    let base = snapshot(dirs);
    let mut first_seen = base.clone();
    let mut latest = base.clone();
    let mut last_tick = start;

    while start.elapsed() < dur {
        std::thread::sleep(std::time::Duration::from_millis(500));
        let now = snapshot(dirs);
        for (p, len) in &now {
            first_seen.entry(p.clone()).or_insert(*len);
            latest.insert(p.clone(), *len);
        }
        if last_tick.elapsed() >= std::time::Duration::from_secs(5) {
            last_tick = std::time::Instant::now();
            let movers =
                latest.iter().filter(|(p, l)| first_seen.get(*p).is_some_and(|f| *l > f)).count();
            tick(start.elapsed().as_secs_f64(), movers);
        }
    }

    let mut out: Vec<Growth> = latest
        .into_iter()
        .filter_map(|(path, last)| {
            let first = *first_seen.get(&path)?;
            if last <= first {
                return None;
            }
            Some(Growth { path: path.clone(), first, last, appeared: !base.contains_key(&path) })
        })
        .collect();
    out.sort_by(|a, b| b.gained().cmp(&a.gained()));
    out
}

/// A character that can appear in a Windows path. Anything else ends the walk
/// backwards — which is what separates a path from the bytes before it.
fn path_char(c: u16) -> bool {
    let c = match char::from_u32(c as u32) {
        Some(c) => c,
        None => return false,
    };
    c.is_alphanumeric()
        || matches!(c, ' ' | '_' | '-' | '.' | ':' | '\\' | '/' | '(' | ')' | '[' | ']' | '\'' | '&' | '+' | ',' | '!' | '@' | '#' | '~')
}

/// Walk back from an extension hit to the start of the path, then forward to
/// its end.
fn reconstruct(buf: &[u8], ext_at: usize) -> Option<(usize, String)> {
    // Backwards, two bytes at a time, while the characters look like a path.
    let mut start = ext_at;
    let mut chars_back = 0;
    let mut hit_edge = true;
    while chars_back < MAX_PATH_CHARS {
        if start < 2 {
            break;
        }
        let c = u16::from_le_bytes([buf[start - 2], buf[start - 1]]);
        if !path_char(c) {
            hit_edge = false;
            break;
        }
        start -= 2;
        chars_back += 1;
    }
    let ran_out_of_buffer = hit_edge && chars_back < MAX_PATH_CHARS;
    // Forwards to the end of ".mythrec" and any trailing characters.
    let mut end = ext_at;
    while end + 2 <= buf.len() {
        let c = u16::from_le_bytes([buf[end], buf[end + 1]]);
        if !path_char(c) {
            break;
        }
        end += 2;
    }
    let mut units: Vec<u16> = buf[start..end]
        .chunks_exact(2)
        .map(|p| u16::from_le_bytes([p[0], p[1]]))
        .collect();

    // The walk back stops at the first byte pair that is not a path
    // character — but "path character" has to admit non-ASCII, since a user
    // profile or a replay name can be in any script, and plenty of heap
    // garbage decodes to letters in some script. So an over-long walk is
    // expected, and a drive letter is the anchor that undoes it: if `X:\`
    // appears, the path starts there and everything before it was garbage.
    match last_drive_letter(&units) {
        // A drive letter makes the path complete by construction, wherever the
        // buffer happened to end.
        Some(drive) => {
            units.drain(..drive);
            start += drive * 2;
        }
        // Without one, running out of buffer rather than out of path means
        // this chunk cut the string in half. Chunks overlap, so the
        // neighbouring one holds the whole path and reporting this half would
        // only add a truncated duplicate — which is exactly what the first
        // live sweep produced ("ecord Game4.mythrec").
        None if ran_out_of_buffer => return None,
        None => {}
    }

    let s = String::from_utf16(&units).ok()?;
    // A bare extension with no name in front of it is a literal, not a path.
    if s.len() < 10 {
        return None;
    }
    Some((start, s))
}

/// Index in `units` of the last `X:\` (or `X:/`) sequence, if any.
fn last_drive_letter(units: &[u16]) -> Option<usize> {
    (0..units.len().saturating_sub(2)).rev().find(|&i| {
        let letter = char::from_u32(units[i] as u32).is_some_and(|c| c.is_ascii_alphabetic());
        let colon = units[i + 1] == u16::from(b':');
        let sep = units[i + 2] == u16::from(b'\\') || units[i + 2] == u16::from(b'/');
        letter && colon && sep
    })
}

/// Sweep the process for UTF-16 paths ending in `.mythrec`.
pub fn find(pm: &dyn MemSource, progress: &mut dyn FnMut(u64)) -> Vec<Hit> {
    // ".mythrec" as UTF-16LE.
    let needle: Vec<u8> =
        ".mythrec".chars().flat_map(|c| (c as u16).to_le_bytes()).collect();

    let mut hits: Vec<Hit> = Vec::new();
    let mut scanned = 0u64;

    for region in pm.readable_regions() {
        if hits.len() >= MAX_HITS {
            break;
        }
        pm.for_each_chunk(&region, CHUNK, needle.len() + MAX_PATH_CHARS * 2, &mut |addr, buf| {
            if hits.len() >= MAX_HITS {
                return;
            }
            let mut from = 0usize;
            while let Some(rel) = find_sub(&buf[from..], &needle) {
                let at = from + rel;
                if let Some((start, path)) = reconstruct(buf, at) {
                    let a = addr + start as u64;
                    // Chunks overlap so the same path can be seen twice.
                    if !hits.iter().any(|h| h.addr == a) {
                        hits.push(Hit { addr: a, path, in_image: region.is_image });
                    }
                }
                from = at + 2;
                if hits.len() >= MAX_HITS {
                    return;
                }
            }
            scanned += buf.len() as u64;
            progress(scanned);
        });
    }
    hits
}

fn find_sub(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    hay.windows(needle.len()).position(|w| w == needle)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utf16(s: &str) -> Vec<u8> {
        s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect()
    }

    const LOG: &str = "\
40187    00:00:40:  ModeTrack - entering mode: 19 (RecordedGame) from mode: 1 (Pregame)
40187    00:00:40:  Loading game file: first.mythrec
40187    00:00:40:  MAP CODE: '0/anatolia.xs/21164'
858290   00:14:18:  Loading game file: second.mythrec
858290   00:14:18:  WorldAssetPreloadingTime Total 1341.826294ms";

    #[test]
    fn the_log_gives_the_most_recent_load_not_the_first() {
        assert_eq!(last_loaded_in(LOG), Some("second.mythrec"));
    }

    #[test]
    fn leaving_a_replay_for_the_menu_stops_reporting_the_replay() {
        // The menu loads a scenario background; reporting the stale replay
        // would put APM on the bar for a match nobody is watching.
        let log = format!("{LOG}\n1 00:00:01:  Loading game file: backgrounds\\bg.mythscn");
        assert_eq!(last_loaded_in(&log), Some("backgrounds\\bg.mythscn"));
    }

    #[test]
    fn a_log_with_no_load_line_yields_nothing() {
        assert_eq!(last_loaded_in("File 'MythLog.txt' opened\nsome other line"), None);
    }

    #[test]
    fn a_path_is_recovered_from_the_bytes_around_the_extension() {
        let mut buf = vec![0xAAu8; 8];
        let path = r"C:\Users\me\Games\replays\Record Game0.mythrec";
        buf.extend(utf16(path));
        buf.extend([0u8, 0, 0, 0]);
        let at = find_sub(&buf, &utf16(".mythrec")).unwrap();
        let (start, got) = reconstruct(&buf, at).unwrap();
        assert_eq!(got, path);
        assert_eq!(start, 8);
    }

    #[test]
    fn garbage_that_decodes_to_letters_is_trimmed_off_at_the_drive() {
        // 0xAAAA is a Lao letter, so `is_alphanumeric` accepts it and the walk
        // back runs straight through — which is why the drive anchor exists.
        let mut buf = vec![0xAAu8; 40];
        let path = r"C:\Users\me\Games\replays\Record Game0.mythrec";
        buf.extend(utf16(path));
        let at = find_sub(&buf, &utf16(".mythrec")).unwrap();
        let (start, got) = reconstruct(&buf, at).unwrap();
        assert_eq!(got, path);
        assert_eq!(start, 40);
    }

    #[test]
    fn the_last_drive_letter_wins_when_two_paths_are_adjacent() {
        let mut buf = utf16(r"C:\old\thing.txt");
        buf.extend(utf16(r"D:\new\game.mythrec"));
        let at = find_sub(&buf, &utf16(".mythrec")).unwrap();
        let (_, got) = reconstruct(&buf, at).unwrap();
        assert_eq!(got, r"D:\new\game.mythrec");
    }

    #[test]
    fn a_bare_extension_literal_is_not_a_path() {
        let buf = utf16(".mythrec");
        let at = find_sub(&buf, &utf16(".mythrec")).unwrap();
        assert!(reconstruct(&buf, at).is_none());
    }

    #[test]
    fn a_path_cut_by_the_chunk_edge_is_dropped_not_truncated() {
        // The overlapping chunk holds the whole thing; half of it here would
        // only add a shortened duplicate.
        let buf = utf16(r"cord Game4.mythrec");
        let at = find_sub(&buf, &utf16(".mythrec")).unwrap();
        assert!(reconstruct(&buf, at).is_none());
    }

    #[test]
    fn the_walk_back_stops_at_bytes_that_are_not_path_characters() {
        // A quote is not a path character, so the path starts after it.
        let mut buf = utf16("\"");
        buf.extend(utf16(r"D:\rep\a game.mythrec"));
        let at = find_sub(&buf, &utf16(".mythrec")).unwrap();
        let (_, got) = reconstruct(&buf, at).unwrap();
        assert_eq!(got, r"D:\rep\a game.mythrec");
    }

    #[test]
    fn a_name_with_no_directory_still_counts() {
        let buf = utf16("\u{0}2026-08-09-rm_anatolia-mosca__pos.mythrec");
        let at = find_sub(&buf, &utf16(".mythrec")).unwrap();
        let (_, got) = reconstruct(&buf, at).unwrap();
        assert_eq!(got, "2026-08-09-rm_anatolia-mosca__pos.mythrec");
    }
}
