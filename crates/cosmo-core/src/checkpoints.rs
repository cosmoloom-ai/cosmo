//! Workspace file snapshots for the "Rewind to here → Also rewind
//! workspace files" choice.
//!
//! Before each prompt of a session Cosmo records the working tree as a git
//! commit that no branch points at: the files go through a temporary index
//! (`GIT_INDEX_FILE`, so the user's index and staged changes are never
//! touched), `git add -A` (ignored files are left out), `write-tree`,
//! `commit-tree`, and a ref `refs/cosmo/checkpoints/<session>/<prompt>`.
//! Restoring undoes every change since that prompt, the agent's and the
//! user's alike: files added since are deleted, changed and deleted ones
//! are written back from the snapshot (through another temporary index).
//! Cosmo's own `.cosmo` folder is never part of a snapshot or a restore.

use anyhow::{Context, Result, bail};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Stdio;

const PREFIX: &str = "refs/cosmo/checkpoints";

/// The ref of the snapshot taken before prompt `seq` of session `run`.
pub fn ref_name(run: &str, seq: u64) -> String {
    let run: String = run.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' }).collect();
    format!("{PREFIX}/{run}/{seq}")
}

fn git(dir: &Path, args: &[&str], env: &[(&str, &Path)], stdin: Option<&[u8]>) -> Result<String> {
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

/// Record the working tree of `cwd`'s repository under `refname`.
/// Returns the snapshot commit.
pub fn capture(cwd: &Path, refname: &str) -> Result<String> {
    let top = toplevel(cwd).ok_or_else(|| anyhow::anyhow!("not a git repository"))?;
    let (tree, head) = snapshot_tree(&top)?;
    let mut args = vec!["commit-tree", tree.as_str(), "-m", "Cosmo checkpoint"];
    if let Some(h) = &head {
        args.extend(["-p", h.as_str()]);
    }
    let commit = git(&top, &args, &[], None)?.trim().to_string();
    git(&top, &["update-ref", refname, &commit], &[], None)?;
    Ok(commit)
}

/// Whether the snapshot `refname` exists in `cwd`'s repository.
pub fn exists(cwd: &Path, refname: &str) -> bool {
    git(cwd, &["rev-parse", "--verify", "-q", &format!("{refname}^{{commit}}")], &[], None).is_ok()
}

fn names(out: &str) -> Vec<String> {
    out.split('\0').filter(|s| !s.is_empty() && !crate::git::is_cosmo_state(s)).map(str::to_string).collect()
}

/// Put the working tree back as it was at `refname`: files added since are
/// deleted, changed and deleted ones come back. The user's index and
/// branch are left alone. Returns how many files changed.
pub fn restore(cwd: &Path, refname: &str) -> Result<usize> {
    let top = toplevel(cwd).ok_or_else(|| anyhow::anyhow!("not a git repository"))?;
    let snap = git(&top, &["rev-parse", "--verify", &format!("{refname}^{{tree}}")], &[], None).context("no file snapshot for this message")?.trim().to_string();
    let (now, _) = snapshot_tree(&top)?;
    if now == snap {
        return Ok(0);
    }
    let added = names(&git(&top, &["diff-tree", "-r", "-z", "--name-only", "--no-renames", "--diff-filter=A", &snap, &now], &[], None)?);
    let back = names(&git(&top, &["diff-tree", "-r", "-z", "--name-only", "--no-renames", "--diff-filter=DMT", &snap, &now], &[], None)?);
    for rel in &added {
        let p = top.join(rel);
        if p.symlink_metadata().is_ok() {
            std::fs::remove_file(&p).with_context(|| format!("could not delete {rel}"))?;
            // Folders the deleted files leave empty go too.
            let mut dir = p.parent().map(Path::to_path_buf);
            while let Some(d) = dir.filter(|d| d.starts_with(&top) && *d != top) {
                if std::fs::remove_dir(&d).is_err() {
                    break;
                }
                dir = d.parent().map(Path::to_path_buf);
            }
        }
    }
    if !back.is_empty() {
        let index = TempIndex::new();
        let env = [("GIT_INDEX_FILE", index.0.as_path())];
        git(&top, &["read-tree", &snap], &env, None)?;
        let mut list = back.join("\0").into_bytes();
        list.push(0);
        git(&top, &["checkout-index", "-f", "-z", "--stdin"], &env, Some(&list))?;
    }
    Ok(added.len() + back.len())
}

/// Delete every snapshot of session `run` (when the session is removed).
pub fn forget(cwd: &Path, run: &str) {
    let prefix = format!("{PREFIX}/{}/", ref_name(run, 0).trim_start_matches(&format!("{PREFIX}/")).trim_end_matches("/0"));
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
        std::fs::create_dir_all(&d).unwrap();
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
        let n = restore(&d, &r).unwrap();
        assert_eq!(n, 3);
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
        assert_eq!(restore(&d, &r).unwrap(), 0, "nothing left to undo");
        forget(&d, "r-1");
        assert!(!exists(&d, &r));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn ref_names_are_safe() {
        assert_eq!(ref_name("r-ab12", 7), "refs/cosmo/checkpoints/r-ab12/7");
        assert_eq!(ref_name("a b/../c", 1), "refs/cosmo/checkpoints/a_b____c/1");
    }
}
