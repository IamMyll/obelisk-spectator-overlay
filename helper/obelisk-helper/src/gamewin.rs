//! Locating the attached game's top-level window, so the overlay can dock to
//! its client area. Read-only queries — nothing here touches the window.
//!
//! Coordinates are physical screen pixels of the window's CLIENT area (the
//! part the game renders into, excluding title bar and borders). They are only
//! meaningful if this process is per-monitor DPI aware — see
//! [`become_dpi_aware`], which main() calls at startup. Without it Windows
//! virtualizes coordinates on scaled displays and the overlay would land in
//! the wrong place at anything other than 100% scaling.

#![cfg(windows)]

use windows_sys::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::ClientToScreen;
use windows_sys::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClientRect, GetForegroundWindow, GetWindow, GetWindowThreadProcessId, IsIconic,
    IsWindowVisible, GW_OWNER,
};

/// Client area of the game's main window, in physical screen pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct GameWindowRect {
    pub minimized: bool,
    /// Whether the game window is the foreground window right now — the
    /// overlay only wants to float over the game, not over whatever the user
    /// alt-tabbed to.
    pub focused: bool,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// Opt in to per-monitor DPI awareness. Failure is ignored: on Windows
/// versions without the API the process stays unaware and coordinates are
/// merely less precise, which beats not starting at all.
pub fn become_dpi_aware() {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

struct EnumState {
    pid: u32,
    best: HWND,
    best_area: i64,
}

unsafe extern "system" fn enum_cb(hwnd: HWND, lparam: LPARAM) -> i32 {
    let state = &mut *(lparam as *mut EnumState);
    let mut wpid = 0u32;
    GetWindowThreadProcessId(hwnd, &mut wpid);
    if wpid != state.pid || IsWindowVisible(hwnd) == 0 {
        return 1;
    }
    // Owned windows are dialogs and splash screens; the game view is unowned.
    if !GetWindow(hwnd, GW_OWNER).is_null() {
        return 1;
    }
    // The game process can own several top-level windows (launchers, message
    // pumps). The render window is reliably the largest by client area.
    let mut rc = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    if GetClientRect(hwnd, &mut rc) == 0 {
        return 1;
    }
    let area = i64::from(rc.right - rc.left) * i64::from(rc.bottom - rc.top);
    if area > state.best_area {
        state.best_area = area;
        state.best = hwnd;
    }
    1
}

/// Find the process's main window and report its client area. `None` when the
/// process has no visible top-level window on this desktop — which is also
/// what a guest-VM pid looks like from the host, so the vmm backend degrades
/// to "not found" rather than to a wrong rectangle.
pub fn find_game_window(pid: u32) -> Option<GameWindowRect> {
    let mut state = EnumState { pid, best: std::ptr::null_mut(), best_area: -1 };
    unsafe {
        EnumWindows(Some(enum_cb), &mut state as *mut EnumState as LPARAM);
        if state.best.is_null() {
            return None;
        }
        let focused = GetForegroundWindow() == state.best;
        if IsIconic(state.best) != 0 {
            // A minimized window's rect is the off-screen parking spot
            // (-32000, -32000); reporting it would fling the overlay there.
            return Some(GameWindowRect { minimized: true, focused, x: 0, y: 0, width: 0, height: 0 });
        }
        let mut rc = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        if GetClientRect(state.best, &mut rc) == 0 {
            return None;
        }
        let mut origin = POINT { x: 0, y: 0 };
        if ClientToScreen(state.best, &mut origin) == 0 {
            return None;
        }
        Some(GameWindowRect {
            minimized: false,
            focused,
            x: origin.x,
            y: origin.y,
            width: rc.right,
            height: rc.bottom,
        })
    }
}
