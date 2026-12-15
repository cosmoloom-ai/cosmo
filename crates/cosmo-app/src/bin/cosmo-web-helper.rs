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
