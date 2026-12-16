//! Creating a worktree:
//!
//! - in the background: the dialog closes at once, the sidebar shows a
//!   progress row with Cancel, a failure keeps its error and offers Retry
//!   ([`start`], [`jobs`], [`cancel`], [`retry`]);
//! - from any start point: the base ref, a local branch (stacking), a
//!   commit, or a remote branch, which is fetched first ([`search_refs`]);
//! - from a GitHub pull request: its head branch is fetched and checked out
//!   and the pull request linked ([`CreateRequest::pr`]);
//! - a blank name gets a generated sea-creature name (pool);
//! - `:rocket:` shortcodes become emoji in names and readable words in
//!   branch names ([`expand_shortcodes`], [`branch_from_name`]);
//! - the base-branch Sync notice: a local base branch with commits its
//!   remote lacks can be moved to the remote tip, its commits kept on a
//!   backup branch, with Undo ([`base_divergence`], [`sync_base`]).

use crate::git::WorktreeConfig;
use crate::worktree_meta::{self, Origin};
use anyhow::{Result, anyhow, bail};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

fn git(dir: &Path, args: &[&str]) -> Result<String> {
    crate::process::run("git", args, dir)
}

/// Git that talks to a remote: no prompts, the network time limit, and
/// stopped at once by the job's Cancel.
fn net<'a>(dir: &'a Path, cancel: &'a AtomicBool) -> crate::git_ops::GitCmd<'a> {
    crate::git_ops::GitCmd::new(dir, crate::source_control::NET_LIMIT).brief().cancel_on(cancel)
}

// ---- names ----------------------------------------------------------------------

fn creatures() -> Vec<&'static str> {
    include_str!("../data/creatures.txt").lines().map(str::trim).filter(|l| !l.is_empty()).collect()
}

/// Shortcode → emoji, and emoji → its first shortcode.
type Shortcodes = (HashMap<&'static str, &'static str>, HashMap<&'static str, &'static str>);

fn shortcodes() -> &'static Shortcodes {
    static MAPS: OnceLock<Shortcodes> = OnceLock::new();
    MAPS.get_or_init(|| {
        let mut by_code = HashMap::new();
        let mut by_emoji = HashMap::new();
        for line in include_str!("../data/emoji_shortcodes.tsv").lines() {
            if let Some((code, emoji)) = line.split_once('\t') {
                by_code.entry(code).or_insert(emoji);
                by_emoji.entry(emoji).or_insert(code);
            }
        }
        (by_code, by_emoji)
    })
}

/// The emoji for a shortcode (`rocket` → 🚀).
pub fn emoji(code: &str) -> Option<&'static str> {
    shortcodes().0.get(code.trim_matches(':')).copied()
}

/// Shortcodes starting with `prefix`, shortest first (the suggestion popover).
pub fn shortcode_matches(prefix: &str, limit: usize) -> Vec<(&'static str, &'static str)> {
    let p = prefix.trim_matches(':').to_lowercase();
    if p.is_empty() {
        return vec![];
    }
    let mut v: Vec<(&str, &str)> = shortcodes().0.iter().filter(|(c, _)| c.starts_with(p.as_str())).map(|(c, e)| (*c, *e)).collect();
    v.sort_by(|a, b| a.0.len().cmp(&b.0.len()).then(a.0.cmp(b.0)));
    v.truncate(limit);
    v
}

/// The `:partial` shortcode being typed at the end of `text`, if any.
pub fn typing_shortcode(text: &str) -> Option<&str> {
    let i = text.rfind(':')?;
    let tail = &text[i + 1..];
    (!tail.is_empty() && tail.len() <= 32 && tail.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '+')).then_some(tail)
}

/// Replace known `:shortcode:`s with their emoji.
pub fn expand_shortcodes(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(i) = rest.find(':') {
        let after = &rest[i + 1..];
        match after.find(':') {
            Some(j) if j > 0 && !after[..j].contains(char::is_whitespace) => match emoji(&after[..j]) {
                Some(e) => {
                    out.push_str(&rest[..i]);
                    out.push_str(e);
                    rest = &after[j + 1..];
                }
                None => {
                    out.push_str(&rest[..=i]);
                    rest = after;
                }
            },
            _ => {
                out.push_str(&rest[..=i]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// A branch name from a workspace name: known emoji become their shortcode
/// words (🚀 → `rocket`), then the usual slug.
pub fn branch_from_name(name: &str) -> String {
    let by_emoji = &shortcodes().1;
    let mut text = String::new();
    let chars: Vec<char> = name.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        // Longest emoji sequence first (ZWJ sequences, flags), up to 8 chars.
        let mut hit = None;
        for len in (1..=8.min(chars.len() - i)).rev() {
            let s: String = chars[i..i + len].iter().collect();
            let bare: String = s.chars().filter(|c| *c != '\u{fe0f}').collect();
            if let Some(code) = by_emoji.get(s.as_str()).or_else(|| by_emoji.get(bare.as_str())) {
                hit = Some((len, *code));
                break;
            }
        }
        match hit {
            Some((len, code)) => {
                text.push(' ');
                text.push_str(&code.replace('_', "-"));
                text.push(' ');
                i += len;
            }
            None => {
                text.push(chars[i]);
                i += 1;
            }
        }
    }
    crate::model::slug(&text)
}

/// A generated name for a blank workspace name: a sea creature not used by
/// any worktree folder or branch (`-2`, `-3`… once all are taken).
pub fn generated_name(taken: &[String]) -> String {
    let used: Vec<String> = taken.iter().map(|t| t.trim().to_lowercase()).collect();
    let pool = creatures();
    let seed = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos() as usize ^ d.as_secs() as usize).unwrap_or(7);
    for tier in 1.. {
        let free: Vec<String> = pool
            .iter()
            .map(|n| if tier == 1 { n.to_lowercase() } else { format!("{}-{tier}", n.to_lowercase()) })
            .filter(|n| !used.contains(n))
            .collect();
        if !free.is_empty() {
            return free[seed % free.len()].clone();
        }
    }
    unreachable!()
}

/// Is `name` one of the generated names?
pub fn is_generated(name: &str) -> bool {
    let n = name.trim().to_lowercase();
    let base = n.rsplit_once('-').filter(|(_, t)| t.chars().all(|c| c.is_ascii_digit())).map(|(b, _)| b).unwrap_or(&n);
    creatures().iter().any(|c| c.eq_ignore_ascii_case(base))
}

// ---- start points ---------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RefKind {
    Local,
    Remote,
    Commit,
}

/// One row of the Branch from picker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RefChoice {
    pub name: String,
    pub kind: RefKind,
    /// The commit's subject (commits) or last commit's date.
    pub detail: String,
}

/// Local and remote branches matching `query` (all when empty), then the
/// commit `query` names when it is a hash. Blocking.
pub fn search_refs(root: &Path, query: &str) -> Vec<RefChoice> {
    let q = query.trim().to_lowercase();
    let out = git(root, &["for-each-ref", "--sort=-committerdate", "--format=%(refname)\t%(committerdate:relative)", "refs/heads", "refs/remotes"]).unwrap_or_default();
    let mut v: Vec<RefChoice> = out
        .lines()
        .filter_map(|l| {
            let (full, when) = l.split_once('\t')?;
            let (name, kind) = if let Some(b) = full.strip_prefix("refs/heads/") {
                (b.to_string(), RefKind::Local)
            } else {
                let r = full.strip_prefix("refs/remotes/")?;
                if r.ends_with("/HEAD") || !r.contains('/') {
                    return None;
                }
                (r.to_string(), RefKind::Remote)
            };
            (q.is_empty() || name.to_lowercase().contains(&q)).then(|| RefChoice { name, kind, detail: when.to_string() })
        })
        .collect();
    v.sort_by_key(|r| (r.kind != RefKind::Local, !r.name.to_lowercase().starts_with(&q)));
    if q.len() >= 4
        && q.chars().all(|c| c.is_ascii_hexdigit())
        && let Ok(info) = git(root, &["log", "-1", "--format=%H\t%s", &format!("{q}^{{commit}}")])
        && let Some((sha, subject)) = info.trim().split_once('\t')
    {
        v.insert(0, RefChoice { name: sha.chars().take(12).collect(), kind: RefKind::Commit, detail: subject.to_string() });
    }
    v
}

/// Fetch a remote branch start point (`origin/feature` → `git fetch origin
/// feature`) so the worktree starts from its current tip. Others are left.
pub fn fetch_start(root: &Path, from: &str, cancel: &AtomicBool) -> Result<()> {
    crate::git::user_asked(|| {
        let remotes: Vec<String> = git(root, &["remote"]).unwrap_or_default().lines().map(str::to_string).collect();
        if let Some((remote, branch)) = from.split_once('/')
            && remotes.iter().any(|r| r == remote)
            && git(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{from}")]).is_err()
        {
            net(root, cancel).run(&["fetch", "--quiet", "--end-of-options", remote, branch]).map_err(|e| anyhow!("git fetch {remote} {branch} failed: {e}"))?;
        }
        Ok(())
    })
}

// ---- base-branch sync -----------------------------------------------------------

/// The local base branch has commits its remote lacks ("main not
/// updated" notice).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Divergence {
    pub local: String,
    pub remote: String,
    pub local_oid: String,
    pub remote_oid: String,
    /// Commits only on the local branch.
    pub local_only: u32,
}

/// Is Sync offered for the base `base` (`origin/main`)? Only when the local
/// branch exists, has commits the remote lacks, and is not checked out in
/// any worktree. Blocking.
pub fn base_divergence(root: &Path, base: &str) -> Option<Divergence> {
    let (remote, branch) = base.split_once('/')?;
    let remotes = git(root, &["remote"]).ok()?;
    if !remotes.lines().any(|r| r == remote) {
        return None;
    }
    let local_oid = git(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).ok()?.trim().to_string();
    let remote_oid = git(root, &["rev-parse", "--verify", "--quiet", &format!("refs/remotes/{base}")]).ok()?.trim().to_string();
    let count = git(root, &["rev-list", "--count", &format!("{remote_oid}..{local_oid}")]).ok()?.trim().parse::<u32>().ok()?;
    if count == 0 || crate::worktrees::find_branch(root, branch).is_some() {
        return None;
    }
    Some(Divergence { local: branch.to_string(), remote: base.to_string(), local_oid, remote_oid, local_only: count })
}

/// A free `<branch>-backup`, `<branch>-backup-2`… name.
fn backup_name(root: &Path, branch: &str) -> String {
    let taken: Vec<String> = crate::git::branches(root).into_iter().map(|b| b.to_lowercase()).collect();
    (1..).map(|n| if n == 1 { format!("{branch}-backup") } else { format!("{branch}-backup-{n}") }).find(|c| !taken.iter().any(|t| t == &c.to_lowercase() || t.starts_with(&format!("{}/", c.to_lowercase())))).unwrap_or_default()
}

fn no_hooks() -> &'static str {
    if cfg!(windows) { "core.hooksPath=NUL" } else { "core.hooksPath=/dev/null" }
}

/// Save the local commits on a new backup branch and move the local base to
/// the remote tip, in one ref transaction (never if the branch moved since
/// or is checked out). Returns the backup branch.
pub fn sync_base(root: &Path, d: &Divergence) -> Result<String> {
    crate::git::user_asked(|| {
        if crate::worktrees::find_branch(root, &d.local).is_some() {
            bail!("{} is checked out in a worktree", d.local);
        }
        let backup = backup_name(root, &d.local);
        let input = format!("create refs/heads/{backup} {}\nupdate refs/heads/{} {} {}\n", d.local_oid, d.local, d.remote_oid, d.local_oid);
        let args: Vec<String> = ["-c", no_hooks(), "update-ref", "--no-deref", "-m", &format!("cosmo: sync {} to remote, local commits on {backup}", d.local), "--stdin"].iter().map(|s| s.to_string()).collect();
        crate::process::run_with_stdin("git", &args, root, &[], &input, std::time::Duration::from_secs(30))?;
        Ok(backup)
    })
}

/// Undo: the base goes back to its old tip if nothing moved it since; the
/// backup branch stays.
pub fn undo_sync(root: &Path, d: &Divergence) -> Result<()> {
    crate::git::user_asked(|| {
        let args: Vec<String> = ["-c", no_hooks(), "update-ref", "--no-deref", "-m", &format!("cosmo: undo sync of {}", d.local), &format!("refs/heads/{}", d.local), &d.local_oid, &d.remote_oid]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let a: Vec<&str> = args.iter().map(String::as_str).collect();
        git(root, &a).map_err(|e| anyhow!("{} moved since the sync: {e}", d.local)).map(|_| ())
    })
}

// ---- pull requests --------------------------------------------------------------

#[derive(Debug, Default, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct PrHead {
    number: u64,
    title: String,
    head_ref_name: String,
    is_cross_repository: bool,
}

/// Fetch pull request `n` and give its local branch: the head branch for a
/// pull request from this repository (tracking it), `pr-<n>` for one from a
/// fork. Returns (branch, title). Blocking (gh + git).
pub fn fetch_pr(root: &Path, n: u64, cancel: &AtomicBool) -> Result<(String, String)> {
    crate::git::user_asked(|| {
        let num = n.to_string();
        let out = crate::gh::gh(root, &["pr", "view", &num, "--json", "number,title,headRefName,isCrossRepository"]).map_err(|e| anyhow!("gh pr view {n}: {e}"))?;
        let pr: PrHead = serde_json::from_str(&out).map_err(|e| anyhow!("unexpected gh output: {e}"))?;
        if pr.number != n || pr.head_ref_name.is_empty() {
            bail!("pull request #{n} not found");
        }
        let branch = if pr.is_cross_repository { format!("pr-{n}") } else { pr.head_ref_name.clone() };
        let local = git(root, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]).ok().map(|o| o.trim().to_string());
        match local {
            None if pr.is_cross_repository => {
                net(root, cancel).run(&["fetch", "--quiet", "origin", &format!("pull/{n}/head:{branch}")])?;
            }
            None => {
                net(root, cancel).run(&["fetch", "--quiet", "--end-of-options", "origin", &format!("{0}:{0}", pr.head_ref_name)])?;
                let _ = net(root, cancel).run(&["fetch", "--quiet", "--end-of-options", "origin", &pr.head_ref_name]);
                let _ = git(root, &["branch", &format!("--set-upstream-to=origin/{}", pr.head_ref_name), &branch]);
            }
            // A `pr-<n>` from an earlier checkout: brought up to the pull
            // request's head, unless a worktree has it (its work is left alone).
            Some(old) if pr.is_cross_repository && crate::worktrees::find_branch(root, &branch).is_none() => {
                net(root, cancel).run(&["fetch", "--quiet", "origin", &format!("pull/{n}/head")])?;
                let head = git(root, &["rev-parse", "--verify", "--quiet", "FETCH_HEAD^{commit}"])?.trim().to_string();
                if head != old {
                    if git(root, &["merge-base", "--is-ancestor", &old, &head]).is_err() {
                        bail!("the local branch {branch} has commits that are not on pull request #{n} (local work, or the pull request was force-pushed); rename or delete {branch} to check out the pull request as it is now");
                    }
                    let message = format!("cosmo: {branch} to pull request #{n}'s head");
                    git(root, &["update-ref", "-m", &message, &format!("refs/heads/{branch}"), &head, &old])?;
                }
            }
            Some(_) => {}
        }
        Ok((branch, pr.title))
    })
}

/// A branch's open pull request as a worktree card shows it (PR
/// chip and failing-check chip).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CardPr {
    pub number: u64,
    pub url: String,
    pub failed: usize,
    pub pending: usize,
    /// A draft pull request.
    pub draft: bool,
    /// GitHub's review decision (`APPROVED`, `CHANGES_REQUESTED`,
    /// `REVIEW_REQUIRED`; empty when none), the card's review state.
    pub review: String,
}

/// Open pull requests of the repository by head branch, one `gh` call.
/// Blocking; empty without `gh` or a GitHub remote.
pub fn card_prs(root: &Path) -> HashMap<String, CardPr> {
    let Ok(out) = crate::gh::gh(root, &["pr", "list", "--state", "open", "--limit", "100", "--json", "number,url,headRefName,statusCheckRollup,isDraft,reviewDecision"]) else { return HashMap::new() };
    parse_card_prs(&out)
}

pub fn parse_card_prs(json: &str) -> HashMap<String, CardPr> {
    let list: Vec<crate::gh::PullDetail> = serde_json::from_str(json).unwrap_or_default();
    list.into_iter()
        .map(|p| {
            let (_, failed, pending) = p.check_counts();
            (p.head_ref_name.clone(), CardPr { number: p.number, url: p.url, failed, pending, draft: p.is_draft, review: p.review_decision })
        })
        .collect()
}

/// `#123`, `123` or a pull request URL → 123.
pub fn parse_pr_ref(text: &str) -> Option<u64> {
    let t = text.trim();
    let t = t.strip_prefix('#').unwrap_or(t);
    if let Ok(n) = t.parse::<u64>() {
        return (n > 0).then_some(n);
    }
    let i = t.find("/pull/")?;
    t[i + 6..].split(['/', '?', '#']).next()?.parse().ok()
}

// ---- background creation ---------------------------------------------------------

/// What to create.
#[derive(Clone, Debug, Default)]
pub struct CreateRequest {
    /// The repository's main checkout.
    pub root: PathBuf,
    /// Where worktrees go (Settings › Worktree folder).
    pub base: PathBuf,
    /// The typed name (may hold emoji); empty: a generated one.
    pub name: String,
    /// Start point; empty: the current HEAD.
    pub from: String,
    /// Create from this pull request instead.
    pub pr: Option<u64>,
    /// The parent workspace (sidebar nesting only).
    pub parent: Option<PathBuf>,
    pub origin: Origin,
    pub cfg: WorktreeConfig,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum JobState {
    Running,
    Failed(String),
    Done,
    Cancelled,
}

/// One creation as the sidebar shows it.
#[derive(Clone, Debug)]
pub struct Job {
    pub id: u64,
    pub req: CreateRequest,
    /// The branch (known once resolved).
    pub branch: String,
    pub path: Option<PathBuf>,
    pub state: JobState,
    /// The last step, for the progress row.
    pub step: String,
    /// Done and seen by the app (its tabs opened).
    pub handled: bool,
}

struct Registry {
    jobs: Vec<Job>,
    cancels: HashMap<u64, Arc<AtomicBool>>,
}

fn registry() -> &'static Mutex<Registry> {
    static R: OnceLock<Mutex<Registry>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(Registry { jobs: vec![], cancels: HashMap::new() }))
}

static NEXT: AtomicU64 = AtomicU64::new(1);
static GENERATION: AtomicU64 = AtomicU64::new(0);

/// Moves whenever a job changes.
pub fn generation() -> u64 {
    GENERATION.load(Ordering::Relaxed)
}

/// Every job not dismissed.
pub fn jobs() -> Vec<Job> {
    registry().lock().map(|r| r.jobs.clone()).unwrap_or_default()
}

fn set(id: u64, f: impl FnOnce(&mut Job)) {
    if let Ok(mut r) = registry().lock()
        && let Some(j) = r.jobs.iter_mut().find(|j| j.id == id)
    {
        f(j);
    }
    GENERATION.fetch_add(1, Ordering::Relaxed);
}

/// Start creating in the background; returns the job id.
pub fn start(mut req: CreateRequest) -> u64 {
    // The app opens `req.cfg.tabs` once the job is done.
    crate::worktree_setup::drop_untrusted_tab_commands(&mut req.cfg, &req.root);
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let cancel = Arc::new(AtomicBool::new(false));
    if let Ok(mut r) = registry().lock() {
        r.jobs.push(Job { id, req: req.clone(), branch: String::new(), path: None, state: JobState::Running, step: String::new(), handled: false });
        r.cancels.insert(id, cancel.clone());
    }
    GENERATION.fetch_add(1, Ordering::Relaxed);
    std::thread::spawn(move || {
        let res = run(id, &req, &cancel);
        let cancelled = cancel.load(Ordering::Relaxed);
        set(id, |j| {
            j.state = match res {
                _ if cancelled => JobState::Cancelled,
                Ok(path) => {
                    j.path = Some(path);
                    JobState::Done
                }
                Err(e) => JobState::Failed(format!("{e:#}")),
            }
        });
    });
    id
}

/// Cancel a running job: a fetch stops at once, any other step finishes
/// first; then the job removes what it made.
pub fn cancel(id: u64) {
    if let Ok(r) = registry().lock()
        && let Some(c) = r.cancels.get(&id)
    {
        c.store(true, Ordering::Relaxed);
    }
    set(id, |j| j.step = "cancelling".into());
}

/// Run a failed job again.
pub fn retry(id: u64) -> Option<u64> {
    let req = registry().lock().ok()?.jobs.iter().find(|j| j.id == id && matches!(j.state, JobState::Failed(_))).map(|j| j.req.clone())?;
    dismiss(id);
    Some(start(req))
}

/// Drop a finished, failed or cancelled job from the list.
pub fn dismiss(id: u64) {
    if let Ok(mut r) = registry().lock() {
        r.jobs.retain(|j| j.id != id);
        r.cancels.remove(&id);
    }
    GENERATION.fetch_add(1, Ordering::Relaxed);
}

/// Mark a done job as handled by the app.
pub fn mark_handled(id: u64) {
    set(id, |j| j.handled = true);
}

/// Taken branch and folder names (for a generated name).
fn taken_names(root: &Path) -> Vec<String> {
    let mut v = crate::git::branches(root);
    v.extend(crate::worktrees::list(root).into_iter().filter_map(|w| w.path.file_name().map(|n| n.to_string_lossy().to_string())));
    v
}

fn run(id: u64, req: &CreateRequest, cancel: &AtomicBool) -> Result<PathBuf> {
    crate::git::user_asked(|| {
        let root = &req.root;
        let step = |s: &str| set(id, |j| j.step = s.to_string());
        let stop = || cancel.load(Ordering::Relaxed);
        let mut name = expand_shortcodes(req.name.trim());
        let mut generated = false;
        let mut pr_title = None;
        let branch = if let Some(n) = req.pr {
            step("fetch");
            let (b, title) = fetch_pr(root, n, cancel)?;
            pr_title = Some(title);
            b
        } else {
            if name.is_empty() {
                name = generated_name(&taken_names(root));
                generated = true;
            }
            issue_branch(&name).map(|(b, _)| b).unwrap_or_else(|| branch_from_name(&name))
        };
        set(id, |j| j.branch = branch.clone());
        if stop() {
            bail!("cancelled");
        }
        if !root.join(".git").exists() && crate::task_folders::is_multi_repo(root) {
            return run_task_folder(id, req, &name, generated, &branch, cancel);
        }
        if req.pr.is_none() && !req.from.is_empty() {
            step("fetch");
            fetch_start(root, &req.from, cancel)?;
        }
        if stop() {
            bail!("cancelled");
        }
        step("checkout");
        let existed = crate::git::branches(root).contains(&branch);
        let (path, created) = match crate::worktrees::find_branch(root, &branch) {
            Some(w) => (w.path, false),
            None => {
                let path = crate::worktrees::free_path_for(&req.base, root, &branch);
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let made = crate::git::create_worktree(root, &path, &branch, (req.pr.is_none() && !req.from.is_empty()).then_some(req.from.as_str()))?;
                (path, made)
            }
        };
        set(id, |j| j.path = Some(path.clone()));
        if stop() {
            // Take back what this job made; a worktree it found is the user's.
            if created {
                let p = path.to_string_lossy().to_string();
                let _ = git(root, &["worktree", "remove", "--force", &p]);
                let _ = git(root, &["worktree", "prune"]);
                if !existed {
                    let _ = git(root, &["branch", "-D", &branch]);
                }
            }
            bail!("cancelled");
        }
        step("copy");
        crate::git::link_and_copy(root, &path, &req.cfg, |_| {});
        let store = crate::store::Store::new(root);
        let _ = worktree_meta::update(&store, &path, |m| {
            if req.pr.is_some() {
                m.pr = req.pr;
                m.origin = Some(Origin::Pr);
                if m.name.is_none() {
                    m.name = pr_title.clone().map(|t| format!("#{} {t}", req.pr.unwrap_or_default()));
                }
            } else {
                m.origin = Some(req.origin);
                // A typed name with emoji or capitals stays as typed; a plain one is the branch.
                if !generated && name != branch {
                    m.name = Some(name.clone());
                }
                m.generated = generated;
            }
            m.parent = req.parent.as_deref().map(worktree_meta::key);
            m.shown = Some(true);
            m.focused_at = worktree_meta::now();
        });
        if let Some((_, url)) = take_issue_branch(&name) {
            let _ = crate::work_items::add(&store, &path, &[url]);
        }
        if created {
            crate::worktrees::fire_worktree(root, crate::plugins::Event::WorktreeCreated, &path, Some(&branch));
        }
        Ok(path)
    })
}

/// A new workspace in a multi-repo project: a task folder with an aligned
/// worktree per member repository (see [`crate::task_folders`]).
fn run_task_folder(id: u64, req: &CreateRequest, name: &str, generated: bool, branch: &str, cancel: &AtomicBool) -> Result<PathBuf> {
    crate::git::user_asked(|| {
        set(id, |j| j.step = "checkout".into());
        let tf = crate::task_folders::create(
            &crate::task_folders::CreateRequest { project: req.root.clone(), base_dir: req.base.clone(), branch: branch.to_string(), base_branch: req.from.clone(), member_bases: HashMap::new() },
            |_| {},
        )?;
        if cancel.load(Ordering::Relaxed) {
            let _ = crate::task_folders::remove(&tf.task_root, true);
            bail!("cancelled");
        }
        let path = tf.task_root.clone();
        set(id, |j| {
            j.branch = tf.branch_name.clone();
            j.path = Some(path.clone());
        });
        let store = crate::store::Store::new(&req.root);
        let _ = worktree_meta::update(&store, &path, |m| {
            m.origin = Some(req.origin);
            if !generated && name != tf.branch_name {
                m.name = Some(name.to_string());
            }
            m.generated = generated;
            m.parent = req.parent.as_deref().map(worktree_meta::key);
            m.shown = Some(true);
            m.focused_at = worktree_meta::now();
        });
        Ok(path)
    })
}

/// A worktree created from a tracker issue (create-from-issue): the
/// next creation named `name` gets `branch` — the tracker's own suggested
/// branch, e.g. Linear's `branchName` — and links `url` to the worktree.
/// A renamed worktree falls back to the usual branch from its name.
pub fn prefer_issue_branch(name: &str, branch: &str, url: &str) {
    let ok = !branch.is_empty() && !branch.starts_with(['-', '/']) && !branch.ends_with(['/', '.']) && !branch.contains("..") && !branch.contains(|c: char| c.is_whitespace() || "~^:?*[\\".contains(c));
    let branch = if ok { branch.to_string() } else { branch_from_name(branch) };
    if let Ok(mut m) = ISSUE_BRANCHES.lock() {
        m.get_or_insert_with(HashMap::new).insert(name.trim().to_string(), (branch, url.to_string()));
    }
}

static ISSUE_BRANCHES: Mutex<Option<HashMap<String, (String, String)>>> = Mutex::new(None);

fn issue_branch(name: &str) -> Option<(String, String)> {
    ISSUE_BRANCHES.lock().ok()?.as_ref()?.get(name.trim()).cloned()
}

fn take_issue_branch(name: &str) -> Option<(String, String)> {
    ISSUE_BRANCHES.lock().ok()?.as_mut()?.remove(name.trim())
}

/// Force-delete branches git kept (Review N Branches). Returns the
/// ones that could not be deleted, with why.
pub fn force_delete_branches(root: &Path, branches: &[String]) -> Vec<(String, String)> {
    crate::git::user_asked(|| branches.iter().filter_map(|b| git(root, &["branch", "-D", b]).err().map(|e| (b.clone(), format!("{e:#}")))).collect())
}

/// Rename a worktree's branch (`git branch -m`), e.g. a generated one.
pub fn rename_branch(worktree: &Path, new: &str) -> Result<()> {
    crate::git::user_asked(|| git(worktree, &["branch", "-m", new]).map(|_| ()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcodes_expand_and_branch_names_read() {
        assert_eq!(emoji("rocket"), Some("\u{1f680}"));
        assert_eq!(expand_shortcodes(":rocket: launch :nope: a:b"), "\u{1f680} launch :nope: a:b");
        assert_eq!(branch_from_name("\u{1f680} Launch page"), "rocket-launch-page");
        assert_eq!(typing_shortcode("fix :rock"), Some("rock"));
        assert_eq!(typing_shortcode("fix: it"), None);
        assert!(shortcode_matches("rock", 5).iter().any(|(c, _)| *c == "rocket"));
    }

    #[test]
    fn generated_names_avoid_taken_ones() {
        let all: Vec<String> = creatures().iter().map(|c| c.to_lowercase()).collect();
        let n = generated_name(&all);
        assert!(n.ends_with("-2"), "{n}");
        assert!(is_generated(&n) && is_generated("Nautilus") && !is_generated("fix-login"));
        let one = generated_name(&[]);
        assert!(all.contains(&one));
    }

    #[test]
    fn card_prs_count_failing_checks() {
        let m = parse_card_prs(r#"[{"number":7,"url":"u","headRefName":"feat","statusCheckRollup":[{"name":"ci","status":"COMPLETED","conclusion":"FAILURE"},{"name":"lint","status":"COMPLETED","conclusion":"SUCCESS"}]}]"#);
        assert_eq!(m["feat"], CardPr { number: 7, url: "u".into(), failed: 1, pending: 0, ..Default::default() });
        let r = parse_card_prs(r#"[{"number":8,"url":"u","headRefName":"b","isDraft":true,"reviewDecision":"APPROVED"}]"#);
        assert!(r["b"].draft && r["b"].review == "APPROVED");
        assert!(parse_card_prs("nope").is_empty());
    }

    #[test]
    fn pr_refs_parse() {
        assert_eq!(parse_pr_ref("#123"), Some(123));
        assert_eq!(parse_pr_ref("45"), Some(45));
        assert_eq!(parse_pr_ref("https://github.com/o/r/pull/77/files"), Some(77));
        assert_eq!(parse_pr_ref("feature"), None);
    }

    /// The test's own git (setup): asked for, as the user would.
    fn git_ok(dir: &Path, args: &[&str]) {
        crate::git::user_asked(|| git(dir, args)).unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    }

    /// A trusted repository with a bare "origin" beside it.
    fn repo_with_remote(tag: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(crate::model::new_id(tag));
        let origin = base.join("origin");
        let root = base.join("repo");
        crate::git::trust_for_test(&base);
        std::fs::create_dir_all(&origin).unwrap();
        git_ok(&origin, &["init", "-q", "--bare", "-b", "main"]);
        std::fs::create_dir_all(&root).unwrap();
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["config", "user.email", "t@example.com"]);
        git_ok(&root, &["config", "user.name", "t"]);
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "init"]);
        git_ok(&root, &["remote", "add", "origin", &origin.to_string_lossy()]);
        git_ok(&root, &["push", "-q", "origin", "main"]);
        // The main checkout leaves main, so main can be synced.
        git_ok(&root, &["checkout", "-q", "-b", "dev"]);
        (base, root)
    }

    /// Sync moves the local base to the remote tip and keeps its commits on
    /// a backup branch; Undo restores it; refs list remote branches and commits.
    #[test]
    fn base_sync_and_undo() {
        let (base, root) = repo_with_remote("cosmo-wt-sync");
        assert!(base_divergence(&root, "origin/main").is_none(), "nothing local-only yet");
        git_ok(&root, &["checkout", "-q", "main"]);
        std::fs::write(root.join("b.txt"), "b\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "local only"]);
        assert!(base_divergence(&root, "origin/main").is_none(), "checked out: not offered");
        git_ok(&root, &["checkout", "-q", "dev"]);
        let d = base_divergence(&root, "origin/main").expect("offered");
        assert_eq!(d.local_only, 1);
        let backup = sync_base(&root, &d).unwrap();
        assert_eq!(backup, "main-backup");
        let tip = |r: &str| git(&root, &["rev-parse", r]).unwrap().trim().to_string();
        assert_eq!(tip("main"), d.remote_oid);
        assert_eq!(tip("main-backup"), d.local_oid);
        undo_sync(&root, &d).unwrap();
        assert_eq!(tip("main"), d.local_oid);
        assert!(crate::git::branches(&root).contains(&"main-backup".to_string()), "the backup stays");

        let refs = search_refs(&root, "");
        assert!(refs.iter().any(|r| r.name == "origin/main" && r.kind == RefKind::Remote));
        assert!(refs.iter().any(|r| r.name == "dev" && r.kind == RefKind::Local));
        let short: String = d.local_oid.chars().take(8).collect();
        let found = search_refs(&root, &short);
        assert_eq!(found[0].kind, RefKind::Commit);
        assert_eq!(found[0].detail, "local only");
        let _ = std::fs::remove_dir_all(base);
    }

    /// A background job creates the worktree, links/copies, records its
    /// details; a generated name is used for a blank one.
    #[test]
    fn background_job_creates_and_records() {
        let (base, root) = repo_with_remote("cosmo-wt-job");
        let req = CreateRequest { root: root.clone(), base: base.join("wts"), name: ":rocket: Launch".into(), from: "origin/main".into(), ..Default::default() };
        let id = start(req);
        let t0 = std::time::Instant::now();
        while jobs().iter().any(|j| j.id == id && j.state == JobState::Running) && t0.elapsed().as_secs() < 60 {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let job = jobs().into_iter().find(|j| j.id == id).unwrap();
        assert_eq!(job.state, JobState::Done, "{job:?}");
        assert_eq!(job.branch, "rocket-launch");
        let path = job.path.clone().unwrap();
        assert!(path.join("a.txt").is_file());
        let meta = worktree_meta::load(&crate::store::Store::new(&root)).get(&path);
        assert_eq!(meta.name.as_deref(), Some("\u{1f680} Launch"));
        assert_eq!(meta.origin, Some(Origin::App));
        dismiss(id);

        let id = start(CreateRequest { root: root.clone(), base: base.join("wts"), ..Default::default() });
        while jobs().iter().any(|j| j.id == id && j.state == JobState::Running) {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let job = jobs().into_iter().find(|j| j.id == id).unwrap();
        assert_eq!(job.state, JobState::Done, "{job:?}");
        assert!(is_generated(&job.branch), "{}", job.branch);
        assert!(worktree_meta::load(&crate::store::Store::new(&root)).get(job.path.as_ref().unwrap()).generated);
        dismiss(id);
        let _ = std::fs::remove_dir_all(base);
    }

    /// A worktree from a tracker issue gets the tracker's branch (Linear's
    /// `branchName`) and links the issue; other names keep the usual branch.
    #[test]
    fn issue_worktrees_use_the_trackers_branch() {
        let (base, root) = repo_with_remote("cosmo-wt-issue");
        let url = "https://linear.app/acme/issue/ENG-123/fix-login";
        prefer_issue_branch("eng-123-fix-login", "ann/eng-123-fix-login", url);
        let id = start(CreateRequest { root: root.clone(), base: base.join("wts"), name: "eng-123-fix-login".into(), ..Default::default() });
        while jobs().iter().any(|j| j.id == id && j.state == JobState::Running) {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        let job = jobs().into_iter().find(|j| j.id == id).unwrap();
        assert_eq!(job.state, JobState::Done, "{job:?}");
        assert_eq!(job.branch, "ann/eng-123-fix-login");
        let links = crate::work_items::list(&crate::store::Store::new(&root), job.path.as_ref().unwrap());
        assert_eq!(links.iter().map(|r| r.key.as_str()).collect::<Vec<_>>(), ["ENG-123"]);
        assert_eq!(issue_branch("eng-123-fix-login"), None, "used once");
        dismiss(id);
        prefer_issue_branch("x", "bad branch..name", url);
        assert_eq!(issue_branch("x").unwrap().0, "bad-branch-name");
        let _ = take_issue_branch("x");
        let _ = std::fs::remove_dir_all(base);
    }
}
