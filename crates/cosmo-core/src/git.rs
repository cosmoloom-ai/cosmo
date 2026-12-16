//! Git, through the `git` CLI (works with every repo, worktree and auth
//! setup the user already has).
//!
//! Read-only except for worktrees: Cosmo reads history, branches, diffs and
//! files; it creates and removes the worktrees its runs work in. Commit,
//! push and pull (the Changes panel's buttons) live in
//! [`crate::source_control`].
//!
//! Every function here is blocking (it starts `git` or reads files): call it
//! off the UI thread, through [`crate::bg::spawn`] or the UI's executor.
//!
//! Cosmo starts git by itself only in a workspace the user trusted
//! ([`may_read`]); elsewhere only for what the user asked for
//! ([`user_asked`]). [`crate::process`] holds every start to that.

use crate::process;
use anyhow::{Result, bail};
use std::cell::Cell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

fn git(cwd: &Path, args: &[&str]) -> Result<String> {
    process::run("git", &read_args(args), cwd)
}

// ---- trust ---------------------------------------------------------------------

/// Git (or `gh`, which runs it) was not started: `dir` is in a workspace
/// the user has not trusted, and nobody asked for it there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NotTrusted(pub PathBuf);

impl std::fmt::Display for NotTrusted {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "git was not run: {} is in a workspace you have not trusted", self.0.display())
    }
}

impl std::error::Error for NotTrusted {}

/// The error is [`NotTrusted`]: git information is missing because the
/// workspace is not trusted, not because something went wrong.
pub fn is_not_trusted(e: &anyhow::Error) -> bool {
    e.downcast_ref::<NotTrusted>().is_some() || matches!(e.downcast_ref::<process::RunError>(), Some(process::RunError::NotTrusted(_)))
}

thread_local! {
    /// How deep this thread is in [`user_asked`] scopes.
    static ASKED: Cell<u32> = const { Cell::new(0) };
}

/// Run `f` as something the user asked for (a commit, a push, a worktree
/// they confirmed, the check right before its deletion): git runs in it
/// even where the workspace is not trusted. Only for explicit actions;
/// what Cosmo reads by itself never goes through here. The permission
/// stays on this thread: git started on another one is not covered.
pub fn user_asked<T>(f: impl FnOnce() -> T) -> T {
    struct Leave;
    impl Drop for Leave {
        fn drop(&mut self) {
            ASKED.with(|a| a.set(a.get().saturating_sub(1)));
        }
    }
    ASKED.with(|a| a.set(a.get() + 1));
    let _leave = Leave;
    f()
}

/// May Cosmo start git in `dir` by itself (a refresh, a count, a diff)?
/// Only inside a workspace the user trusted: its folder and below, a
/// linked worktree of its repository (found from the worktree's `.git`
/// file, without running git), or a task folder of a trusted project.
/// Reads files only.
pub fn may_read(dir: &Path) -> bool {
    crate::trust::user_trusts(dir) || crate::task_folders::containing(dir).is_some_and(|tf| crate::task_folders::trusted(&tf))
}

/// Whether git may start in `dir` now: the user asked for it on this
/// thread ([`user_asked`]), or [`may_read`].
pub fn may_run(dir: &Path) -> bool {
    asking() || may_read(dir)
}

/// Whether this thread is inside [`user_asked`]: work handed to another
/// thread (a run's worktree, made later) takes it along with
/// [`asked_if`].
pub fn asking() -> bool {
    ASKED.with(|a| a.get() > 0)
}

/// `f`, inside [`user_asked`] when `asked` (what [`asking`] said where the
/// work was asked for).
pub fn asked_if<T>(asked: bool, f: impl FnOnce() -> T) -> T {
    if asked { user_asked(f) } else { f() }
}

/// Tests: trust `dir` (a folder made for the test, created here) as the
/// user would, so what Cosmo reads by itself there runs.
#[cfg(test)]
pub(crate) fn trust_for_test(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    crate::config::workspace_trust::set_trusted(dir, true).unwrap();
}

/// Longest one of the reads Cosmo runs again and again by itself (a
/// refresh, a file change) may take: a `git` that hangs (a network folder,
/// a lock) ends instead of holding every later refresh.
const READ_LIMIT: Duration = Duration::from_secs(30);

/// [`git`] within [`READ_LIMIT`], for the reads that run without the user
/// asking (a panel's refresh, a card's counts).
pub(crate) fn read_bounded(cwd: &Path, args: &[&str]) -> Result<String> {
    read_within(cwd, args, READ_LIMIT)
}

/// [`read_bounded`] with a limit of its own.
pub(crate) fn read_within(cwd: &Path, args: &[&str], limit: Duration) -> Result<String> {
    process::run_limited("git", &read_args(args), cwd, &[], limit).map_err(process::RunError::into_error)
}

/// `git <args>` (`args` start with the subcommand) as Cosmo runs it on its
/// own, to show the user something: paths as they are (UTF-8), not as octal
/// escapes in quotes, and none of the programs a repository's own config can
/// name for git to start on a read (a filesystem monitor, an external diff,
/// a text conversion): the folder may not be trusted, and nobody asked for
/// them to run.
pub(crate) fn read_args<'a>(args: &[&'a str]) -> Vec<&'a str> {
    let mut all = vec!["-c", "core.quotepath=false", "-c", "core.fsmonitor=false"];
    if let Some((sub, rest)) = args.split_first() {
        all.push(sub);
        // Diff options: only these subcommands take them (blame converts
        // text through `textconv` unless told not to).
        if matches!(*sub, "diff" | "log" | "show" | "blame") {
            all.extend(["--no-ext-diff", "--no-textconv"]);
        }
        all.extend_from_slice(rest);
    }
    all
}

/// Cosmo's own folder in a workspace (state, memory, skills): never part
/// of what an agent changed.
pub fn is_cosmo_state(path: &str) -> bool {
    let p = path.trim_start_matches("./");
    p == ".cosmo" || p.starts_with(".cosmo/")
}

pub fn available() -> bool {
    process::which("git").is_some()
}

pub fn current_branch(root: &Path) -> Option<String> {
    git(root, &["rev-parse", "--abbrev-ref", "HEAD"]).ok().map(|s| s.trim().to_string())
}

/// [`current_branch`] read from the repository's `HEAD` file instead of
/// starting git (a process start costs ~0.1 s on Windows, and this is
/// asked as a session starts, on the UI thread): the branch name,
/// `HEAD` when detached, `None` outside a repository. Falls back to git
/// for what it cannot read itself.
pub fn head_branch(dir: &Path) -> Option<String> {
    let mut at = Some(dir);
    while let Some(d) = at {
        let dot = d.join(".git");
        let git_dir = if dot.is_dir() {
            Some(dot)
        } else if dot.is_file() {
            // A worktree (or submodule): `gitdir: <path>`.
            std::fs::read_to_string(&dot).ok().and_then(|t| t.strip_prefix("gitdir:").map(|p| d.join(p.trim())))
        } else {
            None
        };
        if let Some(g) = git_dir {
            let Ok(head) = std::fs::read_to_string(g.join("HEAD")) else { return current_branch(dir) };
            let head = head.trim();
            return match head.strip_prefix("ref:") {
                Some(r) => match r.trim().strip_prefix("refs/heads/") {
                    Some(b) if !b.is_empty() => Some(b.to_string()),
                    _ => current_branch(dir),
                },
                None if head.len() >= 40 && head.chars().all(|c| c.is_ascii_hexdigit()) => Some("HEAD".into()),
                None => current_branch(dir),
            };
        }
        at = d.parent();
    }
    None
}

#[derive(Clone, Debug)]
pub struct FileChange {
    /// Two-letter porcelain code, e.g. ` M`, `A `, `??`.
    pub code: String,
    pub path: String,
}

impl FileChange {
    pub fn staged(&self) -> bool {
        let c = self.code.as_bytes()[0];
        c != b' ' && c != b'?'
    }
    pub fn glyph(&self) -> char {
        let c = self.code.trim();
        match c.chars().next() {
            Some('?') => 'U',
            Some(ch) => ch,
            None => ' ',
        }
    }
}

/// Every uncommitted path, each untracked file on its own (`-uall`: the
/// Changes panel lists them). Within [`READ_LIMIT`]: the panels refresh it
/// on every file change.
pub fn status(root: &Path) -> Result<Vec<FileChange>> {
    Ok(parse_status_z(&read_bounded(root, &["status", "--porcelain=v1", "-z", "-uall"])?))
}

/// `git status --porcelain=v1 -z`: `XY path` entries ended by NUL; a rename
/// or copy is followed by its old path. Paths are never quoted in this form.
pub fn parse_status_z(out: &str) -> Vec<FileChange> {
    let mut v = Vec::new();
    let mut it = out.split('\0');
    while let Some(e) = it.next() {
        if e.len() < 4 || !e.is_char_boundary(2) {
            continue;
        }
        let code = &e[..2];
        if code.contains('R') || code.contains('C') {
            it.next();
        }
        v.push(FileChange { code: code.to_string(), path: e[3..].to_string() });
    }
    v
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LineKind {
    Context,
    Added,
    Removed,
    Hunk,
    Meta,
}

#[derive(Clone, Debug)]
pub struct DiffLine {
    pub kind: LineKind,
    pub old_no: Option<u32>,
    pub new_no: Option<u32>,
    pub text: String,
}

/// Diff of one file against HEAD (untracked files show as all-added).
pub fn diff_file(root: &Path, change: &FileChange) -> Result<Vec<DiffLine>> {
    if change.code == "??" {
        let text = std::fs::read_to_string(root.join(&change.path)).unwrap_or_default();
        return Ok(text
            .lines()
            .enumerate()
            .map(|(i, l)| DiffLine { kind: LineKind::Added, old_no: None, new_no: Some(i as u32 + 1), text: l.into() })
            .collect());
    }
    let out = git(root, &["diff", "HEAD", "--no-color", "-U3", "--", &change.path])
        .or_else(|_| git(root, &["diff", "--cached", "--no-color", "-U3", "--", &change.path]))?;
    Ok(parse_diff(&out))
}

pub fn parse_diff(text: &str) -> Vec<DiffLine> {
    let mut lines = Vec::new();
    let (mut old_no, mut new_no) = (0u32, 0u32);
    for l in text.lines() {
        if l.starts_with("@@") {
            // @@ -a[,b] +c[,d] @@ (a count of 1 is left out).
            let start = |sign: char| l.split_whitespace().find_map(|w| w.strip_prefix(sign)).and_then(|w| w.split(',').next()).and_then(|n| n.parse::<u32>().ok());
            old_no = start('-').unwrap_or(1);
            new_no = start('+').unwrap_or(1);
            lines.push(DiffLine { kind: LineKind::Hunk, old_no: None, new_no: None, text: l.into() });
        } else if l.starts_with("diff ") || l.starts_with("index ") || l.starts_with("--- ") || l.starts_with("+++ ") {
            continue;
        } else if let Some(rest) = l.strip_prefix('+') {
            lines.push(DiffLine { kind: LineKind::Added, old_no: None, new_no: Some(new_no), text: rest.into() });
            new_no += 1;
        } else if let Some(rest) = l.strip_prefix('-') {
            lines.push(DiffLine { kind: LineKind::Removed, old_no: Some(old_no), new_no: None, text: rest.into() });
            old_no += 1;
        } else if let Some(rest) = l.strip_prefix(' ') {
            lines.push(DiffLine { kind: LineKind::Context, old_no: Some(old_no), new_no: Some(new_no), text: rest.into() });
            old_no += 1;
            new_no += 1;
        } else {
            lines.push(DiffLine { kind: LineKind::Meta, old_no: None, new_no: None, text: l.into() });
        }
    }
    lines
}

pub fn diff_all(root: &Path) -> String {
    git(root, &["diff", "HEAD", "--no-color"]).unwrap_or_default()
}

#[derive(Clone, Debug)]
pub struct Commit {
    pub hash: String,
    pub parents: Vec<String>,
    pub author: String,
    pub time: i64,
    pub subject: String,
    pub refs: String,
    /// Lane of this commit's node.
    pub lane: usize,
    /// Lanes that continue through this row (after this commit).
    pub through: Vec<usize>,
    /// Lanes this commit's parents occupy (edges drawn downward).
    pub parent_lanes: Vec<usize>,
}

/// Commit graph with lane assignment for drawing.
pub fn log(root: &Path, limit: usize) -> Result<Vec<Commit>> {
    let n = format!("-n{limit}");
    let out = git(root, &["log", "--all", "--topo-order", &n, "--pretty=format:%H\x1f%P\x1f%an\x1f%at\x1f%D\x1f%s"])?;
    let mut commits: Vec<Commit> = out
        .lines()
        .filter_map(|l| {
            let f: Vec<&str> = l.split('\x1f').collect();
            if f.len() < 6 {
                return None;
            }
            Some(Commit {
                hash: f[0].into(),
                parents: f[1].split_whitespace().map(String::from).collect(),
                author: f[2].into(),
                time: f[3].parse().unwrap_or_default(),
                refs: f[4].into(),
                subject: f[5].into(),
                lane: 0,
                through: vec![],
                parent_lanes: vec![],
            })
        })
        .collect();
    assign_lanes(&mut commits);
    Ok(commits)
}

/// Classic lane algorithm: each lane holds the hash it is waiting for.
fn assign_lanes(commits: &mut [Commit]) {
    let mut lanes: Vec<Option<String>> = Vec::new();
    for c in commits.iter_mut() {
        let lane = match lanes.iter().position(|l| l.as_deref() == Some(&c.hash)) {
            Some(i) => i,
            None => match lanes.iter().position(Option::is_none) {
                Some(i) => i,
                None => {
                    lanes.push(None);
                    lanes.len() - 1
                }
            },
        };
        // Other lanes that were also waiting for this commit merge into it.
        for l in lanes.iter_mut() {
            if l.as_deref() == Some(&c.hash) {
                *l = None;
            }
        }
        c.lane = lane;
        let mut parent_lanes = Vec::new();
        for (i, p) in c.parents.iter().enumerate() {
            if let Some(existing) = lanes.iter().position(|l| l.as_deref() == Some(p)) {
                // Pull a first parent into the lower lane so branches fold back left.
                if i == 0 && existing > lane {
                    lanes[existing] = None;
                    lanes[lane] = Some(p.clone());
                    parent_lanes.push(lane);
                } else {
                    parent_lanes.push(existing);
                }
                continue;
            }
            let slot = if i == 0 {
                lane
            } else {
                match lanes.iter().position(Option::is_none) {
                    Some(s) => s,
                    None => {
                        lanes.push(None);
                        lanes.len() - 1
                    }
                }
            };
            if slot >= lanes.len() {
                lanes.resize(slot + 1, None);
            }
            lanes[slot] = Some(p.clone());
            parent_lanes.push(slot);
        }
        c.parent_lanes = parent_lanes;
        c.through = lanes.iter().enumerate().filter(|(_, l)| l.is_some()).map(|(i, _)| i).collect();
        while lanes.last().is_some_and(Option::is_none) {
            lanes.pop();
        }
    }
}

#[derive(Clone, Debug)]
pub struct Worktree {
    pub path: PathBuf,
    pub branch: String,
}

pub fn worktrees(root: &Path) -> Vec<Worktree> {
    let out = git(root, &["worktree", "list", "--porcelain"]).unwrap_or_default();
    let mut v = Vec::new();
    let mut path: Option<PathBuf> = None;
    for line in out.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            path = Some(PathBuf::from(p));
        } else if let Some(b) = line.strip_prefix("branch ")
            && let Some(p) = path.take() {
                v.push(Worktree { path: p, branch: b.trim_start_matches("refs/heads/").into() });
            }
    }
    v
}

pub fn branches(root: &Path) -> Vec<String> {
    git(root, &["branch", "--format=%(refname:short)"])
        .unwrap_or_default()
        .lines()
        .map(String::from)
        .collect()
}

/// Create (or reuse) a worktree on `branch` at `path`, branching from the
/// current HEAD. Returns true when it was newly created.
pub fn ensure_worktree(root: &Path, path: &Path, branch: &str) -> Result<bool> {
    create_worktree(root, path, branch, None)
}

/// Create a worktree on `branch` (new from `base`, or existing) at `path`.
/// Returns true when it was newly created, false when `path` already is
/// `branch`'s checkout; a checkout of anything else there is an error, so a
/// run never lands in another branch's worktree.
pub fn create_worktree(root: &Path, path: &Path, branch: &str, base: Option<&str>) -> Result<bool> {
    if path.join(".git").exists() {
        return match head_branch(path) {
            Some(b) if b == branch => Ok(false),
            Some(b) => bail!("{} is already a checkout of {b}, not {branch}", path.display()),
            None => bail!("{} already has a .git but is not a checkout git can read", path.display()),
        };
    }
    let p = path.to_string_lossy().to_string();
    let exists = git(root, &["rev-parse", "--verify", "--quiet", branch]).is_ok();
    let args = if exists {
        vec!["worktree", "add", p.as_str(), branch]
    } else {
        // `--no-track`: a branch started from `origin/main`
        // must not take `origin/main` as its upstream (a plain push would
        // then go to main). It is published to its own name later.
        let mut args = vec!["worktree", "add", "--no-track", "-b", branch, p.as_str()];
        if let Some(b) = base {
            args.push(b);
        }
        args
    };
    // With a time limit: a checkout hook or a lock that never lets go
    // must not hold the run (and its worktree job) forever.
    if let Err(e) = crate::git_ops::GitCmd::new(root, crate::git_ops::LOCAL_LIMIT).brief().run(&args) {
        bail!("git worktree add failed: {e}");
    }
    Ok(true)
}

/// Ahead/behind against a base branch and uncommitted file count.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct WorktreeStatus {
    pub ahead: u32,
    pub behind: u32,
    pub dirty: u32,
}

/// [`WorktreeStatus`] of the checkout at `path` against `base`. Both reads
/// end within [`READ_LIMIT`], and an untracked folder counts once
/// (`-unormal`, as on the sidebar's cards): listing every file of a build
/// or vendor folder that is not ignored costs far more and says nothing
/// more in a count.
pub fn worktree_status(path: &Path, base: &str) -> WorktreeStatus {
    let counts = read_bounded(path, &["rev-list", "--left-right", "--count", &format!("{base}...HEAD")]).unwrap_or_default();
    let mut it = counts.split_whitespace().filter_map(|n| n.parse::<u32>().ok());
    let behind = it.next().unwrap_or(0);
    let ahead = it.next().unwrap_or(0);
    let dirty = read_bounded(path, &["status", "--porcelain=v1", "-z", "-unormal"]).map(|out| parse_status_z(&out).len() as u32).unwrap_or(0);
    WorktreeStatus { ahead, behind, dirty }
}

pub fn merge_base(path: &Path, base: &str) -> Option<String> {
    git(path, &["merge-base", base, "HEAD"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Files changed in `path` since `since` (committed and uncommitted), or the
/// plain working-tree status when `since` is None.
/// [`changes_since`] without Cosmo's own `.cosmo/` files: what a session's
/// agent changed.
pub fn session_changes(path: &Path, since: Option<&str>) -> Result<Vec<FileChange>> {
    Ok(changes_since(path, since)?.into_iter().filter(|c| !is_cosmo_state(&c.path)).collect())
}

pub fn changes_since(path: &Path, since: Option<&str>) -> Result<Vec<FileChange>> {
    let Some(rev) = since else { return status(path) };
    let mut out: Vec<FileChange> = git(path, &["diff", "--name-status", rev])?
        .lines()
        .filter_map(|l| {
            let mut parts = l.split('\t');
            let code = parts.next()?.chars().next()?;
            let file = parts.next_back()?.to_string();
            Some(FileChange { code: format!("{code} "), path: file })
        })
        .collect();
    for c in status(path)?.into_iter().filter(|c| c.code == "??") {
        out.push(c);
    }
    Ok(out)
}

/// [`diff_since`] with `context` lines around each change (the diff
/// viewer's Collapse unchanged off asks for the whole file).
pub fn diff_since_ctx(path: &Path, since: Option<&str>, change: &FileChange, context: u32) -> Result<Vec<DiffLine>> {
    let u = format!("-U{context}");
    match since {
        _ if change.code == "??" => diff_file(path, change),
        Some(rev) => Ok(parse_diff(&git(path, &["diff", rev, "--no-color", &u, "--", &change.path])?)),
        None => {
            let out = git(path, &["diff", "HEAD", "--no-color", &u, "--", &change.path]).or_else(|_| git(path, &["diff", "--cached", "--no-color", &u, "--", &change.path]))?;
            Ok(parse_diff(&out))
        }
    }
}

/// Diff of one file since `since` (or against HEAD when None).
pub fn diff_since(path: &Path, since: Option<&str>, change: &FileChange) -> Result<Vec<DiffLine>> {
    match since {
        Some(rev) if change.code != "??" => Ok(parse_diff(&git(path, &["diff", rev, "--no-color", "-U3", "--", &change.path])?)),
        _ => diff_file(path, change),
    }
}

/// Per-repository worktree scripts (`.cosmo/worktree.json`):
/// - `setup`: run in every new worktree before its agent starts,
/// - `archive`: run in a worktree just before it is deleted,
/// - `include`: git-ignored files (e.g. `.env`) copied from the main checkout.
///
/// Scripts get `COSMO_ROOT_PATH`, `COSMO_WORKTREE_PATH` and `COSMO_WORKSPACE_NAME`.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(default)]
pub struct WorktreeConfig {
    pub setup: Vec<String>,
    pub archive: Vec<String>,
    pub include: Vec<String>,
    /// Git-ignored directories linked from the main checkout
    /// (`worktree.sharedDirectories`; see [`crate::worktree_setup`]).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub shared: Vec<String>,
    /// Hold a task's agent until setup succeeded (`wait-for-setup`).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub wait_for_setup: bool,
    /// Terminal tabs opened once in each new worktree (`defaultTabs`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tabs: Vec<crate::worktree_setup::DefaultTab>,
}

/// The worktree settings to act on. The file comes with the repository, so
/// its `setup` and `archive` scripts and its tabs' commands (typed into a
/// terminal of each new worktree) are dropped until the user trusted the
/// workspace ([`crate::config::workspace_trust`]). `include` only copies files
/// and always applies.
pub fn worktree_config(store: &crate::store::Store) -> WorktreeConfig {
    let mut cfg = worktree_config_as_written(store);
    let trusted = store.root().parent().is_some_and(crate::config::workspace_trust::is_trusted);
    if !trusted && !(cfg.setup.is_empty() && cfg.archive.is_empty() && cfg.tabs.iter().all(|t| t.command.is_empty())) {
        crate::store::log_warn("skipping .cosmo/worktree.json setup/archive scripts and tab commands: the workspace is not trusted");
        cfg.setup.clear();
        cfg.archive.clear();
        cfg.tabs.iter_mut().for_each(|t| t.command.clear());
    }
    // Settings › Repository: setup skipped (tab commands follow it).
    if crate::worktree_meta::load(store).setup == crate::worktree_meta::SetupPolicy::Skip {
        cfg.setup.clear();
        cfg.tabs.iter_mut().for_each(|t| t.command.clear());
    }
    cfg
}

/// `.cosmo/worktree.json` as written, scripts included whether trusted or
/// not (to show the user what trusting would run).
pub fn worktree_config_as_written(store: &crate::store::Store) -> WorktreeConfig {
    let mut cfg: WorktreeConfig = store.read_json("worktree.json");
    // The main checkout's repository config, .worktreeinclude and conductor.json too.
    if let Some(root) = store.root().parent() {
        crate::worktree_setup::merge_repo_files(&mut cfg, root);
    }
    cfg
}

/// Run scripts in `worktree`, reporting each output line. Stops at the first failure.
pub fn run_scripts(root: &Path, worktree: &Path, commands: &[String], mut line: impl FnMut(String)) -> bool {
    for cmd in commands {
        line(format!("$ {cmd}"));
        // Cosmo's variables (with their compatible aliases).
        // The project's variables and secrets first (hooks get them too).
        let out = crate::plugins::shell_command(cmd).current_dir(worktree).envs(crate::project_env::resolve(root)).envs(crate::worktree_setup::setup_env(root, worktree)).output();
        match out {
            Ok(out) => {
                for l in String::from_utf8_lossy(&out.stdout).lines().chain(String::from_utf8_lossy(&out.stderr).lines()) {
                    line(l.to_string());
                }
                if !out.status.success() {
                    line(format!("✕ failed: {cmd}"));
                    return false;
                }
            }
            Err(e) => {
                line(format!("✕ failed: {cmd}: {e}"));
                return false;
            }
        }
    }
    true
}

/// Prepare a freshly created worktree: copy includes, run setup.
pub fn prepare_worktree(root: &Path, worktree: &Path, cfg: &WorktreeConfig, mut line: impl FnMut(String)) -> bool {
    link_and_copy(root, worktree, cfg, &mut line);
    run_scripts(root, worktree, &cfg.setup, &mut line)
}

/// Link shared directories, then copy include entries (order; a
/// path already linked is not copied again).
pub fn link_and_copy(root: &Path, worktree: &Path, cfg: &WorktreeConfig, mut line: impl FnMut(String)) {
    for f in crate::worktree_setup::link_shared(root, worktree, &cfg.shared) {
        line(format!("⇄ linked {f}"));
    }
    let (copied, warnings) = crate::worktree_setup::copy_includes(root, worktree, &cfg.include, |_| false);
    for f in copied {
        line(format!("⧉ copied {f}"));
    }
    for w in warnings {
        line(format!("⚠ {w}"));
    }
}

/// Lines added and removed in `path` since `since`.
pub fn diff_stat(path: &Path, since: &str) -> (u32, u32) {
    git(path, &["diff", "--numstat", since])
        .unwrap_or_default()
        .lines()
        .fold((0, 0), |(a, r), l| {
            let mut it = l.split_whitespace();
            let add = it.next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(0);
            let del = it.next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(0);
            (a + add, r + del)
        })
}

/// Local and remote branches a new worktree can start from.
pub fn start_points(root: &Path) -> Vec<String> {
    git(root, &["branch", "-a", "--format=%(refname:short)"])
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .filter(|b| !b.ends_with("/HEAD") && b != "origin")
        .collect()
}

#[derive(Debug, PartialEq, Eq)]
pub struct Deleted {
    /// The branch had commits not merged anywhere, so git kept it.
    pub branch_kept: bool,
}

/// Delete a worktree and its branch. Without `force`, git
/// refuses when the checkout has uncommitted changes. A branch with unmerged
/// commits is kept rather than lost.
pub fn delete_worktree(root: &Path, path: &Path, branch: &str, force: bool) -> Result<Deleted> {
    let p = path.to_string_lossy().to_string();
    let mut args = vec!["worktree", "remove", p.as_str()];
    if force {
        args.push("--force");
    }
    git(root, &args)?;
    let branch_kept = git(root, &["branch", "-d", branch]).is_err();
    Ok(Deleted { branch_kept })
}

// ---- read-only queries for the views --------------------------------------------

fn out(cwd: &Path, args: &[&str]) -> String {
    git(cwd, args).unwrap_or_default()
}

/// Untracked files whose lines [`numstat`] counts (the first this many),
/// and the largest one it reads. Each is read whole on every reload of
/// the Changes panel, and a checkout with a build or vendor folder that is
/// not ignored has thousands of untracked files, some large: past these
/// limits a file counts 0 lines rather than stall the reload.
const UNTRACKED_COUNTED: usize = 1000;
const UNTRACKED_MAX_BYTES: u64 = 1 << 20;

/// Lines added / removed per file since `since` (a revision), or against
/// HEAD when None. Untracked files count all their lines as added (within
/// [`UNTRACKED_COUNTED`] and [`UNTRACKED_MAX_BYTES`]; others count 0).
pub fn numstat(path: &Path, since: Option<&str>) -> HashMap<String, (u32, u32)> {
    let rev = since.unwrap_or("HEAD");
    let mut counts: HashMap<String, (u32, u32)> = out(path, &["diff", "--numstat", rev]).lines().filter_map(parse_numstat).map(|(p, a, r)| (p, (a, r))).collect();
    if let Ok(status) = status(path) {
        for (i, c) in status.into_iter().filter(|c| c.code == "??").enumerate() {
            let file = path.join(&c.path);
            let small = i < UNTRACKED_COUNTED && std::fs::metadata(&file).is_ok_and(|m| m.is_file() && m.len() <= UNTRACKED_MAX_BYTES);
            let n = if small { std::fs::read_to_string(&file).map(|s| s.lines().count() as u32).unwrap_or(0) } else { 0 };
            counts.insert(c.path, (n, 0));
        }
    }
    counts
}

/// `added\tremoved\tpath` (binary files have `-` counts: 0).
fn parse_numstat(line: &str) -> Option<(String, u32, u32)> {
    let mut it = line.split('\t');
    let added = it.next()?.parse::<u32>().unwrap_or(0);
    let removed = it.next()?.parse::<u32>().unwrap_or(0);
    Some((it.next()?.to_string(), added, removed))
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CommitFile {
    /// `A`, `M`, `D`, `R`, `C`, `T`.
    pub code: char,
    pub path: String,
    pub added: u32,
    pub removed: u32,
}

#[derive(Clone, Debug, Default)]
pub struct CommitDetail {
    pub hash: String,
    pub parents: Vec<String>,
    pub subject: String,
    pub body: String,
    pub author: String,
    pub email: String,
    pub time: i64,
    pub files: Vec<CommitFile>,
}

/// A commit's message, author and changed files with line counts.
pub fn commit_detail(root: &Path, hash: &str) -> CommitDetail {
    let head = out(root, &["show", "-s", "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b", hash]);
    let mut f = head.splitn(7, '\u{1f}');
    let mut next = || f.next().unwrap_or_default().to_string();
    let mut d = CommitDetail {
        hash: next().trim().to_string(),
        parents: next().split_whitespace().map(String::from).collect(),
        author: next(),
        email: next(),
        time: next().trim().parse().unwrap_or_default(),
        subject: next(),
        body: next().trim().to_string(),
        files: vec![],
    };
    // Against the first parent (so merges list what they brought in); a root
    // commit against nothing.
    let (status, counts) = match d.parents.first() {
        Some(p) => (out(root, &["diff", "--name-status", "-M", p, hash]), out(root, &["diff", "--numstat", "-M", p, hash])),
        None => (out(root, &["show", "--format=", "--name-status", "-M", hash]), out(root, &["show", "--format=", "--numstat", "-M", hash])),
    };
    d.files = commit_files(&status, &counts);
    d
}

/// Join `--name-status` and `--numstat` output (renames by their new path).
fn commit_files(name_status: &str, numstat: &str) -> Vec<CommitFile> {
    let codes: HashMap<String, char> = name_status
        .lines()
        .filter_map(|l| {
            let mut it = l.split('\t');
            let code = it.next()?.chars().next()?;
            Some((it.next_back()?.to_string(), code))
        })
        .collect();
    numstat
        .lines()
        .filter_map(parse_numstat)
        .map(|(path, added, removed)| {
            // Renames read `old => new` or `dir/{old => new}/f`.
            let path = rename_target(&path);
            let code = codes.get(&path).copied().unwrap_or('M');
            CommitFile { code, path, added, removed }
        })
        .collect()
}

/// `a/{x => y}/f` → `a/y/f`; `x => y` → `y`.
fn rename_target(path: &str) -> String {
    if let (Some(open), Some(close)) = (path.find('{'), path.find('}'))
        && let Some((_, new)) = path[open + 1..close].split_once(" => ")
    {
        return format!("{}{}{}", &path[..open], new, &path[close + 1..]).replace("//", "/");
    }
    match path.split_once(" => ") {
        Some((_, new)) => new.to_string(),
        None => path.to_string(),
    }
}

/// The diff of one file in a commit, against its first parent.
pub fn commit_file_diff(root: &Path, hash: &str, path: &str) -> Vec<DiffLine> {
    let parent = format!("{hash}^");
    let text = git(root, &["diff", "--no-color", "-U3", &parent, hash, "--", path])
        // A root commit has no parent.
        .unwrap_or_else(|_| out(root, &["show", "--format=", "--no-color", "-U3", hash, "--", path]));
    parse_diff(&text)
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BranchInfo {
    pub name: String,
    /// Commits on this branch and not on the base.
    pub ahead: u32,
    /// Commits on the base and not on this branch.
    pub behind: u32,
    pub current: bool,
}

/// Local branches with their distance from `base`, the base first.
pub fn branch_infos(root: &Path, base: &str) -> Vec<BranchInfo> {
    let current = current_branch(root).unwrap_or_default();
    let mut v: Vec<BranchInfo> = branches(root)
        .into_iter()
        .map(|name| {
            let (ahead, behind) = if name == base { (0, 0) } else { ahead_behind(root, base, &name) };
            BranchInfo { current: name == current, name, ahead, behind }
        })
        .collect();
    v.sort_by_key(|b| (b.name != base, b.name.clone()));
    v
}

/// (ahead, behind) of `branch` against `base`.
pub fn ahead_behind(root: &Path, base: &str, branch: &str) -> (u32, u32) {
    let counts = out(root, &["rev-list", "--left-right", "--count", &format!("{base}...{branch}")]);
    let mut it = counts.split_whitespace().filter_map(|n| n.parse::<u32>().ok());
    let behind = it.next().unwrap_or(0);
    (it.next().unwrap_or(0), behind)
}

/// The newest tags (at most 20).
pub fn tags(root: &Path) -> Vec<String> {
    out(root, &["tag", "--sort=-creatordate"]).lines().take(20).map(str::to_string).collect()
}

/// Hashes of the last `limit` commits reachable from `rev` (to filter the graph by branch).
pub fn reachable(root: &Path, rev: &str, limit: usize) -> HashSet<String> {
    let n = limit.to_string();
    out(root, &["rev-list", "-n", &n, rev]).lines().map(str::to_string).collect()
}

/// Tracked and untracked (not ignored) files of a checkout, sorted.
pub fn ls_files(path: &Path) -> Vec<String> {
    // Where git may not run by itself, a bounded walk of the folder.
    if !may_run(path) {
        let mut v = crate::manifest::scan::list_files(path);
        v.sort();
        return v;
    }
    let mut v: Vec<String> = out(path, &["ls-files", "--cached", "--others", "--exclude-standard"]).lines().map(str::to_string).collect();
    v.sort();
    v.dedup();
    v
}

/// Files above this size are not shown as text.
pub const MAX_TEXT_FILE: u64 = 2_000_000;

/// A text file of a checkout (`\n` line ends), if it is not too large and
/// not binary.
pub fn read_file(root: &Path, rel: &str) -> Option<String> {
    let path = root.join(rel);
    if std::fs::metadata(&path).ok()?.len() > MAX_TEXT_FILE {
        return None;
    }
    let bytes = std::fs::read(&path).ok()?;
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).replace("\r\n", "\n"))
}

/// Whether two paths name the same folder (separators, case on Windows,
/// trailing slash and the `\\?\` prefix ignored).
pub fn same_path(a: &Path, b: &Path) -> bool {
    let n = |p: &Path| {
        let s = p.to_string_lossy().replace('\\', "/");
        let s = s.trim_start_matches("//?/").trim_end_matches('/').to_string();
        if cfg!(windows) { s.to_lowercase() } else { s }
    };
    n(a) == n(b)
}

/// `path` resolved on disk (links, `..`, the real spelling), or as it is
/// when it does not exist. Views ask this many times a frame (which
/// worktree a session is in), so a resolved path is remembered for a few
/// seconds: resolving costs a system call each time.
pub fn canonical(path: &Path) -> PathBuf {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};
    const KEEP: Duration = Duration::from_secs(5);
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (Instant, PathBuf)>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(p) = cache.lock().ok().and_then(|c| c.get(path).filter(|(at, _)| at.elapsed() < KEEP).map(|(_, p)| p.clone())) {
        return p;
    }
    let _p = crate::perf::probe("fs", || format!("canonicalize {}", path.display()));
    match path.canonicalize() {
        Ok(real) => {
            if let Ok(mut c) = cache.lock() {
                if c.len() > 4096 {
                    c.clear();
                }
                c.insert(path.to_path_buf(), (Instant::now(), real.clone()));
            }
            real
        }
        // Not there (yet): never remembered, so it resolves once it exists.
        Err(_) => path.to_path_buf(),
    }
}

/// Whether `path` is the folder `dir` or inside it. Real paths are
/// compared when they exist, so two spellings of one folder match.
pub fn inside(path: &Path, dir: &Path) -> bool {
    let n = |p: &Path| {
        let p = canonical(p);
        let s = p.to_string_lossy().replace('\\', "/");
        let s = s.trim_start_matches("//?/").trim_end_matches('/').to_string();
        if cfg!(windows) { s.to_lowercase() } else { s }
    };
    let (p, d) = (n(path), n(dir));
    !p.is_empty() && (p == d || p.strip_prefix(d.as_str()).is_some_and(|rest| rest.starts_with('/')))
}

/// What a run's changes are measured against: its branch point for a
/// worktree, uncommitted changes (None) for the main checkout.
pub fn since_for(cwd: &Path, root: &Path, base: &str) -> Option<String> {
    if same_path(cwd, root) { None } else { merge_base(cwd, base) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(h: &str, p: &[&str]) -> Commit {
        Commit {
            hash: h.into(),
            parents: p.iter().map(|s| s.to_string()).collect(),
            author: String::new(),
            time: 0,
            subject: String::new(),
            refs: String::new(),
            lane: 0,
            through: vec![],
            parent_lanes: vec![],
        }
    }

    #[test]
    fn status_z_handles_renames_spaces_and_unicode() {
        let out = "R  new name.rs\0old name.rs\0 M src/çalış.rs\0?? .cosmo/inbox.json\0A  a.txt\0";
        let v = parse_status_z(out);
        let paths: Vec<(&str, &str)> = v.iter().map(|c| (c.code.as_str(), c.path.as_str())).collect();
        assert_eq!(paths, [("R ", "new name.rs"), (" M", "src/çalış.rs"), ("??", ".cosmo/inbox.json"), ("A ", "a.txt")]);
        assert!(is_cosmo_state(".cosmo/inbox.json") && is_cosmo_state(".cosmo") && !is_cosmo_state(".cosmos/x") && !is_cosmo_state("src/.cosmo"));
    }

    /// The branch read from `HEAD` matches what git says: a branch, a
    /// subfolder of the repository, a worktree, detached, no repository.
    #[test]
    fn head_branch_matches_git() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-head"));
        crate::git::trust_for_test(&root);
        std::fs::create_dir_all(root.join("sub")).unwrap();
        let run = |dir: &Path, args: &[&str]| process::run("git", args, dir).unwrap();
        run(&root, &["init", "-q", "-b", "feature/x"]);
        run(&root, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "one"]);
        assert_eq!(head_branch(&root).as_deref(), Some("feature/x"));
        assert_eq!(head_branch(&root.join("sub")), current_branch(&root));
        let wt = root.with_extension("wt");
        run(&root, &["worktree", "add", "-q", "-b", "side", &wt.display().to_string()]);
        assert_eq!(head_branch(&wt).as_deref(), Some("side"));
        assert_eq!(head_branch(&wt), current_branch(&wt));
        run(&root, &["checkout", "-q", "--detach"]);
        assert_eq!(head_branch(&root), current_branch(&root));
        assert_eq!(head_branch(&root).as_deref(), Some("HEAD"));
        let _ = run(&root, &["worktree", "remove", "--force", &wt.display().to_string()]);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The reads Cosmo runs by itself start none of the programs a
    /// repository's config names (a filesystem monitor, an external diff,
    /// a text conversion), and still read what they should.
    #[cfg(unix)]
    #[test]
    fn reads_start_no_programs_from_the_repository() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-git-reads"));
        crate::git::trust_for_test(&root);
        let run = |args: &[&str]| process::run("git", args, &root).unwrap();
        run(&["init", "-q", "-b", "main"]);
        run(&["config", "user.email", "t@e"]);
        run(&["config", "user.name", "T"]);
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        run(&["add", "-A"]);
        run(&["commit", "-qm", "one"]);
        let marker = root.join("ran");
        let tool = root.join("tool.sh");
        std::fs::write(&tool, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", marker.display())).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        let t = tool.display().to_string();
        run(&["config", "core.fsmonitor", &t]);
        run(&["config", "diff.external", &t]);
        run(&["config", "diff.conv.textconv", &t]);
        std::fs::write(root.join(".git/info/attributes"), "*.txt diff=conv\n").unwrap();
        std::fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
        // The setup is real: plain git runs the tool.
        let _ = process::run("git", &["diff"], &root);
        assert!(marker.exists(), "plain git diff starts it");
        std::fs::remove_file(&marker).unwrap();

        let changes = status(&root).unwrap();
        assert!(changes.iter().any(|c| c.path == "a.txt"));
        assert!(diff_all(&root).contains("+two"));
        let a = changes.iter().find(|c| c.path == "a.txt").unwrap();
        assert!(diff_file(&root, a).unwrap().iter().any(|l| l.text == "two"));
        assert_eq!(numstat(&root, None).get("a.txt"), Some(&(1, 0)));
        let commits = log(&root, 5).unwrap();
        assert_eq!(commit_detail(&root, &commits[0].hash).files.len(), 1);
        // A card's counts: an untracked folder counts once (the Changes
        // panel's list has each of its files).
        std::fs::create_dir_all(root.join("build")).unwrap();
        std::fs::write(root.join("build/x.o"), "x").unwrap();
        std::fs::write(root.join("build/y.o"), "y").unwrap();
        assert_eq!(status(&root).unwrap().len(), 4, "a.txt, tool.sh and both build files");
        assert_eq!(worktree_status(&root, "main"), WorktreeStatus { ahead: 0, behind: 0, dirty: 3 });
        assert!(!marker.exists(), "no read started it");

        // Elsewhere: the Changes panel's line totals, branches and image
        // sides, the editor's blame, cleanup's look at a worktree, and
        // which checkout a folder is in.
        let head = &commits[0].hash;
        let totals = crate::git_ops::line_totals(&root, head).unwrap();
        assert_eq!(totals.total.added, 6, "a.txt's line, tool.sh's three and one in each build file");
        assert!(!marker.exists(), "line totals started it");
        assert_eq!(crate::git_ops::show_bytes(&root, "HEAD", "a.txt").as_deref(), Some(&b"one\n"[..]));
        assert_eq!(crate::git_ops::local_branches(&root), vec!["main"]);
        assert_eq!(crate::git_ops::merge_base_of(&root, "main").as_ref(), Some(head));
        assert_eq!(crate::git_ops::head_message(&root), "one");
        let real = |p: &Path| p.canonicalize().unwrap();
        assert!(crate::git_ops::git_dir(&root).is_some_and(|d| real(&d) == real(&root.join(".git"))));
        assert!(!marker.exists(), "a Changes panel read started it");
        assert!(crate::editor_settings::blame_line(&root, "a.txt", 1).is_some_and(|b| b.summary == "one"));
        assert!(!marker.exists(), "blame started it");
        let (state, _) = crate::cleanup::git_state(&root, "main");
        assert_eq!((state.dirty, state.clean), (3, Some(false)));
        assert!(!marker.exists(), "cleanup's inspection started it");
        assert!(crate::worktree_meta::main_checkout(&root).is_some_and(|m| real(&m) == real(&root)));
        assert!(crate::worktree_meta::worktree_of(&root.join("build")).is_some_and(|m| real(&m) == real(&root)));
        assert!(!marker.exists(), "no read started it");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A folder that is already a checkout is reused only for its own
    /// branch.
    #[test]
    fn a_checkout_is_reused_only_for_its_branch() {
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-git-wt"));
        let root = base.join("repo");
        crate::git::trust_for_test(&base);
        std::fs::create_dir_all(&root).unwrap();
        let run = |args: &[&str]| process::run("git", args, &root).unwrap();
        run(&["init", "-q", "-b", "main"]);
        run(&["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "one"]);
        let wt = base.join("wt");
        assert!(create_worktree(&root, &wt, "a", None).unwrap(), "created");
        assert!(!create_worktree(&root, &wt, "a", None).unwrap(), "its own: reused");
        assert!(create_worktree(&root, &wt, "b", None).is_err(), "another branch's: refused");
        assert_eq!(head_branch(&wt).as_deref(), Some("a"));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn merge_opens_second_lane() {
        // m merges b into a; b and a share root r.
        let mut v = vec![c("m", &["a", "b"]), c("b", &["r"]), c("a", &["r"]), c("r", &[])];
        assign_lanes(&mut v);
        assert_eq!(v[0].lane, 0);
        assert_eq!(v[1].lane, 1);
        assert_eq!(v[2].lane, 0);
        assert_eq!(v[3].lane, 0);
    }

    #[test]
    fn commit_files_join_status_and_counts() {
        let status = "M\tsrc/a.rs\nA\tnew.txt\nR087\tsrc/old.rs\tsrc/lib/new.rs\n";
        let counts = "3\t1\tsrc/a.rs\n10\t0\tnew.txt\n2\t2\tsrc/{old.rs => lib/new.rs}\n-\t-\tlogo.png\n";
        let f = commit_files(status, counts);
        assert_eq!(f[0], CommitFile { code: 'M', path: "src/a.rs".into(), added: 3, removed: 1 });
        assert_eq!(f[1].code, 'A');
        assert_eq!((f[2].code, f[2].path.as_str()), ('R', "src/lib/new.rs"));
        assert_eq!((f[3].added, f[3].removed), (0, 0), "binary");
        assert_eq!(rename_target("a.txt => b.txt"), "b.txt");
        assert_eq!(rename_target("x/{ => y}/f.rs"), "x/y/f.rs");
    }

    #[test]
    fn paths_compare_loosely() {
        assert!(same_path(Path::new("/w/repo/"), Path::new("/w/repo")));
        assert!(!same_path(Path::new("/w/repo"), Path::new("/w/repo2")));
        if cfg!(windows) {
            assert!(same_path(Path::new("C:\\Work\\Repo\\"), Path::new("c:/work/repo")));
        }
    }

    #[test]
    fn parses_hunk_numbers() {
        let d = parse_diff("@@ -10,2 +12,3 @@\n ctx\n-old\n+new\n+more\n");
        assert_eq!(d[1].new_no, Some(12));
        assert_eq!(d[2].old_no, Some(11));
        assert_eq!(d[4].new_no, Some(14));
        // A one-line old side has no count: `-1 +1,3`.
        let d = parse_diff("@@ -1 +1,3 @@\n ctx\n+a\n+b\n");
        assert_eq!((d[1].old_no, d[1].new_no), (Some(1), Some(1)));
        assert_eq!(d[3].new_no, Some(3));
    }
}

/// Git runs by itself only in a workspace the user trusted.
#[cfg(test)]
mod trust_tests {
    use super::*;
    use crate::config::workspace_trust;

    /// The test's own git (setup): asked for, as the user would.
    fn setup(dir: &Path, args: &[&str]) -> String {
        user_asked(|| process::run("git", args, dir)).unwrap_or_else(|e| panic!("git {args:?}: {e}"))
    }

    /// A repository (not trusted) with a commit, a branch, a linked
    /// worktree outside its folder, and a change; on unix its config names
    /// a program (filesystem monitor, external diff, text conversion) that
    /// leaves `ran` behind when git starts it.
    fn repo(tag: &str) -> (PathBuf, PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(crate::model::new_id(tag));
        let root = base.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        setup(&root, &["init", "-q", "-b", "main"]);
        setup(&root, &["config", "user.email", "t@e"]);
        setup(&root, &["config", "user.name", "T"]);
        setup(&root, &["config", "commit.gpgsign", "false"]);
        std::fs::write(root.join("a.txt"), "one\n").unwrap();
        setup(&root, &["add", "-A"]);
        setup(&root, &["commit", "-qm", "one"]);
        setup(&root, &["branch", "side"]);
        let wt = base.join("elsewhere").join("wt");
        setup(&root, &["worktree", "add", "-q", "-b", "linked", &wt.to_string_lossy()]);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let tool = base.join("tool.sh");
            std::fs::write(&tool, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", base.join("ran").display())).unwrap();
            std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
            let t = tool.display().to_string();
            setup(&root, &["config", "core.fsmonitor", &t]);
            setup(&root, &["config", "diff.external", &t]);
            setup(&root, &["config", "diff.conv.textconv", &t]);
            std::fs::write(root.join(".git/info/attributes"), "*.txt diff=conv\n").unwrap();
        }
        std::fs::write(root.join("a.txt"), "one\ntwo\n").unwrap();
        (base, root, wt)
    }

    /// Every read Cosmo runs by itself (refreshes, counts, panels, the
    /// sidebar, cleanup, blame, checkpoints, gh) starts no git in a
    /// workspace not trusted, and says why; git's own files still show the
    /// worktrees, without counts.
    #[test]
    fn untrusted_reads_start_no_git() {
        let (base, root, wt) = repo("cosmo-untrusted");
        assert!(!may_read(&root) && !may_read(&wt) && !may_run(&root));
        let before = process::git_starts();
        let err = status(&root).unwrap_err();
        assert!(is_not_trusted(&err), "{err:#}");
        assert!(err.to_string().contains("not trusted"), "{err}");
        assert!(read_bounded(&root, &["status"]).is_err_and(|e| is_not_trusted(&e)));
        assert!(log(&root, 5).is_err_and(|e| is_not_trusted(&e)));
        assert!(session_changes(&root, None).is_err() && numstat(&root, None).is_empty());
        assert_eq!(worktree_status(&root, "main"), WorktreeStatus::default());
        assert!(current_branch(&root).is_none() && branches(&root).is_empty() && tags(&root).is_empty() && branch_infos(&root, "main").is_empty());
        assert!(merge_base(&root, "main").is_none() && since_for(&wt, &root, "main").is_none());
        assert!(diff_all(&root).is_empty() && diff_stat(&root, "main") == (0, 0));
        assert!(crate::git_ops::line_totals(&root, "HEAD").is_none());
        assert!(crate::git_ops::show_bytes(&root, "HEAD", "a.txt").is_none());
        assert!(crate::git_ops::local_branches(&root).is_empty());
        let branch = crate::source_control::branch_state(&root, &root);
        assert!(branch.branch.is_none(), "{branch:?}");
        assert!(crate::source_control::default_base_ref(&root).is_none());
        assert!(crate::editor_settings::blame_line(&root, "a.txt", 1).is_none());
        // Which checkout a folder is in: from git's files.
        let real = |p: &Path| p.canonicalize().unwrap();
        assert_eq!(crate::worktree_meta::worktree_of(&wt).map(|p| real(&p)), Some(real(&wt)));
        assert_eq!(crate::worktree_meta::main_checkout(&wt).map(|p| real(&p)), Some(real(&root)));
        assert_eq!(crate::worktrees::list_from_files(&wt).len(), 2, "a linked worktree's repository's list");
        assert!(crate::checkpoints::capture(&root, "refs/cosmo/test").is_err() && !crate::checkpoints::exists(&root, "refs/cosmo/test"));
        assert!(crate::integrations::forge::remote_url(&root).is_none());
        assert!(matches!(crate::gh::gh(&root, &["pr", "list"]), Err(crate::gh::GhError::NotTrusted | crate::gh::GhError::Missing)));
        assert!(crate::worktree_create::card_prs(&root).is_empty());
        let _ = crate::cleanup::git_state(&wt, "main");
        crate::worktrees::prefetch(&root);
        // The sidebar: the worktrees from git's files, no counts.
        let listed = crate::worktrees::with_status(&root);
        let shown: Vec<(Option<&str>, bool, bool)> = listed.iter().map(|w| (w.branch.as_deref(), w.is_main, w.status.is_some())).collect();
        assert_eq!(shown, [(Some("main"), true, false), (Some("linked"), false, false)]);
        assert_eq!(listed[1].path.canonicalize().unwrap(), wt.canonicalize().unwrap());
        // `@` in the composer: the folder's files, walked.
        assert!(ls_files(&root).contains(&"a.txt".to_string()));
        assert_eq!(process::git_starts(), before, "no git (or gh) was started");
        assert!(!base.join("ran").exists(), "nothing the repository names ran");
        // The setup is real: git started by hand runs what it names.
        #[cfg(unix)]
        {
            let _ = user_asked(|| process::run("git", &["diff"], &root));
            assert!(base.join("ran").exists(), "plain git diff starts it");
        }

        // Trusted: the same reads run (and read what they should).
        workspace_trust::set_trusted(&root, true).unwrap();
        assert!(may_read(&root) && may_read(&wt));
        assert!(status(&root).unwrap().iter().any(|c| c.path == "a.txt"));
        assert_eq!(current_branch(&wt).as_deref(), Some("linked"));
        assert!(crate::worktrees::with_status(&root).iter().all(|w| w.status.is_some()));
        assert!(process::git_starts() > before);
        workspace_trust::set_trusted(&root, false).unwrap();
        let _ = setup(&root, &["worktree", "remove", "--force", &wt.to_string_lossy()]);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// A linked worktree outside the workspace's folder (`~/.cosmo/worktrees`)
    /// follows its repository's trust, found from its `.git` file; the
    /// answer follows trust given and taken back at once.
    #[test]
    fn a_linked_worktree_follows_its_repositorys_trust() {
        let (base, root, wt) = repo("cosmo-trust-linked");
        let sub = wt.join("deep").join("er");
        std::fs::create_dir_all(&sub).unwrap();
        let other = base.join("other");
        std::fs::create_dir_all(&other).unwrap();
        assert!(!may_read(&wt) && !may_read(&sub));
        let generation = workspace_trust::generation();
        workspace_trust::set_trusted(&root, true).unwrap();
        assert!(workspace_trust::generation() > generation);
        assert!(may_read(&root) && may_read(&root.join("sub")) && may_read(&wt) && may_read(&sub));
        assert!(!may_read(&other) && !may_read(&base), "beside it, or above it, is not covered");
        assert_eq!(current_branch(&sub).as_deref(), Some("linked"));
        // A `.git` file pointing at a repository that does not point back
        // is not that repository's worktree.
        let fake = base.join("fake");
        std::fs::create_dir_all(&fake).unwrap();
        std::fs::write(fake.join(".git"), format!("gitdir: {}\n", root.join(".git").join("worktrees").join("nope").display())).unwrap();
        assert!(!may_read(&fake));
        workspace_trust::set_trusted(&root, false).unwrap();
        assert!(!may_read(&root) && !may_read(&wt) && !may_read(&sub));
        let _ = setup(&root, &["worktree", "remove", "--force", &wt.to_string_lossy()]);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// What the user asks for runs in a workspace not trusted: stage,
    /// commit, a branch, a push, a worktree made and deleted.
    #[test]
    fn explicit_actions_run_untrusted() {
        let (base, root, wt) = repo("cosmo-untrusted-acts");
        let origin = base.join("origin.git");
        std::fs::create_dir_all(&origin).unwrap();
        setup(&origin, &["init", "-q", "--bare", "-b", "main"]);
        setup(&root, &["remote", "add", "origin", &origin.to_string_lossy()]);
        assert!(!may_read(&root));
        crate::git_ops::stage(&root, &["a.txt".to_string()]).unwrap();
        crate::source_control::commit_staged(&root, "two").unwrap();
        crate::git_ops::create_branch(&root, "feature").unwrap();
        crate::source_control::publish(&root, "origin", "feature").unwrap();
        std::fs::write(root.join("b.txt"), "b\n").unwrap();
        crate::source_control::commit_all(&root, "b").unwrap();
        crate::source_control::push(&root).unwrap();
        assert!(setup(&origin, &["log", "--format=%s", "feature"]).lines().eq(["b", "two", "one"]));
        // A worktree the user confirmed, made and deleted.
        let made = base.join("made");
        let cfg = WorktreeConfig::default();
        user_asked(|| create_worktree(&root, &made, "cosmo/made", Some("main"))).unwrap();
        assert!(user_asked(|| crate::worktrees::inspect_removal(&made)).dirty.is_empty());
        user_asked(|| crate::worktrees::remove(&root, &made, &cfg, false, true)).unwrap();
        assert!(!made.exists());
        // Not asked: the same delete is refused before git runs.
        let kept = base.join("kept");
        user_asked(|| create_worktree(&root, &kept, "cosmo/kept", Some("main"))).unwrap();
        let refused = crate::worktrees::remove(&root, &kept, &cfg, false, true).unwrap_err();
        assert!(is_not_trusted(&refused) || refused.to_string().contains("not trusted"), "{refused:#}");
        assert!(kept.exists());
        // The permission is this thread's alone, and ends with the call.
        assert!(user_asked(|| asking() && std::thread::spawn(|| !asking()).join().unwrap()));
        assert!(!asking() && asked_if(true, asking) && !asked_if(false, asking));
        let _ = setup(&root, &["worktree", "remove", "--force", &wt.to_string_lossy()]);
        let _ = setup(&root, &["worktree", "remove", "--force", &kept.to_string_lossy()]);
        let _ = std::fs::remove_dir_all(&base);
    }
}
