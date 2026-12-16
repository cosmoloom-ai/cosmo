//! Workspace file snapshots for the "Rewind to here → Also rewind
//! workspace files" choice.
//!
//! Before each prompt of a session Cosmo records the working tree as a git
//! commit that no branch points at: the files go through a temporary index
//! (`GIT_INDEX_FILE`, so the user's index and staged changes are never
//! touched), `git add -A` (ignored files are left out), `write-tree`,
//! `commit-tree`, and a ref `refs/cosmo/checkpoints/<session>/<prompt>`.
//! Restoring undoes every change since that prompt in the session's own
//! folder (its worktree, or its working directory when that is a folder
//! inside the repository; files outside it are not touched), the agent's
//! and the user's alike: files added since are deleted, changed and deleted
//! ones are written back from the snapshot (through another temporary
//! index). The files as they were just before are recorded first, under
//! `refs/cosmo/checkpoints/<session>/undo-<time>`, so a rewind can be
//! taken back. Cosmo's own `.cosmo` folder is never part of a snapshot or
//! a restore.

use anyhow::{Context, Result, bail};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;

const PREFIX: &str = "refs/cosmo/checkpoints";

/// Where session `run`'s refs go (`run` made safe for a ref name).
fn run_prefix(run: &str) -> String {
    let run: String = run.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    format!("{PREFIX}/{run}")
}

/// The ref of the snapshot taken before prompt `seq` of session `run`.
pub fn ref_name(run: &str, seq: u64) -> String {
    format!("{}/{seq}", run_prefix(run))
}

/// A new ref for the files as they were just before a file rewind of
/// session `run` ([`restore`]).
pub fn undo_ref_name(run: &str) -> String {
    let ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    format!("{}/undo-{ms}", run_prefix(run))
}

fn git(dir: &Path, args: &[&str], env: &[(&str, &Path)], stdin: Option<&[u8]>) -> Result<String> {
    crate::process::git_gate("git", dir)?;
    let mut cmd = crate::process::command("git");
    cmd.arg("-c").arg("core.quotepath=false").args(args).current_dir(dir);
    for (k, v) in env {
        cmd.env(k, v);
    }
    // A snapshot is not the user's commit: its author is Cosmo.
    for (k, v) in [("GIT_AUTHOR_NAME", "Cosmo"), ("GIT_AUTHOR_EMAIL", "cosmo@localhost"), ("GIT_COMMITTER_NAME", "Cosmo"), ("GIT_COMMITTER_EMAIL", "cosmo@localhost")] {
        cmd.env(k, v);
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() });
    let mut child = cmd.spawn().context("could not start git")?;
    if let (Some(input), Some(mut pipe)) = (stdin, child.stdin.take()) {
        pipe.write_all(input)?;
    }
    let out = child.wait_with_output()?;
    if !out.status.success() {
        bail!("git {}: {}", args.first().copied().unwrap_or_default(), String::from_utf8_lossy(&out.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&out.stdout).to_string())
}

/// The repository's top folder, if `cwd` is in one.
pub fn toplevel(cwd: &Path) -> Option<PathBuf> {
    let out = git(cwd, &["rev-parse", "--show-toplevel"], &[], None).ok()?;
    let p = out.trim();
    (!p.is_empty()).then(|| PathBuf::from(p))
}

/// A temporary index file, removed when dropped.
struct TempIndex(PathBuf);

impl TempIndex {
    fn new() -> TempIndex {
        TempIndex(std::env::temp_dir().join(format!("cosmo-checkpoint-{}.index", crate::session::new_uuid())))
    }
}

impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
        let _ = std::fs::remove_file(self.0.with_extension("index.lock"));
    }
}

/// The working tree as a tree object (and HEAD, when there is one).
fn snapshot_tree(top: &Path) -> Result<(String, Option<String>)> {
    let index = TempIndex::new();
    let env = [("GIT_INDEX_FILE", index.0.as_path())];
    let head = git(top, &["rev-parse", "--verify", "-q", "HEAD"], &[], None).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    // Start from a copy of the user's index, so only files changed since it
    // was written are read again (large repositories stay quick).
    let seeded = git(top, &["rev-parse", "--git-path", "index"], &[], None)
        .ok()
        .map(|p| top.join(p.trim()))
        .filter(|p| p.is_file())
        .is_some_and(|p| std::fs::copy(&p, &index.0).is_ok());
    if !seeded {
        match &head {
            Some(_) => git(top, &["read-tree", "HEAD"], &env, None)?,
            None => git(top, &["read-tree", "--empty"], &env, None)?,
        };
    }
    git(top, &["add", "-A", "--", ".", ":(exclude).cosmo"], &env, None)?;
    let tree = git(top, &["write-tree"], &env, None)?.trim().to_string();
    if tree.is_empty() {
        bail!("git write-tree gave no tree");
    }
    Ok((tree, head))
}

/// `tree` as a commit (a child of `head`, when there is one) under `refname`.
fn record(top: &Path, tree: &str, head: Option<&str>, message: &str, refname: &str) -> Result<String> {
    let mut args = vec!["commit-tree", tree, "-m", message];
    if let Some(h) = head {
        args.extend(["-p", h]);
    }
    let commit = git(top, &args, &[], None)?.trim().to_string();
    git(top, &["update-ref", refname, &commit], &[], None)?;
    Ok(commit)
}

/// Record the working tree of `cwd`'s repository under `refname`.
/// Returns the snapshot commit.
pub fn capture(cwd: &Path, refname: &str) -> Result<String> {
    let top = toplevel(cwd).ok_or_else(|| anyhow::anyhow!("not a git repository"))?;
    let (tree, head) = snapshot_tree(&top)?;
    record(&top, &tree, head.as_deref(), "Cosmo checkpoint", refname)
}

/// Whether the snapshot `refname` exists in `cwd`'s repository.
pub fn exists(cwd: &Path, refname: &str) -> bool {
    git(cwd, &["rev-parse", "--verify", "-q", &format!("{refname}^{{commit}}")], &[], None).is_ok()
}

fn names(out: &str) -> Vec<String> {
    out.split('\0').filter(|s| !s.is_empty() && !crate::git::is_cosmo_state(s)).map(str::to_string).collect()
}

/// What [`restore`] did.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Restored {
    /// Files deleted or written back.
    pub changed: usize,
    /// What could not be deleted or written back (everything else was).
    pub failed: Vec<String>,
    /// The ref holding the files as they were just before (`None`: nothing
    /// had changed): `git restore --source=<ref> -- .`, run in the
    /// session's folder, brings them back.
    pub undo: Option<String>,
}

/// Put the files of `cwd` back as they were at `refname`: files added since
/// are deleted, changed and deleted ones come back. Only `cwd` and what is
/// under it: when it is a folder inside the repository, the rest of the
/// repository is not touched. The user's index and branch are left alone.
///
/// Every change since then goes, whoever made it, so the files as they are
/// now (the whole working tree) are recorded under `undo_ref` before
/// anything is touched (no record, no restore). A file that cannot be
/// deleted or written back does not stop the others: a restore that stopped
/// halfway would leave a mix of both times; what failed is in
/// [`Restored::failed`].
pub fn restore(cwd: &Path, refname: &str, undo_ref: &str) -> Result<Restored> {
    let top = toplevel(cwd).ok_or_else(|| anyhow::anyhow!("not a git repository"))?;
    // `cwd` from the top (`app/`), as git sees it (links resolved); empty at the top.
    let scope = git(cwd, &["rev-parse", "--show-prefix"], &[], None)?.trim().to_string();
    let snap = git(&top, &["rev-parse", "--verify", &format!("{refname}^{{tree}}")], &[], None).context("no file snapshot for this message")?.trim().to_string();
    let (now, head) = snapshot_tree(&top)?;
    if now == snap {
        return Ok(Restored::default());
    }
    let only = format!(":(literal){scope}");
    let changed = |filter: &str| -> Result<Vec<String>> {
        let mut args: Vec<&str> = vec!["diff-tree", "-r", "-z", "--name-only", "--no-renames", filter, &snap, &now];
        if !scope.is_empty() {
            args.extend(["--", &only]);
        }
        Ok(names(&git(&top, &args, &[], None)?))
    };
    let added = changed("--diff-filter=A")?;
    let back = changed("--diff-filter=DMT")?;
    if added.is_empty() && back.is_empty() {
        // Only files outside the session's folder changed.
        return Ok(Restored::default());
    }
    record(&top, &now, head.as_deref(), "Cosmo: files before a rewind", undo_ref).context("could not keep the current files before the rewind")?;
    let mut done = Restored { undo: Some(undo_ref.to_string()), ..Restored::default() };
    // Emptied folders go up to the session's folder, never it.
    let root = top.join(scope.trim_end_matches('/'));
    for rel in &added {
        let p = top.join(rel);
        if p.symlink_metadata().is_err() {
            continue;
        }
        if let Err(e) = std::fs::remove_file(&p) {
            done.failed.push(format!("{rel}: {e}"));
            continue;
        }
        done.changed += 1;
        // Folders the deleted files leave empty go too.
        let mut dir = p.parent().map(Path::to_path_buf);
        while let Some(d) = dir.filter(|d| d.starts_with(&root) && *d != root) {
            if std::fs::remove_dir(&d).is_err() {
                break;
            }
            dir = d.parent().map(Path::to_path_buf);
        }
    }
    if !back.is_empty() {
        let index = TempIndex::new();
        let env = [("GIT_INDEX_FILE", index.0.as_path())];
        let mut list = back.join("\0").into_bytes();
        list.push(0);
        // checkout-index writes every file it can and names the others.
        let written = git(&top, &["read-tree", &snap], &env, None).and_then(|_| git(&top, &["checkout-index", "-f", "-z", "--stdin"], &env, Some(&list)));
        match written {
            Ok(_) => done.changed += back.len(),
            Err(e) => done.failed.push(format!("{e:#}")),
        }
    }
    Ok(done)
}

/// A file rewind, prepared on the UI thread and run off it ([`Restore::run`]):
/// each step starts git, and the snapshot of the files now reads the whole
/// working tree.
#[derive(Clone, Debug)]
pub struct Restore {
    cwd: PathBuf,
    snapshot: String,
    undo: String,
}

impl Restore {
    /// Back to the snapshot taken before prompt `seq` of session `run`,
    /// for the files of the session's folder `cwd` ([`restore`]).
    pub fn new(cwd: &Path, run: &str, seq: u64) -> Restore {
        Restore { cwd: cwd.to_path_buf(), snapshot: ref_name(run, seq), undo: undo_ref_name(run) }
    }

    pub fn run(&self) -> Result<Restored> {
        restore(&self.cwd, &self.snapshot, &self.undo)
    }
}

/// Files were not rewound: other sessions are open in the folder it
/// restores, or around it (their titles), and the restore would undo their
/// changes too.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InUse(pub Vec<String>);

impl std::fmt::Display for InUse {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", crate::i18n::t("rewind.others_working"), self.0.join(", "))
    }
}

impl std::error::Error for InUse {}

/// Delete every snapshot of session `run` (when the session is removed).
pub fn forget(cwd: &Path, run: &str) {
    let prefix = format!("{}/", run_prefix(run));
    let Ok(out) = git(cwd, &["for-each-ref", "--format=%(refname)", &prefix], &[], None) else { return };
    let mut script = String::new();
    for r in out.lines().filter(|l| !l.trim().is_empty()) {
        script.push_str(&format!("delete {r}\n"));
    }
    if !script.is_empty() {
        let _ = git(cwd, &["update-ref", "--stdin"], &[], Some(script.as_bytes()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo() -> PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-ckpt-{}", crate::session::new_uuid()));
        crate::git::trust_for_test(&d);
        git(&d, &["init", "-q"], &[], None).unwrap();
        std::fs::write(d.join("a.txt"), "one\n").unwrap();
        std::fs::write(d.join(".gitignore"), "build/\n").unwrap();
        git(&d, &["add", "-A"], &[], None).unwrap();
        git(&d, &["commit", "-q", "-m", "init"], &[], None).unwrap();
        d
    }

    #[test]
    fn capture_and_restore_round_trip() {
        if !crate::git::available() {
            return;
        }
        let d = repo();
        // Uncommitted work before the prompt is part of the snapshot.
        std::fs::write(d.join("draft.txt"), "draft\n").unwrap();
        std::fs::write(d.join("staged.txt"), "staged\n").unwrap();
        git(&d, &["add", "staged.txt"], &[], None).unwrap();
        let r = ref_name("r-1", 4);
        capture(&d, &r).unwrap();
        assert!(exists(&d, &r));
        assert!(!exists(&d, &ref_name("r-1", 5)));
        // The agent's turn: edits, a new file in a new folder, a deletion,
        // and an ignored build file.
        std::fs::write(d.join("a.txt"), "two\n").unwrap();
        std::fs::create_dir_all(d.join("src").join("deep")).unwrap();
        std::fs::write(d.join("src").join("deep").join("new.rs"), "fn x() {}\n").unwrap();
        std::fs::remove_file(d.join("draft.txt")).unwrap();
        std::fs::create_dir_all(d.join("build")).unwrap();
        std::fs::write(d.join("build").join("out.bin"), "x").unwrap();
        let undo = undo_ref_name("r-1");
        let done = restore(&d, &r, &undo).unwrap();
        assert_eq!((done.changed, done.failed.len(), done.undo.as_deref()), (3, 0, Some(undo.as_str())));
        // Line endings follow the repository's own checkout settings.
        let read = |f: &str| std::fs::read_to_string(d.join(f)).unwrap().replace('\r', "");
        assert_eq!(read("a.txt"), "one\n");
        assert_eq!(read("draft.txt"), "draft\n");
        assert!(!d.join("src").exists(), "added files and the folders they made are gone");
        assert!(d.join("build").join("out.bin").is_file(), "ignored files are not touched");
        // The user's index still has what they staged; HEAD did not move.
        let staged = git(&d, &["diff", "--cached", "--name-only"], &[], None).unwrap();
        assert_eq!(staged.trim(), "staged.txt");
        assert_eq!(git(&d, &["rev-list", "--count", "HEAD"], &[], None).unwrap().trim(), "1");
        // What the rewind undid is kept: the agent's edit and its new file.
        assert_eq!(git(&d, &["show", &format!("{undo}:a.txt")], &[], None).unwrap().replace('\r', ""), "two\n");
        assert_eq!(git(&d, &["show", &format!("{undo}:src/deep/new.rs")], &[], None).unwrap().replace('\r', ""), "fn x() {}\n");
        assert_eq!(restore(&d, &r, &undo_ref_name("r-1")).unwrap(), Restored::default(), "nothing left to undo");
        forget(&d, "r-1");
        assert!(!exists(&d, &r));
        assert!(!exists(&d, &undo), "the session's undo records go with it");
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A session working in a folder of the repository has only that
    /// folder rewound: the rest of the repository keeps its changes, and
    /// the undo record still holds what the rewind changed.
    #[test]
    fn restore_stays_in_the_sessions_folder() {
        if !crate::git::available() {
            return;
        }
        let d = repo();
        for dir in ["app", "docs"] {
            std::fs::create_dir_all(d.join(dir)).unwrap();
            std::fs::write(d.join(dir).join("x.txt"), "one\n").unwrap();
        }
        git(&d, &["add", "-A"], &[], None).unwrap();
        git(&d, &["commit", "-q", "-m", "folders"], &[], None).unwrap();
        let app = d.join("app");
        let r = ref_name("r-3", 1);
        capture(&app, &r).unwrap();
        // Changes inside the session's folder and around it.
        for f in ["a.txt", "app/x.txt", "docs/x.txt"] {
            std::fs::write(d.join(f), "two\n").unwrap();
        }
        std::fs::create_dir_all(d.join("app").join("new")).unwrap();
        std::fs::write(d.join("app").join("new").join("n.txt"), "n\n").unwrap();
        std::fs::write(d.join("docs").join("added.txt"), "kept\n").unwrap();
        let undo = undo_ref_name("r-3");
        let done = restore(&app, &r, &undo).unwrap();
        assert_eq!((done.changed, done.failed.len(), done.undo.as_deref()), (2, 0, Some(undo.as_str())));
        let read = |f: &str| std::fs::read_to_string(d.join(f)).unwrap().replace('\r', "");
        assert_eq!(read("app/x.txt"), "one\n");
        assert!(!d.join("app").join("new").exists() && app.is_dir(), "its new files go, its folder stays");
        assert_eq!((read("a.txt"), read("docs/x.txt"), read("docs/added.txt")), ("two\n".into(), "two\n".into(), "kept\n".into()), "outside it nothing is touched");
        assert_eq!(git(&d, &["show", &format!("{undo}:app/x.txt")], &[], None).unwrap().replace('\r', ""), "two\n");
        assert_eq!(git(&d, &["show", &format!("{undo}:app/new/n.txt")], &[], None).unwrap().replace('\r', ""), "n\n");
        // Only files outside it differ now: nothing to do, nothing recorded.
        let again = undo_ref_name("r-3x");
        assert_eq!(restore(&app, &r, &again).unwrap(), Restored::default());
        assert!(!exists(&d, &again));
        let _ = std::fs::remove_dir_all(&d);
    }

    /// A file that cannot be deleted does not stop the rest of the
    /// restore, and is reported.
    #[cfg(unix)]
    #[test]
    fn restore_goes_on_past_a_file_it_cannot_delete() {
        use std::os::unix::fs::PermissionsExt;
        if !crate::git::available() {
            return;
        }
        let d = repo();
        let r = ref_name("r-2", 1);
        capture(&d, &r).unwrap();
        std::fs::write(d.join("a.txt"), "changed\n").unwrap();
        let locked = d.join("locked");
        std::fs::create_dir_all(&locked).unwrap();
        std::fs::write(locked.join("new.txt"), "new\n").unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        let done = restore(&d, &r, &undo_ref_name("r-2"));
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        let done = done.unwrap();
        if done.failed.is_empty() {
            // Running as root: nothing is refused.
            let _ = std::fs::remove_dir_all(&d);
            return;
        }
        assert!(done.failed[0].starts_with("locked/new.txt"), "{:?}", done.failed);
        assert_eq!(std::fs::read_to_string(d.join("a.txt")).unwrap().replace('\r', ""), "one\n", "the other files still went back");
        assert!(locked.join("new.txt").is_file());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn ref_names_are_safe() {
        assert_eq!(ref_name("r-ab12", 7), "refs/cosmo/checkpoints/r-ab12/7");
        assert_eq!(ref_name("a b/../c", 1), "refs/cosmo/checkpoints/a_b____c/1");
        assert!(undo_ref_name("a b").starts_with("refs/cosmo/checkpoints/a_b/undo-"));
    }
}
