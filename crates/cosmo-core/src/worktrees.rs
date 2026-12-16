//! Worktrees,: one folder per branch, outside the repository
//! (`~/.cosmo/worktrees/<repo>-<hash>/<branch>` by default, configurable in
//! `AppConfig::worktree_dir`). Cosmo only creates, lists, opens and removes
//! them; agents commit, push and open pull requests themselves.
//!
//! The list comes from `git worktree list`, so worktrees made by hand or by
//! another tool show up too. Ahead/behind and dirty counts are computed off
//! the UI thread and cached ([`WorktreeCache`]).
//!
//! `.cosmo/worktree.json` setup scripts run in every new worktree once the
//! user trusted the workspace (see [`crate::git::worktree_config`]).
//!
//! Deleting follows the user confirms first, seeing what goes (agents
//! and terminals there, uncommitted changes, git-ignored files such as a
//! copied `.env`; [`inspect_removal`]); the branch is deleted only when
//! merged and kept otherwise; nothing is committed or merged on the way.

use crate::git::{self, WorktreeConfig};
use anyhow::{Result, bail};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// `~/.cosmo/worktrees`.
pub fn default_base() -> PathBuf {
    crate::home::dir().unwrap_or_else(std::env::temp_dir).join(".cosmo").join("worktrees")
}

/// FNV-1a: a stable short hash without a crypto dependency.
fn fnv1a(text: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in text.as_bytes() {
        h ^= *b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// The repository's folder under `base`: `<repo name>-<8 hex>`, so two
/// checkouts with the same name never share one.
pub fn repo_dir(base: &Path, repo_root: &Path) -> PathBuf {
    let canon = repo_root.canonicalize().unwrap_or_else(|_| repo_root.to_path_buf());
    let mut key = canon.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
    if cfg!(windows) {
        key = key.to_lowercase();
    }
    let name = repo_root.file_name().map(|n| crate::model::slug(&n.to_string_lossy())).unwrap_or_else(|| "repo".into());
    base.join(format!("{name}-{:08x}", fnv1a(&key) as u32))
}

/// Where the worktree for `branch` goes. Slashes in the branch become `-`,
/// so every worktree is one folder deep.
pub fn path_for(base: &Path, repo_root: &Path, branch: &str) -> PathBuf {
    let leaf: String = branch
        .split('/')
        .filter(|p| !p.is_empty())
        .map(|p| p.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '-' }).collect::<String>())
        .collect::<Vec<_>>()
        .join("-");
    repo_dir(base, repo_root).join(if leaf.is_empty() { "worktree".into() } else { leaf })
}

/// [`path_for`], or `<leaf>-2`, `<leaf>-3`… while that folder holds
/// something other than `branch`'s own worktree: `feat/a` and `feat-a`
/// share a leaf, and so do `Feat` and `feat` on a disk that ignores case.
/// [`git::create_worktree`] refuses a folder that is another branch's
/// checkout, so without this a new branch could not get a worktree. An
/// empty folder is free (git fills it). Blocking (one `git` call).
pub fn free_path_for(base: &Path, repo_root: &Path, branch: &str) -> PathBuf {
    let first = path_for(base, repo_root, branch);
    let listed = list_fresh(repo_root);
    let same_folder = |a: &Path, b: &Path| match (a.canonicalize(), b.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => git::same_path(a, b),
    };
    let usable = |p: &Path| {
        p.symlink_metadata().is_err()
            || std::fs::read_dir(p).is_ok_and(|mut d| d.next().is_none())
            || listed.iter().any(|w| !w.prunable && w.branch.as_deref() == Some(branch) && same_folder(&w.path, p))
    };
    let leaf = first.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    (1..1000).map(|n| if n == 1 { first.clone() } else { first.with_file_name(format!("{leaf}-{n}")) }).find(|p| usable(p)).unwrap_or(first)
}

/// One worktree as git reports it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WorktreeInfo {
    pub path: PathBuf,
    /// `None` when detached.
    pub branch: Option<String>,
    pub head: String,
    /// The repository's main checkout.
    pub is_main: bool,
    pub locked: bool,
    /// Its folder is gone; `git worktree prune` would drop it.
    pub prunable: bool,
    /// Filled by [`WorktreeCache`] (or [`with_status`]); `None` until computed.
    pub status: Option<Status>,
}

/// Commits ahead of / behind the base, and uncommitted files.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Status {
    pub ahead: u32,
    pub behind: u32,
    pub dirty: u32,
    /// What ahead/behind is measured against: the upstream, else the main
    /// checkout's branch.
    pub base: String,
}

/// Parse `git worktree list --porcelain`.
pub fn parse_list(text: &str) -> Vec<WorktreeInfo> {
    let mut out = Vec::new();
    let mut cur: Option<WorktreeInfo> = None;
    for line in text.lines().chain(std::iter::once("")) {
        if line.is_empty() {
            if let Some(w) = cur.take() {
                out.push(w);
            }
            continue;
        }
        if let Some(p) = line.strip_prefix("worktree ") {
            if let Some(w) = cur.take() {
                out.push(w);
            }
            cur = Some(WorktreeInfo { path: PathBuf::from(p), is_main: out.is_empty(), ..Default::default() });
            continue;
        }
        let Some(w) = cur.as_mut() else { continue };
        if let Some(h) = line.strip_prefix("HEAD ") {
            w.head = h.to_string();
        } else if let Some(b) = line.strip_prefix("branch ") {
            w.branch = Some(b.trim_start_matches("refs/heads/").to_string());
        } else if line == "locked" || line.starts_with("locked ") {
            w.locked = true;
        } else if line == "prunable" || line.starts_with("prunable ") {
            w.prunable = true;
        } else if line == "bare" {
            w.is_main = true;
        }
    }
    out
}

/// Every worktree of the repository at `root`, main checkout first.
///
/// The answer is remembered until the repository's worktree files change
/// ([`list_stamp`]): starting `git` costs ~0.1 s on Windows, and views
/// ask this on clicks. Blocking the first time (one `git` call); use
/// [`WorktreeCache`] from the UI. Deciding what to delete uses
/// [`list_fresh`].
pub fn list(root: &Path) -> Vec<WorktreeInfo> {
    // Where git may not run, git's own files tell.
    if !git::may_run(root) {
        return list_from_files(root);
    }
    use std::sync::{Mutex, OnceLock};
    type Cached = HashMap<PathBuf, (u64, Instant, Vec<WorktreeInfo>)>;
    static CACHE: OnceLock<Mutex<Cached>> = OnceLock::new();
    // A safety net for changes the stamp cannot see (a ref moved by a
    // command outside any worktree).
    const KEEP: Duration = Duration::from_secs(30);
    let Some(stamp) = list_stamp(root) else { return list_fresh(root) };
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(v) = cache.lock().ok().and_then(|c| c.get(root).filter(|(s, at, _)| *s == stamp && at.elapsed() < KEEP).map(|(_, _, v)| v.clone())) {
        return v;
    }
    let v = take_prefetched(root, stamp, KEEP).unwrap_or_else(|| list_fresh(root));
    // Read again after git ran: what it wrote (a pruned entry) is in the stamp.
    if let (Some(stamp), Ok(mut c)) = (list_stamp(root), cache.lock()) {
        c.insert(root.to_path_buf(), (stamp, Instant::now(), v.clone()));
    }
    v
}

/// Listings started ahead ([`prefetch`]): the repository's stamp when it
/// started, and the thread running `git`.
type Prefetched = HashMap<PathBuf, (Instant, std::thread::JoinHandle<(Option<u64>, Vec<WorktreeInfo>)>)>;

fn prefetched() -> &'static Mutex<Prefetched> {
    static P: std::sync::OnceLock<Mutex<Prefetched>> = std::sync::OnceLock::new();
    P.get_or_init(Default::default)
}

/// Start [`list`]ing `root`'s worktrees on a thread of its own: the next
/// [`list`] (a workspace opening reads it while the window is about to show
/// for the first time) waits for that `git` instead of starting its own,
/// when the repository has not changed since.
pub fn prefetch(root: &Path) {
    // Not a repository's top folder: [`list`] remembers nothing there. Not
    // trusted: [`list`] runs no git there.
    if !root.join(".git").is_dir() || !git::may_read(root) {
        return;
    }
    let Ok(mut p) = prefetched().lock() else { return };
    if p.contains_key(root) {
        return;
    }
    let dir = root.to_path_buf();
    let spawned = std::thread::Builder::new().name("worktree-list".into()).spawn(move || (list_stamp(&dir), list_fresh(&dir)));
    if let Ok(handle) = spawned {
        p.insert(root.to_path_buf(), (Instant::now(), handle));
    }
}

/// The listing [`prefetch`] started for `root`, if the repository still
/// has the same `stamp` and it started less than `keep` ago.
fn take_prefetched(root: &Path, stamp: u64, keep: Duration) -> Option<Vec<WorktreeInfo>> {
    let (at, handle) = prefetched().lock().ok()?.remove(root)?;
    let (then, v) = handle.join().ok()?;
    (then == Some(stamp) && at.elapsed() < keep).then_some(v)
}

/// The worktrees of the repository at `root` as git's own files record
/// them (`.git/HEAD`, `.git/worktrees/*`), read without running git: what
/// [`list`] gives where git may not run ([`git::may_run`]). The main
/// checkout first, then the linked ones by path; one whose folder is gone
/// is prunable.
pub fn list_from_files(root: &Path) -> Vec<WorktreeInfo> {
    // A linked worktree opened as the workspace: its repository's list.
    let root = &crate::trust::main_repository(&root.join(".git")).unwrap_or_else(|| root.to_path_buf());
    let dot = root.join(".git");
    if !dot.is_dir() {
        return Vec::new();
    }
    // A branch, or a detached commit.
    let head_of = |dir: &Path| -> (Option<String>, String) {
        let text = std::fs::read_to_string(dir.join("HEAD")).unwrap_or_default();
        let text = text.trim();
        match text.strip_prefix("ref:") {
            Some(r) => (r.trim().strip_prefix("refs/heads/").map(str::to_string), String::new()),
            None => (None, text.to_string()),
        }
    };
    let (branch, head) = head_of(&dot);
    let main = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    let mut out = vec![WorktreeInfo { path: main, branch, head, is_main: true, ..Default::default() }];
    let mut linked: Vec<WorktreeInfo> = std::fs::read_dir(dot.join("worktrees"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let entry = e.path();
            // `gitdir`: the worktree's `.git` file, absolute or relative to
            // this entry (`worktree.useRelativePaths`).
            let dot_git = entry.join(std::fs::read_to_string(entry.join("gitdir")).ok()?.trim());
            let path = dot_git.parent()?.to_path_buf();
            let (branch, head) = head_of(&entry);
            Some(WorktreeInfo { prunable: !path.exists(), path, branch, head, locked: entry.join("locked").exists(), ..Default::default() })
        })
        .collect();
    linked.sort_by(|a, b| a.path.cmp(&b.path));
    out.extend(linked);
    out
}

/// [`list`] from `git` itself, never remembered. Blocking.
pub fn list_fresh(root: &Path) -> Vec<WorktreeInfo> {
    read_git(root, &["worktree", "list", "--porcelain"]).map(|t| parse_list(&t)).unwrap_or_default()
}

/// Longest one of the reads here may take. They run over and over (the
/// sidebar's refresh), so a `git` that hangs (a lock, a network folder)
/// must end instead of holding every later refresh.
const READ_LIMIT: Duration = Duration::from_secs(30);

/// A read-only `git` in `dir` ([`git::read_args`]), within [`READ_LIMIT`].
fn read_git(dir: &Path, args: &[&str]) -> std::result::Result<String, crate::process::RunError> {
    crate::process::run_limited("git", &git::read_args(args), dir, &[], READ_LIMIT)
}

/// What `git worktree list` reads, as one number: the modification times
/// of the main checkout's `HEAD` and reflog, the `worktrees` folder, and
/// each linked worktree's entry, `HEAD`, reflog, lock and checkout
/// (gone: prunable). `None` when `root` is not a repository's top folder.
fn list_stamp(root: &Path) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let git = root.join(".git");
    if !git.is_dir() {
        return None;
    }
    let mut h = std::collections::hash_map::DefaultHasher::new();
    let stamp = |p: &Path, h: &mut std::collections::hash_map::DefaultHasher| std::fs::metadata(p).and_then(|m| m.modified()).ok().hash(h);
    for f in ["HEAD", "logs/HEAD", "packed-refs", "worktrees"] {
        stamp(&git.join(f), &mut h);
    }
    if let Ok(rd) = std::fs::read_dir(git.join("worktrees")) {
        let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
        entries.sort();
        for d in entries {
            d.hash(&mut h);
            for f in ["", "HEAD", "logs/HEAD", "locked"] {
                stamp(&if f.is_empty() { d.clone() } else { d.join(f) }, &mut h);
            }
            let target = std::fs::read_to_string(d.join("gitdir")).ok().map(|t| PathBuf::from(t.trim()));
            target.hash(&mut h);
            if let Some(t) = target {
                stamp(&t, &mut h);
            }
        }
    }
    Some(h.finish())
}

/// Ahead/behind and dirty count of one worktree. Blocking.
pub fn status(path: &Path, fallback_base: &str) -> Status {
    let (ahead, behind, base) = ahead_behind(path, fallback_base);
    Status { ahead, behind, dirty: dirty_count(path), base }
}

/// Commits ahead of and behind the upstream (else `fallback_base`), and
/// which of the two that was. Blocking (two `git` calls).
fn ahead_behind(path: &Path, fallback_base: &str) -> (u32, u32, String) {
    let upstream = read_git(path, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let base = upstream.unwrap_or_else(|| fallback_base.to_string());
    let counts = read_git(path, &["rev-list", "--left-right", "--count", &format!("{base}...HEAD")]).unwrap_or_default();
    let mut it = counts.split_whitespace().filter_map(|n| n.parse::<u32>().ok());
    let behind = it.next().unwrap_or(0);
    (it.next().unwrap_or(0), behind, base)
}

/// Uncommitted paths of a checkout. An untracked folder counts once
/// (`-unormal`): listing every file in it (a build or vendor folder that
/// is not ignored) would cost far more and say nothing more on a card.
fn dirty_count(path: &Path) -> u32 {
    read_git(path, &["status", "--porcelain=v1", "-z", "-unormal"]).map(|out| git::parse_status_z(&out).len() as u32).unwrap_or(0)
}

/// `list` with every worktree's status filled in. Blocking.
pub fn with_status(root: &Path) -> Vec<WorktreeInfo> {
    with_status_reusing(root, &mut Known::default(), &[])
}

/// Commits ahead, behind, and the ref they were counted against.
type AheadBehind = (u32, u32, String);

/// What a pass keeps of each worktree for the next ones.
#[derive(Default)]
struct Known {
    /// Ahead/behind as last computed, with the [`own_stamp`] it was
    /// computed at and when.
    ahead_behind: HashMap<PathBuf, (u64, Instant, AheadBehind)>,
    /// The dirty count as last read.
    dirty: HashMap<PathBuf, Dirty>,
}

/// A worktree's dirty count as last read.
#[derive(Clone, Copy, Debug)]
struct Dirty {
    count: u32,
    /// Its [`index_stamp`] then.
    stamp: Option<u64>,
    at: Instant,
    /// Work went on there then (an agent, a terminal).
    busy: bool,
}

/// How long what a pass worked out may be shown again: the safety net for
/// a change no stamp sees.
const KEPT_FOR: Duration = Duration::from_secs(60);

/// Whether a worktree's uncommitted files are counted again (`git status`,
/// the costly part of a pass) rather than shown as `kept`. A plain edit
/// moves nothing git keeps, so only these tell: work goes on there now, or
/// did at the last count (its last edits); its index or `HEAD` moved
/// (`stamp`: staging, a commit, a switch); or the count is [`KEPT_FOR`] old.
fn dirty_due(kept: Option<&Dirty>, stamp: Option<u64>, busy: bool, now: Instant) -> bool {
    let Some(k) = kept else { return true };
    busy || k.busy || stamp.is_none() || stamp != k.stamp || now.saturating_duration_since(k.at) >= KEPT_FOR
}

/// [`with_status`], reusing what `known` holds while nothing it depends on
/// moved, for up to [`KEPT_FOR`].
///
/// A worktree's ahead/behind is worked out again when its `HEAD`, the
/// branches, the remote branches or the repository's config move. Its
/// dirty count ([`dirty_due`]) when work goes on there (`busy`: the folders
/// of running agents and terminals) or its index moved. The main checkout's
/// is read every time: the workspace's watcher sees its edits, and each
/// one it sees asks for a pass.
fn with_status_reusing(root: &Path, known: &mut Known, busy: &[PathBuf]) -> Vec<WorktreeInfo> {
    // A multi-repo project's workspaces are its task folders.
    if !root.join(".git").exists() && crate::task_folders::is_multi_repo(root) {
        return crate::task_folders::as_worktrees(root);
    }
    let mut items = list(root);
    // Not trusted: the worktrees without counts, and nothing remembered.
    if !git::may_run(root) {
        *known = Known::default();
        return items;
    }
    let main_branch = items.first().and_then(|w| w.branch.clone()).unwrap_or_else(|| "main".into());
    let shared = common_dir(root).map(|c| refs_stamp(&c, &main_branch));
    let listed = |p: &PathBuf| items.iter().any(|w| !w.prunable && &w.path == p);
    known.ahead_behind.retain(|p, _| listed(p));
    known.dirty.retain(|p, _| listed(p));
    for w in items.iter_mut().filter(|w| !w.prunable) {
        let stamp = shared.and_then(|s| own_stamp(&w.path, s));
        let (ahead, behind, base) = match (stamp, known.ahead_behind.get(&w.path)) {
            (Some(now), Some((then, at, ab))) if now == *then && at.elapsed() < KEPT_FOR => ab.clone(),
            _ => {
                let ab = ahead_behind(&w.path, &main_branch);
                if let Some(now) = stamp {
                    known.ahead_behind.insert(w.path.clone(), (now, Instant::now(), ab.clone()));
                }
                ab
            }
        };
        let working = busy.iter().any(|b| git::inside(b, &w.path));
        let index = index_stamp(&w.path);
        let dirty = match known.dirty.get(&w.path) {
            Some(k) if !w.is_main && !dirty_due(Some(k), index, working, Instant::now()) => k.count,
            _ => {
                let count = dirty_count(&w.path);
                known.dirty.insert(w.path.clone(), Dirty { count, stamp: index, at: Instant::now(), busy: working });
                count
            }
        };
        w.status = Some(Status { ahead, behind, dirty, base });
    }
    items
}

/// What moves in the git folder of the worktree at `path` when its
/// changes are staged, committed or switched: its index, `HEAD` and
/// reflog, as one number. `None` when its git folder cannot be found.
fn index_stamp(path: &Path) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let dir = git_dir_of(path)?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    for f in ["index", "HEAD", "logs/HEAD"] {
        std::fs::metadata(dir.join(f)).and_then(|m| m.modified()).ok().hash(&mut h);
    }
    Some(h.finish())
}

/// The git folder of the checkout at `path`: its `.git` folder, or where
/// its `.git` file points (a linked worktree).
fn git_dir_of(path: &Path) -> Option<PathBuf> {
    let dot = path.join(".git");
    if dot.is_dir() {
        return Some(dot);
    }
    let text = std::fs::read_to_string(&dot).ok()?;
    let dir = Path::new(text.trim().strip_prefix("gitdir:")?.trim());
    Some(path.join(dir))
}

/// The repository's shared git folder (branches, remotes, config) for the
/// checkout at `root`.
fn common_dir(root: &Path) -> Option<PathBuf> {
    let own = git_dir_of(root)?;
    match std::fs::read_to_string(own.join("commondir")) {
        Ok(rel) => Some(own.join(rel.trim())),
        Err(_) => Some(own),
    }
}

/// What every worktree's ahead/behind depends on besides its own `HEAD`,
/// as one number: the modification times of the repository's config (an
/// upstream set), `packed-refs`, `FETCH_HEAD` and every loose branch and
/// remote branch, and the base they fall back to.
fn refs_stamp(common: &Path, base: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    fn tree(dir: &Path, h: &mut std::collections::hash_map::DefaultHasher) {
        let Ok(rd) = std::fs::read_dir(dir) else { return };
        let mut entries: Vec<std::fs::DirEntry> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let Ok(meta) = e.metadata() else { continue };
            e.file_name().hash(h);
            if meta.is_dir() { tree(&e.path(), h) } else { meta.modified().ok().hash(h) }
        }
    }
    let mut h = std::collections::hash_map::DefaultHasher::new();
    base.hash(&mut h);
    for f in ["config", "packed-refs", "FETCH_HEAD"] {
        std::fs::metadata(common.join(f)).and_then(|m| m.modified()).ok().hash(&mut h);
    }
    tree(&common.join("refs").join("heads"), &mut h);
    tree(&common.join("refs").join("remotes"), &mut h);
    h.finish()
}

/// `shared` ([`refs_stamp`]) with what moves when the worktree at `path`
/// itself does: its `HEAD` (a switch, a detached commit) and its reflog.
/// `None` when its git folder cannot be found (then nothing is reused).
fn own_stamp(path: &Path, shared: u64) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let dir = git_dir_of(path)?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    shared.hash(&mut h);
    for f in ["HEAD", "logs/HEAD"] {
        std::fs::metadata(dir.join(f)).and_then(|m| m.modified()).ok().hash(&mut h);
    }
    Some(h.finish())
}

/// The worktree that has `branch` checked out, if any.
pub fn find_branch(root: &Path, branch: &str) -> Option<WorktreeInfo> {
    list(root).into_iter().find(|w| w.branch.as_deref() == Some(branch) && !w.prunable)
}

/// Longest slug a task branch gets from its title.
const MAX_SLUG: usize = 48;

/// `cosmo/<slug of the title>`, made unique among `taken` (local branch
/// names) with `-2`, `-3`… A title without letters or digits gives
/// `cosmo/task`.
pub fn task_branch_name(title: &str, taken: &[String]) -> String {
    let mut slug = crate::model::slug(title);
    if slug == "untitled" {
        slug = "task".into();
    }
    if slug.len() > MAX_SLUG {
        slug.truncate(MAX_SLUG);
        slug = slug.trim_end_matches('-').to_string();
    }
    let free = |b: &str| !taken.iter().any(|t| t.eq_ignore_ascii_case(b));
    let first = format!("cosmo/{slug}");
    if free(&first) {
        return first;
    }
    (2..).map(|n| format!("cosmo/{slug}-{n}")).find(|b| free(b)).unwrap_or(first)
}

/// A new branch name for a task run in `root` (see [`task_branch_name`]).
/// Blocking (one `git` call).
pub fn task_branch(root: &Path, title: &str) -> String {
    task_branch_name(title, &git::branches(root))
}

/// Create a worktree for `branch` (new from `start_point`, or the existing
/// branch) at its place under `base`, copy the configured
/// git-ignored files and run the setup scripts (`cfg` from
/// [`git::worktree_config`]: none unless the workspace is trusted). If the
/// branch already has a worktree, that one is returned. `line` gets setup
/// output. Blocking: run it with [`crate::bg`] or [`create_in_background`].
pub fn create(
    root: &Path,
    base: &Path,
    branch: &str,
    start_point: Option<&str>,
    cfg: &WorktreeConfig,
    mut line: impl FnMut(String),
) -> Result<PathBuf> {
    crate::git::user_asked(|| {
        if let Some(existing) = find_branch(root, branch) {
            return Ok(existing.path);
        }
        let path = free_path_for(base, root, branch);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let created = git::create_worktree(root, &path, branch, start_point)?;
        if created && !git::prepare_worktree(root, &path, cfg, &mut line) {
            bail!("worktree setup failed (.cosmo/worktree.json)");
        }
        if created {
            fire_worktree(root, crate::plugins::Event::WorktreeCreated, &path, Some(branch));
        }
        Ok(path)
    })
}

/// `worktree.created` / `worktree.removed` plugin hooks.
pub(crate) fn fire_worktree(root: &Path, event: crate::plugins::Event, path: &Path, branch: Option<&str>) {
    let path = path.display().to_string();
    crate::plugins::fire(&crate::store::Store::new(root), root, event, &[("worktree_path", &path), ("branch", branch.unwrap_or_default())]);
}

/// [`create`] on a background thread; `done` gets the result there.
pub fn create_in_background(
    root: PathBuf,
    base: PathBuf,
    branch: String,
    start_point: Option<String>,
    cfg: WorktreeConfig,
    done: impl FnOnce(Result<PathBuf>, Vec<String>) + Send + 'static,
) {
    std::thread::spawn(move || {
        let mut lines = Vec::new();
        let res = create(&root, &base, &branch, start_point.as_deref(), &cfg, |l| lines.push(l));
        done(res, lines);
    });
}

/// What deleting a worktree would lose (shown before the user confirms).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Removal {
    /// Uncommitted changes: modified, staged and untracked paths.
    pub dirty: Vec<String>,
    /// Git-ignored files and folders (a copied `.env`, `node_modules/`…),
    /// which `git worktree remove` deletes without a word. Cosmo's own
    /// `.cosmo/` state is left out.
    pub ignored: Vec<String>,
    /// Why git could not look (no `.git` there, or git failed): what
    /// deleting would lose is not known, so only a forced delete goes on.
    pub unchecked: Option<String>,
}

/// Look at a worktree before deleting it. Blocking (one `git` call).
pub fn inspect_removal(path: &Path) -> Removal {
    if let Some(tf) = crate::task_folders::read(path) {
        return crate::task_folders::inspect_removal(&tf);
    }
    // Without its own `.git`, git would answer for a repository around
    // the folder instead.
    if !path.join(".git").exists() {
        return Removal { unchecked: Some(format!("{} has no .git", path.display())), ..Removal::default() };
    }
    let out = match read_git(path, &["status", "--porcelain=v1", "-z", "--ignored"]) {
        Ok(out) => out,
        Err(e) => return Removal { unchecked: Some(format!("git status: {e}")), ..Removal::default() },
    };
    let mut r = Removal::default();
    for c in git::parse_status_z(&out) {
        if c.path.starts_with(".cosmo/") || c.path == ".cosmo" {
            continue;
        }
        if c.code == "!!" { r.ignored.push(c.path) } else { r.dirty.push(c.path) }
    }
    r
}

/// The result of [`remove`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Removed {
    /// The branch had commits merged nowhere, so git kept it.
    pub branch_kept: Option<String>,
}

/// Remove a worktree the user confirmed deleting: `git worktree remove`
/// (`force` also drops uncommitted changes, which the user was shown), then
/// prune. Refusals are checked first, so the archive scripts (only in a
/// trusted workspace: `cfg` from [`git::worktree_config`]) run only when
/// the folder will go. The branch is kept; with `delete_branch` it is
/// deleted only if fully merged (`git branch -d`), never forced.
pub fn remove(root: &Path, path: &Path, cfg: &WorktreeConfig, force: bool, delete_branch: bool) -> Result<Removed> {
    // A task folder goes with every member worktree in it.
    if crate::task_folders::is_task_folder(path) {
        let r = crate::task_folders::remove(path, force)?;
        return Ok(Removed { branch_kept: (!r.branches_kept.is_empty()).then(|| r.branches_kept.join(", ")) });
    }
    let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let entry = list_fresh(root).into_iter().find(|w| git::same_path(&w.path, path) || git::same_path(&real(&w.path), &real(path)));
    if entry.as_ref().is_some_and(|w| w.is_main) {
        bail!("the main checkout cannot be removed");
    }
    if entry.as_ref().is_some_and(|w| w.locked) {
        bail!("this worktree is locked (git worktree unlock)");
    }
    // Checked here, so a folder that later loses its `.git` part way
    // through (below) had nothing but ignored files to lose, or the user
    // forced it.
    if path.exists() && !force {
        let r = inspect_removal(path);
        if let Some(why) = r.unchecked {
            bail!("could not check it for uncommitted changes ({why})");
        }
        if !r.dirty.is_empty() {
            bail!("it has uncommitted changes");
        }
    }
    let registered = entry.is_some();
    let branch = entry.and_then(|w| w.branch);
    if path.exists() && !cfg.archive.is_empty() {
        let mut out = Vec::new();
        if !git::run_scripts(root, path, &cfg.archive, |l| out.push(l)) {
            crate::store::log_warn(&format!("archive script failed in {}:\n{}", path.display(), out.join("\n")));
        }
    }
    let p = path.to_string_lossy().to_string();
    let mut args = vec!["worktree", "remove", p.as_str()];
    if force {
        args.push("--force");
    }
    if path.exists() {
        // Agents and terminals stopped just before may hold files a moment
        // longer (Windows refuses to delete open files): retry, waiting a
        // little longer each time (about 8 s in all).
        let mut tries = 0u64;
        loop {
            match crate::process::run("git", &args, root) {
                Ok(_) => break,
                // Gone after all (the last try removed it).
                Err(_) if !path.exists() => break,
                // An earlier try got part way: git deleted the checkout's
                // `.git` file, so it no longer sees a worktree there. What is
                // left is the rest of the folder the user chose to delete
                // (forced, or checked clean above).
                Err(_) if registered && !path.join(".git").exists() => {
                    remove_leftover(path)?;
                    break;
                }
                Err(_) if registered && tries < 8 => {
                    tries += 1;
                    std::thread::sleep(std::time::Duration::from_millis(200 * tries));
                }
                Err(e) => return Err(e),
            }
        }
    }
    let _ = crate::process::run("git", &["worktree", "prune"], root);
    fire_worktree(root, crate::plugins::Event::WorktreeRemoved, path, branch.as_deref());
    let mut removed = Removed::default();
    if let (true, Some(b)) = (delete_branch, branch)
        && crate::process::run("git", &["branch", "-d", &b], root).is_err()
        && git::branches(root).contains(&b)
    {
        removed.branch_kept = Some(b);
    }
    Ok(removed)
}

/// Delete what is left of a worktree folder git already let go of,
/// retrying while files are still held open (Windows).
fn remove_leftover(path: &Path) -> Result<()> {
    let mut tries = 0u64;
    loop {
        match std::fs::remove_dir_all(path) {
            Ok(()) => return Ok(()),
            Err(_) if !path.exists() => return Ok(()),
            Err(_) if tries < 8 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(200 * tries));
            }
            Err(e) => return Err(anyhow::anyhow!("could not delete {}: {e}", path.display())),
        }
    }
}

/// Worktrees with their status, refreshed off the UI thread. `get` never
/// blocks; `generation` moves when a refresh lands.
#[derive(Clone, Default)]
pub struct WorktreeCache {
    state: Arc<Mutex<CacheState>>,
    generation: Arc<AtomicU64>,
}

#[derive(Default)]
struct CacheState {
    items: Vec<WorktreeInfo>,
    running: bool,
    again: bool,
    /// When the last pass started: passes are at least [`MIN_GAP`] apart.
    last_pass: Option<Instant>,
    /// Ahead/behind and dirty counts kept between passes
    /// ([`with_status_reusing`]).
    known: Known,
    /// Where work goes on, as last told ([`WorktreeCache::refresh_busy`]).
    busy: Vec<PathBuf>,
    /// Whether git could run in the workspace at the last pass
    /// ([`git::may_read`]): a pass once that changed does not wait.
    trusted: Option<bool>,
}

/// The least time between two refreshes of one cache. Every file an agent
/// saves asks for one; each runs `git` in every worktree.
const MIN_GAP: Duration = Duration::from_secs(3);

impl WorktreeCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// The last list (empty before the first refresh lands).
    pub fn get(&self) -> Vec<WorktreeInfo> {
        self.state.lock().map(|s| s.items.clone()).unwrap_or_default()
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Relaxed)
    }

    /// Recompute in the background, at least [`MIN_GAP`] after the last
    /// pass started. A refresh asked for while one runs is done once more
    /// after it (asked for while it waits, it is that pass).
    pub fn refresh(&self, root: &Path) {
        self.refresh_busy(root, Vec::new());
    }

    /// [`Self::refresh`], with the folders where work goes on now (running
    /// agents and terminals): the worktrees holding one have their
    /// uncommitted files counted on every pass, the others only when their
    /// index moved or the count is a minute old.
    pub fn refresh_busy(&self, root: &Path, busy: Vec<PathBuf>) {
        let trusted = git::may_read(root);
        {
            let Ok(mut s) = self.state.lock() else { return };
            s.busy = busy;
            // Trusted (or no longer) since the last pass: the counts show,
            // or go, now rather than after [`MIN_GAP`].
            if s.trusted.is_some_and(|t| t != trusted) {
                s.last_pass = None;
            }
            if s.running {
                s.again = true;
                return;
            }
            s.running = true;
        }
        let (state, generation, root) = (self.state.clone(), self.generation.clone(), root.to_path_buf());
        std::thread::spawn(move || {
            loop {
                let wait = state.lock().ok().and_then(|s| s.last_pass).map(|t| MIN_GAP.saturating_sub(t.elapsed())).unwrap_or_default();
                std::thread::sleep(wait);
                let trusted = git::may_read(&root);
                let (mut known, busy) = {
                    let Ok(mut s) = state.lock() else { return };
                    s.again = false;
                    s.last_pass = Some(Instant::now());
                    s.trusted = Some(trusted);
                    (std::mem::take(&mut s.known), s.busy.clone())
                };
                let items = with_status_reusing(&root, &mut known, &busy);
                let again = {
                    let Ok(mut s) = state.lock() else { return };
                    s.items = items;
                    s.known = known;
                    let again = std::mem::take(&mut s.again);
                    s.running = again;
                    again
                };
                generation.fetch_add(1, Ordering::Relaxed);
                if !again {
                    break;
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_are_outside_the_repo_and_flat() {
        let base = Path::new("/home/u/.cosmo/worktrees");
        let p = path_for(base, Path::new("/src/My App"), "cosmo/team-x/lead");
        assert!(p.starts_with(base));
        let rel: Vec<String> = p.strip_prefix(base).unwrap().components().map(|c| c.as_os_str().to_string_lossy().to_string()).collect();
        assert_eq!(rel.len(), 2);
        assert!(rel[0].starts_with("my-app-"));
        assert_eq!(rel[1], "cosmo-team-x-lead");
        // Same name, other folder: other bucket.
        assert_ne!(repo_dir(base, Path::new("/a/app")), repo_dir(base, Path::new("/b/app")));
    }

    #[test]
    fn task_branches_come_from_the_title_and_never_clash() {
        let taken = vec!["main".to_string(), "cosmo/fix-login-bug".to_string(), "cosmo/fix-login-bug-2".to_string()];
        assert_eq!(task_branch_name("Fix login bug!", &taken), "cosmo/fix-login-bug-3");
        assert_eq!(task_branch_name("Add dark theme", &taken), "cosmo/add-dark-theme");
        assert_eq!(task_branch_name("  ***  ", &[]), "cosmo/task");
        let long = task_branch_name(&"word ".repeat(30), &[]);
        assert!(long.len() <= "cosmo/".len() + MAX_SLUG && !long.ends_with('-'), "{long}");
    }

    /// The test's own git (setup): asked for, as the user would.
    fn git_ok(dir: &Path, args: &[&str]) {
        git::user_asked(|| crate::process::run("git", args, dir)).unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    }

    /// The remembered list follows what git does: a worktree added, a
    /// branch switched in one, a commit, a lock, a checkout deleted.
    #[test]
    fn remembered_list_follows_the_repository() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-wt-cache"));
        git::trust_for_test(&root);
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "one"]);
        let same = |a: &[WorktreeInfo], b: &[WorktreeInfo]| {
            let k = |v: &[WorktreeInfo]| v.iter().map(|w| (w.path.clone(), w.branch.clone(), w.head.clone(), w.locked, w.prunable)).collect::<Vec<_>>();
            k(a) == k(b)
        };
        assert!(same(&list(&root), &list_fresh(&root)));
        let wt = root.with_extension("wt");
        git_ok(&root, &["worktree", "add", "-q", "-b", "side", &wt.display().to_string()]);
        assert_eq!(list(&root).len(), 2, "added");
        git_ok(&wt, &["checkout", "-q", "-b", "other"]);
        assert_eq!(list(&root)[1].branch.as_deref(), Some("other"), "switched");
        git_ok(&wt, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "two"]);
        assert!(same(&list(&root), &list_fresh(&root)), "committed");
        git_ok(&root, &["worktree", "lock", &wt.display().to_string()]);
        assert!(list(&root)[1].locked, "locked");
        git_ok(&root, &["worktree", "unlock", &wt.display().to_string()]);
        std::fs::remove_dir_all(&wt).unwrap();
        assert!(list(&root)[1].prunable, "its folder is gone");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A listing started ahead is what the next `list` answers, unless the
    /// repository changed meanwhile; then git is asked again.
    #[test]
    fn a_prefetched_list_is_used_only_while_the_repository_is_unchanged() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-wt-prefetch"));
        git::trust_for_test(&root);
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "one"]);
        prefetch(&root);
        assert!(prefetched().lock().unwrap().contains_key(&root), "started");
        assert_eq!(list(&root).len(), 1);
        assert!(!prefetched().lock().unwrap().contains_key(&root), "taken by the list");
        prefetch(&root);
        let wt = root.with_extension("wt");
        git_ok(&root, &["worktree", "add", "-q", "-b", "side", &wt.display().to_string()]);
        assert_eq!(list(&root).len(), 2, "a worktree added after the prefetch started is listed");
        prefetch(&root.join("not-a-repo"));
        assert!(!prefetched().lock().unwrap().contains_key(&root.join("not-a-repo")), "only a repository's top folder");
        let _ = std::fs::remove_dir_all(&wt);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A delete that git only got part way through (the checkout's `.git`
    /// file already gone) finishes: the rest of the folder goes, and git
    /// forgets the worktree.
    #[test]
    fn a_half_removed_worktree_is_finished() {
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-wt-half"));
        git::trust_for_test(&base);
        let root = base.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["config", "user.email", "t@example.com"]);
        git_ok(&root, &["config", "user.name", "t"]);
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "init"]);
        let wt = base.join("wt");
        git_ok(&root, &["worktree", "add", "-q", "-b", "cosmo/half", &wt.to_string_lossy()]);
        std::fs::remove_file(wt.join(".git")).unwrap();
        std::fs::create_dir_all(wt.join("left/over")).unwrap();
        std::fs::write(wt.join("left/over/notes.txt"), "x").unwrap();

        let r = remove(&root, &wt, &WorktreeConfig::default(), true, true).unwrap();
        assert!(!wt.exists(), "the rest of the folder went");
        assert!(list(&root).iter().all(|w| w.is_main), "git forgot it");
        assert_eq!(r.branch_kept, None, "the merged branch went too");

        // A folder git never knew is not deleted this way.
        let other = base.join("other");
        std::fs::create_dir_all(&other).unwrap();
        assert!(remove(&root, &other, &WorktreeConfig::default(), true, true).is_err());
        assert!(other.exists());
        std::fs::remove_dir_all(base).ok();
    }

    /// Delete shows what goes, refuses before any archive script runs, and
    /// keeps an unmerged branch; scripts from the repository run only in a
    /// trusted workspace.
    #[test]
    fn removal_is_inspected_refused_early_and_keeps_unmerged_branches() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-wt-remove"));
        let root = base.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["config", "user.email", "t@example.com"]);
        git_ok(&root, &["config", "user.name", "t"]);
        std::fs::write(root.join(".gitignore"), ".env\n").unwrap();
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "init"]);
        let marker = base.join("archived");
        let script = if cfg!(windows) { format!("echo x> \"{}\"", marker.display()) } else { format!("echo x > '{}'", marker.display()) };
        let cfg = WorktreeConfig { archive: vec![script.clone()], ..Default::default() };

        // The repository's own scripts are dropped until it is trusted.
        let store = crate::store::Store::new(&root);
        store.ensure().unwrap();
        let tab = crate::worktree_setup::DefaultTab { title: "dev".into(), command: "npm run dev".into(), color: None };
        store.write_json("worktree.json", &WorktreeConfig { setup: vec!["echo hi".into()], archive: vec![script], include: vec![".env".into()], tabs: vec![tab], ..Default::default() }).unwrap();
        let untrusted = git::worktree_config(&store);
        assert!(untrusted.setup.is_empty() && untrusted.archive.is_empty() && untrusted.include == vec![".env".to_string()]);
        assert_eq!((untrusted.tabs[0].title.as_str(), untrusted.tabs[0].command.as_str()), ("dev", ""), "the tab opens, its command is not typed");
        crate::config::workspace_trust::set_trusted(&root, true).unwrap();
        let trusted = git::worktree_config(&store);
        assert_eq!((trusted.setup, trusted.tabs[0].command.as_str()), (vec!["echo hi".to_string()], "npm run dev"));
        crate::config::workspace_trust::set_trusted(&root, false).unwrap();

        // Not trusted: what the user asks for (create, the check before a
        // delete, the delete) still runs.
        use git::user_asked as asked;
        let wt = base.join("wt");
        asked(|| git::create_worktree(&root, &wt, "cosmo/t-1", Some("main"))).unwrap();
        std::fs::write(wt.join(".env"), "SECRET=1\n").unwrap();
        std::fs::write(wt.join("new.txt"), "n\n").unwrap();
        let r = asked(|| inspect_removal(&wt));
        assert_eq!(r.dirty, vec!["new.txt".to_string()]);
        assert_eq!(r.ignored, vec![".env".to_string()]);

        // Uncommitted work: refused before the archive script runs.
        assert!(asked(|| remove(&root, &wt, &cfg, false, true)).is_err());
        assert!(wt.exists() && !marker.exists());

        // A folder git cannot look into is not "nothing to lose": refused
        // unless forced, whatever is in it.
        let lost = base.join("lost");
        git_ok(&root, &["worktree", "add", "-q", "-b", "cosmo/lost", &lost.to_string_lossy()]);
        std::fs::write(lost.join("notes.txt"), "mine\n").unwrap();
        std::fs::remove_file(lost.join(".git")).unwrap();
        assert!(asked(|| inspect_removal(&lost)).unchecked.is_some(), "no .git: git would answer for the repository around it");
        assert!(asked(|| remove(&root, &lost, &WorktreeConfig::default(), false, true)).is_err());
        assert!(lost.join("notes.txt").exists(), "kept");

        // Committed on its branch: deleted with --force, branch kept.
        git_ok(&wt, &["add", "new.txt"]);
        git_ok(&wt, &["commit", "-qm", "work"]);
        let done = asked(|| remove(&root, &wt, &cfg, true, true)).unwrap();
        assert!(!wt.exists() && marker.exists(), "archive ran, then the folder went");
        assert_eq!(done.branch_kept.as_deref(), Some("cosmo/t-1"));
        assert!(asked(|| git::branches(&root)).contains(&"cosmo/t-1".to_string()));
        let _ = std::fs::remove_dir_all(base);
    }

    /// `feat/a` and `feat-a` map to one folder: the second branch gets a
    /// folder of its own instead of reusing the first one's worktree.
    #[test]
    fn branches_sharing_a_folder_name_get_their_own() {
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-wt-clash"));
        git::trust_for_test(&base);
        let root = base.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["config", "user.email", "t@example.com"]);
        git_ok(&root, &["config", "user.name", "t"]);
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "init"]);
        let wts = base.join("wts");
        let cfg = WorktreeConfig::default();
        let first = create(&root, &wts, "feat/a", None, &cfg, |_| {}).unwrap();
        assert_eq!(first, path_for(&wts, &root, "feat/a"));
        assert_eq!(free_path_for(&wts, &root, "feat/a"), first, "its own worktree is reused");
        let second = create(&root, &wts, "feat-a", None, &cfg, |_| {}).unwrap();
        assert_ne!(second, first);
        assert_eq!(second.file_name().unwrap(), "feat-a-2");
        assert_eq!(git::head_branch(&second).as_deref(), Some("feat-a"));
        assert_eq!(git::head_branch(&first).as_deref(), Some("feat/a"));
        // An empty leftover folder is used as it is.
        let leftover = path_for(&wts, &root, "feat/b");
        std::fs::create_dir_all(&leftover).unwrap();
        assert_eq!(free_path_for(&wts, &root, "feat/b"), leftover);
        let _ = std::fs::remove_dir_all(base);
    }

    /// A worktree's ahead/behind is reused while nothing it depends on
    /// moved, and worked out again once a commit moves its branch; the
    /// dirty count is read on every pass.
    #[test]
    fn ahead_behind_is_reused_until_a_branch_moves() {
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-wt-known"));
        git::trust_for_test(&base);
        let root = base.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "one"]);
        let wt = base.join("wt");
        git_ok(&root, &["worktree", "add", "-q", "-b", "side", &wt.to_string_lossy()]);
        let side = |items: &[WorktreeInfo]| items.iter().find(|w| w.branch.as_deref() == Some("side")).and_then(|w| w.status.clone()).unwrap();
        let mut known = Known::default();
        assert_eq!(side(&with_status_reusing(&root, &mut known, &[])).ahead, 0);
        assert_eq!(known.ahead_behind.len(), 2, "both checkouts remembered");
        // Nothing moved: what is remembered is what shows.
        known.ahead_behind.values_mut().for_each(|k| k.2 = (7, 7, "planted".into()));
        assert_eq!(side(&with_status_reusing(&root, &mut known, &[])).ahead, 7);
        std::fs::write(wt.join("new.txt"), "n\n").unwrap();
        assert_eq!(side(&with_status_reusing(&root, &mut known, std::slice::from_ref(&wt))).dirty, 1, "work goes on there: counted");
        git_ok(&wt, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "two"]);
        let after = with_status_reusing(&root, &mut known, &[]);
        assert_eq!((side(&after).ahead, side(&after).base.as_str()), (1, "main"), "a commit: worked out again");
        assert_eq!(after[0].status.as_ref().map(|s| s.ahead), Some(0), "a branch moved: the main checkout too");
        let _ = std::fs::remove_dir_all(base);
    }

    /// A pass counts a worktree's uncommitted files again only where work
    /// goes on (and once more after it stopped), where the index moved, or
    /// in the main checkout (its watcher asked for the pass); elsewhere the
    /// count it had shows.
    #[test]
    fn dirty_counts_are_read_where_work_goes_on_or_the_index_moved() {
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-wt-dirty"));
        git::trust_for_test(&base);
        let root = base.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "one"]);
        let wt = base.join("wt");
        git_ok(&root, &["worktree", "add", "-q", "-b", "side", &wt.to_string_lossy()]);
        let counts = |known: &mut Known, busy: &[PathBuf]| {
            let items = with_status_reusing(&root, known, busy);
            let dirty = |main: bool| items.iter().find(|w| w.is_main == main).and_then(|w| w.status.as_ref()).map(|s| s.dirty).unwrap();
            (dirty(true), dirty(false))
        };
        let mut known = Known::default();
        assert_eq!(counts(&mut known, &[]), (0, 0));
        std::fs::write(wt.join("a.txt"), "a\n").unwrap();
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        assert_eq!(counts(&mut known, &[]), (1, 0), "the main checkout is read every time; a quiet worktree keeps its count");
        let agent = wt.join("src");
        std::fs::create_dir_all(&agent).unwrap();
        std::fs::write(agent.join("b.txt"), "b\n").unwrap();
        assert_eq!(counts(&mut known, std::slice::from_ref(&agent)), (1, 2), "an agent works in it: counted");
        std::fs::write(wt.join("c.txt"), "c\n").unwrap();
        assert_eq!(counts(&mut known, &[]), (1, 3), "it just stopped: counted once more (its last edits)");
        std::fs::write(wt.join("d.txt"), "d\n").unwrap();
        assert_eq!(counts(&mut known, &[]), (1, 3), "then kept");
        git_ok(&wt, &["add", "d.txt"]);
        assert_eq!(counts(&mut known, &[]), (1, 4), "the index moved: counted");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn a_kept_dirty_count_ages_out() {
        let now = Instant::now() + KEPT_FOR * 2;
        let kept = Dirty { count: 3, stamp: Some(1), at: now, busy: false };
        assert!(dirty_due(None, Some(1), false, now), "never counted");
        assert!(!dirty_due(Some(&kept), Some(1), false, now + KEPT_FOR / 2));
        assert!(dirty_due(Some(&kept), Some(1), false, now + KEPT_FOR), "a minute old");
        assert!(dirty_due(Some(&kept), Some(2), false, now), "the index moved");
        assert!(dirty_due(Some(&kept), None, false, now), "no stamp: nothing to trust");
        assert!(dirty_due(Some(&kept), Some(1), true, now), "work goes on there");
        assert!(dirty_due(Some(&Dirty { busy: true, ..kept }), Some(1), false, now), "work went on there at the last count");
    }

    #[test]
    fn porcelain_list_parses() {
        let text = "worktree /r\nHEAD aaa\nbranch refs/heads/main\n\nworktree /w/x\nHEAD bbb\ndetached\nlocked reason\n\nworktree /w/y\nHEAD ccc\nbranch refs/heads/cosmo/t-1\nprunable gitdir file points to non-existent location\n";
        let v = parse_list(text);
        assert_eq!(v.len(), 3);
        assert!(v[0].is_main && v[0].branch.as_deref() == Some("main"));
        assert!(v[1].branch.is_none() && v[1].locked && !v[1].is_main);
        assert!(v[2].prunable && v[2].branch.as_deref() == Some("cosmo/t-1"));
    }
}
