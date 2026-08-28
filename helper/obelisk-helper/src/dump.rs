//! Dump the target's main module image to a file that a PE loader can parse.
//!
//! Why this exists: the shipping `AoMRT_s.exe` is DRM-encrypted on disk. Only
//! about 28% of `.text` disassembles; the rest is high-entropy bytes that
//! Ghidra force-disassembles into nonsense (`IRETD`, `CLI`, x87 in an AVX
//! binary). Every "no references to this string" dead end in the Ghidra hunt
//! traced back to that: the code that uses those strings exists only in the
//! decrypted in-memory image. Dumping the module while the game runs is what
//! makes static analysis of the *whole* binary possible.
//!
//! Two fix-ups turn a raw image copy into something a loader accepts:
//!
//! 1. **Section re-alignment.** On disk, sections are packed at
//!    `FileAlignment`; in memory they sit at `SectionAlignment`. Setting each
//!    section's `PointerToRawData` to its `VirtualAddress` (and the file
//!    alignment to match) makes file offsets and RVAs the same number, which
//!    is exactly what a memory image already is.
//!
//! 2. **`ImageBase` rewritten to the observed load address.** Absolute
//!    pointers in a running image — every vtable slot, every static pointer —
//!    hold *runtime* addresses. If the analyser loaded the dump at the
//!    on-disk preferred base while the process had been relocated elsewhere,
//!    none of those pointers would land inside the image and vtable recovery
//!    would fail. Writing the real base in means they all resolve, and RVAs
//!    (`address - base`) stay identical to every offset in
//!    `docs/retold-findings.md`.
//!
//! READ ONLY, like everything else here: this reads the target and writes a
//! file on *this* machine. Nothing is written to the game.

#![cfg(windows)]

use std::io::Write;

use crate::memsource::MemSource;

/// Read granularity. Big enough that a 100 MB image is not a syscall storm,
/// small enough that the page-wise retry below stays cheap.
const CHUNK: usize = 1 << 20;
const PAGE: usize = 0x1000;

/// Both alignments in the written file. Using the section alignment for the
/// file alignment too is what collapses file offsets onto RVAs.
const ALIGN: u32 = 0x1000;

pub struct Section {
    pub name: String,
    pub vaddr: u32,
    pub vsize: u32,
    pub raw_size: u32,
}

pub struct DumpReport {
    pub base: u64,
    pub size: usize,
    pub missing_pages: usize,
    pub sections: Vec<Section>,
}

fn u16at(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}

fn u32at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

fn put_u32(b: &mut [u8], o: usize, v: u32) {
    b[o..o + 4].copy_from_slice(&v.to_le_bytes());
}

fn put_u64(b: &mut [u8], o: usize, v: u64) {
    b[o..o + 8].copy_from_slice(&v.to_le_bytes());
}

fn align_up(v: u32, a: u32) -> u32 {
    v.div_ceil(a) * a
}

/// Copy the module image out of the target, byte for byte.
///
/// A page that cannot be read is left as zeros and counted rather than
/// aborting: a handful of non-resident pages in a 100 MB image is normal
/// (especially host-to-guest, where a VAD is only a reservation), and losing
/// them costs far less than losing the dump.
fn read_image(pm: &dyn MemSource, progress: &mut dyn FnMut(usize, usize)) -> (Vec<u8>, usize) {
    let base = pm.module_base();
    let size = pm.module_size() as usize;
    let mut img = vec![0u8; size];
    let mut missing = 0usize;
    let mut off = 0usize;

    while off < size {
        let n = CHUNK.min(size - off);
        if pm.read_into(base + off as u64, &mut img[off..off + n]) {
            off += n;
            progress(off, size);
            continue;
        }
        // Retry page-wise so one unreadable page costs a page, not a chunk.
        let end = off + n;
        while off < end {
            let p = PAGE.min(end - off);
            if !pm.read_into(base + off as u64, &mut img[off..off + p]) {
                missing += 1;
            }
            off += p;
        }
        progress(off, size);
    }
    (img, missing)
}

/// Rewrite the PE headers in place so the image is loadable as a file.
fn realign(img: &mut [u8], base: u64) -> Result<Vec<Section>, String> {
    if img.len() < 0x40 || &img[0..2] != b"MZ" {
        return Err("not a PE image: missing MZ signature".into());
    }
    let e_lfanew = u32at(img, 0x3C) as usize;
    if e_lfanew + 0x18 > img.len() || &img[e_lfanew..e_lfanew + 4] != b"PE\0\0" {
        return Err(format!("not a PE image: no PE signature at 0x{e_lfanew:X}"));
    }

    let file_hdr = e_lfanew + 4;
    let num_sections = u16at(img, file_hdr + 2) as usize;
    let size_of_opt = u16at(img, file_hdr + 16) as usize;
    let opt = file_hdr + 20;

    let magic = u16at(img, opt);
    if magic != 0x20B {
        return Err(format!("expected PE32+ (0x20B), found magic 0x{magic:X}"));
    }

    // FileAlignment := SectionAlignment, so raw offsets can equal RVAs.
    put_u32(img, opt + 0x24, ALIGN);
    // ImageBase := where the process actually loaded it (see module docs).
    put_u64(img, opt + 0x18, base);

    let sec_table = opt + size_of_opt;
    if sec_table + num_sections * 40 > img.len() {
        return Err("section table runs past the end of the image".into());
    }

    let mut first_vaddr = u32::MAX;
    let mut out = Vec::with_capacity(num_sections);
    for i in 0..num_sections {
        let sh = sec_table + i * 40;
        let name_bytes = &img[sh..sh + 8];
        let end = name_bytes.iter().position(|&c| c == 0).unwrap_or(8);
        let name = String::from_utf8_lossy(&name_bytes[..end]).to_string();

        let vsize = u32at(img, sh + 8);
        let vaddr = u32at(img, sh + 12);
        if (vaddr as usize) >= img.len() {
            return Err(format!("section {name} starts past the end of the image"));
        }
        first_vaddr = first_vaddr.min(vaddr);

        // Clamp to what was actually captured: the last section's VirtualSize
        // can round past SizeOfImage, and a raw size beyond the file would
        // make the loader read off the end.
        let avail = img.len() as u32 - vaddr;
        let raw_size = align_up(vsize, ALIGN).min(avail);

        put_u32(img, sh + 16, raw_size); // SizeOfRawData
        put_u32(img, sh + 20, vaddr); // PointerToRawData

        out.push(Section { name, vaddr, vsize, raw_size });
    }

    // Headers occupy everything before the first section once re-aligned.
    if first_vaddr != u32::MAX {
        put_u32(img, opt + 0x3C, first_vaddr); // SizeOfHeaders
    }
    Ok(out)
}

pub fn dump_module(
    pm: &dyn MemSource,
    out_path: &str,
    progress: &mut dyn FnMut(usize, usize),
) -> Result<DumpReport, String> {
    let base = pm.module_base();
    let (mut img, missing) = read_image(pm, progress);
    let sections = realign(&mut img, base)?;

    let mut f = std::fs::File::create(out_path)
        .map_err(|e| format!("cannot create {out_path}: {e}"))?;
    f.write_all(&img).map_err(|e| format!("cannot write {out_path}: {e}"))?;

    Ok(DumpReport { base, size: img.len(), missing_pages: missing, sections })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a minimal PE32+ image whose sections are laid out in memory
    /// (packed at 0x1000) with on-disk-style header values to be corrected.
    fn synthetic_image() -> Vec<u8> {
        let mut img = vec![0u8; 0x4000];
        img[0..2].copy_from_slice(b"MZ");
        let e_lfanew: u32 = 0x80;
        put_u32(&mut img, 0x3C, e_lfanew);
        let e = e_lfanew as usize;
        img[e..e + 4].copy_from_slice(b"PE\0\0");
        // FILE_HEADER: 2 sections, optional header 0xF0 bytes.
        img[e + 4 + 2..e + 4 + 4].copy_from_slice(&2u16.to_le_bytes());
        img[e + 4 + 16..e + 4 + 18].copy_from_slice(&0xF0u16.to_le_bytes());
        let opt = e + 4 + 20;
        img[opt..opt + 2].copy_from_slice(&0x20Bu16.to_le_bytes());
        put_u64(&mut img, opt + 0x18, 0x1_4000_0000); // preferred base
        put_u32(&mut img, opt + 0x20, 0x1000); // SectionAlignment
        put_u32(&mut img, opt + 0x24, 0x200); // FileAlignment (on-disk)
        put_u32(&mut img, opt + 0x3C, 0x400); // SizeOfHeaders (on-disk)

        let sec = opt + 0xF0;
        // .text at RVA 0x1000, vsize 0x1800; on-disk raw offset 0x400.
        img[sec..sec + 5].copy_from_slice(b".text");
        put_u32(&mut img, sec + 8, 0x1800);
        put_u32(&mut img, sec + 12, 0x1000);
        put_u32(&mut img, sec + 16, 0x1800);
        put_u32(&mut img, sec + 20, 0x400);
        // .data at RVA 0x3000, vsize 0x900 — rounds to 0x1000, exactly the
        // remaining image, which exercises the clamp.
        let sec2 = sec + 40;
        img[sec2..sec2 + 5].copy_from_slice(b".data");
        put_u32(&mut img, sec2 + 8, 0x900);
        put_u32(&mut img, sec2 + 12, 0x3000);
        put_u32(&mut img, sec2 + 16, 0x900);
        put_u32(&mut img, sec2 + 20, 0x1C00);
        img
    }

    #[test]
    fn realign_maps_raw_offsets_onto_rvas() {
        let mut img = synthetic_image();
        let secs = realign(&mut img, 0x7FF7_971D_0000).unwrap();

        assert_eq!(secs.len(), 2);
        assert_eq!(secs[0].name, ".text");
        for s in &secs {
            let sec = 0x80 + 4 + 20 + 0xF0 + if s.name == ".text" { 0 } else { 40 };
            assert_eq!(u32at(&img, sec + 20), s.vaddr, "PointerToRawData == RVA");
            assert_eq!(u32at(&img, sec + 16), s.raw_size);
        }
        assert_eq!(secs[0].raw_size, 0x2000, "vsize 0x1800 rounds up to 0x2000");
    }

    #[test]
    fn realign_writes_the_runtime_base_and_alignment() {
        let mut img = synthetic_image();
        realign(&mut img, 0x7FF7_971D_0000).unwrap();
        let opt = 0x80 + 4 + 20;
        assert_eq!(
            u64::from_le_bytes(img[opt + 0x18..opt + 0x20].try_into().unwrap()),
            0x7FF7_971D_0000
        );
        assert_eq!(u32at(&img, opt + 0x24), ALIGN, "FileAlignment");
        assert_eq!(u32at(&img, opt + 0x3C), 0x1000, "SizeOfHeaders == first section RVA");
    }

    /// The final section's rounded size must not promise bytes the dump does
    /// not contain, or the loader reads off the end of the file.
    #[test]
    fn realign_clamps_the_last_section_to_the_captured_image() {
        let mut img = synthetic_image();
        let secs = realign(&mut img, 0x1_4000_0000).unwrap();
        let data = secs.iter().find(|s| s.name == ".data").unwrap();
        assert_eq!(data.vaddr as usize + data.raw_size as usize, img.len());
    }

    #[test]
    fn realign_rejects_non_pe_input() {
        let mut junk = vec![0u8; 0x1000];
        assert!(realign(&mut junk, 0).is_err());
    }
}
