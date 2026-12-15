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
        // Programs that call nothing in it (cosmo-web-helper's tests, the
        // examples) would warn that the delay-load is ignored (LNK4199).
        println!("cargo:rustc-link-arg=/IGNORE:4199");
        println!("cargo:rustc-link-lib=delayimp");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        // libcef.so beside the program (a folder install, target/), one up
        // (cargo's test programs in target/*/deps) or in a package's
        // lib/cosmo-desktop (bin/ beside it).
        println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN:$ORIGIN/..:$ORIGIN/../lib/cosmo-desktop");
    }
}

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
