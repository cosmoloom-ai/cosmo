//! Embeds the app icon in the Windows executable as resource 1, which GPUI
//! loads for the window, title bar and taskbar, and the UI scripts
//! (`ui/**/*.js`) in the binary: `$OUT_DIR/ui_bundle.rs` lists every script
//! with its text (`src/jsui/bundle.rs` includes it).

use std::path::{Path, PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=assets/icon/cosmo.ico");
    bundle_ui_scripts();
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
