//! Worktree cleanup: removing worktrees nobody needs any more, by rules the
//! user turns on (all off at first).
//!
//! Three rules can mark a worktree for removal:
//! - **merged** — everything its branch changed is in the base branch
//!   (merged, squashed or rebased in), or its pull request was merged;
//! - **unchanged** — its branch has no commits beyond the base, after N
//!   days without use;
//! - **inactive** — not used for N days, whatever it holds.
//!
//! A marked worktree is still kept when it is in use or holds work: the
//! main checkout, a pinned one, the one on screen, one with a running
//! agent or terminal, an open pull request, uncommitted changes, commits
//! that exist nowhere else, git-ignored files (unless the user said only
//! uncommitted work counts), a project archive script, a git state Cosmo
//! can't read — or one used within the last hour. [`evaluate`] makes that
//! decision; [`preview`] shows it for every worktree, [`run`] acts on it
//! (checking each worktree again right before removing it, and deleting
//! its branch only when git sees it merged) and files a report.
//!
//! The rules and the reports are in `<config dir>/workspace-cleanup.json`;
//! a project may turn cleanup off or bring its own rules
//! (`.cosmo/worktrees/cleanup.json`). The app runs the rules only once the
//! user turned one on, or on Run now.

use crate::git::{self, WorktreeConfig};
use crate::store::Store;
use crate::worktree_meta::{self, MetaFile};
use crate::worktrees::{self, WorktreeInfo};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// Bounds of a rule's day count.
pub const MIN_DAYS: u32 = 1;
pub const MAX_DAYS: u32 = 3650;
const DAY_SECS: u64 = 86_400;
/// A worktree used this recently (seconds) is never removed; also how
/// often scheduled runs happen.
pub const GRACE_SECS: u64 = 3_600;
/// Reports kept, newest first.
pub const REPORT_RUNS: usize = 25;
/// Worktrees listed per report.
pub const REPORT_ROWS: usize = 250;
/// Measuring a worktree's size stops after this many files.
const MEASURE_FILES: usize = 250_000;

// ---- rules ----------------------------------------------------------------

/// Which local files keep a worktree: only uncommitted (and unpushed)
/// work, or git-ignored files such as `.env` too.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeepWhen {
    Uncommitted,
    /// (`any-local-files` in files written before Cosmo 0.2.)
    #[default]
    #[serde(alias = "any-local-files")]
    AnyLocalFiles,
}

/// A rule without a threshold.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Toggle {
    pub enabled: bool,
}

/// A rule that fires after some days.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct AfterDays {
    pub enabled: bool,
    /// (`afterDays` in earlier files.)
    #[serde(alias = "afterDays")]
    pub after_days: u32,
}

impl Default for AfterDays {
    fn default() -> Self {
        AfterDays { enabled: false, after_days: 7 }
    }
}

/// The cleanup rules. Every rule is off until the user turns it on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Rules {
    pub merged: Toggle,
    /// Days are counted from the worktree's last use.
    pub unchanged: AfterDays,
    pub inactive: AfterDays,
    /// (`keepWhen` in earlier files.)
    #[serde(alias = "keepWhen")]
    pub keep_when: KeepWhen,
}

impl Default for Rules {
    fn default() -> Self {
        Rules { merged: Toggle::default(), unchanged: AfterDays { enabled: false, after_days: 3 }, inactive: AfterDays { enabled: false, after_days: 30 }, keep_when: KeepWhen::default() }
    }
}

impl Rules {
    pub fn any_enabled(&self) -> bool {
        [self.merged.enabled, self.unchanged.enabled, self.inactive.enabled].contains(&true)
    }

    /// Day counts brought inside [`MIN_DAYS`]..=[`MAX_DAYS`].
    pub fn normalized(self) -> Rules {
        let days = |r: AfterDays| AfterDays { after_days: r.after_days.clamp(MIN_DAYS, MAX_DAYS), ..r };
        Rules { unchanged: days(self.unchanged), inactive: days(self.inactive), ..self }
    }

    /// These rules switched off, thresholds kept.
    pub fn all_off(self) -> Rules {
        Rules { merged: Toggle { enabled: false }, unchanged: AfterDays { enabled: false, ..self.unchanged }, inactive: AfterDays { enabled: false, ..self.inactive }, ..self }
    }
}

/// What a project says about cleanup (no file: the global rules).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(tag = "use", rename_all = "snake_case")]
pub enum ProjectPolicy {
    #[default]
    Global,
    Off,
    Custom { rules: Rules },
}

impl<'de> Deserialize<'de> for ProjectPolicy {
    /// The choice under `use` (or `mode`, as earlier files have it). A
    /// choice or rules Cosmo can't read count as cleanup off for the
    /// project: an unreadable file never lets more be removed.
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let raw = serde_json::Value::deserialize(d)?;
        let choice = raw.get("use").or_else(|| raw.get("mode")).and_then(serde_json::Value::as_str);
        Ok(match choice {
            Some("global") => ProjectPolicy::Global,
            Some("custom") => match raw.get("rules").map(|r| Rules::deserialize(r.clone())) {
                Some(Ok(rules)) => ProjectPolicy::Custom { rules },
                _ => ProjectPolicy::Off,
            },
            _ => ProjectPolicy::Off,
        })
    }
}

/// Where the rules in force for a project come from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Global,
    ProjectOff,
    ProjectCustom,
}

/// The rules in force for a project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    pub source: Source,
    pub rules: Rules,
}

pub fn resolve(global: Rules, project: ProjectPolicy) -> Policy {
    let (source, rules) = match project {
        ProjectPolicy::Global => (Source::Global, global),
        ProjectPolicy::Off => (Source::ProjectOff, global.all_off()),
        ProjectPolicy::Custom { rules } => (Source::ProjectCustom, rules.normalized()),
    };
    Policy { source, rules }
}

// ---- decisions --------------------------------------------------------------

/// The rule that marks a worktree for removal.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    Merged,
    Unchanged,
    Inactive,
}

impl Reason {
    /// Its locale key.
    pub fn key(self) -> &'static str {
        match self {
            Reason::Merged => "cleanup.reason_merged",
            Reason::Unchanged => "cleanup.reason_unchanged",
            Reason::Inactive => "cleanup.reason_inactive",
        }
    }
}

/// A fact about a worktree that stands in the way of removing it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Blocker {
    MainWorktree,
    Pinned,
    ActiveWorkspace,
    LiveAgent,
    RunningTerminal,
    OpenPr,
    DirtyFiles,
    UnpushedCommits,
    IgnoredFiles,
    UnknownBase,
    GitStatusError,
    ArchiveScript,
    Locked,
}

/// Why a worktree stays (the first one that applies).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeepCause {
    NotRemovable,
    ProjectOff,
    RulesOff,
    Pinned,
    NoRuleMatched,
    Waiting,
    RecentlyActive,
    ActiveWorkspace,
    AgentRunning,
    OpenPr,
    TerminalRunning,
    UncommittedChanges,
    UnpushedCommits,
    IgnoredFiles,
    GitUnknown,
    ArchiveScript,
}

impl KeepCause {
    /// Its locale key.
    pub fn key(self) -> &'static str {
        match self {
            KeepCause::NotRemovable => "cleanup.keep_not_removable",
            KeepCause::ProjectOff => "cleanup.keep_project_off",
            KeepCause::RulesOff => "cleanup.keep_rules_off",
            KeepCause::Pinned => "cleanup.keep_pinned",
            KeepCause::NoRuleMatched => "cleanup.keep_no_rule",
            KeepCause::Waiting => "cleanup.keep_waiting",
            KeepCause::RecentlyActive => "cleanup.keep_recent",
            KeepCause::ActiveWorkspace => "cleanup.keep_active",
            KeepCause::AgentRunning => "cleanup.keep_agent",
            KeepCause::OpenPr => "cleanup.keep_open_pr",
            KeepCause::TerminalRunning => "cleanup.keep_terminal",
            KeepCause::UncommittedChanges => "cleanup.keep_uncommitted",
            KeepCause::UnpushedCommits => "cleanup.keep_unpushed",
            KeepCause::IgnoredFiles => "cleanup.keep_ignored",
            KeepCause::GitUnknown => "cleanup.keep_git_unknown",
            KeepCause::ArchiveScript => "cleanup.keep_archive_script",
        }
    }

    /// Worktrees no rule looks at; a run's report leaves them out.
    pub fn unwatched(self) -> bool {
        matches!(self, KeepCause::NotRemovable | KeepCause::ProjectOff | KeepCause::RulesOff)
    }
}

/// A day rule not reached yet: days so far, days it needs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Waiting {
    pub elapsed_days: u64,
    pub after_days: u32,
}

impl Waiting {
    fn days_left(&self) -> u64 {
        u64::from(self.after_days).saturating_sub(self.elapsed_days)
    }
}

/// What the rules do with a worktree now.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Evaluation {
    Delete { reason: Reason },
    Keep { cause: KeepCause, reason: Option<Reason>, waiting: Option<Waiting> },
}

impl Evaluation {
    fn keep(cause: KeepCause) -> Evaluation {
        Evaluation::Keep { cause, reason: None, waiting: None }
    }

    fn keep_marked(cause: KeepCause, reason: Reason) -> Evaluation {
        Evaluation::Keep { cause, reason: Some(reason), waiting: None }
    }

    pub fn deletes(&self) -> bool {
        matches!(self, Evaluation::Delete { .. })
    }
}

/// What git says about a worktree.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitState {
    /// No uncommitted change (`None`: git couldn't say).
    pub clean: Option<bool>,
    pub dirty: u32,
    /// Commits on HEAD the base doesn't have (`None`: no base).
    pub ahead_of_base: Option<u32>,
    /// Everything HEAD changed is in the base (it is an ancestor, or a
    /// squash or rebase brought the same changes in).
    pub landed: bool,
    /// Commits the upstream doesn't have (`None`: no upstream).
    pub unpushed: Option<u32>,
    /// Git-ignored files and folders (`.env`, `node_modules/`…).
    pub ignored: Vec<String>,
    /// The merged pull request whose head is HEAD.
    pub merged_pr: Option<u64>,
}

/// One worktree as cleanup sees it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Candidate {
    pub root: PathBuf,
    pub path: PathBuf,
    pub name: String,
    pub branch: Option<String>,
    pub is_main: bool,
    /// Its board status (`todo`, `in-review`…), as set.
    pub status: Option<String>,
    pub reasons: Vec<Reason>,
    pub blockers: Vec<Blocker>,
    /// Unix seconds.
    pub last_activity: u64,
    pub git: GitState,
    /// Bytes on disk (`None` until measured).
    pub size: Option<u64>,
    /// The open pull request of its branch.
    pub open_pr: Option<u64>,
}

impl Candidate {
    fn has(&self, b: Blocker) -> bool {
        self.blockers.contains(&b)
    }
}

/// The content rules a worktree's git state meets: merged, or unchanged
/// (nothing beyond the base). Neither without a base.
pub fn merge_reasons(git: &GitState) -> Vec<Reason> {
    match git.ahead_of_base {
        None => vec![],
        Some(ahead) if git.merged_pr.is_some() || (ahead > 0 && git.landed) => vec![Reason::Merged],
        Some(0) => vec![Reason::Unchanged],
        Some(_) => vec![],
    }
}

/// The protection that keeps a marked worktree, if any. Work in use is
/// named before work on disk, and both before what git couldn't tell.
fn protection(c: &Candidate, rules: &Rules) -> Option<KeepCause> {
    let in_use = [(Blocker::ActiveWorkspace, KeepCause::ActiveWorkspace), (Blocker::LiveAgent, KeepCause::AgentRunning), (Blocker::RunningTerminal, KeepCause::TerminalRunning), (Blocker::OpenPr, KeepCause::OpenPr)];
    let on_disk = [(Blocker::DirtyFiles, KeepCause::UncommittedChanges), (Blocker::UnpushedCommits, KeepCause::UnpushedCommits)];
    if let Some((_, cause)) = in_use.iter().chain(&on_disk).find(|(b, _)| c.has(*b)) {
        return Some(*cause);
    }
    if rules.keep_when == KeepWhen::AnyLocalFiles && c.has(Blocker::IgnoredFiles) {
        return Some(KeepCause::IgnoredFiles);
    }
    if c.has(Blocker::ArchiveScript) {
        return Some(KeepCause::ArchiveScript);
    }
    [Blocker::UnknownBase, Blocker::GitStatusError, Blocker::Locked].iter().any(|b| c.has(*b)).then_some(KeepCause::GitUnknown)
}

/// The rule that marks `c` now, or how long the nearest day rule still
/// waits. Merged first, then unchanged, then inactive.
fn marking(c: &Candidate, rules: &Rules, idle_secs: u64) -> Result<Reason, Option<Waiting>> {
    if rules.merged.enabled && c.reasons.contains(&Reason::Merged) {
        return Ok(Reason::Merged);
    }
    let day_rules = [(rules.unchanged, Reason::Unchanged, c.reasons.contains(&Reason::Unchanged)), (rules.inactive, Reason::Inactive, true)];
    let mut nearest: Option<Waiting> = None;
    for (rule, reason, applies) in day_rules {
        if !rule.enabled || !applies {
            continue;
        }
        if idle_secs >= u64::from(rule.after_days) * DAY_SECS {
            return Ok(reason);
        }
        let w = Waiting { elapsed_days: idle_secs / DAY_SECS, after_days: rule.after_days };
        if nearest.is_none_or(|n| w.days_left() < n.days_left()) {
            nearest = Some(w);
        }
    }
    Err(nearest)
}

/// The one decision: delete or keep `c` under `policy` at `now`.
pub fn evaluate(c: &Candidate, policy: &Policy, now: u64) -> Evaluation {
    if c.is_main || c.has(Blocker::MainWorktree) {
        return Evaluation::keep(KeepCause::NotRemovable);
    }
    if policy.source == Source::ProjectOff {
        return Evaluation::keep(KeepCause::ProjectOff);
    }
    let rules = &policy.rules;
    if !rules.any_enabled() {
        return Evaluation::keep(KeepCause::RulesOff);
    }
    if c.has(Blocker::Pinned) {
        return Evaluation::keep(KeepCause::Pinned);
    }
    let idle = now.saturating_sub(c.last_activity);
    let reason = match marking(c, rules, idle) {
        Ok(reason) => reason,
        Err(Some(waiting)) => return Evaluation::Keep { cause: KeepCause::Waiting, reason: None, waiting: Some(waiting) },
        Err(None) => return Evaluation::keep(KeepCause::NoRuleMatched),
    };
    if idle < GRACE_SECS {
        return Evaluation::keep_marked(KeepCause::RecentlyActive, reason);
    }
    if let Some(cause) = protection(c, rules) {
        return Evaluation::keep_marked(cause, reason);
    }
    // Removing needs git's word that nothing is uncommitted.
    match c.git.clean {
        Some(true) => Evaluation::Delete { reason },
        Some(false) => Evaluation::keep_marked(KeepCause::UncommittedChanges, reason),
        None => Evaluation::keep_marked(KeepCause::GitUnknown, reason),
    }
}

// ---- evidence ---------------------------------------------------------------

/// Trimmed output of a git read in `dir`; `None` when it failed. Cleanup
/// runs by itself (hourly), so these are bounded reads that start none of
/// the programs a repository's config can name ([`git::read_args`]).
fn git_line(dir: &Path, args: &[&str]) -> Option<String> {
    git::read_bounded(dir, args).ok().map(|s| s.trim().to_owned())
}

fn git_ok(dir: &Path, args: &[&str]) -> bool {
    git::read_bounded(dir, args).is_ok()
}

fn count_commits(dir: &Path, range: &str) -> Option<u32> {
    git_line(dir, &["rev-list", "--count", range])?.parse().ok()
}

/// Everything HEAD changed is already in `base`: HEAD is an ancestor of
/// it, or merging HEAD into `base` would leave `base`'s tree as it is (the
/// changes came in squashed or rebased).
pub fn landed(dir: &Path, base: &str) -> bool {
    if git_ok(dir, &["merge-base", "--is-ancestor", "HEAD", base]) {
        return true;
    }
    // `merge-tree --write-tree` prints the merged tree's id first.
    let merged = git_line(dir, &["merge-tree", "--write-tree", base, "HEAD"]).and_then(|out| out.lines().next().map(str::to_owned));
    let base_tree = git_line(dir, &["rev-parse", &format!("{base}^{{tree}}")]);
    matches!((merged, base_tree), (Some(m), Some(b)) if !m.is_empty() && m == b)
}

/// A worktree's git state against `base`, and the blockers it shows
/// (blocking: runs git).
pub fn git_state(path: &Path, base: &str) -> (GitState, Vec<Blocker>) {
    let mut state = GitState::default();
    let mut blockers = Vec::new();

    // Working tree: changes and ignored files (Cosmo's own state aside).
    match git::read_bounded(path, &["status", "--porcelain=v1", "-z", "--ignored"]) {
        Ok(out) => {
            let entries = git::parse_status_z(&out).into_iter().filter(|e| !git::is_cosmo_state(&e.path));
            for e in entries {
                if e.code == "!!" {
                    state.ignored.push(e.path);
                } else {
                    state.dirty += 1;
                }
            }
            state.clean = Some(state.dirty == 0);
            blockers.extend((state.dirty > 0).then_some(Blocker::DirtyFiles));
            blockers.extend((!state.ignored.is_empty()).then_some(Blocker::IgnoredFiles));
        }
        Err(_) => blockers.push(Blocker::GitStatusError),
    }

    // Against the base branch.
    if git_line(path, &["rev-parse", "--verify", "--quiet", &format!("{base}^{{commit}}")]).is_some_and(|s| !s.is_empty()) {
        state.ahead_of_base = count_commits(path, &format!("{base}..HEAD"));
        state.landed = state.ahead_of_base == Some(0) || landed(path, base);
    } else {
        blockers.push(Blocker::UnknownBase);
    }

    // Against the upstream: commits that exist only here.
    let upstream = git_line(path, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).filter(|u| !u.is_empty());
    state.unpushed = upstream.and_then(|u| count_commits(path, &format!("{u}..HEAD")));
    let only_here = match state.unpushed {
        Some(n) => n > 0,
        // No upstream: commits beyond the base that didn't land there.
        None => state.ahead_of_base.unwrap_or(0) > 0 && !state.landed,
    };
    if only_here {
        blockers.push(Blocker::UnpushedCommits);
    }
    (state, blockers)
}

/// Bytes the files under `path` take (links not followed), counting at
/// most [`MEASURE_FILES`] files.
pub fn dir_size(path: &Path) -> u64 {
    let mut pending = vec![path.to_path_buf()];
    let (mut bytes, mut files) = (0u64, 0usize);
    while let Some(dir) = pending.pop() {
        for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let Ok(meta) = entry.path().symlink_metadata() else { continue };
            if meta.is_dir() {
                pending.push(entry.path());
                continue;
            }
            bytes += meta.len();
            files += 1;
            if files == MEASURE_FILES {
                return bytes;
            }
        }
    }
    bytes
}

/// When git last saw the worktree used (staging, a commit, a checkout):
/// the newest of its index, HEAD and HEAD's reflog. Unix seconds.
pub fn git_activity(path: &Path) -> u64 {
    let Some(git_dir) = git_line(path, &["rev-parse", "--path-format=absolute", "--git-dir"]) else { return 0 };
    let stamp = |rel: &str| -> Option<u64> { Some(std::fs::metadata(Path::new(&git_dir).join(rel)).ok()?.modified().ok()?.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs()) };
    ["index", "HEAD", "logs/HEAD"].into_iter().filter_map(stamp).max().unwrap_or(0)
}

/// What the app knows and git doesn't: running agents and terminals, the
/// worktree on screen, session activity, pull requests.
#[derive(Clone, Debug, Default)]
pub struct Live {
    /// Folders of running agents.
    pub agents: Vec<PathBuf>,
    /// Folders of running terminals.
    pub terminals: Vec<PathBuf>,
    /// The worktree on screen.
    pub active: Option<PathBuf>,
    /// Session activity: (folder, Unix seconds).
    pub activity: Vec<(PathBuf, u64)>,
    /// Open pull requests by head branch.
    pub open_prs: HashMap<String, u64>,
    /// Merged pull requests by head branch: (number, head commit).
    pub merged_prs: HashMap<String, (u64, String)>,
}

/// Merged pull requests of the repository by head branch (`gh pr list`;
/// empty without `gh` or a GitHub remote). Blocking.
pub fn merged_prs(root: &Path) -> HashMap<String, (u64, String)> {
    crate::gh::gh(root, &["pr", "list", "--state", "merged", "--limit", "100", "--json", "number,headRefName,headRefOid"]).map(|out| parse_merged_prs(&out)).unwrap_or_default()
}

/// `gh pr list --json number,headRefName,headRefOid` output by branch.
pub fn parse_merged_prs(json: &str) -> HashMap<String, (u64, String)> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GhPr {
        number: u64,
        head_ref_name: String,
        #[serde(default)]
        head_ref_oid: String,
    }
    serde_json::from_str::<Vec<GhPr>>(json).unwrap_or_default().into_iter().map(|p| (p.head_ref_name, (p.number, p.head_ref_oid))).collect()
}

/// One worktree as a candidate (blocking: git, and its size when `measure`).
pub fn candidate(root: &Path, wt: &WorktreeInfo, meta: &MetaFile, base: &str, cfg: &WorktreeConfig, live: &Live, measure: bool) -> Candidate {
    let m = meta.get(&wt.path);
    let here = |p: &PathBuf| git::inside(p, &wt.path);
    let open_pr = wt.branch.as_ref().and_then(|b| live.open_prs.get(b).copied());
    let facts = [
        (wt.is_main, Blocker::MainWorktree),
        (wt.locked, Blocker::Locked),
        (m.pinned, Blocker::Pinned),
        (live.active.as_ref().is_some_and(here), Blocker::ActiveWorkspace),
        (live.agents.iter().any(here), Blocker::LiveAgent),
        (live.terminals.iter().any(here), Blocker::RunningTerminal),
        (!cfg.archive.is_empty(), Blocker::ArchiveScript),
        (open_pr.is_some(), Blocker::OpenPr),
    ];
    let mut blockers: Vec<Blocker> = facts.into_iter().filter(|(on, _)| *on).map(|(_, b)| b).collect();
    let present = !wt.prunable && wt.path.exists();
    let git = if present {
        let (mut state, found) = git_state(&wt.path, base);
        blockers.extend(found);
        // A merged pull request counts when its head is this worktree's HEAD.
        state.merged_pr = wt.branch.as_ref().and_then(|b| live.merged_prs.get(b)).filter(|(_, oid)| oid.is_empty() || oid.eq_ignore_ascii_case(&wt.head)).map(|(n, _)| *n);
        state
    } else {
        blockers.push(Blocker::GitStatusError);
        GitState::default()
    };
    let session = live.activity.iter().filter(|(p, _)| here(p)).map(|(_, at)| *at).max().unwrap_or(0);
    Candidate {
        root: root.to_path_buf(),
        path: wt.path.clone(),
        name: worktree_meta::display_name(&m, wt.branch.as_deref(), &wt.path),
        branch: wt.branch.clone(),
        is_main: wt.is_main,
        status: m.status.clone(),
        reasons: merge_reasons(&git),
        blockers,
        last_activity: [m.focused_at, m.comment_at, session, git_activity(&wt.path)].into_iter().max().unwrap_or(0),
        size: (measure && present).then(|| dir_size(&wt.path)),
        git,
        open_pr,
    }
}

/// The base branch of a repository's worktrees: the main checkout's.
fn base_of(list: &[WorktreeInfo]) -> String {
    list.first().and_then(|w| w.branch.clone()).unwrap_or_else(|| "main".to_owned())
}

/// Every worktree of the repository at `root` (blocking).
pub fn scan(root: &Path, store: &Store, live: &Live, measure: bool) -> Vec<Candidate> {
    let list = worktrees::list_fresh(root);
    let base = base_of(&list);
    let meta = worktree_meta::load(store);
    let cfg = git::worktree_config(store);
    list.iter().map(|wt| candidate(root, wt, &meta, &base, &cfg, live, measure)).collect()
}

// ---- settings, preview, runs ------------------------------------------------

/// What started a run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Trigger {
    Startup,
    Hourly,
    RunNow,
    Cli,
}

/// What a run did with a worktree.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Removed,
    Kept,
    Failed,
}

/// One worktree in a run's report.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunRow {
    pub path: PathBuf,
    pub name: String,
    pub branch: Option<String>,
    pub outcome: Outcome,
    pub reason: Option<Reason>,
    pub keep_cause: Option<KeepCause>,
    /// Kept because the check right before removing it found something.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub kept_on_recheck: bool,
    /// The branch git kept (not merged as git sees it) when the folder went.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_kept: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl RunRow {
    fn of(c: &Candidate, outcome: Outcome, reason: Option<Reason>) -> RunRow {
        RunRow { path: c.path.clone(), name: c.name.clone(), branch: c.branch.clone(), outcome, reason, keep_cause: None, kept_on_recheck: false, branch_kept: None, size: None, error: None }
    }
}

/// A run's report.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Run {
    pub id: String,
    pub trigger: Trigger,
    pub root: PathBuf,
    pub started: u64,
    pub finished: u64,
    pub removed: usize,
    pub kept: usize,
    pub failed: usize,
    /// Bytes the removed worktrees took.
    pub freed: u64,
    pub rows: Vec<RunRow>,
}

/// `<config dir>/workspace-cleanup.json`: the global rules and the reports.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub rules: Rules,
    /// Newest first. Reports this Cosmo can't read are left out.
    #[serde(deserialize_with = "readable_runs")]
    pub runs: Vec<Run>,
    /// Unix seconds of the last scheduled run.
    pub last_scheduled: u64,
}

fn readable_runs<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<Run>, D::Error> {
    let raw: Vec<serde_json::Value> = Deserialize::deserialize(d)?;
    Ok(raw.into_iter().filter_map(|r| serde_json::from_value(r).ok()).collect())
}

fn settings_path() -> PathBuf {
    crate::config::AppConfig::dir().join("workspace-cleanup.json")
}

/// A project's own choice, in its `.cosmo` folder.
const PROJECT_POLICY_FILE: &str = "worktrees/cleanup.json";

fn ensure_parent(file: &Path) -> anyhow::Result<()> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    Ok(())
}

impl Settings {
    pub fn load() -> Settings {
        let saved: Settings = crate::store::read_json(&settings_path());
        Settings { rules: saved.rules.normalized(), ..saved }
    }

    pub fn save(&self) -> anyhow::Result<()> {
        let file = settings_path();
        ensure_parent(&file)?;
        crate::store::write_json(&file, self)
    }

    /// Change and save under the file's lock (the app and `cosmo` both write it).
    pub fn update<R>(change: impl FnOnce(&mut Settings) -> R) -> anyhow::Result<R> {
        let file = settings_path();
        ensure_parent(&file)?;
        crate::store::update_json(&file, change)
    }

    fn file_report(report: Run) -> anyhow::Result<()> {
        Settings::update(|s| {
            s.runs.insert(0, report);
            s.runs.truncate(REPORT_RUNS);
        })
    }
}

/// A project's choice; no file is the global rules, a file that can't be
/// read is cleanup off (fail closed).
pub fn project_policy(store: &Store) -> ProjectPolicy {
    match crate::store::try_read_json::<Option<ProjectPolicy>>(&store.path(PROJECT_POLICY_FILE)) {
        Ok(choice) => choice.unwrap_or_default(),
        Err(_) => ProjectPolicy::Off,
    }
}

pub fn set_project_policy(store: &Store, policy: ProjectPolicy) -> anyhow::Result<()> {
    let _ = std::fs::create_dir_all(store.path("worktrees"));
    store.write_json(PROJECT_POLICY_FILE, &Some(policy))
}

/// The rules in force for a project now.
pub fn policy_for(store: &Store) -> Policy {
    resolve(Settings::load().rules, project_policy(store))
}

/// A worktree and what the rules do with it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PreviewRow {
    pub candidate: Candidate,
    pub evaluation: Evaluation,
}

/// What the rules would remove and keep, and why: removals first, larger
/// worktrees first within each part.
pub fn preview(candidates: Vec<Candidate>, policy: &Policy, now: u64) -> Vec<PreviewRow> {
    let mut rows: Vec<PreviewRow> = candidates.into_iter().map(|candidate| PreviewRow { evaluation: evaluate(&candidate, policy, now), candidate }).collect();
    rows.sort_by(|a, b| b.evaluation.deletes().cmp(&a.evaluation.deletes()).then(b.candidate.size.unwrap_or(0).cmp(&a.candidate.size.unwrap_or(0))));
    rows
}

/// Look at the worktree again right before removing it, measured this time.
fn recheck(root: &Path, store: &Store, cfg: &WorktreeConfig, live: &Live, path: &Path) -> Option<Candidate> {
    let list = worktrees::list_fresh(root);
    let wt = list.iter().find(|w| git::same_path(&w.path, path))?;
    Some(candidate(root, wt, &worktree_meta::load(store), &base_of(&list), cfg, live, true))
}

/// Apply the rules to one repository: remove the worktrees they mark (each
/// checked again just before), file the report and return it. Blocking.
pub fn run(root: &Path, store: &Store, live: &Live, trigger: Trigger, now: u64) -> Run {
    let policy = policy_for(store);
    let cfg = git::worktree_config(store);
    let started = worktree_meta::now();
    let mut rows = Vec::new();
    let mut freed = 0u64;
    for c in scan(root, store, live, false) {
        let reason = match evaluate(&c, &policy, now) {
            Evaluation::Delete { reason } => reason,
            Evaluation::Keep { cause, reason, .. } => {
                if !cause.unwatched() {
                    rows.push(RunRow { keep_cause: Some(cause), ..RunRow::of(&c, Outcome::Kept, reason) });
                }
                continue;
            }
        };
        let Some(fresh) = recheck(root, store, &cfg, live, &c.path) else {
            rows.push(RunRow { error: Some("worktree no longer listed".into()), ..RunRow::of(&c, Outcome::Failed, Some(reason)) });
            continue;
        };
        let mut row = RunRow { size: fresh.size, ..RunRow::of(&c, Outcome::Kept, Some(reason)) };
        match evaluate(&fresh, &policy, now) {
            Evaluation::Keep { cause, .. } => {
                row.keep_cause = Some(cause);
                row.kept_on_recheck = true;
            }
            Evaluation::Delete { .. } => match worktrees::remove(root, &fresh.path, &cfg, false, true) {
                Ok(removed) => {
                    let _ = worktree_meta::forget(store, &fresh.path);
                    row.outcome = Outcome::Removed;
                    row.branch_kept = removed.branch_kept;
                    freed += fresh.size.unwrap_or(0);
                }
                Err(e) => {
                    row.outcome = Outcome::Failed;
                    row.error = Some(format!("{e:#}"));
                }
            },
        }
        rows.push(row);
    }
    let tally = |o: Outcome| rows.iter().filter(|r| r.outcome == o).count();
    let (removed, kept, failed) = (tally(Outcome::Removed), tally(Outcome::Kept), tally(Outcome::Failed));
    // What happened first, what stayed after.
    rows.sort_by_key(|r| match r.outcome {
        Outcome::Removed => 0,
        Outcome::Failed => 1,
        Outcome::Kept => 2,
    });
    rows.truncate(REPORT_ROWS);
    let report = Run { id: crate::model::new_id("cleanup"), trigger, root: root.to_path_buf(), started, finished: worktree_meta::now(), removed, kept, failed, freed, rows };
    if let Err(e) = Settings::file_report(report.clone()) {
        crate::store::log_warn(&format!("cleanup report: {e:#}"));
    }
    report
}

/// A scheduled run is due: a rule is on and the last one is an hour old.
pub fn scheduled_due(settings: &Settings, now: u64) -> bool {
    settings.rules.any_enabled() && now >= settings.last_scheduled.saturating_add(GRACE_SECS)
}

/// A byte count for people: "512 B", "3.0 MB" (powers of 1024).
pub fn human_size(bytes: u64) -> String {
    let units = ["KB", "MB", "GB", "TB"];
    if bytes < 1024 {
        return format!("{bytes} B");
    }
    let mut value = bytes as f64 / 1024.0;
    let mut unit = 0;
    while value >= 1024.0 && unit + 1 < units.len() {
        value /= 1024.0;
        unit += 1;
    }
    format!("{value:.1} {}", units[unit])
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: u64 = 1_000 * DAY_SECS;

    fn merged_clean() -> Candidate {
        Candidate { path: "/w/x".into(), name: "x".into(), reasons: vec![Reason::Merged], last_activity: NOW - 2 * DAY_SECS, git: GitState { clean: Some(true), ahead_of_base: Some(3), landed: true, ..Default::default() }, ..Default::default() }
    }

    fn global(rules: Rules) -> Policy {
        resolve(rules, ProjectPolicy::Global)
    }

    fn merged_rule() -> Rules {
        Rules { merged: Toggle { enabled: true }, ..Rules::default() }
    }

    #[test]
    fn nothing_goes_until_a_rule_is_on() {
        let off = Rules::default();
        assert!(!off.any_enabled());
        assert_eq!(evaluate(&merged_clean(), &global(off), NOW), Evaluation::keep(KeepCause::RulesOff));
        let main = Candidate { is_main: true, ..merged_clean() };
        assert_eq!(evaluate(&main, &global(merged_rule()), NOW), Evaluation::keep(KeepCause::NotRemovable));
        assert_eq!(evaluate(&merged_clean(), &resolve(merged_rule(), ProjectPolicy::Off), NOW), Evaluation::keep(KeepCause::ProjectOff));
        let custom = resolve(Rules::default(), ProjectPolicy::Custom { rules: merged_rule() });
        assert_eq!(custom.source, Source::ProjectCustom);
        assert!(evaluate(&merged_clean(), &custom, NOW).deletes());
    }

    #[test]
    fn protections_keep_a_marked_worktree() {
        let p = global(merged_rule());
        assert_eq!(evaluate(&merged_clean(), &p, NOW), Evaluation::Delete { reason: Reason::Merged });
        let cause = |blockers: Vec<Blocker>| match evaluate(&Candidate { blockers, ..merged_clean() }, &p, NOW) {
            Evaluation::Keep { cause, reason, .. } => (cause, reason),
            e => panic!("{e:?}"),
        };
        assert_eq!(cause(vec![Blocker::Pinned]), (KeepCause::Pinned, None));
        assert_eq!(cause(vec![Blocker::LiveAgent]), (KeepCause::AgentRunning, Some(Reason::Merged)));
        assert_eq!(cause(vec![Blocker::RunningTerminal]).0, KeepCause::TerminalRunning);
        assert_eq!(cause(vec![Blocker::OpenPr]).0, KeepCause::OpenPr);
        assert_eq!(cause(vec![Blocker::DirtyFiles]).0, KeepCause::UncommittedChanges);
        assert_eq!(cause(vec![Blocker::UnpushedCommits]).0, KeepCause::UnpushedCommits);
        assert_eq!(cause(vec![Blocker::IgnoredFiles]).0, KeepCause::IgnoredFiles);
        assert_eq!(cause(vec![Blocker::ActiveWorkspace]).0, KeepCause::ActiveWorkspace);
        assert_eq!(cause(vec![Blocker::ArchiveScript]).0, KeepCause::ArchiveScript);
        assert_eq!(cause(vec![Blocker::Locked]).0, KeepCause::GitUnknown);
        assert_eq!(cause(vec![Blocker::DirtyFiles, Blocker::LiveAgent]).0, KeepCause::AgentRunning, "work in use is named first");
        // Ignored files count only when any local file does.
        let lax = global(Rules { keep_when: KeepWhen::Uncommitted, ..merged_rule() });
        assert!(evaluate(&Candidate { blockers: vec![Blocker::IgnoredFiles], ..merged_clean() }, &lax, NOW).deletes());
        // No word from git, or changes: kept.
        let unknown = Candidate { git: GitState { clean: None, ..merged_clean().git }, ..merged_clean() };
        assert!(matches!(evaluate(&unknown, &p, NOW), Evaluation::Keep { cause: KeepCause::GitUnknown, .. }));
        let dirty = Candidate { git: GitState { clean: Some(false), ..merged_clean().git }, ..merged_clean() };
        assert!(matches!(evaluate(&dirty, &p, NOW), Evaluation::Keep { cause: KeepCause::UncommittedChanges, .. }));
        // Used within the hour.
        let recent = Candidate { last_activity: NOW - 60, ..merged_clean() };
        assert_eq!(evaluate(&recent, &p, NOW), Evaluation::Keep { cause: KeepCause::RecentlyActive, reason: Some(Reason::Merged), waiting: None });
    }

    #[test]
    fn day_rules_wait_then_fire() {
        let p = global(Rules { unchanged: AfterDays { enabled: true, after_days: 5 }, inactive: AfterDays { enabled: true, after_days: 30 }, ..Rules::default() });
        let unchanged = Candidate { reasons: vec![Reason::Unchanged], last_activity: NOW - 2 * DAY_SECS, ..merged_clean() };
        assert_eq!(evaluate(&unchanged, &p, NOW), Evaluation::Keep { cause: KeepCause::Waiting, reason: None, waiting: Some(Waiting { elapsed_days: 2, after_days: 5 }) }, "the nearer rule is shown");
        assert_eq!(evaluate(&Candidate { last_activity: NOW - 6 * DAY_SECS, ..unchanged.clone() }, &p, NOW), Evaluation::Delete { reason: Reason::Unchanged });
        let worked_on = Candidate { reasons: vec![], last_activity: NOW - 31 * DAY_SECS, ..merged_clean() };
        assert_eq!(evaluate(&worked_on, &p, NOW), Evaluation::Delete { reason: Reason::Inactive });
        assert_eq!(evaluate(&Candidate { reasons: vec![], ..merged_clean() }, &global(merged_rule()), NOW), Evaluation::keep(KeepCause::NoRuleMatched));
    }

    #[test]
    fn content_rules_from_git_state() {
        let g = |ahead: Option<u32>, landed: bool, pr: Option<u64>| GitState { ahead_of_base: ahead, landed, merged_pr: pr, ..Default::default() };
        assert_eq!(merge_reasons(&g(Some(0), true, None)), vec![Reason::Unchanged]);
        assert_eq!(merge_reasons(&g(Some(2), true, None)), vec![Reason::Merged]);
        assert!(merge_reasons(&g(Some(2), false, None)).is_empty());
        assert_eq!(merge_reasons(&g(Some(2), false, Some(9))), vec![Reason::Merged]);
        assert!(merge_reasons(&g(None, false, Some(9))).is_empty());
        let prs = parse_merged_prs(r#"[{"number":4,"headRefName":"feat","headRefOid":"abc"},{"number":5,"headRefName":"x"}]"#);
        assert_eq!(prs["feat"], (4, "abc".to_string()));
        assert_eq!(prs["x"], (5, String::new()));
        assert!(parse_merged_prs("not json").is_empty());
    }

    #[test]
    fn settings_files_and_sizes() {
        let s = Settings { rules: merged_rule(), ..Default::default() };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"keep_when\":\"any_local_files\"") && json.contains("\"after_days\":30"), "{json}");
        assert_eq!(serde_json::from_str::<Settings>(&json).unwrap().rules, s.rules);
        assert_eq!(serde_json::from_str::<ProjectPolicy>(r#"{"use":"off"}"#).unwrap(), ProjectPolicy::Off);
        // Earlier files keep their meaning; anything unreadable is off, never wider.
        assert_eq!(serde_json::from_str::<ProjectPolicy>(r#"{"mode":"off"}"#).unwrap(), ProjectPolicy::Off);
        assert_eq!(serde_json::from_str::<ProjectPolicy>(r#"{"mode":"global"}"#).unwrap(), ProjectPolicy::Global);
        let earlier = serde_json::from_str::<ProjectPolicy>(r#"{"mode":"custom","rules":{"merged":{"enabled":false},"unchanged":{"enabled":true,"afterDays":40},"keepWhen":"uncommitted"}}"#).unwrap();
        let ProjectPolicy::Custom { rules } = earlier else { panic!("{earlier:?}") };
        assert_eq!((rules.unchanged.enabled, rules.unchanged.after_days, rules.keep_when), (true, 40, KeepWhen::Uncommitted));
        for odd in [r#"{"mode":"sometimes"}"#, r#"{}"#, r#"{"use":"custom","rules":7}"#, r#"{"use":"custom","rules":{"keep_when":"never"}}"#] {
            assert_eq!(serde_json::from_str::<ProjectPolicy>(odd).unwrap(), ProjectPolicy::Off, "{odd}");
        }
        let old_global: Settings = serde_json::from_str(r#"{"rules":{"inactive":{"enabled":true,"afterDays":90},"keepWhen":"any-local-files"},"runs":[{"id":"x","trigger":"run-now"}],"last_scheduled":5}"#).unwrap();
        assert_eq!((old_global.rules.inactive.after_days, old_global.rules.keep_when, old_global.runs.len()), (90, KeepWhen::AnyLocalFiles, 0));
        let custom = serde_json::to_string(&ProjectPolicy::Custom { rules: merged_rule() }).unwrap();
        assert_eq!(serde_json::from_str::<ProjectPolicy>(&custom).unwrap(), ProjectPolicy::Custom { rules: merged_rule() });
        assert_eq!(Rules { unchanged: AfterDays { enabled: true, after_days: 0 }, ..Rules::default() }.normalized().unchanged.after_days, MIN_DAYS);
        assert!(!merged_rule().all_off().any_enabled());
        assert_eq!(human_size(512), "512 B");
        assert_eq!(human_size(1536), "1.5 KB");
        assert_eq!(human_size(3 * 1024 * 1024), "3.0 MB");
        assert!(scheduled_due(&s, 10 * GRACE_SECS) && !scheduled_due(&Settings::default(), 10 * GRACE_SECS));
        assert!(!scheduled_due(&Settings { last_scheduled: 10 * GRACE_SECS - 5, ..s.clone() }, 10 * GRACE_SECS));
    }

    fn git(dir: &Path, args: &[&str]) {
        crate::process::run("git", args, dir).unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    }

    /// A repository with three worktrees: one squashed into main, one with
    /// commits of its own, one with uncommitted changes.
    #[test]
    fn scan_preview_and_run_on_a_real_repository() {
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-cleanup"));
        std::fs::create_dir_all(&base).unwrap();
        // Long, canonical paths, as git reports them (no 8.3 names, no `\\?\`).
        let base = PathBuf::from(base.canonicalize().unwrap().to_string_lossy().trim_start_matches(r"\\?\").to_string());
        let root = base.join("repo");
        std::fs::create_dir_all(&root).unwrap();
        for args in [&["init", "-q", "-b", "main"][..], &["config", "user.email", "t@example.com"], &["config", "user.name", "t"], &["config", "commit.gpgsign", "false"], &["config", "core.autocrlf", "false"]] {
            git(&root, args);
        }
        let commit = |dir: &Path, file: &str, msg: &str| {
            std::fs::write(dir.join(file), format!("{file}\n")).unwrap();
            git(dir, &["add", "."]);
            git(dir, &["commit", "-q", "-m", msg]);
        };
        commit(&root, "a.txt", "init");
        let add = |name: &str| {
            let p = base.join(name);
            git(&root, &["worktree", "add", "-q", "-b", name, &p.to_string_lossy()]);
            p
        };
        let merged = add("merged");
        commit(&merged, "m.txt", "m");
        // The same change squashed into main: not an ancestor, but landed.
        commit(&root, "m.txt", "squash m");
        let unmerged = add("unmerged");
        commit(&unmerged, "u.txt", "u");
        let dirty = add("dirty");
        std::fs::write(dirty.join("d.txt"), "d\n").unwrap();

        let store = Store::new(&root);
        let live = Live::default();
        let found = scan(&root, &store, &live, true);
        assert_eq!(found.len(), 4);
        assert!(found[0].is_main);
        let get = |p: &Path| found.iter().find(|c| git::same_path(&c.path, p)).unwrap().clone();
        let m = get(&merged);
        assert!(m.git.landed && m.git.ahead_of_base == Some(1), "{m:?}");
        assert_eq!(m.reasons, vec![Reason::Merged]);
        assert!(m.size.unwrap_or(0) > 0);
        let u = get(&unmerged);
        assert!(u.reasons.is_empty() && u.blockers.contains(&Blocker::UnpushedCommits), "{u:?}");
        let d = get(&dirty);
        assert!(d.blockers.contains(&Blocker::DirtyFiles) && d.git.clean == Some(false), "{d:?}");

        // Preview as if the last use were old.
        let later = worktree_meta::now() + 2 * GRACE_SECS;
        let rows = preview(found, &global(merged_rule()), later);
        assert!(rows[0].evaluation.deletes() && git::same_path(&rows[0].candidate.path, &merged));
        assert_eq!(rows.iter().filter(|r| r.evaluation.deletes()).count(), 1);

        // Global rules off: nothing goes.
        assert_eq!(run(&root, &store, &live, Trigger::RunNow, later).removed, 0);
        assert!(merged.exists());

        // The project's own rules: the merged worktree goes, after the hour of grace.
        set_project_policy(&store, ProjectPolicy::Custom { rules: merged_rule() }).unwrap();
        let soon = run(&root, &store, &live, Trigger::RunNow, worktree_meta::now());
        assert_eq!(soon.removed, 0);
        assert_eq!(soon.rows.iter().find(|r| git::same_path(&r.path, &merged)).unwrap().keep_cause, Some(KeepCause::RecentlyActive));
        let report = run(&root, &store, &live, Trigger::RunNow, later);
        assert_eq!((report.removed, report.failed), (1, 0), "{report:?}");
        let row = report.rows.iter().find(|r| git::same_path(&r.path, &merged)).unwrap();
        assert_eq!(row.outcome, Outcome::Removed);
        assert_eq!(row.branch_kept.as_deref(), Some("merged"), "git can't see a squash as merged");
        assert!(report.freed > 0);
        assert!(!merged.exists() && unmerged.exists() && dirty.exists());
        assert!(Settings::load().runs.iter().any(|r| r.id == report.id));
        let _ = std::fs::remove_dir_all(&base);
    }
}
