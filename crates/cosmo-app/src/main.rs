//! Cosmo desktop app's program (the app itself is the library, `lib.rs`).

// No console window next to the app in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    cosmo_app::run();
}
