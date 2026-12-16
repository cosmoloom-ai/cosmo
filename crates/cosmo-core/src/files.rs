//! The files of a workspace for the Code place, as the file explorer,
//! Quick Open and editor treat them:
//! - listing: every file and folder git does not ignore (hidden files too,
//!   `.git` never), so empty folders and untracked files show; it works in
//!   a folder without git as well. The ignored files are a separate list,
//!   Quick Open's second pass;
//! - natural order (`9`, `99`, `100`), directories first;
//! - file operations: new file / folder, rename, move, import from the OS
//!   (`name copy.ext`, `name copy 2.ext` on a clash), delete to the trash;
//! - Quick Open ranking (`quick-open-path-search`): fuzzy per term,
//!   word starts and file-name hits rank first, recent files lead;
//!   `path:line[:column]` opens at a place;
//! - line endings and the final newline on save (End of Line /
//!   Insert Final Newline).

use anyhow::{Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// The most entries a listing returns.
pub const LIST_LIMIT: usize = 50_000;

/// One entry of the tree: a path relative to the root with `/` separators.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub path: String,
    pub dir: bool,
}

fn rel_of(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let s = rel.to_string_lossy().replace('\\', "/");
    (!s.is_empty()).then_some(s)
}

fn walker(root: &Path, ignored_too: bool) -> ignore::Walk {
    ignore::WalkBuilder::new(root)
        .standard_filters(!ignored_too)
        .hidden(false)
        .require_git(false)
        .follow_links(false)
        .filter_entry(|e| e.file_name() != ".git")
        .build()
}

/// The files and folders git does not ignore, in no particular order.
pub fn list(root: &Path) -> Vec<Entry> {
    let mut out = Vec::new();
    for e in walker(root, false).flatten() {
        if out.len() >= LIST_LIMIT {
            break;
        }
        let Some(path) = rel_of(root, e.path()) else { continue };
        let dir = e.file_type().is_some_and(|t| t.is_dir());
        out.push(Entry { path, dir });
    }
    out
}

/// The files that git ignores (Quick Open's second pass), at most `limit`.
pub fn list_ignored(root: &Path, shown: &HashSet<String>, limit: usize) -> Vec<String> {
    let mut out = Vec::new();
    for e in walker(root, true).flatten() {
        if out.len() >= limit {
            break;
        }
        if !e.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Some(path) = rel_of(root, e.path()) else { continue };
        if !shown.contains(&path) {
            out.push(path);
        }
    }
    out
}

// ---- natural order -----------------------------------------------------------

/// Natural, numeric-aware name order, case-insensitive: `a2` before
/// `a10`; ties fall back to the exact text so the order is total.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let (ab, bb) = (a.as_bytes(), b.as_bytes());
    let (mut i, mut j) = (0, 0);
    while i < ab.len() && j < bb.len() {
        if ab[i].is_ascii_digit() && bb[j].is_ascii_digit() {
            let si = i;
            while i < ab.len() && ab[i].is_ascii_digit() {
                i += 1;
            }
            let sj = j;
            while j < bb.len() && bb[j].is_ascii_digit() {
                j += 1;
            }
            let na = a[si..i].trim_start_matches('0');
            let nb = b[sj..j].trim_start_matches('0');
            let ord = na.len().cmp(&nb.len()).then_with(|| na.cmp(nb));
            if ord != Ordering::Equal {
                return ord;
            }
            continue;
        }
        let ca = a[i..].chars().next().unwrap_or_default();
        let cb = b[j..].chars().next().unwrap_or_default();
        let ord = ca.to_lowercase().cmp(cb.to_lowercase());
        if ord != Ordering::Equal {
            return ord;
        }
        i += ca.len_utf8();
        j += cb.len_utf8();
    }
    (ab.len() - i).cmp(&(bb.len() - j)).then_with(|| a.cmp(b))
}

// ---- file operations ---------------------------------------------------------

/// A name typed for a new or renamed entry: one path segment.
pub fn check_name(name: &str) -> Result<()> {
    let n = name.trim();
    if n.is_empty() || n == "." || n == ".." || n.contains('/') || n.contains('\\') || n.contains('\0') {
        bail!(crate::i18n::t("files.bad_name"));
    }
    Ok(())
}

/// `root/rel`, refusing paths that climb out of the root.
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf> {
    let rel = rel.trim_matches('/');
    if rel.split('/').any(|p| p == "..") {
        bail!(crate::i18n::t("files.bad_name"));
    }
    Ok(if rel.is_empty() { root.to_path_buf() } else { root.join(rel) })
}

fn join_rel(dir: &str, name: &str) -> String {
    let dir = dir.trim_matches('/');
    if dir.is_empty() { name.to_string() } else { format!("{dir}/{name}") }
}

fn exists_err(rel: &str) -> anyhow::Error {
    anyhow!(crate::i18n::tf("files.exists", &[("name", rel)]))
}

/// A new empty file `dir/name`; returns its path.
pub fn create_file(root: &Path, dir: &str, name: &str) -> Result<String> {
    check_name(name)?;
    let rel = join_rel(dir, name.trim());
    let path = resolve(root, &rel)?;
    if path.exists() {
        return Err(exists_err(&rel));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::OpenOptions::new().write(true).create_new(true).open(&path)?;
    Ok(rel)
}

/// A new folder `dir/name`; returns its path.
pub fn create_dir(root: &Path, dir: &str, name: &str) -> Result<String> {
    check_name(name)?;
    let rel = join_rel(dir, name.trim());
    let path = resolve(root, &rel)?;
    if path.exists() {
        return Err(exists_err(&rel));
    }
    std::fs::create_dir_all(&path)?;
    Ok(rel)
}

/// Rename `rel` in its folder; returns the new path. A change of case only
/// is allowed (case-insensitive file systems).
pub fn rename(root: &Path, rel: &str, name: &str) -> Result<String> {
    check_name(name)?;
    let parent = rel.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    let to_rel = join_rel(parent, name.trim());
    if to_rel == rel {
        return Ok(to_rel);
    }
    let from = resolve(root, rel)?;
    let to = resolve(root, &to_rel)?;
    if to.exists() && !to_rel.eq_ignore_ascii_case(rel) {
        return Err(exists_err(&to_rel));
    }
    std::fs::rename(&from, &to)?;
    Ok(to_rel)
}

/// Move `rel` into the folder `dir` (`""` = the root); returns the new path.
pub fn move_into(root: &Path, rel: &str, dir: &str) -> Result<String> {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    let dir = dir.trim_matches('/');
    let to_rel = join_rel(dir, name);
    if to_rel == rel {
        return Ok(to_rel);
    }
    if dir == rel || dir.starts_with(&format!("{rel}/")) {
        bail!(crate::i18n::t("files.move_into_self"));
    }
    let to = resolve(root, &to_rel)?;
    if to.exists() {
        return Err(exists_err(&to_rel));
    }
    std::fs::rename(resolve(root, rel)?, &to)?;
    Ok(to_rel)
}

/// Copy names: `name.ext`, `name copy.ext`, `name copy 2.ext`
/// (a dotfile keeps its whole name as the stem).
pub fn copy_name(name: &str, copy: u32) -> String {
    let suffix = if copy <= 1 { " copy".to_string() } else { format!(" copy {copy}") };
    match name.rfind('.') {
        Some(dot) if dot > 0 => format!("{}{}{}", &name[..dot], suffix, &name[dot..]),
        _ => format!("{name}{suffix}"),
    }
}

/// Copy a file or folder from outside (a drop from the OS) into `dir`,
/// under a free name; returns its path.
pub fn import(root: &Path, src: &Path, dir: &str) -> Result<String> {
    let name = src.file_name().map(|n| n.to_string_lossy().to_string()).ok_or_else(|| anyhow!(crate::i18n::t("files.bad_name")))?;
    let mut rel = join_rel(dir, &name);
    let mut n = 0;
    while resolve(root, &rel)?.exists() {
        n += 1;
        if n > 9999 {
            return Err(exists_err(&rel));
        }
        rel = join_rel(dir, &copy_name(&name, n));
    }
    let dest = resolve(root, &rel)?;
    if src.is_dir() {
        // Compared as the file system resolves them: through a symlink, or
        // in another case on a case-insensitive disk, a folder copied into
        // itself would copy forever.
        if real_path(&dest).starts_with(real_path(src)) {
            bail!(crate::i18n::t("files.move_into_self"));
        }
        copy_tree(src, &dest)?;
    } else {
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::copy(src, &dest)?;
    }
    Ok(rel)
}

/// `path` as the file system resolves it (symlinks followed, the case it
/// has on disk), through its nearest existing folder when it does not
/// exist yet.
fn real_path(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut at = path;
    loop {
        if let Ok(real) = at.canonicalize() {
            return rest.iter().rev().fold(real, |p, name| p.join(name));
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_os_string());
                at = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

/// Write a file the user edits ([`crate::store::replace_file`]): into a
/// temp file beside it, renamed over it, so a crash or a full disk leaves
/// the old file whole, never half the new one. A symlink stays a link (the
/// file it points at is written), the file keeps its permissions (a script
/// stays executable), and a file with other hard links is written in place
/// (a rename would split it from them).
pub fn save_file(path: &Path, bytes: &[u8]) -> Result<()> {
    crate::store::replace_file(path, bytes, None).map(drop)
}

fn copy_tree(src: &Path, dest: &Path) -> Result<()> {
    std::fs::create_dir_all(dest)?;
    for e in std::fs::read_dir(src)? {
        let e = e?;
        let ty = e.file_type()?;
        let to = dest.join(e.file_name());
        if ty.is_dir() {
            copy_tree(&e.path(), &to)?;
        } else if ty.is_file() {
            std::fs::copy(e.path(), &to)?;
        }
    }
    Ok(())
}

/// Move a file or folder to the OS trash (a permanent delete is asked
/// for only when there is none).
pub fn trash(path: &Path) -> Result<()> {
    if !path.exists() {
        return Ok(());
    }
    trash_impl(path)
}

/// Delete for good (after the user agreed, when the trash failed).
pub fn delete_permanently(path: &Path) -> Result<()> {
    if path.is_dir() { std::fs::remove_dir_all(path)? } else { std::fs::remove_file(path)? }
    Ok(())
}

#[cfg(windows)]
fn trash_impl(path: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, SHFILEOPSTRUCTW, SHFileOperationW};
    // A double-NUL-terminated list of one path.
    let mut from: Vec<u16> = path.as_os_str().encode_wide().collect();
    from.push(0);
    from.push(0);
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    // SAFETY: `op` points at a valid, double-NUL-terminated path list that
    // outlives the call; no window handle or name mappings are used.
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 || op.fAnyOperationsAborted != 0 || path.exists() {
        bail!(crate::i18n::t("files.no_trash"));
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn trash_impl(path: &Path) -> Result<()> {
    let p = path.to_string_lossy().replace('\\', "\\\\").replace('"', "\\\"");
    let script = format!("tell application \"Finder\" to delete POSIX file \"{p}\"");
    crate::process::run("osascript", &["-e", &script], path.parent().unwrap_or(Path::new("/"))).map_err(|_| anyhow!(crate::i18n::t("files.no_trash")))?;
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn trash_impl(path: &Path) -> Result<()> {
    let p = path.to_string_lossy().to_string();
    crate::process::run("gio", &["trash", &p], path.parent().unwrap_or(Path::new("/"))).map_err(|_| anyhow!(crate::i18n::t("files.no_trash")))?;
    Ok(())
}

// ---- Quick Open ----------------------------------------------------------------

/// Result limit.
pub const QUICK_OPEN_LIMIT: usize = 50;

/// A Quick Open query split into the path part and an optional place
/// (`src/main.rs:12:4`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Target {
    pub path: String,
    pub line: Option<u32>,
    pub column: Option<u32>,
}

pub fn parse_target(query: &str) -> Target {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"^(.*?):([0-9]+)(?::([0-9]+))?$").expect("valid regex"));
    let q = query.trim();
    let plain = Target { path: q.to_string(), line: None, column: None };
    let Some(c) = re.captures(q) else { return plain };
    let path = c.get(1).map_or("", |m| m.as_str());
    // Not a drive letter (`C:12`) and not `a::12`.
    if path.is_empty() || (path.len() == 1 && path.chars().all(|c| c.is_ascii_alphabetic())) || path.ends_with(':') {
        return plain;
    }
    let line = c.get(2).and_then(|m| m.as_str().parse::<u32>().ok()).filter(|n| *n >= 1);
    let column = c.get(3).map(|m| m.as_str().parse::<u32>().ok().filter(|n| *n >= 1));
    match (line, column) {
        (Some(_), Some(None)) | (None, _) => plain,
        (line, column) => Target { path: path.to_string(), line, column: column.flatten() },
    }
}

/// The lower-cased query split into its terms (`./` dropped, deduplicated).
fn terms(query: &str) -> Vec<String> {
    let lower = query.trim().replace('\\', "/").to_lowercase();
    let mut v: Vec<String> = lower
        .split_whitespace()
        .map(|t| {
            let mut t = t;
            while t.len() > 2 && t.starts_with("./") {
                t = &t[2..];
            }
            t.to_string()
        })
        .filter(|t| !t.is_empty())
        .collect();
    v.sort();
    v.dedup();
    v
}

/// A greedy left-to-right walk; gaps cost,
/// a hit after `/ . -` gains, a query found in the file name gains a lot.
/// Lower is better; `None` = no match.
fn fuzzy(term: &str, lower_path: &str, lower_name: &str) -> Option<i64> {
    let hay = lower_path.as_bytes();
    let mut score: i64 = 0;
    let mut last: Option<usize> = None;
    for qc in term.chars() {
        let start = last.map_or(0, |l| l + lower_path[l..].chars().next().map_or(1, char::len_utf8));
        let found = lower_path[start..].find(qc)? + start;
        if let Some(l) = last {
            score += lower_path[l..found].chars().count() as i64 - 1;
        }
        if found > 0 && matches!(hay[found - 1], b'/' | b'.' | b'-') {
            score -= 5;
        }
        last = Some(found);
    }
    if lower_name.contains(term) {
        score -= 100;
    }
    Some(score)
}

fn score(terms: &[String], path: &str) -> Option<i64> {
    let lower = path.replace('\\', "/").to_lowercase();
    let name = lower.trim_end_matches('/').rsplit('/').next().unwrap_or("").to_string();
    let mut total = 0;
    for t in terms {
        total += fuzzy(t, &lower, &name)?;
    }
    Some(total)
}

/// Rank `files` for `query`, best first, at most `limit` (ties: natural
/// name order, then input order).
pub fn rank(query: &str, files: &[String], limit: usize) -> Vec<String> {
    let t = terms(query);
    let mut hits: Vec<(i64, usize, &String)> = files.iter().enumerate().filter_map(|(i, f)| score(&t, f).map(|s| (s, i, f))).collect();
    hits.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| natural_cmp(a.2, b.2)).then(a.1.cmp(&b.1)));
    hits.into_iter().take(limit).map(|(_, _, f)| f.clone()).collect()
}

/// Recently opened files that still
/// exist and match come first in recency order, then the ranked rest.
pub fn rank_with_history(query: &str, files: &[String], history: &[String], limit: usize) -> Vec<String> {
    let available: HashSet<&str> = files.iter().map(String::as_str).collect();
    let eligible: Vec<String> = history.iter().filter(|h| available.contains(h.as_str())).cloned().collect();
    let t = terms(query);
    let recent: Vec<String> = eligible.iter().filter(|h| score(&t, h).is_some()).cloned().collect();
    let seen: HashSet<&str> = recent.iter().map(String::as_str).collect();
    let rest = rank(query, files, limit + recent.len());
    let mut out = recent.clone();
    out.extend(rest.into_iter().filter(|f| !seen.contains(f.as_str())));
    out.truncate(limit);
    out
}

// ---- line endings ----------------------------------------------------------------

/// End of Line (setting): the system's (`Auto`), or always one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EolPref {
    #[default]
    Auto,
    Lf,
    Crlf,
}

/// The line ending a file has (`None`: no line break yet).
pub fn detect_eol(raw: &str) -> Option<&'static str> {
    let i = raw.find('\n')?;
    Some(if i > 0 && raw.as_bytes()[i - 1] == b'\r' { "\r\n" } else { "\n" })
}

/// The ending for a file with no line break yet: the setting, or the
/// system's (CRLF on Windows); shell scripts always start with LF.
pub fn default_eol(pref: EolPref, path: &str) -> &'static str {
    let shell = [".sh", ".bash", ".zsh", ".fish"].iter().any(|e| path.ends_with(e)) || path.rsplit('/').next().is_some_and(|n| n.starts_with(".bash") || n.starts_with(".zsh"));
    match pref {
        EolPref::Lf => "\n",
        EolPref::Crlf => "\r\n",
        EolPref::Auto if shell => "\n",
        EolPref::Auto => {
            if cfg!(windows) {
                "\r\n"
            } else {
                "\n"
            }
        }
    }
}

/// The text to write: `text` (LF inside the editor) with `eol` line ends
/// and, when asked, a final newline added to a non-empty file.
pub fn text_for_save(text: &str, eol: &str, final_newline: bool) -> String {
    let mut t = text.replace("\r\n", "\n");
    if final_newline && !t.is_empty() && !t.ends_with('\n') {
        t.push('\n');
    }
    if eol == "\n" { t } else { t.replace('\n', eol) }
}

/// The changed-on-disk banner's Compare: the file on disk against the
/// editor's text, as diff lines (`git diff --no-index`; works outside a
/// repository).
pub fn compare(disk: &str, mine: &str) -> Vec<crate::git::DiffLine> {
    let dir = std::env::temp_dir().join(format!("cosmo-compare-{}", std::process::id()));
    if std::fs::create_dir_all(&dir).is_err() {
        return vec![];
    }
    let (a, b) = (dir.join("disk"), dir.join("editor"));
    if std::fs::write(&a, disk).is_err() || std::fs::write(&b, mine).is_err() {
        return vec![];
    }
    // The user's Compare, in a folder of Cosmo's own: no workspace is read.
    let out = crate::git::user_asked(|| {
        crate::process::git_gate("git", &dir).map_err(std::io::Error::other)?;
        crate::process::command("git").args(["diff", "--no-index", "--no-color", "-U3", "--"]).arg(&a).arg(&b).current_dir(&dir).stdin(std::process::Stdio::null()).output()
    });
    let _ = std::fs::remove_dir_all(&dir);
    out.map(|o| crate::git::parse_diff(&String::from_utf8_lossy(&o.stdout)).into_iter().filter(|l| l.kind != crate::git::LineKind::Meta).collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-files-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn natural_order_is_numeric_aware() {
        let mut v = vec!["100", "9", "99", "a10", "a2", "B", "a"];
        v.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(v, vec!["9", "99", "100", "a", "a2", "a10", "B"]);
    }

    #[test]
    fn copy_names_count_up() {
        assert_eq!(copy_name("a.txt", 1), "a copy.txt");
        assert_eq!(copy_name("a.txt", 2), "a copy 2.txt");
        assert_eq!(copy_name(".env", 1), ".env copy");
        assert_eq!(copy_name("Makefile", 3), "Makefile copy 3");
    }

    #[test]
    fn file_operations() {
        let root = tmp("ops");
        assert_eq!(create_dir(&root, "", "src").unwrap(), "src");
        assert_eq!(create_file(&root, "src", "a.rs").unwrap(), "src/a.rs");
        assert!(create_file(&root, "src", "a.rs").is_err(), "no overwrite");
        assert!(create_file(&root, "", "../x").is_err());
        assert_eq!(rename(&root, "src/a.rs", "b.rs").unwrap(), "src/b.rs");
        assert!(root.join("src/b.rs").is_file());
        create_dir(&root, "", "lib").unwrap();
        assert_eq!(move_into(&root, "src/b.rs", "lib").unwrap(), "lib/b.rs");
        assert_eq!(move_into(&root, "lib/b.rs", "lib").unwrap(), "lib/b.rs", "same place is a no-op");
        assert!(move_into(&root, "lib", "lib").is_err(), "not into itself");
        create_dir(&root, "lib", "inner").unwrap();
        assert!(move_into(&root, "lib", "lib/inner").is_err(), "not into itself");
        // Import twice: the second gets a copy name.
        let outside = tmp("ops-src");
        std::fs::write(outside.join("n.txt"), "x").unwrap();
        assert_eq!(import(&root, &outside.join("n.txt"), "lib").unwrap(), "lib/n.txt");
        assert_eq!(import(&root, &outside.join("n.txt"), "lib").unwrap(), "lib/n copy.txt");
        // Listing: folders too (also empty ones).
        let l = list(&root);
        assert!(l.contains(&Entry { path: "lib/inner".into(), dir: true }));
        assert!(l.contains(&Entry { path: "lib/b.rs".into(), dir: false }));
        delete_permanently(&root.join("lib")).unwrap();
        assert!(!root.join("lib").exists());
    }

    /// A folder reached through a symlink is still not copied into itself.
    #[cfg(unix)]
    #[test]
    fn import_refuses_a_folder_into_itself_through_a_link() {
        let root = tmp("self-link");
        std::fs::create_dir_all(root.join("lib")).unwrap();
        let link = tmp("self-link-out").join("to-root");
        std::os::unix::fs::symlink(&root, &link).unwrap();
        assert!(import(&root, &link, "lib").is_err());
        assert!(!root.join("lib/to-root").exists());
    }

    /// A save keeps a symlink a link and the file's permissions.
    #[cfg(unix)]
    #[test]
    fn saving_keeps_links_and_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let root = tmp("save");
        let real = root.join("run.sh");
        std::fs::write(&real, "old").unwrap();
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o755)).unwrap();
        let link = root.join("link.sh");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        save_file(&link, b"new").unwrap();
        assert!(std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "new");
        assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o755);
        // A file with another hard link is written in place: both see it.
        let other = root.join("hard.sh");
        std::fs::hard_link(&real, &other).unwrap();
        save_file(&real, b"both").unwrap();
        assert_eq!(std::fs::read_to_string(&other).unwrap(), "both");
        // Nothing is left beside them: no temp or backup file.
        let mut names: Vec<String> = std::fs::read_dir(&root).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
        names.sort();
        assert_eq!(names, ["hard.sh", "link.sh", "run.sh"]);
    }

    #[test]
    fn listing_skips_ignored_and_lists_them_apart() {
        let root = tmp("ignored");
        std::fs::write(root.join(".gitignore"), "out/\n").unwrap();
        std::fs::create_dir_all(root.join("out")).unwrap();
        std::fs::write(root.join("out/x.js"), "").unwrap();
        std::fs::write(root.join("keep.rs"), "").unwrap();
        let shown: Vec<String> = list(&root).into_iter().filter(|e| !e.dir).map(|e| e.path).collect();
        assert!(shown.contains(&"keep.rs".to_string()) && !shown.iter().any(|p| p.starts_with("out")));
        let set: HashSet<String> = shown.into_iter().collect();
        assert_eq!(list_ignored(&root, &set, 100), vec!["out/x.js".to_string()]);
    }

    #[test]
    fn quick_open_targets() {
        assert_eq!(parse_target("src/a.rs:12"), Target { path: "src/a.rs".into(), line: Some(12), column: None });
        assert_eq!(parse_target("src/a.rs:12:4"), Target { path: "src/a.rs".into(), line: Some(12), column: Some(4) });
        assert_eq!(parse_target("a.rs"), Target { path: "a.rs".into(), line: None, column: None });
        assert_eq!(parse_target("C:12").line, None, "a drive letter is not a path");
        assert_eq!(parse_target("a.rs:0").line, None);
    }

    #[test]
    fn quick_open_ranks_file_names_and_history_first() {
        let files: Vec<String> = ["a/m_a_i_n.rs", "src/main.rs", "src/ui/menu.rs", "README.md"].iter().map(|s| s.to_string()).collect();
        let r = rank("main", &files, 10);
        assert_eq!(r[0], "src/main.rs", "a file-name hit first");
        assert_eq!(r[1], "a/m_a_i_n.rs", "then a scattered match");
        assert!(!r.contains(&"README.md".to_string()));
        // Terms match across segments.
        assert_eq!(rank("ui men", &files, 10)[0], "src/ui/menu.rs");
        let h = rank_with_history("m", &files, &["src/ui/menu.rs".to_string(), "gone.rs".to_string()], 10);
        assert_eq!(h[0], "src/ui/menu.rs");
        assert_eq!(rank_with_history("", &files, &[], 2).len(), 2);
    }

    #[test]
    fn compare_shows_what_differs() {
        let d = compare("a\nb\n", "a\nc\n");
        if crate::process::which("git").is_none() {
            return;
        }
        assert!(d.iter().any(|l| l.kind == crate::git::LineKind::Removed && l.text == "b"));
        assert!(d.iter().any(|l| l.kind == crate::git::LineKind::Added && l.text == "c"));
    }

    #[test]
    fn line_endings_and_final_newline() {
        assert_eq!(detect_eol("a\r\nb"), Some("\r\n"));
        assert_eq!(detect_eol("a\nb"), Some("\n"));
        assert_eq!(detect_eol("ab"), None);
        assert_eq!(text_for_save("a\nb", "\r\n", false), "a\r\nb");
        assert_eq!(text_for_save("a\nb", "\n", true), "a\nb\n");
        assert_eq!(text_for_save("", "\n", true), "");
        assert_eq!(default_eol(EolPref::Auto, "x.sh"), "\n");
        assert_eq!(default_eol(EolPref::Crlf, "x.sh"), "\r\n");
    }
}
