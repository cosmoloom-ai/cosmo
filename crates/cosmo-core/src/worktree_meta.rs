//! What Cosmo keeps about each worktree beside git's own list
//! it in its workspace state: a custom display name (double-click rename,
//! `:emoji:` shortcodes), a checkpoint comment and a card status that agents
//! set with `cosmo worktree set`, pin, mute, the parent workspace (lineage),
//! where it came from (the app, the CLI, a pull request) and whether a
//! worktree Cosmo did not create is shown.
//!
//! Stored per repository in `.cosmo/worktrees/meta.json`, which the store's
//! `.gitignore` keeps out of git (`worktrees/`): it is the user's own view,
//! not the project's. Keys are worktree paths, normalised ([`key`]).
//! The repository's setup run policy (Settings › Repository:
//! run / ask / skip) lives in the same file.

use crate::store::Store;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const FILE: &str = "worktrees/meta.json";

/// Default workspace statuses (defaults), in
/// lane order. Agents may also set a custom id.
pub const STATUSES: [&str; 4] = ["todo", "in-progress", "in-review", "completed"];

/// Longest custom status id.
const MAX_STATUS: usize = 32;

/// Where a worktree came from (provenance: created in the app, by the
/// CLI, from a pull request).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    #[default]
    App,
    Cli,
    Pr,
}

/// Whether setup runs in a new worktree (Settings › Repository,
/// "setup can run automatically, ask each time, or be skipped").
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SetupPolicy {
    #[default]
    Run,
    Ask,
    Skip,
}

impl SetupPolicy {
    pub const ALL: [SetupPolicy; 3] = [SetupPolicy::Run, SetupPolicy::Ask, SetupPolicy::Skip];

    pub fn id(self) -> &'static str {
        match self {
            SetupPolicy::Run => "run",
            SetupPolicy::Ask => "ask",
            SetupPolicy::Skip => "skip",
        }
    }
}

/// One worktree's details.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Meta {
    /// The name the user gave it; kept when its branch changes. `None`:
    /// named after its branch (then its folder).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Its branch name was generated (a blank name): such a branch may be
    /// renamed, never a typed one.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub generated: bool,
    /// The checkpoint comment (first line: what just happened).
    #[serde(skip_serializing_if = "String::is_empty")]
    pub comment: String,
    /// When the comment was last set (Unix seconds).
    #[serde(skip_serializing_if = "is_zero")]
    pub comment_at: u64,
    /// The card status: one of [`STATUSES`] or a custom id.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    /// No toasts or sounds from here; the unread dot still shows.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub muted: bool,
    /// The parent workspace's key (only nests it in the sidebar).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    /// (One from a newer Cosmo reads as none.)
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "crate::store::or_default")]
    pub origin: Option<Origin>,
    /// A worktree Cosmo did not create: shown (`Some(true)`) or hidden.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shown: Option<bool>,
    /// Last time it was focused (Unix seconds; the jump palette's order).
    #[serde(skip_serializing_if = "is_zero")]
    pub focused_at: u64,
    /// The pull request it was created from.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pr: Option<u64>,
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

fn setup_or_ask<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<SetupPolicy, D::Error> {
    Ok(crate::store::lenient(d)?.unwrap_or(SetupPolicy::Ask))
}

/// The whole file.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct MetaFile {
    /// (A policy from a newer Cosmo asks: the careful reading of one this
    /// build does not know.)
    #[serde(deserialize_with = "setup_or_ask")]
    pub setup: SetupPolicy,
    pub worktrees: BTreeMap<String, Meta>,
}

impl MetaFile {
    pub fn get(&self, path: &Path) -> Meta {
        self.worktrees.get(&key(path)).cloned().unwrap_or_default()
    }

    /// The keys of `parent`'s children.
    pub fn children(&self, parent: &Path) -> Vec<String> {
        let k = key(parent);
        self.worktrees.iter().filter(|(_, m)| m.parent.as_deref() == Some(k.as_str())).map(|(c, _)| c.clone()).collect()
    }

    /// Every worktree nested under `parent`, depth first (cycles cut).
    pub fn descendants(&self, parent: &Path) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        let mut stack = vec![key(parent)];
        while let Some(p) = stack.pop() {
            for (c, m) in &self.worktrees {
                if m.parent.as_deref() == Some(p.as_str()) && !out.contains(c) && *c != key(parent) {
                    out.push(c.clone());
                    stack.push(c.clone());
                }
            }
        }
        out
    }

    /// Would making `parent` the parent of `child` close a loop?
    pub fn would_cycle(&self, child: &Path, parent: &Path) -> bool {
        key(child) == key(parent) || self.descendants(child).contains(&key(parent))
    }
}

/// A worktree path as the file keys it: forward slashes, no `\\?\`, no
/// trailing slash, lower case on Windows.
pub fn key(path: &Path) -> String {
    let mut k = path.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
    while k.len() > 1 && k.ends_with('/') {
        k.pop();
    }
    if cfg!(windows) {
        k = k.to_lowercase();
    }
    k
}

pub fn load(store: &Store) -> MetaFile {
    store.read_json(FILE)
}

/// Change one worktree's details (locked read-modify-write, so the app and
/// agents' `cosmo worktree set` never lose each other's changes).
pub fn update<R>(store: &Store, path: &Path, f: impl FnOnce(&mut Meta) -> R) -> Result<R> {
    ensure_dir(store);
    store.update_json(FILE, |file: &mut MetaFile| {
        let k = key(path);
        let mut m = file.worktrees.remove(&k).unwrap_or_default();
        let r = f(&mut m);
        if m != Meta::default() {
            file.worktrees.insert(k, m);
        }
        r
    })
}

/// Change the whole file (repository settings, several worktrees at once).
pub fn update_file<R>(store: &Store, f: impl FnOnce(&mut MetaFile) -> R) -> Result<R> {
    ensure_dir(store);
    store.update_json(FILE, f)
}

fn ensure_dir(store: &Store) {
    let _ = std::fs::create_dir_all(store.path("worktrees"));
}

/// A deleted worktree's details go (its children stay, unparented).
pub fn forget(store: &Store, path: &Path) -> Result<()> {
    update_file(store, |f| {
        let k = key(path);
        f.worktrees.remove(&k);
        for m in f.worktrees.values_mut() {
            if m.parent.as_deref() == Some(k.as_str()) {
                m.parent = None;
            }
        }
        f.worktrees.retain(|_, m| *m != Meta::default());
    })
}

/// Is a session working in `cwd` muted (inside a worktree whose
/// notifications are off)? Reads the file: call it only when a notice comes.
pub fn muted_at(store: &Store, cwd: &Path) -> bool {
    let file = load(store);
    let k = key(cwd);
    file.worktrees.iter().any(|(w, m)| m.muted && (k == *w || k.starts_with(&format!("{w}/"))))
}

/// Canonical worktree name: the custom name, else the branch, else
/// the folder.
pub fn display_name(meta: &Meta, branch: Option<&str>, path: &Path) -> String {
    if let Some(n) = meta.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
        return n.to_string();
    }
    if let Some(b) = branch.filter(|b| !b.is_empty()) {
        return b.to_string();
    }
    path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.display().to_string())
}

/// A status as given on the command line: one of the ids (their labels
/// too, any case), or a custom id (lower-case words joined by `-`).
pub fn parse_status(text: &str) -> Option<String> {
    let t = text.trim().to_lowercase();
    let alias = match t.as_str() {
        "todo" | "to do" | "to-do" => Some("todo"),
        "in-progress" | "in progress" | "doing" | "progress" => Some("in-progress"),
        "in-review" | "in review" | "review" => Some("in-review"),
        "completed" | "done" | "complete" => Some("completed"),
        _ => None,
    };
    if let Some(a) = alias {
        return Some(a.to_string());
    }
    let slug: String = t.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let slug = slug.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    (!slug.is_empty()).then(|| slug.chars().take(MAX_STATUS).collect())
}

/// Seconds since the Unix epoch.
pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The main checkout of the repository `dir` is in (a worktree's
/// `--git-common-dir` is the main checkout's `.git`). `None` outside git.
pub fn main_checkout(dir: &Path) -> Option<PathBuf> {
    // Where git may not run by itself, from git's files.
    if !crate::git::may_run(dir) {
        let top = top_from_files(dir)?;
        return Some(crate::trust::main_repository(&top.join(".git")).unwrap_or(top));
    }
    let out = crate::git::read_bounded(dir, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).ok()?;
    let common = PathBuf::from(out.trim());
    if common.file_name().is_some_and(|n| n == ".git") {
        return common.parent().map(Path::to_path_buf);
    }
    // A bare repository, or a separate git dir: fall back to the top level.
    let top = crate::git::read_bounded(dir, &["rev-parse", "--show-toplevel"]).ok()?;
    Some(PathBuf::from(top.trim()))
}

/// The worktree `dir` is in (its top level).
pub fn worktree_of(dir: &Path) -> Option<PathBuf> {
    if !crate::git::may_run(dir) {
        return top_from_files(dir);
    }
    let top = crate::git::read_bounded(dir, &["rev-parse", "--show-toplevel"]).ok()?;
    let t = top.trim();
    (!t.is_empty()).then(|| PathBuf::from(t))
}

/// The nearest folder at or above `dir` with a `.git` (real path), read
/// without running git.
fn top_from_files(dir: &Path) -> Option<PathBuf> {
    let real = std::fs::canonicalize(dir).ok()?;
    let top = real.ancestors().find(|d| d.join(".git").exists())?;
    Some(PathBuf::from(top.to_string_lossy().trim_start_matches(r"\\?\").to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_follow_custom_then_branch_then_folder() {
        let p = Path::new("/w/repo-1/feature-x");
        let mut m = Meta::default();
        assert_eq!(display_name(&m, Some("feature/x"), p), "feature/x");
        assert_eq!(display_name(&m, None, p), "feature-x");
        m.name = Some(" \u{1f680} launch ".into());
        assert_eq!(display_name(&m, Some("feature/x"), p), "\u{1f680} launch");
        m.name = Some("  ".into());
        assert_eq!(display_name(&m, Some("b"), p), "b");
    }

    #[test]
    fn statuses_parse_ids_labels_and_custom() {
        assert_eq!(parse_status("In Review").as_deref(), Some("in-review"));
        assert_eq!(parse_status("done").as_deref(), Some("completed"));
        assert_eq!(parse_status("todo").as_deref(), Some("todo"));
        assert_eq!(parse_status("Waiting on QA!").as_deref(), Some("waiting-on-qa"));
        assert_eq!(parse_status("  ").as_deref(), None);
    }

    #[test]
    fn keys_are_normalised() {
        assert_eq!(key(Path::new("/a/b/")), "/a/b");
        if cfg!(windows) {
            assert_eq!(key(Path::new(r"\\?\C:\Users\X\wt")), "c:/users/x/wt");
        }
    }

    #[test]
    fn lineage_lists_descendants_and_refuses_cycles() {
        let mut f = MetaFile::default();
        let (a, b, c) = (Path::new("/w/a"), Path::new("/w/b"), Path::new("/w/c"));
        f.worktrees.insert(key(b), Meta { parent: Some(key(a)), ..Default::default() });
        f.worktrees.insert(key(c), Meta { parent: Some(key(b)), ..Default::default() });
        assert_eq!(f.children(a), vec![key(b)]);
        let d = f.descendants(a);
        assert!(d.contains(&key(b)) && d.contains(&key(c)) && d.len() == 2);
        assert!(f.would_cycle(a, c), "a under its own grandchild");
        assert!(f.would_cycle(a, a));
        assert!(!f.would_cycle(c, a));
    }

    #[test]
    fn update_and_forget_round_trip() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-wt-meta"));
        let store = Store::new(&dir);
        let (a, b) = (dir.join("a"), dir.join("b"));
        update(&store, &a, |m| {
            m.comment = "reproduced".into();
            m.status = parse_status("review");
        })
        .unwrap();
        update(&store, &b, |m| m.parent = Some(key(&a))).unwrap();
        let f = load(&store);
        assert_eq!(f.get(&a).status.as_deref(), Some("in-review"));
        assert_eq!(f.children(&a), vec![key(&b)]);
        // A worktree back to defaults leaves no entry.
        update(&store, &a, |m| *m = Meta::default()).unwrap();
        update(&store, &a, |m| m.pinned = true).unwrap();
        forget(&store, &a).unwrap();
        let f = load(&store);
        assert!(f.worktrees.is_empty(), "{f:?}");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// An origin or setup policy from a newer Cosmo: the file stays
    /// readable; an unknown policy asks, an unknown origin is none.
    #[test]
    fn values_from_a_newer_cosmo_keep_the_file_readable() {
        let f: MetaFile = serde_json::from_str(r#"{"setup": "once", "worktrees": {"/w": {"origin": "mcp", "pinned": true}}}"#).unwrap();
        assert_eq!(f.setup, SetupPolicy::Ask);
        assert_eq!(f.worktrees["/w"].origin, None);
        assert!(f.worktrees["/w"].pinned);
        let f: MetaFile = serde_json::from_str(r#"{"setup": "skip"}"#).unwrap();
        assert_eq!(f.setup, SetupPolicy::Skip);
    }
}
