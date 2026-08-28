//! Caster hotkeys the helper WATCHES rather than claims.
//!
//! Electron's `globalShortcut` registers a system hotkey (`RegisterHotKey`),
//! which takes the chord away from every other program: with Obelisk running,
//! nothing else on the machine ever sees it. For a plain chord like Alt+T
//! that is a real cost — the caster's other tools keep their own bindings.
//!
//! This thread instead samples `GetAsyncKeyState`, which only OBSERVES the
//! keyboard: the keystroke still reaches whichever window has focus, and this
//! process merely notices it went by. The chord fires on its rising edge (the
//! sample where it is first held), so holding the keys down is one press.
//! Sampling every 15 ms cannot miss a human keypress, which lasts far longer.
//!
//! The app only hears these while the helper is running, i.e. while the game
//! memory provider is active — the mock provider has no helper, so the chord
//! does nothing there.

#![cfg(windows)]

use std::time::Duration;

use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN,
};

use crate::protocol::HelperEvt;

const SAMPLE: Duration = Duration::from_millis(15);
/// Virtual-key code of the letter T (the ASCII code, as for every letter).
const VK_T: u16 = 0x54;

fn down(vk: u16) -> bool {
    // High bit set: the key is down right now.
    (unsafe { GetAsyncKeyState(vk as i32) } as u16 & 0x8000) != 0
}

/// Start watching. Never returns an error and never blocks the caller.
pub fn spawn() {
    std::thread::spawn(|| {
        let mut held = false;
        loop {
            // Alt+T exactly: neither Control nor Win held, so the chord is
            // not a superset of someone else's Ctrl+Alt+T or Win+Alt+T.
            let chord = down(VK_MENU)
                && down(VK_T)
                && !down(VK_CONTROL)
                && !down(VK_LWIN)
                && !down(VK_RWIN);
            if chord && !held {
                crate::emit(&HelperEvt::Hotkey { name: "swapSides".into() });
            }
            held = chord;
            std::thread::sleep(SAMPLE);
        }
    });
}
