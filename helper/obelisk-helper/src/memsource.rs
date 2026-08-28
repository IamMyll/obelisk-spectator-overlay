//! Backend-independent view of a target process's memory.
//!
//! Everything above this layer — signature scanning, chain walking and live
//! polling — works purely in terms of *a process's virtual address space*. It
//! never needs to know whether those bytes come from
//! `ReadProcessMemory` on this machine or from a hypervisor reading a guest
//! VM's RAM from outside.
//!
//! Two backends implement this:
//!
//!  - [`crate::procmem::ProcMem`] — same-OS, `OpenProcess` + `ReadProcessMemory`.
//!  - [`crate::vmm::VmmSource`] — host-to-guest, via MemProcFS.
//!
//! Only four operations are genuinely backend-specific (`read_bytes`,
//! `readable_regions`, and the module bounds). Typed reads, chunked sweeps and
//! module scanning are derived from those and shared by both, so the two
//! backends cannot drift apart in how a scan is actually performed.
//!
//! READ ONLY, by design: there is no write primitive anywhere in this trait.

/// A committed, readable span of the target's address space.
#[derive(Debug, Clone, Copy)]
pub struct Region {
    pub base: u64,
    pub size: usize,
    /// Backed by a mapped image (exe/dll) — where code and statics live, as
    /// opposed to private commit, which is where the heap lives. Both kinds
    /// are returned; the AOB search needs to tell them apart.
    pub is_image: bool,
    pub executable: bool,
}

/// Chunk size for sweeps. Large enough to keep the syscall (or hypercall)
/// count down, small enough that peak buffer use stays modest on a multi-GB
/// target.
pub const CHUNK: usize = 4 * 1024 * 1024;

/// Fallback read size when a whole chunk cannot be read.
///
/// Reads are all-or-nothing, so a single unreadable page would otherwise cost
/// a full [`CHUNK`] of coverage. That is a minor annoyance natively, where
/// regions are homogeneous, but a serious one host-to-guest: a VAD is a
/// *reservation*, and non-resident pages inside a perfectly valid region are
/// routine. Retrying at this granularity keeps the loss local.
const RETRY_GRANULARITY: usize = 64 * 1024;

/// `Send + Sync` so sweeps can fan chunks of the address space out across
/// worker threads: both backends read through handles whose read paths are
/// thread-safe (`ReadProcessMemory`; MemProcFS is internally thread-safe).
pub trait MemSource: Send + Sync {
    // ---- backend-specific ----

    fn pid(&self) -> u32;
    fn module_base(&self) -> u64;
    fn module_size(&self) -> u64;
    fn exe_path(&self) -> &str;

    /// Short human description of where the bytes come from, for logs.
    fn describe(&self) -> String;

    /// Read exactly `len` bytes, or nothing. A partial read returns `None`:
    /// callers treat a region as all-or-nothing and skip what they cannot get.
    fn read_bytes(&self, addr: u64, len: usize) -> Option<Vec<u8>>;

    /// Committed, readable image and private regions. File mappings are
    /// excluded: they are large and never hold game state, and skipping them
    /// keeps a full sweep tractable — which matters far more when each read is
    /// a hypervisor round-trip.
    fn readable_regions(&self) -> Vec<Region>;

    /// Committed, readable **file mappings** — the regions
    /// [`Self::readable_regions`] deliberately leaves out.
    ///
    /// Normally the right thing to skip, and the assumption behind that ("they
    /// never hold game state") held until a hunt for the in-progress recording
    /// came up empty twice. A file written through a mapping explains both
    /// negatives at once: the buffer is invisible to a sweep that skips
    /// mappings, and the file's size on disk does not move until it is closed,
    /// so a watcher looking for growth sees nothing either.
    ///
    /// Empty by default; only the native backend enumerates them.
    fn mapped_regions(&self) -> Vec<Region> {
        Vec::new()
    }

    /// Read exactly `buf.len()` bytes into `buf`, or nothing (all-or-nothing,
    /// like [`Self::read_bytes`]). Backends should override this to skip the
    /// intermediate allocation — sweeps call it once per chunk, and a fresh
    /// zeroed `Vec` per 4 MB chunk was a measurable share of a full pass.
    fn read_into(&self, addr: u64, buf: &mut [u8]) -> bool {
        match self.read_bytes(addr, buf.len()) {
            Some(bytes) => {
                buf.copy_from_slice(&bytes);
                true
            }
            None => false,
        }
    }

    // ---- derived, shared by every backend ----

    /// Cheap liveness probe.
    fn is_live(&self) -> bool {
        self.read_bytes(self.module_base(), 1).is_some()
    }

    fn read_u64(&self, addr: u64) -> Option<u64> {
        self.read_bytes(addr, 8).map(|b| u64::from_le_bytes(b.try_into().unwrap()))
    }
    fn read_u32(&self, addr: u64) -> Option<u32> {
        self.read_bytes(addr, 4).map(|b| u32::from_le_bytes(b.try_into().unwrap()))
    }
    fn read_i32(&self, addr: u64) -> Option<i32> {
        self.read_bytes(addr, 4).map(|b| i32::from_le_bytes(b.try_into().unwrap()))
    }
    fn read_u8(&self, addr: u64) -> Option<u8> {
        self.read_bytes(addr, 1).map(|b| b[0])
    }
    fn read_f32(&self, addr: u64) -> Option<f32> {
        self.read_bytes(addr, 4).map(|b| f32::from_le_bytes(b.try_into().unwrap()))
    }
    fn read_f64(&self, addr: u64) -> Option<f64> {
        self.read_bytes(addr, 8).map(|b| f64::from_le_bytes(b.try_into().unwrap()))
    }

    fn read_utf16(&self, addr: u64, max_len: usize) -> Option<String> {
        let bytes = self.read_bytes(addr, max_len * 2)?;
        let units: Vec<u16> = bytes
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .take_while(|&u| u != 0)
            .collect();
        Some(String::from_utf16_lossy(&units))
    }

    fn read_utf8(&self, addr: u64, max_len: usize) -> Option<String> {
        let bytes = self.read_bytes(addr, max_len)?;
        let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
        Some(String::from_utf8_lossy(&bytes[..end]).into_owned())
    }

    /// Read a region in chunks, handing each chunk to `f` with its base
    /// address. A failed chunk is skipped rather than aborting the sweep —
    /// regions can be freed while we walk them, and over a hypervisor link
    /// individual pages may simply not be resident.
    ///
    /// A chunk that fails as a whole is retried in [`RETRY_GRANULARITY`]
    /// pieces, so one bad page costs kilobytes of coverage rather than
    /// megabytes.
    ///
    /// Consecutive chunks share `overlap` bytes so a structure straddling a
    /// chunk boundary is still seen whole; callers must tolerate seeing the
    /// same address twice.
    ///
    /// `f` is a trait object rather than a generic so that `MemSource` stays
    /// object-safe and backends can be swapped at runtime.
    fn for_each_chunk(
        &self,
        region: &Region,
        chunk: usize,
        overlap: usize,
        f: &mut dyn FnMut(u64, &[u8]),
    ) {
        let chunk = chunk.max(1);
        // An overlap at or beyond the chunk size would stall the walk.
        let overlap = overlap.min(chunk / 2);
        let step = chunk.saturating_sub(overlap).max(1);
        // One buffer for the whole walk; per-chunk allocation (and its zero
        // fill) costs real time over a multi-GB sweep.
        let mut buf = vec![0u8; chunk];
        let mut off = 0usize;
        while off < region.size {
            let len = chunk.min(region.size - off);
            let addr = region.base + off as u64;
            if self.read_into(addr, &mut buf[..len]) {
                f(addr, &buf[..len]);
            } else if len > RETRY_GRANULARITY {
                // Salvage whatever of this chunk is readable. Sub-reads carry
                // the same overlap so a match straddling a sub-boundary is
                // still seen whole.
                let sub_step = RETRY_GRANULARITY.saturating_sub(overlap).max(1);
                let mut sub = 0usize;
                while sub < len {
                    let sub_len = RETRY_GRANULARITY.min(len - sub);
                    let sub_addr = addr + sub as u64;
                    if self.read_into(sub_addr, &mut buf[..sub_len]) {
                        f(sub_addr, &buf[..sub_len]);
                    }
                    if sub_len < RETRY_GRANULARITY {
                        break;
                    }
                    sub += sub_step;
                }
            }
            if len < chunk {
                break;
            }
            off += step;
        }
    }

    /// Scan the main module image for `pattern`, returning absolute addresses.
    ///
    /// Chunks overlap by `pattern.len() - 1` so a match spanning a chunk
    /// boundary is still found; the results are de-duplicated because that
    /// overlap means a match can legitimately be seen twice.
    fn scan_module(&self, pattern: &[Option<u8>]) -> Vec<u64> {
        if pattern.is_empty() {
            return Vec::new();
        }
        let start = self.module_base();
        let end = start.saturating_add(self.module_size());
        let overlap = pattern.len() - 1;
        let mut hits: Vec<u64> = Vec::new();

        for region in self.readable_regions() {
            let region_end = region.base.saturating_add(region.size as u64);
            let lo = region.base.max(start);
            let hi = region_end.min(end);
            if hi <= lo {
                continue;
            }
            let clipped = Region { base: lo, size: (hi - lo) as usize, ..region };
            self.for_each_chunk(&clipped, CHUNK, overlap, &mut |addr, buf| {
                for off in crate::scan::find_matches(buf, pattern) {
                    hits.push(addr + off as u64);
                }
            });
        }
        hits.sort_unstable();
        hits.dedup();
        hits
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A flat address space, so the shared sweep/scan logic can be tested
    /// without a real process behind it.
    struct MockSource {
        base: u64,
        bytes: Vec<u8>,
        /// Reads at or beyond this offset fail, standing in for an unreadable
        /// page in the middle of a region.
        hole: Option<std::ops::Range<u64>>,
    }

    impl MockSource {
        fn new(base: u64, bytes: Vec<u8>) -> Self {
            MockSource { base, bytes, hole: None }
        }
    }

    impl MemSource for MockSource {
        fn pid(&self) -> u32 {
            1
        }
        fn module_base(&self) -> u64 {
            self.base
        }
        fn module_size(&self) -> u64 {
            self.bytes.len() as u64
        }
        fn exe_path(&self) -> &str {
            "mock.exe"
        }
        fn describe(&self) -> String {
            "mock".into()
        }
        fn read_bytes(&self, addr: u64, len: usize) -> Option<Vec<u8>> {
            if let Some(h) = &self.hole {
                if addr < h.end && addr + len as u64 > h.start {
                    return None;
                }
            }
            let off = addr.checked_sub(self.base)? as usize;
            self.bytes.get(off..off + len).map(|s| s.to_vec())
        }
        fn readable_regions(&self) -> Vec<Region> {
            vec![Region {
                base: self.base,
                size: self.bytes.len(),
                is_image: true,
                executable: true,
            }]
        }
    }

    #[test]
    fn scan_finds_pattern_and_reports_absolute_address() {
        let mut bytes = vec![0u8; 512];
        bytes[100..103].copy_from_slice(&[0x48, 0x8B, 0x05]);
        let src = MockSource::new(0x1_0000, bytes);
        let pat = crate::scan::parse_pattern("48 8B 05").unwrap();
        assert_eq!(src.scan_module(&pat), vec![0x1_0000 + 100]);
    }

    #[test]
    fn scan_does_not_double_report_across_overlapping_chunks() {
        // Chunks overlap so boundary-straddling matches are seen; a match in
        // the overlap is therefore visited twice and must be de-duplicated.
        let mut bytes = vec![0u8; 64];
        bytes[10..12].copy_from_slice(&[0xDE, 0xAD]);
        let src = MockSource::new(0, bytes);
        let pat = crate::scan::parse_pattern("DE AD").unwrap();

        let region = src.readable_regions()[0];
        let mut seen = Vec::new();
        // chunk 16, overlap 8 → windows at 0,8,16… so offset 10 appears twice.
        src.for_each_chunk(&region, 16, 8, &mut |addr, buf| {
            for off in crate::scan::find_matches(buf, &pat) {
                seen.push(addr + off as u64);
            }
        });
        assert!(seen.len() > 1, "test premise: the match is visited more than once");
        assert_eq!(src.scan_module(&pat), vec![10], "duplicates were not collapsed");
    }

    #[test]
    fn an_unreadable_chunk_does_not_abort_the_sweep() {
        let mut bytes = vec![0u8; 256];
        bytes[200..202].copy_from_slice(&[0xBE, 0xEF]);
        let mut src = MockSource::new(0, bytes);
        src.hole = Some(0..64); // the first chunk cannot be read at all
        let pat = crate::scan::parse_pattern("BE EF").unwrap();

        let region = src.readable_regions()[0];
        let mut hits = Vec::new();
        src.for_each_chunk(&region, 64, 1, &mut |addr, buf| {
            for off in crate::scan::find_matches(buf, &pat) {
                hits.push(addr + off as u64);
            }
        });
        assert_eq!(hits, vec![200], "the sweep stopped at the unreadable chunk");
    }

    #[test]
    fn a_failed_chunk_is_retried_in_smaller_pieces() {
        // One unreadable page must not cost the whole chunk: without the
        // retry, a hole anywhere in the chunk discards all of it — which
        // host-to-guest would hit constantly, since non-resident pages inside
        // a valid region are normal.
        let size = 4 * RETRY_GRANULARITY;
        let mut bytes = vec![0u8; size];
        // A match in the last quarter, far from the hole in the first.
        let at = 3 * RETRY_GRANULARITY + 100;
        bytes[at..at + 2].copy_from_slice(&[0xBE, 0xEF]);

        let mut src = MockSource::new(0, bytes);
        src.hole = Some(0..4096);
        let pat = crate::scan::parse_pattern("BE EF").unwrap();

        let region = src.readable_regions()[0];
        let mut hits = Vec::new();
        // A single chunk covering the whole region, which therefore fails.
        src.for_each_chunk(&region, size, 1, &mut |addr, buf| {
            for off in crate::scan::find_matches(buf, &pat) {
                hits.push(addr + off as u64);
            }
        });
        assert_eq!(hits, vec![at as u64], "readable pages of a failed chunk were lost");
    }

    #[test]
    fn typed_reads_are_little_endian() {
        let src = MockSource::new(0, vec![0x78, 0x56, 0x34, 0x12, 0, 0, 0, 0]);
        assert_eq!(src.read_u32(0), Some(0x1234_5678));
        assert_eq!(src.read_u64(0), Some(0x0000_0000_1234_5678));
    }

    #[test]
    fn scan_is_clipped_to_the_module_bounds() {
        // A match sitting past module_size must not be reported.
        let mut bytes = vec![0u8; 128];
        bytes[100..102].copy_from_slice(&[0xAB, 0xCD]);
        let mut src = MockSource::new(0, bytes);
        src.bytes.truncate(128);
        let pat = crate::scan::parse_pattern("AB CD").unwrap();
        assert_eq!(src.scan_module(&pat), vec![100]);

        // Same bytes, but the module is declared to end before the match.
        struct Short(MockSource);
        impl MemSource for Short {
            fn pid(&self) -> u32 {
                self.0.pid()
            }
            fn module_base(&self) -> u64 {
                self.0.module_base()
            }
            fn module_size(&self) -> u64 {
                64
            }
            fn exe_path(&self) -> &str {
                self.0.exe_path()
            }
            fn describe(&self) -> String {
                self.0.describe()
            }
            fn read_bytes(&self, a: u64, l: usize) -> Option<Vec<u8>> {
                self.0.read_bytes(a, l)
            }
            fn readable_regions(&self) -> Vec<Region> {
                self.0.readable_regions()
            }
        }
        assert!(Short(src).scan_module(&pat).is_empty());
    }
}
