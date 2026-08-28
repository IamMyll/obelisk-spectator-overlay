//! AOB (array-of-bytes) signature scanning with `??` wildcards, plus x64
//! RIP-relative address math. Pure functions over byte slices.

#[derive(Debug, PartialEq)]
pub enum PatternError {
    Empty,
    BadToken(String),
}

/// Parse a pattern like `"48 8B 05 ?? ?? ?? ??"` into a vector where `None`
/// marks a wildcard byte.
pub fn parse_pattern(pattern: &str) -> Result<Vec<Option<u8>>, PatternError> {
    let mut out = Vec::new();
    for tok in pattern.split_whitespace() {
        if tok == "??" || tok == "?" {
            out.push(None);
        } else if tok.len() == 2 {
            match u8::from_str_radix(tok, 16) {
                Ok(b) => out.push(Some(b)),
                Err(_) => return Err(PatternError::BadToken(tok.to_string())),
            }
        } else {
            return Err(PatternError::BadToken(tok.to_string()));
        }
    }
    if out.is_empty() {
        return Err(PatternError::Empty);
    }
    Ok(out)
}

/// Return every offset in `haystack` where `pattern` matches. Wildcards
/// (`None`) match any byte.
///
/// Anchored on the pattern's longest run of concrete bytes: a SIMD substring
/// search finds candidate positions for the run, and only those are verified
/// wildcard-aware. Candidates are probed one position at a time (not with the
/// non-overlapping iterator) so a self-overlapping run cannot hide a match.
pub fn find_matches(haystack: &[u8], pattern: &[Option<u8>]) -> Vec<usize> {
    let mut hits = Vec::new();
    if pattern.is_empty() || haystack.len() < pattern.len() {
        return hits;
    }

    let matches_at = |i: usize| -> bool {
        pattern
            .iter()
            .enumerate()
            .all(|(j, p)| p.map_or(true, |b| haystack[i + j] == b))
    };

    let (run_off, run) = longest_concrete_run(pattern);
    if run.is_empty() {
        // All wildcards: every position matches.
        hits.extend(0..=haystack.len() - pattern.len());
        return hits;
    }

    let finder = memchr::memmem::Finder::new(&run);
    let last = haystack.len() - pattern.len();
    let mut search = 0usize;
    while let Some(rel) = finder.find(&haystack[search..]) {
        let pos = search + rel;
        search = pos + 1;
        let Some(start) = pos.checked_sub(run_off) else { continue };
        if start <= last && matches_at(start) {
            hits.push(start);
        }
    }
    hits
}

/// The longest stretch of concrete (non-wildcard) bytes in `pattern`, as
/// (offset into pattern, bytes). Empty when the pattern is all wildcards.
fn longest_concrete_run(pattern: &[Option<u8>]) -> (usize, Vec<u8>) {
    let (mut best_off, mut best_len) = (0usize, 0usize);
    let mut i = 0usize;
    while i < pattern.len() {
        if pattern[i].is_some() {
            let start = i;
            while i < pattern.len() && pattern[i].is_some() {
                i += 1;
            }
            if i - start > best_len {
                best_off = start;
                best_len = i - start;
            }
        } else {
            i += 1;
        }
    }
    let run = pattern[best_off..best_off + best_len].iter().map(|p| p.unwrap()).collect();
    (best_off, run)
}

/// Compute the target of an x64 RIP-relative instruction.
///
/// `match_addr` is the absolute address of the start of the matched pattern.
/// The instruction of interest starts at `match_addr + instr_offset`, is
/// `instr_len` bytes long, and its 32-bit displacement is `disp`. The RIP the
/// CPU uses is the address of the *next* instruction, so:
///   target = match_addr + instr_offset + instr_len + disp
pub fn rip_target(match_addr: u64, instr_offset: usize, instr_len: usize, disp: i32) -> u64 {
    let next_instr = match_addr
        .wrapping_add(instr_offset as u64)
        .wrapping_add(instr_len as u64);
    next_instr.wrapping_add(disp as i64 as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_bytes_and_wildcards() {
        let p = parse_pattern("48 8B ?? 05").unwrap();
        assert_eq!(p, vec![Some(0x48), Some(0x8B), None, Some(0x05)]);
    }

    #[test]
    fn rejects_bad_tokens() {
        assert!(parse_pattern("ZZ").is_err());
        assert!(parse_pattern("").is_err());
        assert!(parse_pattern("4").is_err());
    }

    #[test]
    fn finds_unique_and_multiple_matches() {
        let hay = [0x00, 0x48, 0x8B, 0x05, 0xFF, 0x48, 0x8B, 0x99];
        let pat = parse_pattern("48 8B ??").unwrap();
        assert_eq!(find_matches(&hay, &pat), vec![1, 5]);

        let unique = parse_pattern("48 8B 05").unwrap();
        assert_eq!(find_matches(&hay, &unique), vec![1]);

        let none = parse_pattern("DE AD").unwrap();
        assert!(find_matches(&hay, &none).is_empty());
    }

    #[test]
    fn wildcard_matches_any_byte() {
        let hay = [0x11, 0x22, 0x33];
        let pat = parse_pattern("11 ?? 33").unwrap();
        assert_eq!(find_matches(&hay, &pat), vec![0]);
    }

    #[test]
    fn anchors_on_a_mid_pattern_run_and_still_reports_pattern_start() {
        // Longest concrete run ("AA BB CC") sits after a wildcard, so the
        // anchor offset must be subtracted to recover the match position.
        let hay = [0x00, 0x11, 0x99, 0xAA, 0xBB, 0xCC, 0x00];
        let pat = parse_pattern("11 ?? AA BB CC").unwrap();
        assert_eq!(find_matches(&hay, &pat), vec![1]);
    }

    #[test]
    fn self_overlapping_run_does_not_hide_a_match() {
        // Run "AA AA" occurs at offsets 0 and 1; a non-overlapping search
        // would jump from 0 to 2 and lose the match at 1.
        let hay = [0xAA, 0xAA, 0xAA, 0xBB, 0x00];
        let pat = parse_pattern("AA AA ??").unwrap();
        assert_eq!(find_matches(&hay, &pat), vec![0, 1]);
    }

    #[test]
    fn all_wildcard_pattern_matches_everywhere() {
        let hay = [0x01, 0x02, 0x03];
        let pat = parse_pattern("?? ??").unwrap();
        assert_eq!(find_matches(&hay, &pat), vec![0, 1]);
    }

    #[test]
    fn rip_relative_math() {
        // mov rax, [rip+0x10]; instruction at match+3, len 7, disp 0x10.
        // next instr = match + 3 + 7 = match + 10; target = match + 10 + 0x10.
        assert_eq!(rip_target(0x1000, 3, 7, 0x10), 0x1000 + 10 + 0x10);
        // negative displacement
        assert_eq!(rip_target(0x1000, 0, 7, -0x20), 0x1000 + 7 - 0x20);
    }
}
