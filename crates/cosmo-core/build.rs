//! Bundles the Cosmo plugins catalog (the `cosmo-plugins` submodule at the
//! repository root) into the build: every `.md` and `.toml` file of it,
//! as `(path inside the catalog, text)` in `$OUT_DIR/bundled_plugins.rs`
//! (read by `plugin_catalog::bundled`).

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

fn main() {
    let root = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("../../cosmo-plugins");
    println!("cargo:rerun-if-changed={}", root.display());
    if !root.join("catalog.toml").is_file() {
        panic!("cosmo-plugins missing: run `git submodule update --init cosmo-plugins` in the repository root");
    }
    let mut files = vec![];
    collect(&root, &root, &mut files);
    files.sort();
    let mut out = String::from("pub(crate) const FILES: &[(&str, &str)] = &[\n");
    for (rel, abs) in files {
        writeln!(out, "    ({rel:?}, include_str!({:?})),", abs.display().to_string()).unwrap();
    }
    out.push_str("];\n");
    std::fs::write(PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("bundled_plugins.rs"), out).unwrap();
}

fn collect(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    let mut entries: Vec<_> = std::fs::read_dir(dir).unwrap().flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let path = e.path();
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            collect(root, &path, out);
        } else if (name.ends_with(".md") || name.ends_with(".toml")) && !(dir == root && name == "README.md") {
            let rel = path.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/");
            let abs = path.canonicalize().unwrap();
            out.push((rel, PathBuf::from(abs.to_string_lossy().trim_start_matches(r"\\?\"))));
        }
    }
}
