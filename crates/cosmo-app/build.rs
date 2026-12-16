//! Embeds the app icon in the Windows executable as resource 1, which GPUI
//! loads for the window, title bar and taskbar, and the UI scripts
//! (`ui/**/*.js`) in the binary: `$OUT_DIR/ui_bundle.rs` lists every script
//! with its text (`src/jsui/bundle.rs` includes it).

use std::path::{Path, PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=assets/icon/cosmo.ico");
    bundle_ui_scripts();
    cef_paths();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        #[cfg(windows)]
        {
            let mut res = winresource::WindowsResource::new();
            res.set_icon_with_id("assets/icon/cosmo.ico", "1");
            res.set("ProductName", "Cosmo");
            res.set("FileDescription", "Cosmo");
            res.compile().expect("embed Windows resources");
        }
    }
}

/// Where CEF is, for macOS debug builds to lay out its framework next to the
/// program (`ui::web_engine`): the folder the `cef` crate's build script used
/// (`CEF_PATH`, or the one it downloaded into, .cargo/config.toml). Linux: the
/// program finds `libcef.so` next to itself (and the tests one folder up).
fn cef_paths() {
    println!("cargo:rerun-if-env-changed=CEF_PATH");
    println!("cargo:rerun-if-env-changed=DEP_CEF_DLL_WRAPPER_CEF_DIR");
    if let Ok(dir) = std::env::var("DEP_CEF_DLL_WRAPPER_CEF_DIR").or_else(|_| std::env::var("CEF_PATH")) {
        println!("cargo:rustc-env=COSMO_CEF_DIR={dir}");
    }
    // Windows: libcef.dll loads when Chromium is first used, so a program
    // that never uses it (the tests in target/*/deps, a copy without
    // Chromium beside it) starts without it.
    if std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg=/DELAYLOAD:libcef.dll");
        for dll in DELAY_LOADED {
            println!("cargo:rustc-link-arg=/DELAYLOAD:{dll}");
        }
        // Programs that call nothing in one of them (cosmo-web-helper's
        // tests, the examples) would warn that the delay-load is ignored
        // (LNK4199).
        println!("cargo:rustc-link-arg=/IGNORE:4199");
        // The delay-load helper, for every program and library built here
        // (`rustc-link-lib` would reach the library alone).
        println!("cargo:rustc-link-arg=delayimp.lib");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        // libcef.so beside the program (a folder install, target/), one up
        // (cargo's test programs in target/*/deps) or in a package's
        // lib/cosmo-desktop (bin/ beside it).
        println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN:$ORIGIN/..:$ORIGIN/../lib/cosmo-desktop");
    }
}

/// Windows libraries the app's code loads when first called (`/DELAYLOAD`),
/// not as the program or library that holds it loads. A Windows package's
/// app is a library CEF's bootstrap program loads in every one of
/// Chromium's processes, sandboxed ones too, where the window system is
/// locked off: user32, gdi32 and what loads them (Direct3D, COM, the shell…)
/// must not load there as the library does. CEF's own list
/// (cef_variables.cmake, `CEF_DELAYLOAD_FLAGS`, less the two the C runtime
/// may call as it starts: the synchronisation API set and
/// bcryptprimitives) and what GPUI and the app add. packaging/windows/program
/// refuses a library that loads one not on it (`cosmo-win-program imports
/// --check`).
const DELAY_LOADED: &[&str] = &[
    "advapi32.dll", "api-ms-win-core-winrt-error-l1-1-0.dll", "api-ms-win-core-winrt-l1-1-0.dll",
    "api-ms-win-core-winrt-string-l1-1-0.dll", "api-ms-win-shcore-scaling-l1-1-1.dll", "avrt.dll",
    "bcrypt.dll", "cfgmgr32.dll", "combase.dll", "comctl32.dll", "comdlg32.dll",
    "coremessaging.dll", "credui.dll", "crypt32.dll", "cryptbase.dll", "cryptui.dll", "d2d1.dll",
    "d3d11.dll", "d3d12.dll", "d3d9.dll", "d3dcompiler_47.dll", "dbghelp.dll", "dcomp.dll",
    "dhcpcsvc.dll", "dwmapi.dll", "dwrite.dll", "dxcore.dll", "dxgi.dll", "dxva2.dll", "esent.dll",
    "fontsub.dll", "gdi32.dll", "gdiplus.dll", "hid.dll", "icuin.dll", "icuuc.dll", "imagehlp.dll",
    "imm32.dll", "iphlpapi.dll", "ksuser.dll", "mf.dll", "mfplat.dll", "mfreadwrite.dll",
    "mmdevapi.dll", "msi.dll", "msimg32.dll", "mswsock.dll", "ncrypt.dll", "netapi32.dll",
    "ole32.dll", "oleacc.dll", "oleaut32.dll", "opengl32.dll", "pdh.dll", "powrprof.dll",
    "propsys.dll", "psapi.dll", "rpcrt4.dll", "rstrtmgr.dll", "secur32.dll", "setupapi.dll",
    "shcore.dll", "shell32.dll", "shlwapi.dll", "textinputframework.dll", "uiautomationcore.dll",
    "urlmon.dll", "user32.dll", "userenv.dll", "usp10.dll", "uxtheme.dll", "version.dll", "wer.dll",
    "wevtapi.dll", "windowscodecs.dll", "winhttp.dll", "wininet.dll", "winmm.dll", "winspool.drv",
    "wintrust.dll", "winusb.dll", "ws2_32.dll", "wsock32.dll", "wtsapi32.dll",
];

/// Every `.js` file below `ui/` (sorted, `/` separated), as
/// `pub static FILES: &[(&str, &str)]` of (path, text).
fn bundle_ui_scripts() {
    let root = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("ui");
    println!("cargo:rerun-if-changed=ui");
    let mut files = Vec::new();
    walk(&root, &root, &mut files);
    files.sort();
    let mut out = String::from("pub static FILES: &[(&str, &str)] = &[\n");
    for (rel, abs) in &files {
        out.push_str(&format!("    ({rel:?}, include_str!({abs:?})),\n"));
    }
    out.push_str("];\n");
    let dest = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("ui_bundle.rs");
    std::fs::write(dest, out).expect("write ui_bundle.rs");
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, String)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let path = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        if path.is_dir() {
            println!("cargo:rerun-if-changed={}", path.display());
            walk(root, &path, out);
        } else if name.ends_with(".js") {
            println!("cargo:rerun-if-changed={}", path.display());
            let rel = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            out.push((rel, path.display().to_string()));
        }
    }
}
