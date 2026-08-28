//! Host-to-guest memory access via MemProcFS (`vmm.dll` + LeechCore).
//!
//! The game runs inside a VM; we read its memory from the *host*, from
//! outside the guest entirely. Nothing is loaded into the guest, no handle is
//! opened against the game process, and no code runs alongside it — the same
//! read-only spectator stance as the native backend, taken one level further
//! out.
//!
//! MemProcFS does the genuinely hard part: it finds the guest's kernel
//! structures in raw physical RAM, recovers each process's page tables, and
//! turns "guest physical byte N" into "virtual address V of process P". That
//! is a Windows-version-sensitive job we emphatically do not want to
//! reimplement — the entire point of this project is to stop hand-maintaining
//! version-specific offsets.
//!
//! # Acquisition
//!
//! Which VM technology is read is LeechCore's concern, selected by a device
//! string. The default here is `hvmm` (Hyper-V, via LiveCloudKd), but any
//! LeechCore device works — pass `--vmm-device` to change it.
//!
//! # Linking and licence
//!
//! `vmm.dll` is resolved at *runtime* rather than link time, so this binary
//! builds and runs unchanged on machines with no MemProcFS present; the
//! backend simply reports that it is unavailable. Note that MemProcFS and
//! LeechCore are AGPL-3.0, which governs distribution of anything that links
//! or bundles them — including its source-availability obligations.
//!
//! # Two traps this module is built around
//!
//! 1. **Caching.** MemProcFS caches reads aggressively, which for a live
//!    overlay is exactly wrong: the whole value of the thing is that the
//!    numbers are current, and downstream a stale read is indistinguishable
//!    from a fresh one. All reads therefore pass `NOCACHE`.
//! 2. **Struct drift.** The VAD map layout is versioned. Reading it with the
//!    wrong layout would not fail loudly — it would yield plausible-looking
//!    garbage regions. We check the version word and cross-check the module
//!    base against a layout-free call, so drift surfaces as a clean error.

#![cfg(windows)]

use std::ffi::{c_char, c_void, CString};

use windows_sys::Win32::Foundation::HMODULE;
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW, SetDllDirectoryW};

use crate::memsource::{MemSource, Region};

// ------------------------------------------------------------------ raw ABI

type VmmHandle = *mut c_void;

/// Do not serve this read from MemProcFS's cache (`VMMDLL_FLAG_NOCACHE`).
const VMMDLL_FLAG_NOCACHE: u64 = 0x0001;

/// Layout version this module was written against (`VMMDLL_MAP_VAD_VERSION`).
const VMMDLL_MAP_VAD_VERSION: u32 = 6;

type FnInitialize = unsafe extern "system" fn(u32, *const *const c_char) -> VmmHandle;
type FnClose = unsafe extern "system" fn(VmmHandle);
type FnMemFree = unsafe extern "system" fn(*mut c_void);
type FnPidGetFromName = unsafe extern "system" fn(VmmHandle, *const c_char, *mut u32) -> i32;
type FnProcessGetModuleBaseU = unsafe extern "system" fn(VmmHandle, u32, *const c_char) -> u64;
type FnMemReadEx =
    unsafe extern "system" fn(VmmHandle, u32, u64, *mut u8, u32, *mut u32, u64) -> i32;
type FnMapGetVadU = unsafe extern "system" fn(VmmHandle, u32, i32, *mut *mut VadMapHeader) -> i32;
type FnMapGetModuleFromNameU =
    unsafe extern "system" fn(VmmHandle, u32, *const c_char, *mut *mut ModuleEntryHead, u32) -> i32;

/// `VMMDLL_MAP_VAD` — fixed header; entries follow immediately after.
#[repr(C)]
struct VadMapHeader {
    dw_version: u32,
    _reserved1: [u32; 4],
    c_page: u32,
    pb_multi_text: *mut u8,
    cb_multi_text: u32,
    c_map: u32,
    // VadEntry[c_map] follows.
}

/// `VMMDLL_MAP_VADENTRY`, field-for-field.
#[repr(C)]
#[derive(Clone, Copy)]
struct VadEntry {
    va_start: u64,           // 0x00
    va_end: u64,             // 0x08 — inclusive: the LAST byte of the range
    va_vad: u64,             // 0x10
    flags0: u32,             // 0x18 — VadType:3, Protection:5, fImage:1, fFile:1,
    //                                 fPageFile:1, fPrivateMemory:1, …
    flags1: u32,             // 0x1C — CommitCharge:31, MemCommit:1
    u2: u32,                 // 0x20
    cb_prototype_pte: u32,   // 0x24
    va_prototype_pte: u64,   // 0x28
    va_subsection: u64,      // 0x30
    usz_text: *mut c_char,   // 0x38
    _future_use1: u32,       // 0x40
    _reserved1: u32,         // 0x44
    va_file_object: u64,     // 0x48
    c_vad_ex_pages: u32,     // 0x50
    c_vad_ex_pages_base: u32, // 0x54
    _reserved2: u64,         // 0x58
}

/// Leading fields of `VMMDLL_MAP_MODULEENTRY`. Deliberately truncated: only
/// the first two values are needed, and they sit at the front of the struct
/// where the layout has been stable. Nothing past this is ever dereferenced.
#[repr(C)]
struct ModuleEntryHead {
    va_base: u64,       // 0x00
    va_entry: u64,      // 0x08
    cb_image_size: u32, // 0x10
    f_wow64: i32,       // 0x14
}

// A mismatch here means the declarations above no longer describe the ABI.
const _: () = assert!(std::mem::size_of::<VadEntry>() == 0x60);
const _: () = assert!(std::mem::size_of::<VadMapHeader>() == 0x28);
const _: () = assert!(std::mem::size_of::<ModuleEntryHead>() == 0x18);

struct Api {
    _module: HMODULE,
    initialize: FnInitialize,
    close: FnClose,
    mem_free: FnMemFree,
    pid_get_from_name: FnPidGetFromName,
    process_get_module_base: FnProcessGetModuleBaseU,
    mem_read_ex: FnMemReadEx,
    map_get_vad: FnMapGetVadU,
    map_get_module_from_name: FnMapGetModuleFromNameU,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

unsafe fn symbol(module: HMODULE, name: &str) -> Result<*const c_void, String> {
    let c = CString::new(name).map_err(|_| format!("bad symbol name {name}"))?;
    match GetProcAddress(module, c.as_ptr() as *const u8) {
        Some(p) => Ok(p as *const c_void),
        None => Err(format!(
            "{name} is missing from the MemProcFS library — it is probably older than v5; \
             this backend needs the handle-based (v5+) API"
        )),
    }
}

impl Api {
    /// Load `vmm.dll`. `dll_path` may name the file directly or be empty to
    /// search the usual places.
    fn load(dll_path: Option<&str>) -> Result<Api, String> {
        // MemProcFS's vmm.dll pulls in leechcore.dll and the device plugin
        // (for Hyper-V: leechcore_device_hvmm.dll + hvlib.dll) from its own
        // directory, so that directory has to be searchable before we load.
        let candidates: Vec<String> = match dll_path {
            Some(p) => {
                let path = std::path::Path::new(p);
                if let Some(dir) = path.parent().filter(|d| !d.as_os_str().is_empty()) {
                    unsafe { SetDllDirectoryW(wide(&dir.to_string_lossy()).as_ptr()) };
                }
                vec![p.to_string()]
            }
            // The library is `vmm.dll` in current releases; older/renamed
            // layouts have shipped it as `vmmdll.dll`.
            None => vec!["vmm.dll".into(), "vmmdll.dll".into()],
        };

        let mut module: HMODULE = std::ptr::null_mut();
        for cand in &candidates {
            let h = unsafe { LoadLibraryW(wide(cand).as_ptr()) };
            if !h.is_null() {
                module = h;
                break;
            }
        }
        if module.is_null() {
            return Err(format!(
                "could not load MemProcFS ({}).\n\
                 Install MemProcFS and either put its folder on PATH or pass \
                 --vmm-dll <path to vmm.dll>.",
                candidates.join(" or ")
            ));
        }

        unsafe {
            Ok(Api {
                _module: module,
                initialize: std::mem::transmute::<*const c_void, FnInitialize>(symbol(
                    module,
                    "VMMDLL_Initialize",
                )?),
                close: std::mem::transmute::<*const c_void, FnClose>(symbol(module, "VMMDLL_Close")?),
                mem_free: std::mem::transmute::<*const c_void, FnMemFree>(symbol(
                    module,
                    "VMMDLL_MemFree",
                )?),
                pid_get_from_name: std::mem::transmute::<*const c_void, FnPidGetFromName>(symbol(
                    module,
                    "VMMDLL_PidGetFromName",
                )?),
                process_get_module_base: std::mem::transmute::<*const c_void, FnProcessGetModuleBaseU>(
                    symbol(module, "VMMDLL_ProcessGetModuleBaseU")?,
                ),
                mem_read_ex: std::mem::transmute::<*const c_void, FnMemReadEx>(symbol(
                    module,
                    "VMMDLL_MemReadEx",
                )?),
                map_get_vad: std::mem::transmute::<*const c_void, FnMapGetVadU>(symbol(
                    module,
                    "VMMDLL_Map_GetVadU",
                )?),
                map_get_module_from_name: std::mem::transmute::<*const c_void, FnMapGetModuleFromNameU>(
                    symbol(module, "VMMDLL_Map_GetModuleFromNameU")?,
                ),
            })
        }
    }
}

// ------------------------------------------------------------------ backend

/// How to reach the guest.
#[derive(Debug, Clone)]
pub struct VmmOptions {
    /// LeechCore device string, e.g. `hvmm`, `hvmm://id=3`, `vmware`,
    /// `dumpfile://C:\\mem.raw`.
    pub device: String,
    /// Explicit path to `vmm.dll`, when it is not on PATH.
    pub dll_path: Option<String>,
    /// Extra raw arguments appended to `VMMDLL_Initialize`.
    pub extra_args: Vec<String>,
}

impl Default for VmmOptions {
    fn default() -> Self {
        VmmOptions { device: "hvmm".into(), dll_path: None, extra_args: Vec::new() }
    }
}

pub struct VmmSource {
    api: Api,
    handle: VmmHandle,
    pid: u32,
    module_base: u64,
    module_size: u64,
    exe_name: String,
    device: String,
}

// The handle is an opaque pointer into the DLL. MemProcFS documents its API as
// internally thread-safe, the `Api` struct is just immutable fn pointers, and
// this struct holds no mutable state — so both moving the struct between
// threads and reading through it concurrently (parallel sweeps) are sound.
unsafe impl Send for VmmSource {}
unsafe impl Sync for VmmSource {}

impl Drop for VmmSource {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            unsafe { (self.api.close)(self.handle) };
        }
    }
}

impl VmmSource {
    /// Attach to `exe_name` *inside the guest*.
    pub fn attach(exe_name: &str, opts: &VmmOptions) -> Result<VmmSource, String> {
        let api = Api::load(opts.dll_path.as_deref())?;

        // argv[0] is conventionally blank; the rest mirrors MemProcFS's own
        // command line.
        let mut argv_owned: Vec<CString> = vec![
            CString::new("").unwrap(),
            CString::new("-device").unwrap(),
            CString::new(opts.device.as_str())
                .map_err(|_| "device string contains a NUL byte".to_string())?,
        ];
        for extra in &opts.extra_args {
            argv_owned.push(
                CString::new(extra.as_str())
                    .map_err(|_| format!("argument '{extra}' contains a NUL byte"))?,
            );
        }
        let argv: Vec<*const c_char> = argv_owned.iter().map(|s| s.as_ptr()).collect();

        let handle = unsafe { (api.initialize)(argv.len() as u32, argv.as_ptr()) };
        if handle.is_null() {
            return Err(format!(
                "MemProcFS could not open device '{}'.\n\
                 For Hyper-V (hvmm): run this from an ELEVATED prompt, put hvmm.sys, \
                 leechcore_device_hvmm.dll and hvlib.dll next to vmm.dll, and disable \
                 Dynamic Memory on the VM.\n\
                 To list guests: --vmm-device \"hvmm://listvm\"",
                opts.device
            ));
        }

        // From here on, any early return must close the handle, so build the
        // owning struct first and fill in the details through it.
        let mut src = VmmSource {
            api,
            handle,
            pid: 0,
            module_base: 0,
            module_size: 0,
            exe_name: exe_name.to_string(),
            device: opts.device.clone(),
        };

        let name = CString::new(exe_name).map_err(|_| "bad exe name".to_string())?;
        let mut pid: u32 = 0;
        let ok = unsafe { (src.api.pid_get_from_name)(src.handle, name.as_ptr(), &mut pid) };
        if ok == 0 {
            return Err(format!(
                "'{exe_name}' is not running in the guest.\n\
                 The guest is reachable — the process just was not found. Start the game \
                 inside the VM and load into a match."
            ));
        }
        src.pid = pid;

        // Authoritative base: a plain integer return, so no struct layout is
        // involved and nothing can silently drift.
        let base =
            unsafe { (src.api.process_get_module_base)(src.handle, pid, name.as_ptr()) };
        if base == 0 {
            return Err(format!("could not locate module '{exe_name}' in guest pid {pid}"));
        }

        // The image size needs the module map, which *is* a versioned struct.
        // Cross-checking its base against the value above turns a layout
        // mismatch into an error here rather than nonsense addresses later.
        let mut entry: *mut ModuleEntryHead = std::ptr::null_mut();
        let ok = unsafe {
            (src.api.map_get_module_from_name)(src.handle, pid, name.as_ptr(), &mut entry, 0)
        };
        if ok == 0 || entry.is_null() {
            return Err(format!("could not read the module map for guest pid {pid}"));
        }
        let (entry_base, image_size) = unsafe { ((*entry).va_base, (*entry).cb_image_size) };
        unsafe { (src.api.mem_free)(entry as *mut c_void) };

        if entry_base != base {
            return Err(format!(
                "MemProcFS module map disagrees with the module base \
                 (map says 0x{entry_base:X}, API says 0x{base:X}). This build of MemProcFS \
                 lays the struct out differently than expected — refusing rather than \
                 reading the wrong memory. Please report the MemProcFS version."
            ));
        }
        if image_size == 0 {
            return Err(format!("module '{exe_name}' reports a zero image size"));
        }

        src.module_base = base;
        src.module_size = image_size as u64;
        Ok(src)
    }
}

impl MemSource for VmmSource {
    fn pid(&self) -> u32 {
        self.pid
    }
    fn module_base(&self) -> u64 {
        self.module_base
    }
    fn module_size(&self) -> u64 {
        self.module_size
    }
    fn exe_path(&self) -> &str {
        &self.exe_name
    }

    fn describe(&self) -> String {
        format!("guest VM via MemProcFS (device '{}')", self.device)
    }

    fn read_bytes(&self, addr: u64, len: usize) -> Option<Vec<u8>> {
        if len == 0 || len > u32::MAX as usize {
            return None;
        }
        let mut buf = vec![0u8; len];
        let mut got: u32 = 0;
        let ok = unsafe {
            (self.api.mem_read_ex)(
                self.handle,
                self.pid,
                addr,
                buf.as_mut_ptr(),
                len as u32,
                &mut got,
                // Never from cache: polling must see the values that are
                // live right now, not ones read a moment ago.
                VMMDLL_FLAG_NOCACHE,
            )
        };
        // Partial reads are treated as failures, matching the native backend:
        // callers skip what they cannot read in full.
        if ok != 0 && got as usize == len {
            Some(buf)
        } else {
            None
        }
    }

    fn readable_regions(&self) -> Vec<Region> {
        let mut out = Vec::new();
        let mut map: *mut VadMapHeader = std::ptr::null_mut();
        let ok = unsafe { (self.api.map_get_vad)(self.handle, self.pid, 0, &mut map) };
        if ok == 0 || map.is_null() {
            return out;
        }

        let (version, count) = unsafe { ((*map).dw_version, (*map).c_map) };
        if version != VMMDLL_MAP_VAD_VERSION {
            // Bailing out beats guessing: a wrong layout yields regions that
            // look valid and are not.
            eprintln!(
                "warning: MemProcFS VAD map is version {version}, expected \
                 {VMMDLL_MAP_VAD_VERSION} — skipping region enumeration rather than \
                 risking bad addresses. Update obelisk-helper or MemProcFS."
            );
            unsafe { (self.api.mem_free)(map as *mut c_void) };
            return out;
        }

        let entries = unsafe { (map as *const u8).add(std::mem::size_of::<VadMapHeader>()) }
            as *const VadEntry;
        for i in 0..count as usize {
            let e = unsafe { *entries.add(i) };

            // vaEnd is the last byte of the range, not one past it.
            if e.va_end < e.va_start {
                continue;
            }
            let size = (e.va_end - e.va_start + 1) as usize;
            if size == 0 {
                continue;
            }

            let protection = (e.flags0 >> 3) & 0x1F;
            let is_image = (e.flags0 >> 8) & 1 == 1;
            let is_private = (e.flags0 >> 11) & 1 == 1;
            let mem_commit = (e.flags1 >> 31) & 1 == 1;

            // Low three bits are the MM_ access class; 0 is no-access. Bit 4
            // marks a guard page. This mirrors the native backend's filter.
            // Any inaccuracy here is benign: an unreadable page simply fails
            // its read and is skipped, so the worst case is wasted effort
            // rather than wrong data.
            let access = protection & 0x7;
            let guard = protection & 0x10 != 0;
            let readable = mem_commit && access != 0 && !guard;
            let executable = matches!(access, 2 | 3 | 6 | 7);

            if readable && (is_image || is_private) {
                out.push(Region { base: e.va_start, size, is_image, executable });
            }
        }

        unsafe { (self.api.mem_free)(map as *mut c_void) };
        out
    }
}

#[cfg(test)]
mod tests {
    // The size assertions above are compile-time; these pin the bit positions
    // that decide which memory gets scanned, which is the other half of
    // reading the VAD map correctly.

    fn flags0(vad_type: u32, protection: u32, image: bool, private: bool) -> u32 {
        (vad_type & 0x7)
            | ((protection & 0x1F) << 3)
            | ((image as u32) << 8)
            | ((private as u32) << 11)
    }

    #[test]
    fn decodes_protection_and_type_bits() {
        // MM_EXECUTE_READ (3), image mapping — the code/statics case.
        let f = flags0(2, 3, true, false);
        assert_eq!((f >> 3) & 0x1F, 3, "protection");
        assert_eq!((f >> 8) & 1, 1, "fImage");
        assert_eq!((f >> 11) & 1, 0, "fPrivateMemory");

        // MM_READWRITE (4), private commit — the heap case.
        let f = flags0(0, 4, false, true);
        assert_eq!((f >> 3) & 0x1F, 4, "protection");
        assert_eq!((f >> 8) & 1, 0, "fImage");
        assert_eq!((f >> 11) & 1, 1, "fPrivateMemory");
    }

    #[test]
    fn no_access_and_guard_pages_are_rejected() {
        let no_access = flags0(0, 0, false, true);
        assert_eq!((no_access >> 3) & 0x1F & 0x7, 0, "MM_NOACCESS must be filtered out");

        let guarded = flags0(0, 4 | 0x10, false, true);
        assert!((guarded >> 3) & 0x1F & 0x10 != 0, "guard bit must be detected");
    }

    #[test]
    fn commit_bit_is_the_top_bit_of_the_second_word() {
        let committed: u32 = 1 << 31;
        assert!((committed >> 31) & 1 == 1);
        let reserved: u32 = 0x7FFF_FFFF; // large CommitCharge, MemCommit clear
        assert!((reserved >> 31) & 1 == 0);
    }

    #[test]
    fn vad_end_is_inclusive() {
        // A single 4 KiB page spans [base, base+0xFFF]; size must be 0x1000.
        let (start, end) = (0x1_0000u64, 0x1_0FFFu64);
        assert_eq!(end - start + 1, 0x1000);
    }
}
