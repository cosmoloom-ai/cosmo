//! Show a file in the system's file manager, or open it with its default
//! app. Every "Reveal in File Explorer" / "Open" in the app goes through
//! here: Windows Explorer finds only a plain, absolute path with
//! backslashes (`a/b/c.rs` joined onto a root, or a `\\?\` canonical path,
//! opens nothing), and a file that is gone shows its nearest folder instead.

use gpui_kit::*;
use std::path::{Path, PathBuf};

/// Select `path` in the file manager (Explorer, Finder, ...).
pub fn reveal(path: &Path, cx: &App) {
    let path = native(path);
    match existing(&path) {
        Some(p) if p == path => cx.reveal_path(&p),
        // Gone (deleted, renamed): open the nearest folder that is there.
        Some(dir) => cx.open_with_system(&dir),
        None => {}
    }
}

/// Open `path` with the app the system uses for it.
pub fn open(path: &Path, cx: &App) {
    cx.open_with_system(&native(path));
}

/// `path` as this system's file manager expects it.
pub fn native(path: &Path) -> PathBuf {
    PathBuf::from(native_str(&path.to_string_lossy(), cfg!(windows)))
}

/// The path itself if it exists, else its nearest existing ancestor.
fn existing(path: &Path) -> Option<PathBuf> {
    path.ancestors().find(|p| !p.as_os_str().is_empty() && p.exists()).map(Path::to_path_buf)
}

/// On Windows: no `\\?\` prefix (`\\?\UNC\host\share` back to
/// `\\host\share`), backslashes only, no doubled separators, and `.` /
/// `..` steps resolved. Elsewhere the path is left as it is.
fn native_str(s: &str, windows: bool) -> String {
    if !windows {
        return s.to_string();
    }
    let s = s.replace('/', "\\");
    let (prefix, rest) = if let Some(r) = s.strip_prefix(r"\\?\UNC\") {
        (r"\\".to_string(), r.to_string())
    } else if let Some(r) = s.strip_prefix(r"\\?\") {
        (String::new(), r.to_string())
    } else if let Some(r) = s.strip_prefix(r"\\") {
        (r"\\".to_string(), r.to_string())
    } else {
        (String::new(), s)
    };
    let mut parts: Vec<&str> = Vec::new();
    for part in rest.split('\\') {
        match part {
            "" | "." => {}
            // Never above the drive or the share.
            ".." => {
                if parts.len() > 1 {
                    parts.pop();
                }
            }
            p => parts.push(p),
        }
    }
    let mut out = prefix + &parts.join("\\");
    // A bare drive (`C:`) is the drive's root.
    if out.len() == 2 && out.ends_with(':') {
        out.push('\\');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{existing, native_str};

    #[test]
    fn windows_paths_explorer_can_open() {
        // A file deep in the tree: the root joined with a `/` relative path.
        assert_eq!(native_str(r"C:\Users\me\repo\crates/app/src/main.rs", true), r"C:\Users\me\repo\crates\app\src\main.rs");
        assert_eq!(native_str(r"\\?\C:\Users\me\repo\a/b/c.rs", true), r"C:\Users\me\repo\a\b\c.rs");
        assert_eq!(native_str(r"\\?\UNC\host\share\dir/f.txt", true), r"\\host\share\dir\f.txt");
        assert_eq!(native_str(r"\\host\share\x//y", true), r"\\host\share\x\y");
        assert_eq!(native_str(r"C:\repo\.\a\..\b\f.rs", true), r"C:\repo\b\f.rs");
        assert_eq!(native_str("C:/", true), r"C:\");
        assert_eq!(native_str(r"C:\a\b\", true), r"C:\a\b");
    }

    #[test]
    fn other_systems_keep_the_path() {
        assert_eq!(native_str("/home/me/repo/a/b.rs", false), "/home/me/repo/a/b.rs");
    }

    #[test]
    fn a_missing_file_falls_back_to_its_folder() {
        let dir = std::env::temp_dir();
        let gone = dir.join("cosmo-reveal-test-missing").join("deeper").join("f.rs");
        assert_eq!(existing(&gone).as_deref(), Some(dir.as_path()));
        assert_eq!(existing(&dir).as_deref(), Some(dir.as_path()));
    }
}
