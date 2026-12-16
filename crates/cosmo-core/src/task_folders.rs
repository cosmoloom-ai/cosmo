//! Multi-repo projects and task folders. A plain (non-Git) parent
//! folder holding Git repositories (`acme/api`, `acme/web`, loose
//! `AGENTS.md`…) is a multi-repo project. A new workspace in it is a task
//! folder: one folder with an aligned worktree on the same branch for every
//! member repository (nested paths kept: `checkout-flow/api`,
//! `checkout-flow/web`) and links to the parent's loose top-level entries,
//! so agents started at the task root read and edit across all of them.
//!
//! How it works:
//! - members are found by scanning the parent (depth 3, at most 100, never
//!   inside `node_modules`, build output, VCS metadata or hidden folders);
//! - the task root is claimed with an exclusive `mkdir` (`name`, `name-2`…)
//!   and the branch gets the same suffix;
//! - each member's base is the requested branch (`origin/<b>`, then `<b>`),
//!   a per-member override (which must exist), or the member's HEAD;
//! - an existing branch is checked out instead of created;
//! - loose entries are linked (Windows: directory junctions; file
//!   symlinks only where allowed, skipped otherwise) without touching the
//!   parent's files; a failure rolls back everything made so far;
//! - a manifest (`.cosmo-task-folder.json`) records the members, and
//!   removal deletes each member worktree, the branches this folder created
//!   when git says they are merged, the links, and the folder — never
//!   following a link out of the task root.
//!
//! Source Control over all members (status, commit, push) and the PR
//! rollup (`2/3 PRs` with aggregated checks) are here too.

use crate::git::{self, FileChange};
use anyhow::{Context as _, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The task folder's record, at its root.
pub const MANIFEST: &str = ".cosmo-task-folder.json";

const MAX_DEPTH: usize = 3;
const MAX_REPOS: usize = 100;
const SKIPPED_DIRS: &[&str] = &["node_modules", ".next", "dist", "build", ".cache", "vendor", "__pycache__", ".turbo", ".parcel-cache", "target"];
const VCS_DIRS: &[&str] = &[".git", ".svn", ".hg", ".jj", ".sl", ".repo", "CVS"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum MemberKind {
    #[default]
    Git,
    Folder,
}

/// A repository (or folder) of a multi-repo project.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Member {
    /// Its path relative to the project folder, `/`-separated (`api`,
    /// `services/billing`): also its id.
    pub id: String,
    pub name: String,
    pub kind: MemberKind,
    pub source: PathBuf,
}

/// A member as a task folder checked it out.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MemberCheckout {
    pub member_id: String,
    pub display_name: String,
    pub kind: MemberKind,
    pub source_path: PathBuf,
    pub checkout_path: PathBuf,
    /// Under the task root, `/`-separated.
    pub relative_path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch: Option<String>,
    /// The branch was made for this task folder (so removal may delete it).
    #[serde(default)]
    pub branch_created: bool,
}

/// A task folder (`.cosmo-task-folder.json`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TaskFolder {
    pub id: String,
    /// The multi-repo project's folder.
    pub project_root: PathBuf,
    pub task_root: PathBuf,
    pub branch_name: String,
    pub members: Vec<MemberCheckout>,
    /// Top-level entries of the project folder linked into the task root.
    #[serde(default)]
    pub linked_root_entries: Vec<String>,
    #[serde(default)]
    pub created_at: u64,
    /// Git members the manifest names whose folder is in the task root but
    /// is no worktree Cosmo can verify (its `.git` gone or changed): left
    /// out of `members`, they still hold files a delete would lose.
    #[serde(skip)]
    pub unverified: Vec<String>,
}

impl TaskFolder {
    pub fn git_members(&self) -> impl Iterator<Item = &MemberCheckout> {
        self.members.iter().filter(|m| m.kind == MemberKind::Git)
    }
}

/// Git with no prompts and a time limit (hooks included), so a stuck
/// command cannot hold a task folder's operation forever.
fn git_run(dir: &Path, args: &[&str]) -> Result<String> {
    crate::git_ops::GitCmd::new(dir, crate::git_ops::LOCAL_LIMIT).run(args)
}

/// [`git_run`] for a command that talks to a remote (push).
fn git_net(dir: &Path, args: &[&str]) -> Result<String> {
    crate::git_ops::GitCmd::new(dir, crate::source_control::NET_LIMIT).run(args)
}

fn has_git_marker(dir: &Path) -> bool {
    dir.join(".git").symlink_metadata().is_ok()
}

/// Is `dir` (or a folder above it) a Git checkout? Looks for `.git` only.
pub fn in_git_repo(dir: &Path) -> bool {
    dir.ancestors().any(has_git_marker)
}

fn skip_dir(name: &str, depth: usize) -> bool {
    VCS_DIRS.contains(&name) || SKIPPED_DIRS.contains(&name) || (depth > 0 && name.starts_with('.'))
}

/// The Git repositories under a plain project folder, nearest first, as
/// Nested-repo scan finds them (a repository's own subfolders are
/// not searched further).
pub fn scan_members(project: &Path) -> Vec<Member> {
    scan(project, MAX_REPOS)
}

/// [`scan_members`], stopping once `limit` repositories are found.
fn scan(project: &Path, limit: usize) -> Vec<Member> {
    let mut out = Vec::new();
    let mut queue: std::collections::VecDeque<(PathBuf, usize, String)> = [(project.to_path_buf(), 0usize, String::new())].into();
    while let Some((dir, depth, rel)) = queue.pop_front() {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut entries: Vec<(String, PathBuf)> = rd
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| (e.file_name().to_string_lossy().to_string(), e.path()))
            .collect();
        entries.sort();
        for (name, path) in entries {
            if skip_dir(&name, depth) || path.join(MANIFEST).is_file() {
                continue;
            }
            let id = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if has_git_marker(&path) {
                out.push(Member { id, name: name.clone(), kind: MemberKind::Git, source: path });
                if out.len() >= limit {
                    return out;
                }
            } else if depth + 1 < MAX_DEPTH {
                queue.push_back((path, depth + 1, id));
            }
        }
    }
    out
}

/// Is `root` a multi-repo project: a plain folder (no Git checkout here or
/// above) with Git repositories inside? Remembered for a few seconds, so
/// the sidebar may ask on every refresh.
pub fn is_multi_repo(root: &Path) -> bool {
    static MEMO: OnceLock<Mutex<HashMap<PathBuf, (Instant, bool)>>> = OnceLock::new();
    let memo = MEMO.get_or_init(Default::default);
    if let Ok(m) = memo.lock()
        && let Some((at, v)) = m.get(root)
        && at.elapsed() < Duration::from_secs(10)
    {
        return *v;
    }
    // One repository settles it: the scan stops there instead of walking
    // three levels of a large folder.
    let v = root.is_dir() && !in_git_repo(root) && !root.join(MANIFEST).is_file() && !scan(root, 1).is_empty();
    if let Ok(mut m) = memo.lock() {
        m.insert(root.to_path_buf(), (Instant::now(), v));
    }
    v
}

/// The folder name for a task (lower case, `[a-z0-9._-]`).
pub fn folder_segment(name: &str) -> String {
    let s: String = name
        .trim()
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '-' })
        .collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    s.trim_matches('.').to_string()
}

/// Where a project's task folders go: its own folder under the worktree
/// folder (Settings › Worktree folder), as a repository's worktrees do.
pub fn tasks_dir(base: &Path, project: &Path) -> PathBuf {
    crate::worktrees::repo_dir(base, project)
}

/// Claim a new task root under `dir` with an exclusive `mkdir`: `segment`,
/// then `segment-2`, …; the branch gets the same suffix.
fn claim_root(dir: &Path, segment: &str, branch: &str) -> Result<(PathBuf, String)> {
    std::fs::create_dir_all(dir)?;
    let segment = if segment.is_empty() { "task" } else { segment };
    for n in 1..10_000 {
        let (cand, b) = if n == 1 { (dir.join(segment), branch.to_string()) } else { (dir.join(format!("{segment}-{n}")), format!("{branch}-{n}")) };
        match std::fs::create_dir(&cand) {
            Ok(()) => return Ok((cand, b)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e).with_context(|| format!("create {}", cand.display())),
        }
    }
    bail!("no free task folder name for {segment}")
}

fn safe_ref(r: &str) -> bool {
    !r.is_empty() && !r.starts_with('-') && !r.contains('\0')
}

fn branch_exists(repo: &Path, branch: &str) -> bool {
    git_run(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).is_ok()
}

/// Member base: an override must exist (a typo fails instead of
/// starting elsewhere); otherwise the requested base (`origin/<b>` then
/// `<b>`), or None for the member's HEAD.
pub fn member_base(repo: &Path, display: &str, requested: Option<&str>, override_base: Option<&str>) -> Result<Option<String>> {
    let expand = |r: Option<&str>| -> Vec<String> {
        match r.map(str::trim) {
            Some(t) if safe_ref(t) => {
                if t.contains('/') { vec![t.to_string(), format!("origin/{t}")] } else { vec![format!("origin/{t}"), t.to_string()] }
            }
            _ => vec![],
        }
    };
    let has_override = override_base.is_some_and(|o| !o.trim().is_empty());
    let candidates = if has_override { expand(override_base) } else { expand(requested) };
    for r in candidates {
        if git_run(repo, &["rev-parse", "--verify", "--quiet", "--end-of-options", &format!("{r}^{{commit}}")]).is_ok() {
            return Ok(Some(r));
        }
    }
    if has_override {
        bail!("base branch {} not found in {display}", override_base.unwrap_or_default().trim());
    }
    Ok(None)
}

enum Undo {
    Git { source: PathBuf, checkout: PathBuf, created: Option<String> },
    Link(PathBuf),
}

fn rollback(undo: &[Undo], task_root: &Path) {
    for u in undo.iter().rev() {
        match u {
            Undo::Link(p) => {
                let _ = remove_link(p);
            }
            Undo::Git { source, checkout, created } => {
                let c = checkout.to_string_lossy().to_string();
                let _ = git_run(source, &["worktree", "remove", "--force", "--", &c]);
                let _ = git_run(source, &["worktree", "prune"]);
                if let Some(b) = created {
                    let _ = git_run(source, &["branch", "-D", "--", b]);
                }
            }
        }
    }
    let _ = std::fs::remove_dir_all(task_root);
}

/// Link `from` at `to`: directories as junctions on Windows (no rights
/// needed), else symlinks; files as symlinks.
fn link_entry(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        return crate::worktree_setup::link_dir(from, to);
    }
    #[cfg(windows)]
    {
        std::os::windows::fs::symlink_file(from, to)
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(from, to)
    }
}

/// Remove a symlink or junction without touching what it points at.
pub fn remove_link(p: &Path) -> std::io::Result<()> {
    let meta = p.symlink_metadata()?;
    if !is_link(&meta) {
        return Err(std::io::Error::other(format!("{} is not a link", p.display())));
    }
    std::fs::remove_file(p).or_else(|_| std::fs::remove_dir(p))
}

fn is_link(meta: &std::fs::Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // FILE_ATTRIBUTE_REPARSE_POINT: a junction.
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// A unique path under the task root for `m`: its path under the project
/// (nested kept), or its name when that overlaps one already used.
fn member_rel(m: &Member, used: &mut Vec<String>) -> String {
    let overlaps = |a: &str, used: &[String]| {
        let a = a.to_lowercase();
        used.iter().any(|b| {
            let b = b.to_lowercase();
            a == b || a.starts_with(&format!("{b}/")) || b.starts_with(&format!("{a}/"))
        })
    };
    let base = if overlaps(&m.id, used) { m.name.clone() } else { m.id.clone() };
    let mut cand = base.clone();
    let mut n = 2;
    while overlaps(&cand, used) {
        cand = format!("{base}-{n}");
        n += 1;
    }
    used.push(cand.clone());
    cand
}

/// What to make.
#[derive(Clone, Debug, Default)]
pub struct CreateRequest {
    pub project: PathBuf,
    /// Settings › Worktree folder.
    pub base_dir: PathBuf,
    /// The branch (already a valid branch name).
    pub branch: String,
    /// The requested start point for every member; empty: each one's HEAD.
    pub base_branch: String,
    /// Per-member start points by member id (Member base branches).
    pub member_bases: HashMap<String, String>,
}

/// Make a task folder: an aligned worktree per member repository and links
/// to the project's loose entries. Blocking (git); rolls back on failure.
pub fn create(req: &CreateRequest, mut step: impl FnMut(&str)) -> Result<TaskFolder> {
    crate::git::user_asked(|| {
        let project = &req.project;
        if in_git_repo(project) {
            bail!("{} is a Git checkout, not a multi-repo project folder", project.display());
        }
        let members = scan_members(project);
        if members.is_empty() {
            bail!("no Git repositories in {}", project.display());
        }
        if !safe_ref(&req.branch) {
            bail!("invalid branch name");
        }
        let dir = tasks_dir(&req.base_dir, project);
        let (task_root, branch) = claim_root(&dir, &folder_segment(&req.branch.replace('/', "-")), &req.branch)?;
        let mut undo = Vec::new();
        match materialize(req, &members, &task_root, &branch, &mut undo, &mut step) {
            Ok(tf) => Ok(tf),
            Err(e) => {
                rollback(&undo, &task_root);
                Err(e)
            }
        }
    })
}

fn materialize(req: &CreateRequest, members: &[Member], task_root: &Path, branch: &str, undo: &mut Vec<Undo>, step: &mut impl FnMut(&str)) -> Result<TaskFolder> {
    let mut used = Vec::new();
    let mut occupied: Vec<String> = vec![".git".into(), MANIFEST.to_lowercase(), ".cosmo".into()];
    let mut out = Vec::new();
    for m in members {
        let rel = member_rel(m, &mut used);
        if let Some(top) = rel.split('/').next() {
            occupied.push(top.to_lowercase());
        }
        let checkout = rel.split('/').fold(task_root.to_path_buf(), |p, s| p.join(s));
        if let Some(parent) = checkout.parent() {
            std::fs::create_dir_all(parent)?;
        }
        step(&m.id);
        let existing = branch_exists(&m.source, branch);
        let base = if existing { None } else { member_base(&m.source, &m.name, Some(&req.base_branch).filter(|b| !b.is_empty()).map(String::as_str), req.member_bases.get(&m.id).map(String::as_str))? };
        let c = checkout.to_string_lossy().to_string();
        let mut args: Vec<&str> = vec!["worktree", "add"];
        if !existing {
            args.extend(["-b", branch]);
        }
        args.extend(["--end-of-options", c.as_str()]);
        if existing {
            args.push(branch);
        } else if let Some(b) = base.as_deref() {
            args.push(b);
        }
        git_run(&m.source, &args).with_context(|| format!("{}: git worktree add", m.id))?;
        undo.push(Undo::Git { source: m.source.clone(), checkout: checkout.clone(), created: (!existing).then(|| branch.to_string()) });
        // The member's own worktree setup: shared folders and copied
        // ignored files (none of its scripts unless trusted).
        let cfg = git::worktree_config(&crate::store::Store::new(&m.source));
        git::link_and_copy(&m.source, &checkout, &cfg, |_| {});
        out.push(MemberCheckout {
            member_id: m.id.clone(),
            display_name: m.name.clone(),
            kind: MemberKind::Git,
            source_path: m.source.clone(),
            checkout_path: checkout,
            relative_path: rel,
            branch: Some(branch.to_string()),
            branch_created: !existing,
        });
    }
    // The project's loose top-level entries (AGENTS.md, docker-compose.yml,
    // shared folders), linked; ones that cannot be linked are skipped.
    let mut linked = Vec::new();
    let mut entries: Vec<_> = std::fs::read_dir(&req.project).map(|rd| rd.flatten().collect()).unwrap_or_default();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let name = e.file_name().to_string_lossy().to_string();
        if occupied.contains(&name.to_lowercase()) {
            continue;
        }
        let to = task_root.join(&name);
        if to.symlink_metadata().is_ok() {
            continue;
        }
        if link_entry(&e.path(), &to).is_ok() {
            undo.push(Undo::Link(to));
            linked.push(name);
        }
    }
    let tf = TaskFolder {
        id: format!("{:016x}", crate::worktree_meta::now() ^ ((std::process::id() as u64) << 32)),
        project_root: req.project.clone(),
        task_root: task_root.to_path_buf(),
        branch_name: branch.to_string(),
        members: out,
        linked_root_entries: linked,
        created_at: crate::worktree_meta::now(),
        unverified: vec![],
    };
    std::fs::write(task_root.join(MANIFEST), format!("{}\n", serde_json::to_string_pretty(&tf)?))?;
    index_update(&req.project, |v| {
        if !v.iter().any(|p| git::same_path(p, task_root)) {
            v.push(task_root.to_path_buf());
        }
    });
    Ok(tf)
}

/// Read a task folder's manifest: only a real file in a real folder (never
/// through a link).
pub fn read(task_root: &Path) -> Option<TaskFolder> {
    let root_meta = task_root.symlink_metadata().ok()?;
    if is_link(&root_meta) || !root_meta.is_dir() {
        return None;
    }
    let p = task_root.join(MANIFEST);
    let meta = p.symlink_metadata().ok()?;
    if is_link(&meta) || !meta.is_file() {
        return None;
    }
    let mut tf: TaskFolder = serde_json::from_str(&std::fs::read_to_string(&p).ok()?).ok()?;
    tf.task_root = task_root.to_path_buf();
    // A manifest can come with a copied or cloned folder: its paths are
    // never trusted. Each checkout is recomputed under the task root, and a
    // Git member must be a linked worktree of a repository inside the
    // project folder; members that fail are dropped.
    let real_root = task_root.canonicalize().ok()?;
    let real_project = tf.project_root.canonicalize().ok().filter(|p| p.is_dir())?;
    let mut unverified = vec![];
    tf.members.retain_mut(|m| {
        let ok = validate_member(m, task_root, &real_root, &real_project);
        if !ok
            && m.kind == MemberKind::Git
            && safe_rel(&m.relative_path).is_some_and(|rel| task_root.join(rel).symlink_metadata().is_ok_and(|md| md.is_dir()))
        {
            unverified.push(m.relative_path.clone());
        }
        ok
    });
    tf.unverified = unverified;
    tf.linked_root_entries.retain(|n| plain_name(n));
    Some(tf)
}

/// One `/`-separated path made only of plain names (no `..`, roots or
/// drive prefixes).
fn safe_rel(rel: &str) -> Option<PathBuf> {
    let mut out = PathBuf::new();
    for part in rel.split(['/', '\\']) {
        if !plain_name(part) {
            return None;
        }
        out.push(part);
    }
    (!out.as_os_str().is_empty()).then_some(out)
}

fn plain_name(n: &str) -> bool {
    let mut c = Path::new(n).components();
    matches!((c.next(), c.next()), (Some(std::path::Component::Normal(_)), None)) && !n.contains(':')
}

fn validate_member(m: &mut MemberCheckout, task_root: &Path, real_root: &Path, real_project: &Path) -> bool {
    let Some(rel) = safe_rel(&m.relative_path) else { return false };
    m.checkout_path = task_root.join(rel);
    let Ok(source) = m.source_path.canonicalize() else { return false };
    if !source.is_dir() || !source.starts_with(real_project) {
        return false;
    }
    m.source_path = source.clone();
    match m.kind {
        // A folder member is a link to the project's folder, or the folder itself.
        MemberKind::Folder => true,
        MemberKind::Git => {
            let Ok(real) = m.checkout_path.canonicalize() else { return false };
            if !real.starts_with(real_root) {
                return false;
            }
            // `.git` must be a file naming a worktree folder of the source
            // repository (as `git worktree add` writes it), never a
            // repository of its own.
            let gitfile = m.checkout_path.join(".git");
            if !gitfile.symlink_metadata().is_ok_and(|md| md.is_file()) {
                return false;
            }
            let Ok(text) = std::fs::read_to_string(&gitfile) else { return false };
            let Some(dir) = text.lines().next().and_then(|l| l.strip_prefix("gitdir:")).map(|d| PathBuf::from(d.trim())) else { return false };
            let dir = if dir.is_absolute() { dir } else { m.checkout_path.join(dir) };
            dir.canonicalize().is_ok_and(|d| d.starts_with(source.join(".git").join("worktrees")))
        }
    }
}

/// May Git run on its own in this task folder (listing, status)? Only in a
/// workspace the user trusted.
pub fn trusted(tf: &TaskFolder) -> bool {
    crate::config::workspace_trust::covers(&tf.project_root, &[])
}

/// Read-only git for automatic calls: no fsmonitor hook, no bare
/// repositories found by discovery.
fn git_read(dir: &Path, args: &[&str]) -> Result<String> {
    let mut all = vec!["-c", "core.fsmonitor=false", "-c", "safe.bareRepository=explicit"];
    all.extend_from_slice(args);
    git_run(dir, &all)
}

/// Is `path` a task folder's root?
pub fn is_task_folder(path: &Path) -> bool {
    read(path).is_some()
}

/// The task folder `dir` is in (its root or below).
pub fn containing(dir: &Path) -> Option<TaskFolder> {
    dir.ancestors().find_map(read)
}

/// The project's record of its task folders (`.cosmo/task_folders.json`).
const INDEX: &str = "task_folders.json";

fn index_update(project: &Path, f: impl FnOnce(&mut Vec<PathBuf>)) {
    let store = crate::store::Store::new(project);
    let _ = store.ensure();
    let _ = store.update_json(INDEX, |v: &mut Vec<PathBuf>| f(v));
}

/// The project's task folders, oldest first.
pub fn list(project: &Path) -> Vec<TaskFolder> {
    let roots: Vec<PathBuf> = crate::store::Store::new(project).read_json(INDEX);
    let mut v: Vec<TaskFolder> = roots.iter().filter_map(|r| read(r)).filter(|t| git::same_path(&t.project_root, project)).collect();
    v.sort_by_key(|t| (t.created_at, t.task_root.clone()));
    v
}

/// One member's working-tree changes, paths under the task root.
pub fn member_changes(m: &MemberCheckout) -> Vec<FileChange> {
    let out = git_read(&m.checkout_path, &["-c", "core.quotepath=false", "status", "--porcelain=v1", "-z", "-uall"]).unwrap_or_default();
    git::parse_status_z(&out)
}

/// Each Git member's changes (unified Source Control).
#[derive(Clone, Debug, Default)]
pub struct MemberStatus {
    pub member: MemberCheckout,
    pub branch: Option<String>,
    pub changes: Vec<FileChange>,
    pub ahead: u32,
    pub behind: u32,
    pub has_upstream: bool,
}

/// Status of every Git member. Blocking (git); nothing runs in a
/// workspace the user has not trusted.
pub fn status(tf: &TaskFolder) -> Vec<MemberStatus> {
    if !trusted(tf) {
        return vec![];
    }
    tf.git_members()
        .map(|m| {
            let branch = git_read(&m.checkout_path, &["rev-parse", "--abbrev-ref", "HEAD"]).ok().map(|b| b.trim().to_string()).filter(|b| !b.is_empty() && b != "HEAD");
            let counts = git_read(&m.checkout_path, &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]).ok();
            let (ahead, behind) = counts
                .as_deref()
                .and_then(|c| {
                    let mut it = c.split_whitespace().map(|n| n.parse::<u32>().unwrap_or(0));
                    Some((it.next()?, it.next()?))
                })
                .unwrap_or((0, 0));
            MemberStatus { member: m.clone(), branch, changes: member_changes(m), ahead, behind, has_upstream: counts.is_some() }
        })
        .collect()
}

/// What deleting a task folder loses: each member's uncommitted and
/// ignored files, as `member/path`. A member git could not look at makes
/// the whole folder unchecked (only a forced delete goes on); one whose
/// checkout is already gone has nothing left to lose.
pub fn inspect_removal(tf: &TaskFolder) -> crate::worktrees::Removal {
    let mut r = crate::worktrees::Removal::default();
    if let Some(rel) = tf.unverified.first() {
        r.unchecked = Some(format!("{rel}: not a worktree Cosmo can check"));
    }
    for m in tf.git_members() {
        if m.checkout_path.symlink_metadata().is_err() {
            continue;
        }
        let mut sub = crate::worktrees::inspect_removal(&m.checkout_path);
        r.dirty.extend(sub.dirty.drain(..).map(|p| format!("{}/{p}", m.relative_path)));
        r.ignored.extend(sub.ignored.drain(..).map(|p| format!("{}/{p}", m.relative_path)));
        if let Some(why) = sub.unchecked
            && r.unchecked.is_none()
        {
            r.unchecked = Some(format!("{}: {why}", m.relative_path));
        }
    }
    r
}

/// Commit one member (commit per repository): the staged changes,
/// or everything when nothing is staged and `stage_all`. Returns the hash.
pub fn commit_member(m: &MemberCheckout, message: &str, stage_all: bool) -> Result<String> {
    crate::git::user_asked(|| {
        let msg = message.trim();
        if msg.is_empty() {
            bail!("empty commit message");
        }
        let staged = git_run(&m.checkout_path, &["diff", "--cached", "--name-only"]).unwrap_or_default();
        if staged.trim().is_empty() {
            if !stage_all {
                bail!("no staged changes to commit");
            }
            git_run(&m.checkout_path, &["add", "-A"])?;
        }
        git_run(&m.checkout_path, &["commit", "-m", msg])?;
        Ok(git_run(&m.checkout_path, &["rev-parse", "HEAD"])?.trim().to_string())
    })
}

/// Push one member's branch (setting its upstream the first time).
pub fn push_member(m: &MemberCheckout) -> Result<()> {
    crate::git::user_asked(|| {
        let branch = git::current_branch(&m.checkout_path).filter(|b| b != "HEAD").ok_or_else(|| anyhow!("cannot push a detached HEAD"))?;
        if git_run(&m.checkout_path, &["rev-parse", "--abbrev-ref", "@{upstream}"]).is_ok() {
            git_net(&m.checkout_path, &["push"])?;
        } else {
            let remote = git_run(&m.checkout_path, &["config", &format!("branch.{branch}.pushRemote")])
                .or_else(|_| git_run(&m.checkout_path, &["config", "remote.pushDefault"]))
                .map(|r| r.trim().to_string())
                .unwrap_or_else(|_| "origin".into());
            if !safe_ref(&remote) {
                bail!("invalid remote");
            }
            git_net(&m.checkout_path, &["push", "-u", "--end-of-options", &remote, &format!("HEAD:refs/heads/{branch}")])?;
        }
        Ok(())
    })
}

/// One member's pull request in the rollup.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MemberPr {
    pub member_id: String,
    pub pr: Option<crate::worktree_create::CardPr>,
}

/// PR rollup badge (`2/3 PRs`) with aggregated checks.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Rollup {
    pub members: Vec<MemberPr>,
    pub failing: usize,
    pub running: usize,
}

impl Rollup {
    pub fn with_pr(&self) -> usize {
        self.members.iter().filter(|m| m.pr.is_some()).count()
    }
    pub fn total(&self) -> usize {
        self.members.len()
    }
    /// `2/3 PRs`.
    pub fn label(&self) -> String {
        format!("{}/{} PRs", self.with_pr(), self.total())
    }
    /// passing / running / failing, as the badge colours it.
    pub fn checks(&self) -> &'static str {
        if self.failing > 0 {
            "failing"
        } else if self.running > 0 {
            "running"
        } else {
            "passing"
        }
    }
    pub fn from_prs(members: Vec<MemberPr>) -> Self {
        let failing = members.iter().filter_map(|m| m.pr.as_ref()).map(|p| p.failed).sum();
        let running = members.iter().filter_map(|m| m.pr.as_ref()).map(|p| p.pending).sum();
        Rollup { members, failing, running }
    }
}

/// Each Git member's open pull request for its branch. Blocking (gh).
pub fn pr_rollup(tf: &TaskFolder) -> Rollup {
    if !trusted(tf) {
        return Rollup::default();
    }
    let members = tf
        .git_members()
        .map(|m| {
            let branch = git_read(&m.checkout_path, &["rev-parse", "--abbrev-ref", "HEAD"]).map(|b| b.trim().to_string()).unwrap_or_default();
            let pr = crate::worktree_create::card_prs(&m.checkout_path).remove(&branch);
            MemberPr { member_id: m.member_id.clone(), pr }
        })
        .collect();
    Rollup::from_prs(members)
}

/// What [`remove`] did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Removed {
    /// Branches this folder created that git kept (not merged).
    pub branches_kept: Vec<String>,
}

fn dangerous_root(p: &Path) -> bool {
    p.parent().is_none() || crate::home::dir().is_some_and(|h| git::same_path(&h, p))
}

/// Delete a task folder the user confirmed: every member worktree
/// (`force` also drops uncommitted changes), the branches it created when
/// merged (`git branch -d`, never forced), the links and the folder. The
/// project's own files are never touched.
pub fn remove(task_root: &Path, force: bool) -> Result<Removed> {
    if dangerous_root(task_root) {
        bail!("refusing to remove {}", task_root.display());
    }
    let tf = read(task_root).ok_or_else(|| anyhow!("{} is not a task folder", task_root.display()))?;
    if !force {
        let r = inspect_removal(&tf);
        if let Some(why) = r.unchecked {
            bail!("could not check it for uncommitted changes ({why})");
        }
        if !r.dirty.is_empty() {
            bail!("it has uncommitted changes");
        }
    }
    let real_root = task_root.canonicalize().unwrap_or_else(|_| task_root.to_path_buf());
    let mut removed = Removed::default();
    for m in tf.git_members() {
        // Only a real folder inside this task root.
        let Ok(meta) = m.checkout_path.symlink_metadata() else {
            let _ = git_run(&m.source_path, &["worktree", "prune"]);
            continue;
        };
        let inside = m.checkout_path.canonicalize().is_ok_and(|c| c.starts_with(&real_root));
        if is_link(&meta) || !meta.is_dir() || !inside {
            bail!("refusing to remove {}: not a folder inside the task folder", m.checkout_path.display());
        }
        let c = m.checkout_path.to_string_lossy().to_string();
        let mut args = vec!["worktree", "remove"];
        if force {
            args.push("--force");
        }
        args.extend(["--", c.as_str()]);
        let mut tries = 0;
        loop {
            match git_run(&m.source_path, &args) {
                Ok(_) => break,
                Err(_) if tries < 5 && m.checkout_path.exists() => {
                    tries += 1;
                    std::thread::sleep(Duration::from_millis(400));
                }
                Err(_) if !m.checkout_path.exists() => break,
                Err(e) => return Err(e).with_context(|| format!("{}: git worktree remove", m.member_id)),
            }
        }
        let _ = git_run(&m.source_path, &["worktree", "prune"]);
        if let (true, Some(b)) = (m.branch_created, m.branch.as_deref())
            && safe_ref(b)
            && git_run(&m.source_path, &["branch", "-d", "--", b]).is_err()
            && branch_exists(&m.source_path, b)
        {
            removed.branches_kept.push(format!("{}: {b}", m.display_name));
        }
    }
    for name in &tf.linked_root_entries {
        if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
            continue;
        }
        let p = task_root.join(name);
        if p.symlink_metadata().is_ok_and(|m| is_link(&m)) {
            let _ = remove_link(&p);
        }
    }
    // Empty folders left between the root and nested members.
    for m in &tf.members {
        let mut dir = m.checkout_path.parent().map(Path::to_path_buf);
        while let Some(d) = dir {
            if git::same_path(&d, task_root) || !d.starts_with(task_root) {
                break;
            }
            if d.symlink_metadata().map(|m| is_link(&m)).unwrap_or(true) || std::fs::remove_dir(&d).is_err() {
                break;
            }
            dir = d.parent().map(Path::to_path_buf);
        }
    }
    let _ = std::fs::remove_file(task_root.join(MANIFEST));
    let cosmo = task_root.join(".cosmo");
    if cosmo.symlink_metadata().is_ok_and(|m| !is_link(&m) && m.is_dir()) {
        let _ = std::fs::remove_dir_all(&cosmo);
    }
    std::fs::remove_dir(task_root).with_context(|| format!("{} is not empty", task_root.display()))?;
    index_update(&tf.project_root, |v| v.retain(|p| !git::same_path(p, task_root)));
    Ok(removed)
}

/// Task folders as worktree rows: the project folder (main) then each task
/// folder on its branch.
pub fn as_worktrees(project: &Path) -> Vec<crate::worktrees::WorktreeInfo> {
    let mut v = vec![crate::worktrees::WorktreeInfo { path: project.to_path_buf(), is_main: true, ..Default::default() }];
    for tf in list(project) {
        // Not trusted: no counts (no git runs).
        let st = trusted(&tf).then(|| {
            let mut st = crate::worktrees::Status::default();
            for s in status(&tf) {
                st.dirty += s.changes.len() as u32;
                st.ahead += s.ahead;
                st.behind += s.behind;
            }
            st
        });
        v.push(crate::worktrees::WorktreeInfo { path: tf.task_root.clone(), branch: Some(tf.branch_name.clone()), status: st, ..Default::default() });
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The test's own git (setup): asked for, as the user would.
    fn git_ok(dir: &Path, args: &[&str]) {
        git::user_asked(|| crate::process::run("git", args, dir)).unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    }

    fn repo(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        git_ok(dir, &["init", "-q", "-b", "main"]);
        git_ok(dir, &["config", "user.email", "t@example.com"]);
        git_ok(dir, &["config", "user.name", "T"]);
        git_ok(dir, &["config", "commit.gpgsign", "false"]);
        std::fs::write(dir.join("README.md"), "x\n").unwrap();
        git_ok(dir, &["add", "."]);
        git_ok(dir, &["commit", "-q", "-m", "init"]);
    }

    #[test]
    fn segments_and_scan_rules() {
        assert_eq!(folder_segment("Checkout Flow!"), "checkout-flow");
        assert_eq!(folder_segment("feat/x"), "feat-x");
        assert!(skip_dir("node_modules", 2) && skip_dir(".git", 0) && skip_dir(".hidden", 1));
        assert!(!skip_dir(".github", 0) && !skip_dir("api", 1));
        let r = Rollup::from_prs(vec![
            MemberPr { member_id: "api".into(), pr: Some(crate::worktree_create::CardPr { number: 1, failed: 0, pending: 1, ..Default::default() }) },
            MemberPr { member_id: "web".into(), pr: Some(crate::worktree_create::CardPr { number: 2, ..Default::default() }) },
            MemberPr { member_id: "infra".into(), pr: None },
        ]);
        assert_eq!(r.label(), "2/3 PRs");
        assert_eq!(r.checks(), "running");
        let mut used = vec![];
        let m = |id: &str, name: &str| Member { id: id.into(), name: name.into(), kind: MemberKind::Git, source: PathBuf::new() };
        assert_eq!(member_rel(&m("services/api", "api"), &mut used), "services/api");
        assert_eq!(member_rel(&m("services", "services"), &mut used), "services-2");
    }

    /// A manifest that came with a copied folder cannot point Git at a
    /// repository outside the task folder or the project.
    #[test]
    fn crafted_manifests_are_not_trusted() {
        let tmp = std::env::temp_dir().join(crate::model::new_id("cosmo-taskfolder-evil"));
        let project = tmp.join("acme");
        repo(&project.join("api"));
        let evil = tmp.join("evil");
        repo(&evil);
        let root = tmp.join("task");
        std::fs::create_dir_all(root.join("api")).unwrap();
        // A repository of its own inside the task folder.
        repo(&root.join("own"));
        let member = |rel: &str, source: &Path| MemberCheckout {
            member_id: rel.into(),
            display_name: rel.into(),
            kind: MemberKind::Git,
            source_path: source.to_path_buf(),
            checkout_path: evil.clone(),
            relative_path: rel.into(),
            branch: Some("x".into()),
            branch_created: true,
        };
        let abs = evil.to_string_lossy().to_string();
        let tf = TaskFolder {
            id: "1".into(),
            project_root: project.clone(),
            task_root: root.clone(),
            branch_name: "x".into(),
            members: vec![member("../evil", &evil), member(&abs, &project.join("api")), member("api", &evil), member("api", &project.join("api")), member("own", &project.join("api"))],
            linked_root_entries: vec!["../x".into(), "ok".into()],
            created_at: 0,
            unverified: vec![],
        };
        std::fs::write(root.join(MANIFEST), serde_json::to_string(&tf).unwrap()).unwrap();
        let read_back = read(&root).unwrap();
        // `api` has no worktree gitfile and `own` is a repository of its
        // own: nothing survives, and no stored absolute path is kept.
        assert!(read_back.members.is_empty(), "{:?}", read_back.members);
        assert_eq!(read_back.linked_root_entries, vec!["ok".to_string()]);
        assert!(safe_rel("a/../b").is_none() && safe_rel("/a").is_none() && safe_rel("C:/a").is_none() && safe_rel("a/b").is_some());
        // A real linked worktree of the project's repository passes, at
        // the path recomputed under the task root.
        git_ok(&project.join("api"), &["worktree", "add", "-q", "-b", "x", "--", &root.join("wt").to_string_lossy()]);
        let mut ok = member("wt", &project.join("api"));
        ok.checkout_path = evil.clone();
        let tf2 = TaskFolder { members: vec![ok], ..tf };
        std::fs::write(root.join(MANIFEST), serde_json::to_string(&tf2).unwrap()).unwrap();
        let read_back = read(&root).unwrap();
        assert_eq!(read_back.members.len(), 1);
        assert_eq!(read_back.members[0].checkout_path, root.join("wt"));
        assert!(status(&read_back).is_empty(), "untrusted workspace: no git");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// A plain folder with two repositories (one nested) and loose files:
    /// a task folder gets aligned worktrees on one branch and links to the
    /// loose entries; removal takes it all back and leaves the project.
    #[test]
    fn task_folder_round_trip() {
        let tmp = std::env::temp_dir().join(crate::model::new_id("cosmo-taskfolder"));
        let project = tmp.join("acme");
        repo(&project.join("api"));
        repo(&project.join("services").join("web"));
        std::fs::create_dir_all(project.join("node_modules").join("dep")).unwrap();
        repo(&project.join("node_modules").join("dep").join("pkg"));
        std::fs::write(project.join("AGENTS.md"), "shared\n").unwrap();
        std::fs::create_dir_all(project.join("docs")).unwrap();
        std::fs::write(project.join("docs").join("a.md"), "a\n").unwrap();
        let ids: Vec<String> = scan_members(&project).into_iter().map(|m| m.id).collect();
        assert_eq!(ids, vec!["api", "services/web"]);
        assert!(is_multi_repo(&project));
        assert!(!is_multi_repo(&project.join("api")));

        let base = tmp.join("wt");
        let req = CreateRequest { project: project.clone(), base_dir: base.clone(), branch: "checkout-flow".into(), base_branch: "main".into(), member_bases: HashMap::new() };
        let tf = create(&req, |_| {}).unwrap();
        assert_eq!(tf.branch_name, "checkout-flow");
        assert!(tf.task_root.ends_with("checkout-flow"));
        for m in tf.git_members() {
            // The test looks, as the user would (not trusted yet).
            assert_eq!(git::user_asked(|| git::current_branch(&m.checkout_path)).as_deref(), Some("checkout-flow"), "{}", m.member_id);
            assert!(m.branch_created);
        }
        assert!(tf.task_root.join("services").join("web").join("README.md").is_file());
        assert!(tf.task_root.join("docs").join("a.md").is_file(), "folder linked");
        assert!(tf.linked_root_entries.contains(&"docs".to_string()));
        assert_eq!(read(&tf.task_root).unwrap().members.len(), 2);
        assert_eq!(list(&project).len(), 1);
        assert!(containing(&tf.task_root.join("api")).is_some());

        // A second one with the same name gets a suffix on folder and branch.
        let tf2 = create(&req, |_| {}).unwrap();
        assert_eq!(tf2.branch_name, "checkout-flow-2");
        // A missing per-member base fails and leaves nothing behind.
        let bad = CreateRequest { branch: "other".into(), member_bases: [("api".to_string(), "nope".to_string())].into(), ..req.clone() };
        assert!(create(&bad, |_| {}).is_err());
        assert!(!tasks_dir(&base, &project).join("other").exists());
        assert!(!git::user_asked(|| git::branches(&project.join("services").join("web"))).contains(&"other".to_string()));

        // Status sees a change (only once the workspace is trusted); commit
        // it in one member.
        let api = tf.git_members().find(|m| m.member_id == "api").unwrap().clone();
        std::fs::write(api.checkout_path.join("new.txt"), "n\n").unwrap();
        assert!(status(&tf).is_empty() && pr_rollup(&tf).members.is_empty(), "nothing runs untrusted");
        crate::config::workspace_trust::set_trusted(&project, true).unwrap();
        let st = status(&tf);
        assert_eq!(st.iter().find(|s| s.member.member_id == "api").unwrap().changes.len(), 1);
        assert!(remove(&tf.task_root, false).is_err(), "dirty refuses");
        assert!(commit_member(&api, "msg", false).is_err(), "nothing staged");
        commit_member(&api, "add new", true).unwrap();
        assert!(member_changes(&api).is_empty());

        // Removal: unmerged branch kept in api, merged one deleted in web.
        let r = remove(&tf.task_root, false).unwrap();
        assert_eq!(r.branches_kept, vec!["api: checkout-flow".to_string()]);
        assert!(!tf.task_root.exists());
        assert!(!git::branches(&project.join("services").join("web")).contains(&"checkout-flow".to_string()));
        assert!(project.join("AGENTS.md").is_file() && project.join("docs").join("a.md").is_file());
        // A member git cannot look at (its `.git` gone): what deleting
        // loses is unknown, so only a forced delete goes on.
        let dot_git = tf2.git_members().find(|m| m.member_id == "api").unwrap().checkout_path.join(".git");
        let link = std::fs::read(&dot_git).unwrap();
        std::fs::remove_file(&dot_git).unwrap();
        assert!(inspect_removal(&tf2).unchecked.is_some_and(|why| why.starts_with("api: ")), "as known");
        assert!(inspect_removal(&read(&tf2.task_root).unwrap()).unchecked.is_some_and(|why| why.starts_with("api: ")), "as read again");
        assert!(remove(&tf2.task_root, false).is_err(), "unchecked refuses");
        std::fs::write(&dot_git, link).unwrap();
        remove(&tf2.task_root, true).unwrap();
        assert!(list(&project).is_empty());
        let _ = crate::config::workspace_trust::set_trusted(&project, false);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
