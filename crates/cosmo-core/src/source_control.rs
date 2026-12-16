//! Commit, push and pull request for one checkout (a worktree or the main
//! checkout): which single action the panel offers next ("the ladder"),
//! when a pull request can be opened, the steps "Create PR" runs first on
//! an unready branch, the composer's starting title and body, and the AI
//! drafts of commit messages and pull request fields.
//!
//! Commit takes what is staged; with nothing staged the next action is
//! Stage all. Cosmo's `.cosmo/` folder is never staged. A branch whose
//! remote copy holds only older versions of its commits is offered Force
//! push with lease; a plain push never falls back to forcing.
//!
//! Functions that run `git` block (call them off the UI thread); network
//! steps are time-limited and never prompt.

use crate::git;
use crate::git_ops::{self, GitCmd};
use crate::process;
use anyhow::{Result, anyhow, bail};
use std::path::Path;
use std::time::Duration;

/// Longest a push, pull or fetch may take.
pub const NET_LIMIT: Duration = Duration::from_secs(180);
/// Longest a commit, hooks included, may take.
pub const COMMIT_LIMIT: Duration = Duration::from_secs(600);

fn net(cwd: &Path, args: &[&str]) -> Result<()> {
    GitCmd::new(cwd, NET_LIMIT).brief().run(args).map(drop)
}

/// A read, as Cosmo runs one by itself ([`git::read_bounded`]): within a
/// time limit, and starting none of the programs the repository's config
/// names (the panel reads on every refresh, in folders the user may not
/// trust). Commit, push and pull run as the user set git up.
fn read(cwd: &Path, args: &[&str]) -> String {
    git::read_bounded(cwd, args).unwrap_or_default()
}

fn ref_exists(cwd: &Path, full: &str) -> bool {
    git::read_bounded(cwd, &["rev-parse", "--verify", "--quiet", full]).is_ok()
}

/// `git rev-list --left-right --count <range>`: (left only, right only).
fn left_right(cwd: &Path, range: &str) -> (u32, u32) {
    let counts: Vec<u32> = read(cwd, &["rev-list", "--left-right", "--count", range]).split_whitespace().filter_map(|n| n.parse().ok()).collect();
    (counts.first().copied().unwrap_or(0), counts.get(1).copied().unwrap_or(0))
}

/// Everything but Cosmo's own folder.
const ALL_BUT_COSMO: [&str; 3] = ["--", ".", ":(exclude).cosmo"];

// ---- where the branch stands ------------------------------------------------------

/// The upstream branch and the distance to it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Upstream {
    /// e.g. `origin/cosmo/fix-login`.
    pub name: String,
    pub ahead: u32,
    pub behind: u32,
}

/// What the panel decides its action from.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BranchState {
    /// `None` on a detached HEAD.
    pub branch: Option<String>,
    /// Uncommitted files, `.cosmo/` left out.
    pub changes: u32,
    /// Files with staged changes.
    pub staged: u32,
    /// Unmerged files.
    pub conflicts: u32,
    pub operation: Option<git_ops::Operation>,
    /// Diverged, and the upstream's own commits are copies of ours.
    pub force_lease: bool,
    /// `None` for a branch never pushed.
    pub upstream: Option<Upstream>,
    /// Where an unpushed branch goes: `origin`, else the first remote.
    pub remote: Option<String>,
    /// The repository's default base ([`default_base_ref`]).
    pub base: Option<String>,
    /// Commits not on `base`.
    pub ahead_of_base: u32,
}

impl BranchState {
    /// The base's name on the host (`origin/main` → `main`).
    pub fn base_branch(&self) -> Option<String> {
        Some(normalize_base_ref(self.base.as_deref()?)).filter(|b| !b.is_empty())
    }

    /// Checked out on the base itself.
    pub fn on_base(&self) -> bool {
        self.branch.is_some() && self.branch == self.base_branch()
    }
}

/// Read a checkout's state; the default base comes from the main checkout
/// `root`. Runs on every refresh of the panel: every read is [`read`]'s.
pub fn branch_state(cwd: &Path, root: &Path) -> BranchState {
    let files: Vec<git::FileChange> = git::status(cwd).unwrap_or_default().into_iter().filter(|c| !git::is_cosmo_state(&c.path)).collect();
    let count = |keep: fn(&git::FileChange) -> bool| files.iter().filter(|c| keep(c)).count() as u32;
    let upstream = upstream(cwd);
    let diverged = upstream.as_ref().is_some_and(|u| u.ahead > 0 && u.behind > 0);
    let remotes: Vec<String> = read(cwd, &["remote"]).lines().map(str::trim).filter(|r| !r.is_empty()).map(String::from).collect();
    let base = default_base_ref(root);
    let git_dir = read(cwd, &["rev-parse", "--absolute-git-dir"]).trim().to_string();
    BranchState {
        branch: branch_of(cwd),
        changes: files.len() as u32,
        staged: count(git_ops::in_index),
        conflicts: count(|c| git_ops::is_conflict(&c.code)),
        operation: Some(git_dir).filter(|d| !d.is_empty()).and_then(|d| git_ops::operation_in(Path::new(&d))),
        // As `git_ops::behind_patch_equivalent` asks it.
        force_lease: diverged && git_ops::parse_cherry_marks(&read(cwd, &["log", "--no-color", "--format=%m %H", "--cherry-mark", "--right-only", "HEAD...@{u}", "--"])),
        upstream,
        remote: remotes.iter().find(|r| *r == "origin").or_else(|| remotes.first()).cloned(),
        ahead_of_base: base.as_deref().map_or(0, |b| left_right(cwd, &format!("{b}...HEAD")).1),
        base,
    }
}

/// The upstream with ahead / behind counts.
pub fn upstream(cwd: &Path) -> Option<Upstream> {
    let name = read(cwd, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).trim().to_string();
    if name.is_empty() {
        return None;
    }
    let (behind, ahead) = left_right(cwd, "@{u}...HEAD");
    Some(Upstream { name, behind, ahead })
}

/// The branch checked out, `None` when detached.
fn branch_of(cwd: &Path) -> Option<String> {
    Some(read(cwd, &["rev-parse", "--abbrev-ref", "HEAD"]).trim().to_string()).filter(|b| !b.is_empty() && b != "HEAD")
}

/// The branch new work starts from and pull requests target: the target of
/// `origin/HEAD`, else the first of `origin/main`, `origin/master`, `main`,
/// `master`; without any remote, `init.defaultBranch` when it exists, else
/// the main checkout's branch. Run in the main checkout.
pub fn default_base_ref(root: &Path) -> Option<String> {
    let symbolic = read(root, &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
    if let Some(target) = symbolic.trim().strip_prefix("refs/remotes/").filter(|t| !t.is_empty()) {
        return Some(target.to_string());
    }
    let candidates = ["refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master"];
    if let Some(found) = candidates.iter().find(|r| ref_exists(root, r)) {
        let short = found.strip_prefix("refs/remotes/").or_else(|| found.strip_prefix("refs/heads/")).unwrap_or(found);
        return Some(short.to_string());
    }
    if !read(root, &["remote"]).trim().is_empty() {
        return None;
    }
    let configured = read(root, &["config", "--get", "init.defaultBranch"]).trim().to_string();
    if !configured.is_empty() && ref_exists(root, &format!("refs/heads/{configured}")) {
        return Some(configured);
    }
    branch_of(root)
}

/// A base as the host names it: `origin/main` → `main`, `refs/heads/x` → `x`,
/// `refs/remotes/<remote>/x` → `x`.
pub fn normalize_base_ref(r: &str) -> String {
    let r = r.trim();
    if let Some(local) = r.strip_prefix("refs/heads/") {
        local.to_string()
    } else if let Some(remote) = r.strip_prefix("refs/remotes/") {
        remote.split_once('/').map(|(_, b)| b.to_string()).unwrap_or_default()
    } else {
        ["origin/", "upstream/"].iter().find_map(|p| r.strip_prefix(p)).unwrap_or(r).to_string()
    }
}

// ---- the branch's pull request ------------------------------------------------------

/// What the lookup of the branch's pull request found.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PrKnown {
    #[default]
    Loading,
    /// There is none.
    None,
    Open,
    Merged,
    Closed,
    /// The lookup failed (no `gh`, signed out, not a GitHub remote).
    Unavailable,
}

impl PrKnown {
    /// From a host state word (`OPEN`, `MERGED`, `CLOSED`).
    pub fn of_state(state: &str) -> PrKnown {
        if state.eq_ignore_ascii_case("merged") {
            PrKnown::Merged
        } else if state.eq_ignore_ascii_case("closed") {
            PrKnown::Closed
        } else {
            PrKnown::Open
        }
    }
}

// ---- the ladder ------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Stage everything (nothing staged yet).
    Stage,
    Commit,
    /// First push of a branch, setting its upstream.
    Publish,
    Push,
    Pull,
    /// Pull, then push.
    Sync,
    ForcePush,
    CreatePr,
}

/// The panel's main button.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Primary {
    pub kind: Kind,
    pub enabled: bool,
    /// i18n key of the tooltip: what it does, or why it is off.
    pub reason: &'static str,
    /// Commits to push / pull, shown in the label.
    pub ahead: u32,
    pub behind: u32,
}

/// An available action.
fn ready(kind: Kind, reason: &'static str) -> Primary {
    Primary { kind, enabled: true, reason, ahead: 0, behind: 0 }
}

/// Nothing to do now, and why.
fn blocked(reason: &'static str) -> Primary {
    Primary { kind: Kind::Commit, enabled: false, reason, ahead: 0, behind: 0 }
}

/// The next step for the branch: commit what is staged (or stage first),
/// get the branch onto its remote, then — all clean, no pull request yet —
/// Create PR.
pub fn primary(s: &BranchState, has_message: bool, busy: bool, pr: PrKnown) -> Primary {
    if busy {
        return blocked("sc.why_busy");
    }
    if s.conflicts > 0 {
        return blocked("sc.why_conflicts");
    }
    match (s.staged, s.changes) {
        (0, 0) => {}
        (0, _) => return ready(Kind::Stage, "sc.why_stage"),
        _ if has_message => return ready(Kind::Commit, "sc.why_commit"),
        _ => return blocked("sc.why_message"),
    }
    let Some(up) = &s.upstream else {
        return match (&s.branch, &s.remote, pr) {
            (None, _, _) => blocked("sc.why_detached"),
            (_, None, _) => blocked("sc.why_no_remote"),
            (_, _, PrKnown::Loading) => blocked("sc.why_checking"),
            (_, _, PrKnown::Merged) => blocked("sc.why_merged"),
            _ => ready(Kind::Publish, "sc.why_publish"),
        };
    };
    let counted = |p: Primary| Primary { ahead: up.ahead, behind: up.behind, ..p };
    match (up.ahead > 0, up.behind > 0) {
        (true, true) if s.force_lease => counted(ready(Kind::ForcePush, "sc.why_force_push")),
        (true, true) => counted(ready(Kind::Sync, "sc.why_sync")),
        (false, true) => counted(ready(Kind::Pull, "sc.why_pull")),
        (true, false) => counted(ready(Kind::Push, "sc.why_push")),
        (false, false) if can_create_pr(s, pr) => ready(Kind::CreatePr, "sc.why_create_pr"),
        (false, false) => blocked("sc.why_clean"),
    }
}

/// A pull request can be opened right now: no pull request yet, a branch
/// other than the known base, nothing uncommitted, level with its upstream.
pub fn can_create_pr(s: &BranchState, pr: PrKnown) -> bool {
    let level = s.upstream.as_ref().is_some_and(|u| u.ahead == 0 && u.behind == 0);
    pr == PrKnown::None && s.branch.is_some() && s.base_branch().is_some() && !s.on_base() && s.changes == 0 && level
}

/// What "Create PR" does first on a branch that is not ready.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Prepare {
    pub commit: bool,
    pub publish: bool,
    pub push: bool,
}

/// The steps that make the branch ready for a pull request, or `None` when
/// Create PR does not apply (a pull request exists or cannot be made,
/// conflicts, the branch is behind, nothing to review, or a commit without
/// its message).
pub fn create_pr_intent(s: &BranchState, has_message: bool, pr: PrKnown) -> Option<Prepare> {
    let eligible = pr == PrKnown::None && s.conflicts == 0 && s.branch.is_some() && s.base_branch().is_some() && !s.on_base();
    let commit = s.changes > 0;
    if !eligible || (commit && !has_message) {
        return None;
    }
    match &s.upstream {
        None if s.remote.is_some() && (commit || s.ahead_of_base > 0) => Some(Prepare { commit, publish: true, push: false }),
        None => None,
        // Behind needs the user's own pull or sync first.
        Some(u) if u.behind == 0 && (commit || u.ahead > 0) => Some(Prepare { commit, publish: false, push: true }),
        Some(_) => None,
    }
}

// ---- running the steps ---------------------------------------------------------------

/// A commit that git or a hook refused: a one-line summary and the whole
/// output (for Fix with AI).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CommitFailure {
    pub summary: String,
    pub output: String,
}

impl std::fmt::Display for CommitFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.summary)
    }
}

impl std::error::Error for CommitFailure {}

/// Run a commit command; a refusal keeps everything git printed.
fn commit_with(cwd: &Path, args: &[&str]) -> Result<()> {
    const QUIET: &[(&str, &str)] = &[("GIT_TERMINAL_PROMPT", "0"), ("GIT_MERGE_AUTOEDIT", "no"), ("GIT_EDITOR", "true")];
    let argv: Vec<&str> = ["-c", "core.quotepath=false"].into_iter().chain(args.iter().copied()).collect();
    match process::run_limited("git", &argv, cwd, QUIET, COMMIT_LIMIT) {
        Ok(_) => Ok(()),
        Err(process::RunError::Failed { stderr, .. }) => Err(CommitFailure { summary: crate::sc_ai::summarize_commit_failure(&stderr), output: stderr }.into()),
        Err(other) => Err(anyhow!("{}", git_ops::telling_line(&other.to_string()))),
    }
}

fn needs_message(message: &str) -> Result<&str> {
    let message = message.trim();
    if message.is_empty() {
        bail!("enter a commit message");
    }
    Ok(message)
}

/// Commit what is staged; with nothing staged, stage every listed change
/// (all but `.cosmo/`) first. What Commit & Push and Create PR use.
pub fn commit_all(cwd: &Path, message: &str) -> Result<()> {
    crate::git::user_asked(|| {
        let message = needs_message(message)?;
        let anything_staged = git::status(cwd).unwrap_or_default().iter().any(|c| !git::is_cosmo_state(&c.path) && git_ops::in_index(c));
        if !anything_staged {
            let args: Vec<&str> = ["add", "-A"].into_iter().chain(ALL_BUT_COSMO).collect();
            GitCmd::new(cwd, COMMIT_LIMIT).brief().run(&args)?;
        }
        commit_with(cwd, &["commit", "-m", message])
    })
}

/// Commit only what is staged.
pub fn commit_staged(cwd: &Path, message: &str) -> Result<()> {
    crate::git::user_asked(|| commit_with(cwd, &["commit", "-m", needs_message(message)?]))
}

/// Fold what is staged into the last commit; an empty message keeps the
/// old one. The caller asks first when HEAD is already pushed.
pub fn amend(cwd: &Path, message: &str) -> Result<()> {
    crate::git::user_asked(|| {
        match message.trim() {
            "" => commit_with(cwd, &["commit", "--amend", "--no-edit"]),
            m => commit_with(cwd, &["commit", "--amend", "-m", m]),
        }
    })
}

/// First push of a branch; it then tracks the remote branch.
pub fn publish(cwd: &Path, remote: &str, branch: &str) -> Result<()> {
    crate::git::user_asked(|| net(cwd, &["push", "--set-upstream", remote, branch]))
}

/// Push to the upstream. Git refuses an upstream with another name
/// (`push.default=simple`) rather than pushing elsewhere.
pub fn push(cwd: &Path) -> Result<()> {
    crate::git::user_asked(|| net(cwd, &["push"]))
}

/// Pull with the user's own settings, never opening an editor.
pub fn pull(cwd: &Path) -> Result<()> {
    crate::git::user_asked(|| net(cwd, &["pull", "--no-edit"]))
}

pub fn fetch(cwd: &Path) -> Result<()> {
    crate::git::user_asked(|| net(cwd, &["fetch", "--prune"]))
}

/// Run the panel's main action; `message` is for Commit.
pub fn run_action(cwd: &Path, s: &BranchState, kind: Kind, message: &str) -> Result<()> {
    crate::git::user_asked(|| {
        match kind {
            Kind::Stage => git_ops::stage_all(cwd),
            Kind::Commit => commit_staged(cwd, message),
            Kind::Publish => match (&s.remote, &s.branch) {
                (Some(remote), Some(branch)) => publish(cwd, remote, branch),
                _ => bail!("no branch or remote to publish to"),
            },
            Kind::Push => push(cwd),
            Kind::Pull => pull(cwd),
            Kind::Sync => pull(cwd).and_then(|()| push(cwd)),
            Kind::ForcePush => git_ops::force_push_with_lease(cwd),
            Kind::CreatePr => Ok(()),
        }
    })
}

/// Run the steps [`create_pr_intent`] chose, in order.
pub fn prepare(cwd: &Path, s: &BranchState, steps: Prepare, message: &str) -> Result<()> {
    crate::git::user_asked(|| {
        if steps.commit {
            commit_all(cwd, message)?;
        }
        if steps.publish {
            run_action(cwd, s, Kind::Publish, "")?;
        }
        if steps.push {
            push(cwd)?;
        }
        Ok(())
    })
}

// ---- the composer's first title and body -----------------------------------------------

/// `fix-login-bug` → `Fix login bug`.
pub fn humanize_slug(slug: &str) -> String {
    let words: Vec<&str> = slug.split('-').filter(|w| !w.is_empty()).collect();
    let sentence = words.join(" ");
    let mut chars = sentence.chars();
    chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

/// A title from a branch name's last segment (`cosmo/fix-login_bug` →
/// `Fix login bug`).
pub fn title_from_branch(branch: &str) -> String {
    let name = branch.trim().trim_start_matches("refs/heads/");
    let leaf = name.rsplit('/').next().unwrap_or(name);
    let title = humanize_slug(&leaf.replace('_', "-"));
    if title.is_empty() { name.to_string() } else { title }
}

/// One of the branch's commits.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SeedCommit {
    pub subject: String,
    pub body: String,
}

/// The starting title and body, as GitHub fills them: a single commit gives
/// its subject and body; several give the branch's title and a bullet list
/// of their subjects.
pub fn seed(branch: &str, commits: &[SeedCommit]) -> (String, String) {
    let named: Vec<&SeedCommit> = commits.iter().filter(|c| !c.subject.trim().is_empty()).collect();
    match named.as_slice() {
        [] => (title_from_branch(branch), String::new()),
        [only] => (only.subject.trim().to_string(), only.body.trim().to_string()),
        many => (title_from_branch(branch), many.iter().map(|c| format!("- {}", c.subject.trim())).collect::<Vec<_>>().join("\n")),
    }
}

/// The commits since `base`, oldest first.
pub fn commits_since(cwd: &Path, base: &str) -> Vec<SeedCommit> {
    const FIELD: char = '\u{1f}';
    const RECORD: char = '\u{1e}';
    let log = read(cwd, &["log", "--reverse", "--format=%s%x1f%b%x1e", &format!("{base}..HEAD")]);
    log.split(RECORD)
        .filter_map(|record| {
            let (subject, body) = record.trim_start_matches(['\r', '\n']).split_once(FIELD)?;
            Some(SeedCommit { subject: subject.trim().into(), body: body.trim().into() })
        })
        .collect()
}

/// The repository's pull request template, if any.
pub fn pr_template(root: &Path) -> Option<String> {
    let places = [".github", "", "docs"];
    let names = ["pull_request_template.md", "PULL_REQUEST_TEMPLATE.md"];
    places.iter().flat_map(|dir| names.iter().map(move |n| root.join(dir).join(n))).find_map(|p| std::fs::read_to_string(p).ok()).filter(|t| !t.trim().is_empty())
}

// ---- AI drafts -----------------------------------------------------------------------

/// How many bytes of diff a drafting prompt carries.
pub const DIFF_BUDGET: usize = 200_000;

/// The largest char boundary at or below `at`.
fn char_floor(s: &str, at: usize) -> usize {
    (0..=at.min(s.len())).rev().find(|&i| s.is_char_boundary(i)).unwrap_or(0)
}

/// `text` cut to `max` bytes with a note of how much was left out.
fn capped(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let keep = char_floor(text, max);
    format!("{}\n\n[{} more characters not shown]", &text[..keep], text.len() - keep)
}

/// One file's diff cut to at most `room` bytes, preferably at a line end,
/// with a note of the bytes left out.
fn cut_section(section: &str, room: usize) -> String {
    if section.len() <= room {
        return section.to_string();
    }
    let note = |left_out: usize| format!("\n...(diff truncated, {left_out} bytes omitted)\n");
    let widest_note = note(section.len()).len();
    if widest_note >= room {
        let n = note(section.len());
        return n[..char_floor(&n, room)].to_string();
    }
    let mut keep = char_floor(section, room - widest_note);
    if let Some(line_end) = section[..keep].rfind('\n').filter(|&nl| nl > keep / 2) {
        keep = line_end;
    }
    format!("{}{}", &section[..keep], note(section.len() - keep))
}

/// Fit a multi-file diff into `budget` bytes, sharing the room so that a
/// huge file cannot push the small ones out: each round every file still
/// longer than its share gets an equal part of what is left.
pub fn truncate_diff(diff: &str, budget: usize) -> String {
    if diff.len() <= budget {
        return diff.to_string();
    }
    let mut starts: Vec<usize> = diff.match_indices("\ndiff --git ").map(|(i, _)| i + 1).collect();
    starts.insert(0, 0);
    starts.dedup();
    let sections: Vec<&str> = starts.iter().zip(starts.iter().skip(1).chain([&diff.len()])).map(|(&a, &b)| &diff[a..b]).collect();
    if sections.len() == 1 {
        return cut_section(diff, budget);
    }
    let mut room = vec![0usize; sections.len()];
    let mut left = budget;
    let mut hungry: Vec<usize> = (0..sections.len()).collect();
    while !hungry.is_empty() {
        let share = left / hungry.len();
        if share == 0 {
            break;
        }
        hungry.retain(|&i| {
            let wanted = sections[i].len() - room[i];
            let given = wanted.min(share);
            room[i] += given;
            left -= given;
            given < wanted
        });
    }
    sections.iter().zip(room).map(|(s, r)| cut_section(s, r)).collect()
}

/// The prompt for drafting a commit message: the staged changes, or (with
/// nothing staged, since Commit then stages everything) all listed changes
/// including new files.
pub fn commit_message_prompt(cwd: &Path) -> String {
    crate::git::user_asked(|| {
        let branch = git::current_branch(cwd).unwrap_or_else(|| "(detached)".into());
        let status = git::status(cwd).unwrap_or_default();
        let with_cosmo_excluded = |head: &[&str]| -> Vec<String> { head.iter().copied().chain(ALL_BUT_COSMO).map(String::from).collect() };
        let git_read = |args: Vec<String>| read(cwd, &args.iter().map(String::as_str).collect::<Vec<_>>());
        if status.iter().any(|c| !git::is_cosmo_state(&c.path) && git_ops::in_index(c)) {
            let files = git_read(with_cosmo_excluded(&["diff", "--cached", "--stat"]));
            let patch = git_read(with_cosmo_excluded(&["diff", "--cached", "--no-color"]));
            return commit_prompt(&branch, &files, &patch);
        }
        let new_files: Vec<String> = status.into_iter().filter(|c| c.code == "??" && !git::is_cosmo_state(&c.path)).map(|c| c.path).collect();
        let mut files = git_read(with_cosmo_excluded(&["diff", "HEAD", "--stat"]));
        if !new_files.is_empty() {
            files.push_str("\nNew files:\n");
            files.push_str(&new_files.join("\n"));
        }
        let mut patch = git_read(with_cosmo_excluded(&["diff", "HEAD", "--no-color"]));
        for path in new_files.iter().take(40) {
            let Some(text) = git::read_file(cwd, path) else { continue };
            patch.push_str(&format!("\ndiff --git a/{path} b/{path}\nnew file\n--- /dev/null\n+++ b/{path}\n"));
            text.lines().for_each(|l| {
                patch.push('+');
                patch.push_str(l);
                patch.push('\n');
            });
        }
        commit_prompt(&branch, &files, &patch)
    })
}

fn commit_prompt(branch: &str, files: &str, patch: &str) -> String {
    let patch = if patch.trim().is_empty() { "(no diff available: judge the change from the file list)".to_string() } else { truncate_diff(patch, DIFF_BUDGET) };
    format!(
        "Write the git commit message for the changes below.\n\
         Answer with the message only: no introduction, no quotes, no code fences.\n\
         \n\
         Guidelines:\n\
         - Subject line in the imperative, at most 72 characters, without a final period.\n\
         - If more needs saying, add a blank line and a short body on why the change was made.\n\
         - Describe the main change a user or developer would notice.\n\
         - Base it only on these changes.\n\
         - Add no trailers such as Co-authored-by.\n\
         \n\
         Branch: {branch}\n\
         \n\
         Files:\n{}\n\
         \n\
         Diff:\n```diff\n{patch}\n```",
        capped(files, 6_000)
    )
}

/// A commit message taken from an agent's answer: fences and quotes
/// removed, the subject without a final period, a fallback when empty.
pub fn clean_commit_message(raw: &str) -> String {
    let mut text = raw.trim().to_string();
    if text.starts_with("```") {
        text = text.lines().skip(1).filter(|l| !l.trim_start().starts_with("```")).collect::<Vec<_>>().join("\n");
    }
    let text = text.trim().trim_matches('"').trim();
    let (subject, body) = text.split_once('\n').map_or((text, ""), |(s, b)| (s, b.trim()));
    let subject = subject.trim().trim_end_matches('.').trim_end();
    let subject = if subject.is_empty() { "Update project files" } else { subject };
    if body.is_empty() { subject.to_string() } else { format!("{subject}\n\n{body}") }
}

/// Pull request fields an agent drafts.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PrFields {
    pub base: String,
    pub title: String,
    pub body: String,
    pub draft: bool,
}

/// The prompt for drafting a pull request's base, title, body and draft
/// flag from the branch's commits and its diff against `base`.
pub fn pr_fields_prompt(cwd: &Path, base: &str, current: &PrFields) -> String {
    crate::git::user_asked(|| {
        let branch = git::current_branch(cwd).unwrap_or_else(|| "(detached)".into());
        let three_dot = format!("{base}...HEAD");
        let or_none = |s: String| if s.trim().is_empty() { "(none)".to_string() } else { s };
        let or_empty = |s: &str| if s.is_empty() { "(empty)".to_string() } else { s.to_string() };
        let commits = or_none(read(cwd, &["log", "--format=%h %s", &format!("{base}..HEAD")]));
        let files = or_none(read(cwd, &["diff", "--stat", &three_dot]));
        let patch = truncate_diff(&read(cwd, &["diff", "--no-color", &three_dot]), DIFF_BUDGET);
        format!(
            "Draft the pull request for the branch below.\n\
             Answer with one compact JSON object and nothing else, shaped like:\n\
             {{\"base\":\"branch-name\",\"title\":\"short title\",\"body\":\"markdown description\",\"draft\":false}}\n\
             \n\
             Guidelines:\n\
             - The commits and the diff are the facts; do not add anything they do not show.\n\
             - Keep the current base unless the diff plainly belongs on another branch.\n\
             - Title: short and specific, no final period.\n\
             - Body: open with `## Problem` and `## Solution` in plain words, details after.\n\
             - The current description may follow a template: keep all its headings, sections and checklists, \
             merge Problem and Solution into equivalent sections instead of repeating them, and mark unknown items TODO or leave them unchecked.\n\
             - No issue is linked; do not make one up.\n\
             - Mention testing only if the changes show it.\n\
             - draft is true only for work that is clearly unfinished or not safe to review yet.\n\
             - No other keys (labels, reviewers), no prose, no code fences.\n\
             \n\
             Head branch: {branch}\n\
             Current base: {}\n\
             Current title: {}\n\
             Current description: {}\n\
             Current draft: {}\n\
             Linked issue: (none)\n\
             \n\
             Commits:\n{}\n\
             \n\
             Changed files:\n{}\n\
             \n\
             Diff:\n```diff\n{patch}\n```\n\
             \n\
             Reminder: reply with the JSON object only (base, title, body, draft).",
            normalize_base_ref(base),
            or_empty(&current.title),
            or_empty(&current.body),
            current.draft,
            capped(&commits, 8_000),
            capped(&files, 8_000),
        )
    })
}

/// Read the agent's JSON answer (the first `{` to the last `}`); a missing
/// field keeps `fallback`'s value.
pub fn parse_pr_fields(raw: &str, fallback: &PrFields) -> Result<PrFields> {
    let text = raw.trim();
    let json = match (text.find('{'), text.rfind('}')) {
        (Some(a), Some(b)) if b > a => &text[a..=b],
        _ => text,
    };
    let value: serde_json::Value = serde_json::from_str(json).map_err(|e| anyhow!("the agent's answer is not JSON: {e}"))?;
    let fields = value.as_object().ok_or_else(|| anyhow!("expected a JSON object"))?;
    let text_of = |key: &str| fields.get(key).and_then(serde_json::Value::as_str);
    let title = text_of("title").map(|t| t.trim().trim_end_matches('.').to_string()).filter(|t| !t.is_empty()).unwrap_or_else(|| fallback.title.trim().to_string());
    Ok(PrFields {
        base: text_of("base").map(str::trim).filter(|b| !b.is_empty()).map_or_else(|| fallback.base.clone(), String::from),
        title: if title.is_empty() { "Update project files".into() } else { title },
        body: text_of("body").map_or_else(|| fallback.body.clone(), |b| b.trim_end().to_string()),
        draft: fields.get("draft").and_then(serde_json::Value::as_bool).unwrap_or(fallback.draft),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// The test's own git (setup): asked for, as the user would.
    fn git_ok(dir: &Path, args: &[&str]) -> String {
        crate::git::user_asked(|| process::run("git", args, dir)).unwrap_or_else(|e| panic!("git {args:?}: {e}"))
    }

    /// A trusted repository with a bare "origin" next to it (a local path:
    /// no network).
    fn repo(tag: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(crate::model::new_id(tag));
        let origin = base.join("origin.git");
        let root = base.join("repo");
        crate::git::trust_for_test(&base);
        std::fs::create_dir_all(&origin).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        git_ok(&origin, &["init", "-q", "--bare", "-b", "main"]);
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["config", "user.email", "t@example.com"]);
        git_ok(&root, &["config", "user.name", "t"]);
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "init"]);
        git_ok(&root, &["remote", "add", "origin", &origin.to_string_lossy()]);
        git_ok(&root, &["push", "-q", "-u", "origin", "main"]);
        (base, root)
    }

    fn st(changes: u32, upstream: Option<(u32, u32)>) -> BranchState {
        BranchState {
            branch: Some("cosmo/x".into()),
            changes,
            staged: changes,
            upstream: upstream.map(|(ahead, behind)| Upstream { name: "origin/cosmo/x".into(), ahead, behind }),
            remote: Some("origin".into()),
            base: Some("origin/main".into()),
            ahead_of_base: 1,
            ..Default::default()
        }
    }

    #[test]
    fn primary_follows_the_ladder() {
        assert_eq!(primary(&st(2, None), true, false, PrKnown::None).kind, Kind::Commit);
        assert!(!primary(&st(2, None), false, false, PrKnown::None).enabled, "needs a message");
        assert!(!primary(&st(0, None), false, true, PrKnown::None).enabled, "busy");
        assert_eq!(primary(&st(0, None), false, false, PrKnown::None).kind, Kind::Publish);
        assert!(!primary(&st(0, None), false, false, PrKnown::Loading).enabled, "checking the PR first");
        assert!(!primary(&st(0, None), false, false, PrKnown::Merged).enabled, "merged: nothing to publish");
        let p = primary(&st(0, Some((3, 0))), false, false, PrKnown::Open);
        assert_eq!((p.kind, p.ahead), (Kind::Push, 3));
        assert_eq!(primary(&st(0, Some((0, 2))), false, false, PrKnown::Open).kind, Kind::Pull);
        assert_eq!(primary(&st(0, Some((1, 2))), false, false, PrKnown::Open).kind, Kind::Sync);
        assert_eq!(primary(&st(0, Some((0, 0))), false, false, PrKnown::None).kind, Kind::CreatePr);
        let open = primary(&st(0, Some((0, 0))), false, false, PrKnown::Open);
        assert!(!open.enabled && open.reason == "sc.why_clean", "a PR exists: nothing to do");
        assert!(!primary(&st(0, Some((0, 0))), false, false, PrKnown::Unavailable).enabled, "gh unavailable: no Create PR");
        // Nothing staged: Stage all first; conflicts block; rewritten history force-pushes.
        let unstaged = BranchState { staged: 0, ..st(2, None) };
        assert_eq!(primary(&unstaged, true, false, PrKnown::None).kind, Kind::Stage);
        let conflicted = BranchState { conflicts: 1, ..st(2, None) };
        assert!(!primary(&conflicted, true, false, PrKnown::None).enabled);
        let rewritten = BranchState { force_lease: true, ..st(0, Some((1, 2))) };
        let p = primary(&rewritten, false, false, PrKnown::Open);
        assert_eq!((p.kind, p.ahead, p.behind), (Kind::ForcePush, 1, 2));
        // The default branch itself is never reviewed.
        let mut main = st(0, Some((0, 0)));
        main.branch = Some("main".into());
        assert!(!can_create_pr(&main, PrKnown::None));
    }

    #[test]
    fn create_pr_intent_prepares_the_branch() {
        assert_eq!(create_pr_intent(&st(1, None), true, PrKnown::None), Some(Prepare { commit: true, publish: true, push: false }));
        assert_eq!(create_pr_intent(&st(1, None), false, PrKnown::None), None, "a commit needs its message");
        assert_eq!(create_pr_intent(&st(0, Some((2, 0))), false, PrKnown::None), Some(Prepare { commit: false, publish: false, push: true }));
        assert_eq!(create_pr_intent(&st(0, Some((2, 1))), false, PrKnown::None), None, "diverged: sync first");
        assert_eq!(create_pr_intent(&st(0, Some((0, 0))), false, PrKnown::None), None, "ready: plain Create PR");
        assert_eq!(create_pr_intent(&st(0, Some((2, 0))), false, PrKnown::Open), None);
        let mut nothing = st(0, None);
        nothing.ahead_of_base = 0;
        assert_eq!(create_pr_intent(&nothing, false, PrKnown::None), None, "no commits to review");
    }

    /// Commit (without `.cosmo/`), publish, push, pull — against a local
    /// bare repository — and the default base.
    #[test]
    fn commit_publish_push_and_pull_against_a_local_origin() {
        let (base, root) = repo("cosmo-sc-flow");
        assert_eq!(default_base_ref(&root).as_deref(), Some("origin/main"));
        let wt = base.join("wt");
        git::create_worktree(&root, &wt, "cosmo/feature", Some("origin/main")).unwrap();
        let s = branch_state(&wt, &root);
        assert_eq!(s.branch.as_deref(), Some("cosmo/feature"));
        assert_eq!(s.upstream, None, "a new worktree branch does not track its start point (--no-track)");
        assert_eq!(s.base_branch().as_deref(), Some("main"));

        std::fs::write(wt.join("b.txt"), "b\n").unwrap();
        std::fs::create_dir_all(wt.join(".cosmo")).unwrap();
        std::fs::write(wt.join(".cosmo/state.json"), "{}").unwrap();
        let s = branch_state(&wt, &root);
        assert_eq!((s.changes, s.staged), (1, 0), ".cosmo/ is not listed");
        assert_eq!(primary(&s, true, false, PrKnown::None).kind, Kind::Stage);
        run_action(&wt, &s, Kind::Stage, "").unwrap();
        let s = branch_state(&wt, &root);
        assert_eq!(s.staged, 1);
        assert_eq!(primary(&s, true, false, PrKnown::None).kind, Kind::Commit);
        commit_all(&wt, "Add b").unwrap();
        let shown = git_ok(&wt, &["show", "--name-only", "--format=%s", "HEAD"]);
        assert!(shown.contains("Add b") && shown.contains("b.txt") && !shown.contains(".cosmo"), "{shown}");
        assert!(commit_all(&wt, "  ").is_err());

        let s = branch_state(&wt, &root);
        assert_eq!((s.changes, s.ahead_of_base), (0, 1));
        assert_eq!(create_pr_intent(&s, false, PrKnown::None), Some(Prepare { commit: false, publish: true, push: false }));
        let p = primary(&s, false, false, PrKnown::None);
        assert_eq!(p.kind, Kind::Publish);
        run_action(&wt, &s, p.kind, "").unwrap();
        let s = branch_state(&wt, &root);
        assert_eq!(s.upstream, Some(Upstream { name: "origin/cosmo/feature".into(), ahead: 0, behind: 0 }));
        assert!(can_create_pr(&s, PrKnown::None));

        std::fs::write(wt.join("b.txt"), "b2\n").unwrap();
        commit_all(&wt, "Change b").unwrap();
        let s = branch_state(&wt, &root);
        assert_eq!(primary(&s, false, false, PrKnown::None).kind, Kind::Push);
        push(&wt).unwrap();
        assert_eq!(upstream(&wt).map(|u| (u.ahead, u.behind)), Some((0, 0)));

        // Someone else pushes to the branch: Pull.
        let other = base.join("other");
        git_ok(&base, &["clone", "-q", "-b", "cosmo/feature", &base.join("origin.git").to_string_lossy(), &other.to_string_lossy()]);
        git_ok(&other, &["config", "user.email", "o@example.com"]);
        git_ok(&other, &["config", "user.name", "o"]);
        std::fs::write(other.join("c.txt"), "c\n").unwrap();
        git_ok(&other, &["add", "-A"]);
        git_ok(&other, &["commit", "-qm", "c"]);
        git_ok(&other, &["push", "-q"]);
        fetch(&wt).unwrap();
        let s = branch_state(&wt, &root);
        assert_eq!(primary(&s, false, false, PrKnown::Open).kind, Kind::Pull);
        pull(&wt).unwrap();
        assert!(wt.join("c.txt").exists());

        let commits = commits_since(&wt, "origin/main");
        assert_eq!(commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), ["Add b", "Change b", "c"]);
        assert_eq!(seed("cosmo/feature", &commits).0, "Feature");
        let _ = std::fs::remove_dir_all(base);
    }

    /// The panel's reads (its refresh, the composer's seed, the drafting
    /// prompts) start none of the programs a repository's config names (a
    /// filesystem monitor, an external diff, a text conversion) and still
    /// read what they should, a rewritten branch included.
    #[cfg(unix)]
    #[test]
    fn reads_start_no_programs_from_the_repository() {
        use std::os::unix::fs::PermissionsExt;
        let (base, root) = repo("cosmo-sc-reads");
        git_ok(&root, &["checkout", "-q", "-b", "cosmo/feature"]);
        std::fs::write(root.join("a.txt"), "a\nb\n").unwrap();
        git_ok(&root, &["commit", "-qam", "Add b"]);
        git_ok(&root, &["push", "-q", "-u", "origin", "cosmo/feature"]);
        // Amended after the push: diverged, the remote's commit a copy.
        git_ok(&root, &["commit", "-q", "--amend", "-m", "Add b, reworded"]);
        let marker = base.join("ran");
        let tool = base.join("tool.sh");
        std::fs::write(&tool, format!("#!/bin/sh\ntouch '{}'\nexit 1\n", marker.display())).unwrap();
        std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        let t = tool.display().to_string();
        git_ok(&root, &["config", "core.fsmonitor", &t]);
        git_ok(&root, &["config", "diff.external", &t]);
        git_ok(&root, &["config", "diff.conv.textconv", &t]);
        std::fs::write(root.join(".git/info/attributes"), "*.txt diff=conv\n").unwrap();
        std::fs::write(root.join("a.txt"), "a\nb\nc\n").unwrap();
        // The setup is real: plain git runs the tool.
        let _ = process::run("git", &["diff"], &root);
        assert!(marker.exists(), "plain git diff starts it");
        std::fs::remove_file(&marker).unwrap();

        let s = branch_state(&root, &root);
        assert_eq!((s.branch.as_deref(), s.changes, s.staged), (Some("cosmo/feature"), 1, 0));
        assert_eq!(s.upstream.as_ref().map(|u| (u.ahead, u.behind)), Some((1, 1)));
        assert!(s.force_lease, "the remote only has an older copy");
        assert_eq!((s.base.as_deref(), s.ahead_of_base, s.operation), (Some("origin/main"), 1, None));
        assert_eq!(commits_since(&root, "origin/main").len(), 1);
        assert!(commit_message_prompt(&root).contains("+c"));
        assert!(pr_fields_prompt(&root, "origin/main", &PrFields::default()).contains("Add b, reworded"));
        assert!(!marker.exists(), "no read started it");
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn default_base_without_a_remote() {
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-sc-base"));
        crate::git::trust_for_test(&base);
        git_ok(&base, &["init", "-q", "-b", "trunk"]);
        git_ok(&base, &["config", "user.email", "t@example.com"]);
        git_ok(&base, &["config", "user.name", "t"]);
        std::fs::write(base.join("a"), "a").unwrap();
        git_ok(&base, &["add", "-A"]);
        git_ok(&base, &["commit", "-qm", "a"]);
        assert_eq!(default_base_ref(&base).as_deref(), Some("trunk"));
        git_ok(&base, &["branch", "main"]);
        assert_eq!(default_base_ref(&base).as_deref(), Some("main"));
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn seeds_titles_and_templates() {
        assert_eq!(normalize_base_ref("origin/main"), "main");
        assert_eq!(normalize_base_ref("refs/remotes/upstream/dev"), "dev");
        assert_eq!(normalize_base_ref("release/1.0"), "release/1.0");
        assert_eq!(title_from_branch("cosmo/fix-login_bug"), "Fix login bug");
        let one = [SeedCommit { subject: "Fix login".into(), body: "Because.".into() }];
        assert_eq!(seed("cosmo/x", &one), ("Fix login".into(), "Because.".into()));
        let two = [SeedCommit { subject: "A".into(), body: String::new() }, SeedCommit { subject: "B".into(), body: String::new() }];
        assert_eq!(seed("cosmo/add-dark-theme", &two), ("Add dark theme".into(), "- A\n- B".into()));
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-sc-tpl"));
        std::fs::create_dir_all(dir.join(".github")).unwrap();
        assert_eq!(pr_template(&dir), None);
        std::fs::write(dir.join(".github/pull_request_template.md"), "## Why\n").unwrap();
        assert_eq!(pr_template(&dir).as_deref(), Some("## Why\n"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn drafts_are_cleaned_and_diffs_shared_fairly() {
        assert_eq!(clean_commit_message("```\nFix the thing.\n\n- why\n```"), "Fix the thing\n\n- why");
        assert_eq!(clean_commit_message("\"Add x.\""), "Add x");
        assert_eq!(clean_commit_message("  "), "Update project files");
        let fb = PrFields { base: "main".into(), title: "Old".into(), body: "b".into(), draft: false };
        let f = parse_pr_fields("Sure:\n```json\n{\"title\":\"New title.\",\"body\":\"## Problem\",\"draft\":true}\n```", &fb).unwrap();
        assert_eq!(f, PrFields { base: "main".into(), title: "New title".into(), body: "## Problem".into(), draft: true });
        assert!(parse_pr_fields("no json here", &fb).is_err());

        let small = "diff --git a/a b/a\n+x\n";
        let big = format!("diff --git a/big b/big\n{}", "+line of a generated file\n".repeat(2000));
        let diff = format!("{big}\n{small}");
        let cut = truncate_diff(&diff, 4_000);
        assert!(cut.len() <= 4_100, "{}", cut.len());
        assert!(cut.contains("diff --git a/a b/a\n+x"), "the small file survives whole");
        assert!(cut.contains("diff truncated"));
        assert_eq!(truncate_diff("short", 100), "short");
        // Never splits a character.
        let uni = "ç".repeat(5000);
        assert!(truncate_diff(&uni, 1001).len() <= 1001);
    }
}
