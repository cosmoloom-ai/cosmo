//! Chromium's helper processes for Cosmo (renderer, GPU, network, …): the
//! app starts this program, never a person. On macOS it is copied into the
//! helper bundles Chromium expects (`Cosmo Helper.app`, `Cosmo Helper
//! (GPU).app`, … in `Contents/Frameworks`); on Windows and Linux it lies
//! next to `cosmo-desktop`.

// No console window for the helpers on Windows.
#![cfg_attr(windows, windows_subsystem = "windows")]

#[path = "../web_shared.rs"]
mod web_shared;

fn main() {
    quiet_stderr();
    // macOS: the framework is loaded by hand, from the folder the helper
    // bundles are in (`Contents/Frameworks`, three folders up).
    #[cfg(target_os = "macos")]
    let _loader = {
        let Ok(exe) = std::env::current_exe() else { std::process::exit(1) };
        let loader = cef::library_loader::LibraryLoader::new(&exe, true);
        if !loader.load() {
            std::process::exit(1);
        }
        loader
    };
    let _ = cef::api_hash(cef::sys::CEF_API_VERSION_LAST, 0);
    let args = cef::args::Args::new();
    let mut app = web_shared::app(None);
    std::process::exit(cef::execute_process(Some(args.as_main_args()), Some(&mut app), std::ptr::null_mut()));
}

/// Chromium's processes write what they log to the app's `chromium.log`
/// and to the terminal: release builds keep the terminal for the app's own
/// lines (`COSMO_WEB_LOG` set: both, as debug builds do).
fn quiet_stderr() {
    #[cfg(unix)]
    if !cfg!(debug_assertions) && std::env::var_os("COSMO_WEB_LOG").is_none() {
        use std::os::fd::AsRawFd;
        unsafe extern "C" {
            fn dup2(from: i32, to: i32) -> i32;
        }
        if let Ok(null) = std::fs::OpenOptions::new().write(true).open("/dev/null") {
            // SAFETY: both are open descriptors; nothing has started yet.
            unsafe {
                dup2(null.as_raw_fd(), 2);
            }
        }
    }
}
