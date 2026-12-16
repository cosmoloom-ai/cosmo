//! Source Control's git operations other than the commit / push / pull
//! request flow of [`crate::source_control`]: staging and discarding,
//! paused merges / rebases / cherry-picks / reverts, the branch picker,
//! the graph's commit actions, "the remote only has older copies of my
//! commits" (force push with lease), and the branch's line totals split
//! into source, tests and generated files.
//!
//! Everything here runs `git` and blocks: call it off the UI thread.

use crate::git::{self, FileChange};
use crate::process;
use anyhow::{Result, anyhow, bail};
use std::path::{Component, Path};
use std::sync::atomic::AtomicBool;
use std::time::Duration;

/// Longest a local write may take (repository hooks included).
pub const LOCAL_LIMIT: Duration = Duration::from_secs(600);
const READ_LIMIT: Duration = Duration::from_secs(30);

/// One git invocation's settings: no prompts, no editors, raw UTF-8 paths.
pub(crate) struct GitCmd<'a> {
    dir: &'a Path,
    limit: Duration,
    /// Report only git's telling line instead of (clipped) full output.
    brief: bool,
    /// Stop git (and what it started) as soon as this is set.
    cancel: Option<&'a AtomicBool>,
}

impl<'a> GitCmd<'a> {
    pub(crate) fn new(dir: &'a Path, limit: Duration) -> Self {
        GitCmd { dir, limit, brief: false, cancel: None }
    }

    pub(crate) fn brief(mut self) -> Self {
        self.brief = true;
        self
    }

    /// End the command early once `flag` is set (a job's Cancel).
    pub(crate) fn cancel_on(mut self, flag: &'a AtomicBool) -> Self {
        self.cancel = Some(flag);
        self
    }

    pub(crate) fn run(&self, args: &[&str]) -> Result<String> {
        const QUIET: &[(&str, &str)] = &[("GIT_TERMINAL_PROMPT", "0"), ("GIT_MERGE_AUTOEDIT", "no"), ("GIT_EDITOR", "true"), ("GIT_SEQUENCE_EDITOR", "true")];
        let argv: Vec<&str> = ["-c", "core.quotepath=false"].into_iter().chain(args.iter().copied()).collect();
        let ran = match self.cancel {
            Some(flag) => process::run_cancellable("git", &argv, self.dir, QUIET, self.limit, flag),
            None => process::run_limited("git", &argv, self.dir, QUIET, self.limit),
        };
        ran.map_err(|e| {
            let text = e.to_string();
            anyhow!("{}", if self.brief { telling_line(&text) } else { crate::session::clip(text.trim(), 2000) })
        })
    }

    pub(crate) fn succeeds(&self, args: &[&str]) -> bool {
        self.run(args).is_ok()
    }
}

/// The line that says what went wrong: git's `fatal:` / `error:` / `! `
/// line, else the first one.
pub(crate) fn telling_line(text: &str) -> String {
    let mut lines = text.lines().map(str::trim).filter(|l| !l.is_empty());
    let first = lines.clone().next().unwrap_or_default();
    let telling = lines.find(|l| ["fatal:", "error:", "! "].iter().any(|p| l.starts_with(p))).unwrap_or(first);
    crate::session::clip(telling, 240)
}

fn run(cwd: &Path, args: &[&str]) -> Result<String> {
    GitCmd::new(cwd, LOCAL_LIMIT).run(args)
}

/// A read Cosmo makes on its own (to show the panel), not one the user
/// asked for: none of the programs a repository's config can name run
/// ([`git::read_args`]).
fn read(cwd: &Path, args: &[&str]) -> String {
    git::read_within(cwd, args, READ_LIMIT).unwrap_or_default()
}

fn lines_of(text: &str) -> impl Iterator<Item = String> + '_ {
    text.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from)
}

/// A path from the panel, only if it stays inside the checkout.
fn safe_rel(path: &str) -> Result<&str> {
    let escapes = Path::new(path).components().any(|c| matches!(c, Component::ParentDir | Component::RootDir | Component::Prefix(_)));
    if path.trim().is_empty() || Path::new(path).is_absolute() || escapes {
        bail!("{path} is outside the worktree");
    }
    Ok(path)
}

/// A revision argument that cannot be read as an option.
fn safe_rev(rev: &str) -> Result<&str> {
    let rev = rev.trim();
    if rev.is_empty() || rev.starts_with('-') || rev.contains(char::is_whitespace) {
        bail!("invalid revision");
    }
    Ok(rev)
}

// ---- the panel's file groups -----------------------------------------------------

/// Unmerged porcelain codes.
const UNMERGED: [&str; 7] = ["DD", "AU", "UD", "UA", "DU", "AA", "UU"];

pub fn is_conflict(code: &str) -> bool {
    UNMERGED.contains(&code)
}

/// Listed under "Staged Changes".
pub fn in_index(c: &FileChange) -> bool {
    c.staged() && !is_conflict(&c.code)
}

/// Listed under "Changes" (untracked files too).
pub fn in_worktree(c: &FileChange) -> bool {
    c.code.as_bytes().get(1).is_some_and(|y| *y != b' ') && !is_conflict(&c.code)
}

/// A conflict's kind in words.
pub fn conflict_label(code: &str) -> &'static str {
    const KINDS: [(&str, &str); 7] = [
        ("UU", "Both modified"),
        ("AA", "Both added"),
        ("DD", "Both deleted"),
        ("AU", "Added by us"),
        ("UA", "Added by them"),
        ("DU", "Deleted by us"),
        ("UD", "Deleted by them"),
    ];
    KINDS.iter().find(|(c, _)| *c == code).map_or("Conflict", |(_, label)| label)
}

// ---- staging --------------------------------------------------------------------

/// `git <verb…> -- <paths>` with literal paths, each checked first.
fn on_paths(cwd: &Path, verb: &[&str], paths: &[String]) -> Result<()> {
    if paths.is_empty() {
        return Ok(());
    }
    let checked = paths.iter().map(|p| safe_rel(p)).collect::<Result<Vec<_>>>()?;
    let args: Vec<&str> = ["--literal-pathspecs"].into_iter().chain(verb.iter().copied()).chain(["--"]).chain(checked).collect();
    run(cwd, &args).map(drop)
}

/// Stage files, deletions included.
pub fn stage(cwd: &Path, paths: &[String]) -> Result<()> {
    crate::git::user_asked(|| on_paths(cwd, &["add", "-A"], paths))
}

/// Stage every change but Cosmo's own `.cosmo/` folder.
pub fn stage_all(cwd: &Path) -> Result<()> {
    crate::git::user_asked(|| run(cwd, &["add", "-A", "--", ".", ":(exclude).cosmo"]).map(drop))
}

/// Take files out of the index, keeping their edits (an unborn HEAD counts
/// as an empty tree).
pub fn unstage(cwd: &Path, paths: &[String]) -> Result<()> {
    crate::git::user_asked(|| on_paths(cwd, &["reset", "-q"], paths))
}

pub fn unstage_all(cwd: &Path) -> Result<()> {
    crate::git::user_asked(|| run(cwd, &["reset", "-q"]).map(drop))
}

/// Drop a file's working-tree changes: a tracked file returns to its staged
/// or committed content, an untracked one is removed. The index is untouched.
/// An untracked repository of its own (a folder with a `.git`) is refused,
/// and one deeper inside an untracked folder is kept: deleting it would
/// take its whole history, which no discard should do.
pub fn discard(cwd: &Path, path: &str) -> Result<()> {
    crate::git::user_asked(|| {
        let path = safe_rel(path)?;
        let tracked = !read(cwd, &["--literal-pathspecs", "ls-files", "--", path]).trim().is_empty();
        if !tracked && cwd.join(path).join(".git").symlink_metadata().is_ok() {
            bail!("{path} is a separate Git repository; delete it yourself if you mean to");
        }
        // A single `-f`: git skips nested repositories unless forced twice.
        let verb: &[&str] = if tracked { &["restore", "--worktree"] } else { &["clean", "-fdx"] };
        on_paths(cwd, verb, &[path.to_string()])
    })
}

// ---- amending ------------------------------------------------------------------

/// HEAD is already part of the upstream (amending would rewrite it).
pub fn head_pushed(cwd: &Path) -> bool {
    let upstream = read(cwd, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
    let upstream = upstream.trim();
    !upstream.is_empty() && git::read_within(cwd, &["merge-base", "--is-ancestor", "HEAD", upstream], READ_LIMIT).is_ok()
}

/// The last commit's message.
pub fn head_message(cwd: &Path) -> String {
    read(cwd, &["log", "-1", "--format=%B"]).trim().to_string()
}

// ---- rewritten history -----------------------------------------------------------

/// The commits only the upstream has are all copies of commits we have
/// (after a rebase or amend): `--cherry-mark` marks those `=`.
pub fn behind_patch_equivalent(cwd: &Path) -> bool {
    parse_cherry_marks(&read(cwd, &["log", "--no-color", "--format=%m %H", "--cherry-mark", "--right-only", "HEAD...@{u}", "--"]))
}

/// Some lines, and every one marked `=`.
pub fn parse_cherry_marks(text: &str) -> bool {
    let mut marks = text.lines().map(str::trim).filter(|l| !l.is_empty()).peekable();
    marks.peek().is_some() && marks.all(|l| l.starts_with('='))
}

/// Push over the rewritten copies; a stale view of the remote aborts
/// rather than dropping someone else's commits.
pub fn force_push_with_lease(cwd: &Path) -> Result<()> {
    crate::git::user_asked(|| GitCmd::new(cwd, crate::source_control::NET_LIMIT).run(&["push", "--force-with-lease"]).map(drop))
}

// ---- paused operations -------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

impl Operation {
    /// The git command's name.
    pub fn label(self) -> &'static str {
        match self {
            Operation::Merge => "merge",
            Operation::Rebase => "rebase",
            Operation::CherryPick => "cherry-pick",
            Operation::Revert => "revert",
        }
    }

    /// i18n key of the name shown in the conflict row.
    pub fn key(self) -> &'static str {
        match self {
            Operation::Merge => "sc.op_merge",
            Operation::Rebase => "sc.op_rebase",
            Operation::CherryPick => "sc.op_cherry_pick",
            Operation::Revert => "sc.op_revert",
        }
    }

    pub fn continue_command(self) -> &'static str {
        match self {
            Operation::Merge => "git merge --continue",
            Operation::Rebase => "git rebase --continue",
            Operation::CherryPick => "git cherry-pick --continue",
            Operation::Revert => "git revert --continue",
        }
    }

    /// Only rebases and cherry-picks can skip the current commit.
    pub fn skip_command(self) -> Option<&'static str> {
        match self {
            Operation::Rebase => Some("git rebase --skip"),
            Operation::CherryPick => Some("git cherry-pick --skip"),
            Operation::Merge | Operation::Revert => None,
        }
    }
}

/// This checkout's git directory (worktrees have their own).
pub fn git_dir(cwd: &Path) -> Option<std::path::PathBuf> {
    let dir = read(cwd, &["rev-parse", "--absolute-git-dir"]);
    Some(dir.trim()).filter(|d| !d.is_empty()).map(Into::into)
}

pub fn operation(cwd: &Path) -> Option<Operation> {
    operation_in(&git_dir(cwd)?)
}

/// The paused operation as the git directory's state files show it. A
/// paused `git am` (`rebase-apply/applying`) is not one of them.
pub fn operation_in(dir: &Path) -> Option<Operation> {
    let has = |name: &str| dir.join(name).exists();
    if has("MERGE_HEAD") {
        Some(Operation::Merge)
    } else if has("rebase-merge") || (has("rebase-apply") && !has("rebase-apply/applying")) {
        Some(Operation::Rebase)
    } else if has("rebase-apply") {
        None
    } else if has("CHERRY_PICK_HEAD") {
        Some(Operation::CherryPick)
    } else if has("REVERT_HEAD") {
        Some(Operation::Revert)
    } else {
        None
    }
}

/// Continue; a merge is committed with the message git prepared.
pub fn continue_operation(cwd: &Path, op: Operation) -> Result<()> {
    crate::git::user_asked(|| {
        match op {
            Operation::Merge => run(cwd, &["commit", "--no-edit", "--cleanup=strip"]),
            other => run(cwd, &[other.label(), "--continue"]),
        }
        .map(drop)
    })
}

pub fn abort_operation(cwd: &Path, op: Operation) -> Result<()> {
    crate::git::user_asked(|| run(cwd, &[op.label(), "--abort"]).map(drop))
}

// ---- branches ------------------------------------------------------------------------

fn refs_newest_first(cwd: &Path, namespace: &str) -> Vec<String> {
    lines_of(&read(cwd, &["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", namespace])).collect()
}

/// Local branches, most recently committed first.
pub fn local_branches(cwd: &Path) -> Vec<String> {
    refs_newest_first(cwd, "refs/heads")
}

/// Remote-tracking branches (`origin/x`), symbolic `*/HEAD` left out.
pub fn remote_branches(cwd: &Path) -> Vec<String> {
    refs_newest_first(cwd, "refs/remotes").into_iter().filter(|b| b.contains('/') && !b.ends_with("/HEAD")).collect()
}

/// Whether git accepts `name` for a new branch.
pub fn valid_branch_name(cwd: &Path, name: &str) -> bool {
    crate::git::user_asked(|| {
        let name = name.trim();
        !name.is_empty() && !name.starts_with('-') && GitCmd::new(cwd, Duration::from_secs(10)).succeeds(&["check-ref-format", "--branch", name])
    })
}

/// Switch to a local branch, or to a remote one through its local branch
/// (created to track it when missing). Git refuses if local changes would
/// be lost.
pub fn switch_branch(cwd: &Path, name: &str) -> Result<()> {
    crate::git::user_asked(|| {
        let name = name.trim();
        if name.starts_with('-') {
            bail!("invalid branch name");
        }
        let locals = local_branches(cwd);
        if locals.iter().any(|b| b == name) {
            return run(cwd, &["switch", name]).map(drop);
        }
        let Some((_, short)) = name.split_once('/').filter(|_| remote_branches(cwd).iter().any(|b| b == name)) else {
            bail!("no branch named {name}");
        };
        let args: &[&str] = if locals.iter().any(|b| b == short) { &["switch", short] } else { &["switch", "--track", name] };
        run(cwd, args).map(drop)
    })
}

/// A new branch at HEAD, switched to (local changes come along).
pub fn create_branch(cwd: &Path, name: &str) -> Result<()> {
    crate::git::user_asked(|| {
        let name = name.trim();
        if !valid_branch_name(cwd, name) {
            bail!("{name} is not a valid branch name");
        }
        run(cwd, &["switch", "-c", name]).map(drop)
    })
}

// ---- commit graph actions ---------------------------------------------------------------

/// Check out a local branch, or any other revision detached.
pub fn checkout(cwd: &Path, rev: &str) -> Result<()> {
    crate::git::user_asked(|| {
        let rev = safe_rev(rev)?;
        let args: &[&str] = if local_branches(cwd).iter().any(|b| b == rev) { &["switch", rev] } else { &["switch", "--detach", rev] };
        run(cwd, args).map(drop)
    })
}

/// Apply a commit onto HEAD; a conflict leaves the cherry-pick paused.
pub fn cherry_pick(cwd: &Path, hash: &str) -> Result<()> {
    crate::git::user_asked(|| run(cwd, &["cherry-pick", safe_rev(hash)?]).map(drop))
}

/// Commit the inverse of a commit with git's own message.
pub fn revert(cwd: &Path, hash: &str) -> Result<()> {
    crate::git::user_asked(|| run(cwd, &["revert", "--no-edit", safe_rev(hash)?]).map(drop))
}

// ---- line totals ---------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Lines {
    pub added: u32,
    pub removed: u32,
}

impl Lines {
    fn add(&mut self, added: u32, removed: u32) {
        self.added += added;
        self.removed += removed;
    }
}

/// A branch's changes since its fork point, with the test and generated
/// shares.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LineTotals {
    pub total: Lines,
    pub tests: Lines,
    pub generated: Lines,
}

impl LineTotals {
    /// What is neither test nor generated.
    pub fn source(&self) -> Lines {
        let less = |all: u32, a: u32, b: u32| all.saturating_sub(a + b);
        Lines { added: less(self.total.added, self.tests.added, self.generated.added), removed: less(self.total.removed, self.tests.removed, self.generated.removed) }
    }
}

/// Folders whose content is produced by tools.
const GENERATED_DIRS: &[&str] = &["__generated__", "__pycache__", ".next", ".nuxt", "coverage", "dist", "generated", "node_modules", "vendor"];
/// Dependency lock files.
const LOCK_FILES: &[&str] = &[
    "bun.lock", "bun.lockb", "cargo.lock", "composer.lock", "flake.lock", "gemfile.lock", "go.sum", "gradle.lockfile", "mix.lock", "npm-shrinkwrap.json", "package-lock.json",
    "packages.lock.json", "pipfile.lock", "pnpm-lock.yaml", "poetry.lock", "pubspec.lock", "uv.lock", "yarn.lock",
];
const GENERATED_ENDINGS: &[&str] = &[".snap", ".min.js", ".min.css", ".min.mjs", ".js.map", ".css.map", ".mjs.map", ".g.dart", ".freezed.dart"];
const TEST_DIRS: &[&str] = &["__mocks__", "__snapshots__", "__tests__", "cypress", "e2e", "spec", "test", "tests", "testdata"];
/// Languages whose test classes end in `Test`, `Tests` or `Spec`.
const CLASS_TEST_LANGS: &[&str] = &["java", "kt", "kts", "scala", "groovy", "cs", "swift", "php", "rb"];

/// A path as its folders and the file name's dot-separated parts.
struct PathParts<'a> {
    dirs: Vec<&'a str>,
    name: &'a str,
    dots: Vec<&'a str>,
}

impl<'a> PathParts<'a> {
    fn of(path: &'a str) -> Self {
        let mut segments: Vec<&str> = path.split(['/', '\\']).collect();
        let name = segments.pop().unwrap_or_default();
        PathParts { dirs: segments, name, dots: name.split('.').collect() }
    }

    fn in_dir(&self, names: &[&str]) -> bool {
        self.dirs.iter().any(|d| names.iter().any(|n| d.eq_ignore_ascii_case(n)))
    }

    /// The part right before the last extension (`x.test.ts` → `test`).
    fn before_ext(&self) -> Option<&'a str> {
        (self.dots.len() >= 2).then(|| self.dots[self.dots.len() - 2])
    }
}

/// Lock files, build output, snapshots and generated code, judged by path.
pub fn is_generated_path(path: &str) -> bool {
    let p = PathParts::of(path);
    let name = p.name.to_ascii_lowercase();
    let stem = p.before_ext().map(str::to_ascii_lowercase).unwrap_or_default();
    let named_middle = p.dots.len() >= 3 && matches!(stem.as_str(), "generated" | "designer" | "gen");
    let suffixed = p.dots.len() >= 2 && (stem.ends_with("_generated") || stem.ends_with("_gen"));
    // Protocol buffer output: `.pb.` / `_pb.` (and pb2, pb2_grpc) before the extensions.
    let protobuf = p.dots[..p.dots.len().saturating_sub(1)].iter().enumerate().any(|(i, part)| {
        let part = part.to_ascii_lowercase();
        ["pb", "pb2", "pb2_grpc"].iter().any(|tag| (i > 0 && part == *tag) || part.ends_with(&format!("_{tag}")))
    });
    p.in_dir(GENERATED_DIRS) || LOCK_FILES.contains(&name.as_str()) || GENERATED_ENDINGS.iter().any(|e| name.ends_with(e)) || named_middle || suffixed || protobuf
}

/// Test code, judged by path.
pub fn is_test_path(path: &str) -> bool {
    let p = PathParts::of(path);
    let name = p.name.to_ascii_lowercase();
    let stem = p.before_ext().unwrap_or_default();
    let lower_stem = stem.to_ascii_lowercase();
    let dotted = p.dots.len() >= 3 && matches!(lower_stem.as_str(), "test" | "spec");
    let suffixed = p.dots.len() >= 2 && ["test", "spec", "tests", "specs"].iter().any(|w| lower_stem.ends_with(&format!("_{w}")) || lower_stem.ends_with(&format!("-{w}")));
    let python = (p.dots.len() == 2 && name.ends_with(".py") && name.starts_with("test_")) || name == "conftest.py" || name == "tests.py";
    // Case matters here: `Contest.java` is not a test.
    let class = p.dots.len() >= 2 && CLASS_TEST_LANGS.contains(&p.dots[p.dots.len() - 1]) && ["Test", "Tests", "Spec"].iter().any(|s| stem.ends_with(s));
    p.in_dir(TEST_DIRS) || dotted || suffixed || python || class || name.ends_with(".snap")
}

/// Add up per-file counts; a generated file never also counts as a test.
pub fn sum_line_totals<'a>(files: impl IntoIterator<Item = (&'a str, u32, u32)>) -> LineTotals {
    let mut totals = LineTotals::default();
    for (path, added, removed) in files {
        totals.total.add(added, removed);
        if is_generated_path(path) {
            totals.generated.add(added, removed);
        } else if is_test_path(path) {
            totals.tests.add(added, removed);
        }
    }
    totals
}

/// Everything from the merge base to the working tree (commits, staged,
/// unstaged) plus untracked files. `None` without a usable merge base.
pub fn line_totals(cwd: &Path, merge_base: &str) -> Option<LineTotals> {
    let base = safe_rev(merge_base).ok()?;
    let numstat = git::read_within(cwd, &["diff", "--numstat", "-M", base, "--"], Duration::from_secs(15)).ok()?;
    let mut files: Vec<(String, u32, u32)> = numstat
        .lines()
        .filter_map(|row| {
            let mut cells = row.splitn(3, '\t');
            let (added, removed, path) = (cells.next()?, cells.next()?, cells.next()?);
            // Binary files show `-`.
            Some((path.to_string(), added.parse().unwrap_or(0), removed.parse().unwrap_or(0)))
        })
        .collect();
    let untracked = git::status(cwd).unwrap_or_default().into_iter().filter(|c| c.code == "??" && !git::is_cosmo_state(&c.path));
    files.extend(untracked.map(|c| {
        let lines = git::read_file(cwd, &c.path).map_or(0, |t| t.lines().count() as u32);
        (c.path, lines, 0)
    }));
    Some(sum_line_totals(files.iter().map(|(p, a, r)| (p.as_str(), *a, *r))))
}

// ---- comparing with another ref -------------------------------------------------------

/// Local and remote branches and tags to compare against.
pub fn compare_refs(cwd: &Path) -> Vec<String> {
    let mut refs = local_branches(cwd);
    refs.extend(remote_branches(cwd));
    refs.extend(git::tags(cwd));
    refs.dedup();
    refs
}

/// Where HEAD and `rev` forked.
pub fn merge_base_of(cwd: &Path, rev: &str) -> Option<String> {
    let found = read(cwd, &["merge-base", safe_rev(rev).ok()?, "HEAD"]);
    Some(found.trim().to_string()).filter(|b| !b.is_empty())
}

/// A file's bytes at a revision.
pub fn show_bytes(cwd: &Path, rev: &str, path: &str) -> Option<Vec<u8>> {
    let object = format!("{}:{}", safe_rev(rev).ok()?, safe_rel(path).ok()?);
    process::run_limited_bytes("git", &git::read_args(&["show", &object]), cwd, &[], READ_LIMIT).ok()
}

/// Images a diff can show side by side.
pub fn is_image_path(path: &str) -> bool {
    let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"].contains(&ext.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// The test's own git (setup): asked for, as the user would.
    fn git_ok(dir: &Path, args: &[&str]) -> String {
        git::user_asked(|| process::run("git", args, dir)).unwrap_or_else(|e| panic!("git {args:?}: {e}"))
    }

    /// A trusted repository: what Cosmo reads by itself runs there.
    fn repo(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(crate::model::new_id(tag));
        git::trust_for_test(&root);
        git_ok(&root, &["init", "-q", "-b", "main"]);
        git_ok(&root, &["config", "user.email", "t@example.com"]);
        git_ok(&root, &["config", "user.name", "t"]);
        git_ok(&root, &["config", "commit.gpgsign", "false"]);
        std::fs::write(root.join("a.txt"), "a\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "init"]);
        root
    }

    fn codes(root: &Path) -> Vec<(String, String)> {
        let mut v: Vec<(String, String)> = git::status(root).unwrap().into_iter().map(|c| (c.code, c.path)).collect();
        v.sort();
        v
    }

    #[test]
    fn telling_lines_and_state_files() {
        assert_eq!(telling_line("hint: x\nerror: failed to push\nmore"), "error: failed to push");
        assert_eq!(telling_line("\n  something odd\n"), "something odd");
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-gitdir"));
        std::fs::create_dir_all(dir.join("rebase-apply")).unwrap();
        assert_eq!(operation_in(&dir), Some(Operation::Rebase));
        std::fs::write(dir.join("rebase-apply").join("applying"), "").unwrap();
        std::fs::write(dir.join("CHERRY_PICK_HEAD"), "").unwrap();
        assert_eq!(operation_in(&dir), None, "a paused git am is not continued here");
        std::fs::remove_dir_all(dir.join("rebase-apply")).unwrap();
        assert_eq!(operation_in(&dir), Some(Operation::CherryPick));
        let _ = std::fs::remove_dir_all(dir);
        assert_eq!(conflict_label("UD"), "Deleted by them");
        assert_eq!(conflict_label("M "), "Conflict");
        assert!(is_generated_path("x_gen.go") && is_generated_path("api/x_pb2.py") && !is_generated_path("gen.go"));
        assert!(is_test_path("lib/thing-specs.ts") && is_test_path("a/x.spec.js"));
    }

    #[test]
    fn paths_are_classified() {
        for p in ["Cargo.lock", "web/package-lock.json", "dist/app.js", "src/__generated__/x.ts", "api/service.pb.go", "model.g.dart", "app.min.js", "x.snap", "node_modules/a/b.js"] {
            assert!(is_generated_path(p), "{p}");
        }
        for p in ["src/lib.rs", "build/main.c", "specs/feature.md", "Contest.java"] {
            assert!(!is_generated_path(p) && !is_test_path(p), "{p}");
        }
        for p in ["tests/e2e.rs", "src/chip.test.tsx", "handler_test.go", "pkg/test_client.py", "conftest.py", "UserTest.java", "a/__mocks__/x.js"] {
            assert!(is_test_path(p), "{p}");
        }
        let t = sum_line_totals([("src/a.rs", 10, 2), ("tests/a.rs", 5, 1), ("Cargo.lock", 100, 50), ("__snapshots__/x.snap", 3, 3)]);
        assert_eq!(t.total, Lines { added: 118, removed: 56 });
        assert_eq!(t.tests, Lines { added: 5, removed: 1 });
        assert_eq!(t.generated, Lines { added: 103, removed: 53 }, "a snapshot counts as generated, not test");
        assert_eq!(t.source(), Lines { added: 10, removed: 2 });
    }

    #[test]
    fn cherry_marks_and_conflict_codes() {
        assert!(parse_cherry_marks("= abc\n= def\n"));
        assert!(!parse_cherry_marks("= abc\n> def\n"));
        assert!(!parse_cherry_marks(""));
        assert!(is_conflict("UU") && is_conflict("AA") && !is_conflict("M ") && !is_conflict("??"));
        let c = |code: &str| FileChange { code: code.into(), path: "x".into() };
        assert!(in_index(&c("M ")) && !in_worktree(&c("M ")));
        assert!(in_index(&c("MM")) && in_worktree(&c("MM")));
        assert!(!in_index(&c("??")) && in_worktree(&c("??")));
        assert!(!in_index(&c("UU")) && !in_worktree(&c("UU")));
        assert!(safe_rel("../x").is_err() && safe_rel("/etc/passwd").is_err() && safe_rel("a/b c.txt").is_ok());
    }

    #[test]
    fn stage_unstage_and_discard() {
        let root = repo("cosmo-gops-stage");
        std::fs::write(root.join("a.txt"), "a2\n").unwrap();
        std::fs::write(root.join("new file.txt"), "n\n").unwrap();
        std::fs::create_dir_all(root.join(".cosmo")).unwrap();
        std::fs::write(root.join(".cosmo/s.json"), "{}").unwrap();
        stage(&root, &["new file.txt".into()]).unwrap();
        assert_eq!(codes(&root), vec![(" M".into(), "a.txt".into()), ("??".into(), ".cosmo/s.json".into()), ("A ".into(), "new file.txt".into())]);
        unstage(&root, &["new file.txt".into()]).unwrap();
        assert!(codes(&root).contains(&("??".into(), "new file.txt".into())));
        stage_all(&root).unwrap();
        assert_eq!(codes(&root), vec![("??".into(), ".cosmo/s.json".into()), ("A ".into(), "new file.txt".into()), ("M ".into(), "a.txt".into())], ".cosmo/ is never staged");
        unstage_all(&root).unwrap();
        // Discard: a tracked file returns to HEAD, an untracked one is deleted.
        discard(&root, "a.txt").unwrap();
        discard(&root, "new file.txt").unwrap();
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap().replace("\r\n", "\n"), "a\n");
        assert!(!root.join("new file.txt").exists());
        // Discard keeps what is staged.
        std::fs::write(root.join("a.txt"), "staged\n").unwrap();
        stage(&root, &["a.txt".into()]).unwrap();
        std::fs::write(root.join("a.txt"), "staged and more\n").unwrap();
        discard(&root, "a.txt").unwrap();
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap().replace("\r\n", "\n"), "staged\n");
        assert!(discard(&root, "../outside").is_err());
        // A nested repository is never deleted with its history.
        let nested = root.join("vendor").join("lib");
        std::fs::create_dir_all(&nested).unwrap();
        git_ok(&nested, &["init", "-q"]);
        std::fs::write(root.join("vendor").join("x.txt"), "x\n").unwrap();
        assert!(discard(&root, "vendor/lib/").is_err());
        discard(&root, "vendor/").unwrap();
        assert!(nested.join(".git").exists() && !root.join("vendor").join("x.txt").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn branches_graph_actions_and_conflicts() {
        let root = repo("cosmo-gops-branch");
        create_branch(&root, "feature/x").unwrap();
        assert_eq!(git::current_branch(&root).as_deref(), Some("feature/x"));
        assert!(create_branch(&root, "bad name..").is_err());
        std::fs::write(root.join("a.txt"), "feature\n").unwrap();
        git_ok(&root, &["commit", "-qam", "feature change"]);
        let feature = git_ok(&root, &["rev-parse", "HEAD"]).trim().to_string();
        switch_branch(&root, "main").unwrap();
        assert_eq!(local_branches(&root).len(), 2);
        // Main moves on first, so a cherry-pick is never the same commit again.
        std::fs::write(root.join("b.txt"), "b\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "main moves"]);
        // Cherry-pick, then revert it.
        cherry_pick(&root, &feature).unwrap();
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap().replace("\r\n", "\n"), "feature\n");
        revert(&root, "HEAD").unwrap();
        assert_eq!(std::fs::read_to_string(root.join("a.txt")).unwrap().replace("\r\n", "\n"), "a\n");
        // A conflicting cherry-pick pauses; the row reads it, Abort ends it.
        std::fs::write(root.join("a.txt"), "main side\n").unwrap();
        git_ok(&root, &["commit", "-qam", "main change"]);
        assert!(cherry_pick(&root, &feature).is_err());
        assert_eq!(operation(&root), Some(Operation::CherryPick));
        assert!(git::status(&root).unwrap().iter().any(|c| is_conflict(&c.code)));
        abort_operation(&root, Operation::CherryPick).unwrap();
        assert_eq!(operation(&root), None);
        // A merge conflict, resolved and continued.
        assert!(run(&root, &["merge", "--no-ff", "feature/x"]).is_err());
        assert_eq!(operation(&root), Some(Operation::Merge));
        std::fs::write(root.join("a.txt"), "resolved\n").unwrap();
        stage(&root, &["a.txt".into()]).unwrap();
        continue_operation(&root, Operation::Merge).unwrap();
        assert_eq!(operation(&root), None);
        assert_eq!(git_ok(&root, &["rev-list", "--parents", "-n1", "HEAD"]).split_whitespace().count(), 3, "a merge commit");
        // Check out a commit (detached), then the branch again.
        checkout(&root, &feature).unwrap();
        assert_eq!(git::current_branch(&root).as_deref(), Some("HEAD"));
        checkout(&root, "main").unwrap();
        assert_eq!(git::current_branch(&root).as_deref(), Some("main"));
        assert!(checkout(&root, "--force").is_err());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn rewritten_history_is_patch_equivalent_and_force_pushes() {
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-gops-lease"));
        let origin = base.join("origin.git");
        std::fs::create_dir_all(&origin).unwrap();
        git_ok(&origin, &["init", "-q", "--bare", "-b", "main"]);
        let root = repo("cosmo-gops-lease-wt");
        git_ok(&root, &["remote", "add", "origin", &origin.to_string_lossy()]);
        std::fs::write(root.join("b.txt"), "b\n").unwrap();
        git_ok(&root, &["add", "-A"]);
        git_ok(&root, &["commit", "-qm", "add b"]);
        git_ok(&root, &["push", "-q", "-u", "origin", "main"]);
        assert!(head_pushed(&root));
        assert_eq!(head_message(&root), "add b");
        // Amend only the message: the remote now holds an older copy.
        git_ok(&root, &["commit", "-q", "--amend", "-m", "add b (reworded)"]);
        assert!(!head_pushed(&root));
        let up = crate::source_control::upstream(&root).unwrap();
        assert_eq!((up.ahead, up.behind), (1, 1));
        assert!(behind_patch_equivalent(&root));
        force_push_with_lease(&root).unwrap();
        let up = crate::source_control::upstream(&root).unwrap();
        assert_eq!((up.ahead, up.behind), (0, 0));
        // Totals against the first commit: b.txt and an untracked test file.
        std::fs::create_dir_all(root.join("tests")).unwrap();
        std::fs::write(root.join("tests/t.rs"), "1\n2\n").unwrap();
        let first = git_ok(&root, &["rev-list", "--max-parents=0", "HEAD"]).trim().to_string();
        let t = line_totals(&root, &first).unwrap();
        assert_eq!(t.total, Lines { added: 3, removed: 0 });
        assert_eq!(t.tests, Lines { added: 2, removed: 0 });
        assert_eq!(show_bytes(&root, "HEAD", "b.txt").map(|b| String::from_utf8_lossy(&b).replace("\r\n", "\n")), Some("b\n".into()));
        let _ = std::fs::remove_dir_all(base);
        let _ = std::fs::remove_dir_all(root);
    }
}
