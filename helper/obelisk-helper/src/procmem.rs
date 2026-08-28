//! Native (same-OS) process memory access: find process by exe name, locate
//! the main module, enumerate readable regions, and ReadProcessMemory.
//! READ ONLY — this module contains no write primitives by design (spectator
//! tool).
//!
//! This is one implementation of [`MemSource`]; [`crate::vmm::VmmSource`] is
//! the host-to-guest alternative. Only the two genuinely OS-specific
//! operations live here — typed reads, chunked sweeps and module scanning are
//! shared by every backend.

#![cfg(windows)]

use std::ffi::c_void;

use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Module32FirstW, Module32NextW, Process32FirstW, Process32NextW,
    MODULEENTRY32W, PROCESSENTRY32W, TH32CS_SNAPMODULE, TH32CS_SNAPMODULE32, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Memory::{
    VirtualQueryEx, MEMORY_BASIC_INFORMATION, MEM_COMMIT, MEM_IMAGE, MEM_MAPPED, MEM_PRIVATE, PAGE_EXECUTE,
    PAGE_EXECUTE_READ, PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY, PAGE_GUARD, PAGE_NOACCESS,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
};
use windows_sys::Win32::System::Diagnostics::Debug::ReadProcessMemory;

use crate::memsource::{MemSource, Region};

fn wide_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

pub struct ProcMem {
    handle: HANDLE,
    pub pid: u32,
    pub module_base: u64,
    pub module_size: u64,
    pub exe_path: String,
}

// The HANDLE is a raw pointer; ReadProcessMemory and VirtualQueryEx on it are
// OS-thread-safe, and this struct holds no mutable state, so concurrent reads
// from sweep worker threads are sound.
unsafe impl Send for ProcMem {}
unsafe impl Sync for ProcMem {}

impl Drop for ProcMem {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.handle) };
    }
}

/// Find the first process whose exe image name matches (case-insensitive).
pub fn find_pid(exe_name: &str) -> Option<u32> {
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        let mut found = None;
        if Process32FirstW(snap, &mut entry) != 0 {
            loop {
                let name = wide_to_string(&entry.szExeFile);
                if name.eq_ignore_ascii_case(exe_name) {
                    found = Some(entry.th32ProcessID);
                    break;
                }
                if Process32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
        found
    }
}

impl ProcMem {
    pub fn attach(exe_name: &str) -> Result<ProcMem, String> {
        let pid = find_pid(exe_name).ok_or_else(|| format!("process not found: {exe_name}"))?;
        unsafe {
            let handle = OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                return Err(format!("OpenProcess failed for pid {pid} (try running as admin)"));
            }
            let (base, size, path) = main_module(pid, exe_name)
                .ok_or_else(|| format!("main module not found for {exe_name}"))?;
            Ok(ProcMem { handle, pid, module_base: base, module_size: size, exe_path: path })
        }
    }
}

impl MemSource for ProcMem {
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
        &self.exe_path
    }

    fn describe(&self) -> String {
        "this machine (ReadProcessMemory)".to_string()
    }

    fn read_bytes(&self, addr: u64, len: usize) -> Option<Vec<u8>> {
        let mut buf = vec![0u8; len];
        if self.read_into(addr, &mut buf) {
            Some(buf)
        } else {
            None
        }
    }

    /// Straight into the caller's buffer — sweeps reuse one buffer per walk.
    fn read_into(&self, addr: u64, buf: &mut [u8]) -> bool {
        let mut read = 0usize;
        let ok = unsafe {
            ReadProcessMemory(
                self.handle,
                addr as *const c_void,
                buf.as_mut_ptr() as *mut c_void,
                buf.len(),
                &mut read,
            )
        };
        ok != 0 && read == buf.len()
    }

    /// Enumerate committed, readable regions across the whole user address
    /// space. Only image and private commit are returned: statics live in the
    /// former and the heap in the latter, while file mappings are large and
    /// never hold game state — skipping them keeps a full scan quick.
    fn readable_regions(&self) -> Vec<Region> {
        const USER_SPACE_END: u64 = 0x7FFF_FFFF_FFFF;
        let mut out = Vec::new();
        let mut addr: u64 = 0;
        while addr < USER_SPACE_END {
            let mut mbi: MEMORY_BASIC_INFORMATION = unsafe { std::mem::zeroed() };
            let got = unsafe {
                VirtualQueryEx(
                    self.handle,
                    addr as *const c_void,
                    &mut mbi,
                    std::mem::size_of::<MEMORY_BASIC_INFORMATION>(),
                )
            };
            if got == 0 {
                break;
            }
            let base = mbi.BaseAddress as u64;
            let size = mbi.RegionSize;
            let next = base.saturating_add(size as u64);

            let readable = mbi.State == MEM_COMMIT
                && (mbi.Protect & PAGE_GUARD) == 0
                && (mbi.Protect & PAGE_NOACCESS) == 0
                && mbi.Protect != 0;
            let is_image = mbi.Type == MEM_IMAGE;
            let is_private = mbi.Type == MEM_PRIVATE;

            if readable && (is_image || is_private) && size > 0 {
                let executable = (mbi.Protect
                    & (PAGE_EXECUTE | PAGE_EXECUTE_READ | PAGE_EXECUTE_READWRITE | PAGE_EXECUTE_WRITECOPY))
                    != 0;
                out.push(Region { base, size, is_image, executable });
            }
            if next <= addr {
                break;
            }
            addr = next;
        }
        out
    }

    /// The mappings `readable_regions` leaves out — `MEM_MAPPED` only, so the
    /// two sets are disjoint and a caller sweeping both never reads a region
    /// twice.
    fn mapped_regions(&self) -> Vec<Region> {
        const USER_SPACE_END: u64 = 0x7FFF_FFFF_FFFF;
        let mut out = Vec::new();
        let mut addr: u64 = 0;
        while addr < USER_SPACE_END {
            let mut mbi: MEMORY_BASIC_INFORMATION = unsafe { std::mem::zeroed() };
            let got = unsafe {
                VirtualQueryEx(
                    self.handle,
                    addr as *const c_void,
                    &mut mbi,
                    std::mem::size_of::<MEMORY_BASIC_INFORMATION>(),
                )
            };
            if got == 0 {
                break;
            }
            let base = mbi.BaseAddress as u64;
            let size = mbi.RegionSize;
            let next = base.saturating_add(size as u64);

            let readable = mbi.State == MEM_COMMIT
                && (mbi.Protect & PAGE_GUARD) == 0
                && (mbi.Protect & PAGE_NOACCESS) == 0
                && mbi.Protect != 0;
            if readable && mbi.Type == MEM_MAPPED && size > 0 {
                out.push(Region { base, size, is_image: false, executable: false });
            }
            if next <= addr {
                break;
            }
            addr = next;
        }
        out
    }
}

fn main_module(pid: u32, exe_name: &str) -> Option<(u64, u64, String)> {
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid);
        if snap == windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            return None;
        }
        let mut entry: MODULEENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<MODULEENTRY32W>() as u32;
        let mut result = None;
        if Module32FirstW(snap, &mut entry) != 0 {
            loop {
                let name = wide_to_string(&entry.szModule);
                if name.eq_ignore_ascii_case(exe_name) {
                    let path = wide_to_string(&entry.szExePath);
                    result = Some((entry.modBaseAddr as u64, entry.modBaseSize as u64, path));
                    break;
                }
                if Module32NextW(snap, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snap);
        result
    }
}
