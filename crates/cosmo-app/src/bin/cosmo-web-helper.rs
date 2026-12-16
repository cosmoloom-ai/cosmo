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
    let args = cef::args::Args::new();
    // macOS: the process enters Chromium's sandbox (when the app asked for
    // it) before anything else, the framework included, is loaded; then the
    // framework is loaded by hand, from the folder the helper bundles are in
    // (`Contents/Frameworks`, three folders up).
    #[cfg(target_os = "macos")]
    let (sandbox, _loader) = {
        let Ok(exe) = std::env::current_exe() else { std::process::exit(1) };
        let Some(sandbox) = mac_sandbox::Sandbox::enter(&exe, args.as_main_args()) else { std::process::exit(1) };
        let loader = cef::library_loader::LibraryLoader::new(&exe, true);
        if !loader.load() {
            std::process::exit(1);
        }
        (sandbox, loader)
    };
    let _ = cef::api_hash(cef::sys::CEF_API_VERSION_LAST, 0);
    let mut app = web_shared::app(None);
    let code = cef::execute_process(Some(args.as_main_args()), Some(&mut app), std::ptr::null_mut());
    // The sandbox's context goes right before the process ends (CEF's rule).
    #[cfg(target_os = "macos")]
    drop(sandbox);
    std::process::exit(code);
}

/// Chromium's macOS sandbox (Seatbelt) for a helper process, from
/// `libcef_sandbox.dylib` in the framework's `Libraries/`. A process the app
/// started sandboxed (`--seatbelt-client`) takes its rules here; any other
/// (the app runs Chromium without the sandbox) goes on as it is.
#[cfg(target_os = "macos")]
mod mac_sandbox {
    use std::ffi::{CString, c_char, c_int, c_void};
    use std::path::Path;

    unsafe extern "C" {
        fn dlopen(path: *const c_char, mode: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    }
    const RTLD_NOW: c_int = 0x2;
    const RTLD_LOCAL: c_int = 0x4;

    type Initialize = unsafe extern "C" fn(argc: c_int, argv: *mut *mut c_char) -> *mut c_void;
    type Destroy = unsafe extern "C" fn(context: *mut c_void);

    pub struct Sandbox {
        context: *mut c_void,
        destroy: Destroy,
    }

    impl Sandbox {
        /// `None`: the library is not there or the sandbox could not be
        /// entered; the helper must not run then.
        pub fn enter(exe: &Path, args: &cef::MainArgs) -> Option<Sandbox> {
            // `<Helper>.app/Contents/MacOS/<exe>` → `Contents/Frameworks`.
            let lib = exe.parent()?.join("../../../Chromium Embedded Framework.framework/Libraries/libcef_sandbox.dylib");
            let lib = CString::new(lib.canonicalize().ok()?.into_os_string().into_encoded_bytes()).ok()?;
            // SAFETY: a NUL-terminated path; the library stays loaded for the
            // process's life (never closed). The symbols are CEF's
            // `cef_sandbox_initialize` and `cef_sandbox_destroy`, with the
            // signatures of `cef_sandbox_mac.h`.
            unsafe {
                let handle = dlopen(lib.as_ptr(), RTLD_NOW | RTLD_LOCAL);
                if handle.is_null() {
                    return None;
                }
                let init = dlsym(handle, c"cef_sandbox_initialize".as_ptr());
                let destroy = dlsym(handle, c"cef_sandbox_destroy".as_ptr());
                if init.is_null() || destroy.is_null() {
                    return None;
                }
                let init: Initialize = std::mem::transmute::<*mut c_void, Initialize>(init);
                let destroy: Destroy = std::mem::transmute::<*mut c_void, Destroy>(destroy);
                let context = init(args.argc, args.argv);
                (!context.is_null()).then_some(Sandbox { context, destroy })
            }
        }
    }

    impl Drop for Sandbox {
        fn drop(&mut self) {
            // SAFETY: the context `cef_sandbox_initialize` gave, destroyed once.
            unsafe { (self.destroy)(self.context) }
        }
    }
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
