//! File watcher for a workspace: `.cosmo/` and the repository, debounced,
//! mapped to [`Domain`]s. Changes from anyone (the app, the `cosmo` CLI, an
//! agent, the user's editor, `git` in a terminal) bump the matching
//! revisions, so views refresh without polling files.

use crate::events::{Domain, Revisions};
use notify::{EventKind, RecursiveMode, Watcher};
use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// Changes closer together than this are reported once.
pub const DEBOUNCE: Duration = Duration::from_millis(150);

/// The longest a change waits to be reported while more keep coming (a
/// build or an agent writing all the time would otherwise hold every
/// report back until it stops).
pub const MAX_DELAY: Duration = Duration::from_secs(1);

/// Folders of the working tree that are never reported, at any depth
/// (build output, dependencies), nor watched on Linux.
const IGNORED: [&str; 6] = ["target", "node_modules", ".venv", "dist", "build", ".next"];

/// Which domain a changed path belongs to; `None` = ignore it.
pub fn classify(root: &Path, path: &Path) -> Option<Domain> {
    let rel = path.strip_prefix(root).ok()?;
    let parts: Vec<String> = rel
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s.to_string_lossy().to_string()),
            _ => None,
        })
        .collect();
    let first = parts.first()?.as_str();
    let last = parts.last()?.as_str();
    // Our own temp and lock files say nothing.
    if last.ends_with(".lock") || last.ends_with(".tmp~") || last.contains(".corrupt-") {
        return None;
    }
    match first {
        ".cosmo" => {
            let second = parts.get(1).map(String::as_str).unwrap_or("");
            // Screen thumbnails, written by the Screens page as it draws:
            // reporting them would have it draw them again, and again.
            if second == "ui" && parts.get(2).is_some_and(|p| p == ".thumbs") {
                return None;
            }
            match second {
                "tasks.json" => Some(Domain::Tasks),
                "inbox.json" => Some(Domain::Inbox),
                "teams.json" => Some(Domain::Crews),
                "worktree.json" => Some(Domain::Worktrees),
                "memory" => Some(Domain::Memory),
                // Agents posting messages: the orchestrator should look now.
                "bus" => Some(Domain::Runs),
                // Written by the orchestrator itself.
                "runs" | "worktrees" | ".gitignore" | "" => None,
                _ => Some(Domain::Design),
            }
        }
        ".git" => {
            let second = parts.get(1).map(String::as_str).unwrap_or("");
            match second {
                "HEAD" | "index" | "refs" | "packed-refs" | "FETCH_HEAD" | "MERGE_HEAD" => Some(Domain::Git),
                "worktrees" => Some(Domain::Worktrees),
                _ => None, // objects, logs, hooks, config churn
            }
        }
        _ if parts.iter().any(|p| IGNORED.contains(&p.as_str())) => None,
        _ => Some(Domain::Git),
    }
}

/// Repository folders the design flow writes to besides `.cosmo/`: the
/// design skills' diagrams (`diagrams/`, `ux/`, on the Diagrams page) and
/// the Plan steps' files (`docs/`, `contracts/`).
const DESIGN_DIRS: [&str; 4] = ["diagrams", "ux", "docs", "contracts"];

/// The domains a changed path moves: its [`classify`] domain, and for the
/// [`DESIGN_DIRS`] [`Domain::Design`] too. A save elsewhere in the
/// repository is only [`Domain::Git`], which the design pages do not reload on.
pub fn domains_of(root: &Path, path: &Path) -> impl Iterator<Item = Domain> {
    let d = classify(root, path);
    let design = d == Some(Domain::Git)
        && path.strip_prefix(root).ok().and_then(|r| r.components().next()).is_some_and(|c| matches!(c, Component::Normal(s) if DESIGN_DIRS.iter().any(|dir| s == *dir)));
    d.into_iter().chain(design.then_some(Domain::Design))
}

/// What Linux watches in a workspace (inotify watches every folder one by
/// one, up to a per-user limit): the root's own entries, each top-level
/// folder with everything in it except [`IGNORED`] ones, and of `.git`
/// only what [`classify`] reads (its own files such as `HEAD` and `index`,
/// `refs/`, `worktrees/`), never `objects/`.
fn linux_watches(root: &Path) -> Vec<(PathBuf, RecursiveMode)> {
    let mut out = vec![(root.to_path_buf(), RecursiveMode::NonRecursive)];
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(root).into_iter().flatten().flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()).collect();
    dirs.sort();
    for d in dirs {
        out.extend(new_folder_watch(root, &d));
        if d.file_name().is_some_and(|n| n == ".git") {
            out.extend(["refs", "worktrees"].iter().map(|s| d.join(s)).filter(|p| p.is_dir()).map(|p| (p, RecursiveMode::Recursive)));
        }
    }
    out
}

/// How Linux watches a folder that appeared at the top of the workspace
/// (or `.git/worktrees`, made with the first worktree): `None` when it
/// is not watched.
fn new_folder_watch(root: &Path, dir: &Path) -> Option<(PathBuf, RecursiveMode)> {
    let name = dir.file_name()?.to_str()?;
    let parent = dir.parent()?;
    if parent == root.join(".git") {
        return matches!(name, "refs" | "worktrees").then(|| (dir.to_path_buf(), RecursiveMode::Recursive));
    }
    if parent != root || IGNORED.contains(&name) {
        return None;
    }
    Some((dir.to_path_buf(), if name == ".git" { RecursiveMode::NonRecursive } else { RecursiveMode::Recursive }))
}

/// Watch `path`; a failure (the inotify limit, a folder gone) is logged.
fn watch_logged(w: &Mutex<notify::RecommendedWatcher>, path: &Path, mode: RecursiveMode) {
    let Ok(mut w) = w.lock() else { return };
    if let Err(e) = w.watch(path, mode) {
        crate::store::log_warn(&format!("not watching {}: {e}", path.display()));
    }
}

/// Changes seen and not reported yet.
#[derive(Default)]
struct Pending {
    domains: HashSet<Domain>,
    /// When the first and the last of them came.
    first: Option<Instant>,
    last: Option<Instant>,
    /// Folders that appeared and are to be watched (Linux).
    folders: HashSet<(PathBuf, bool)>,
}

/// A running watcher. Dropping it stops watching.
pub struct WorkspaceWatcher {
    _watcher: Arc<Mutex<notify::RecommendedWatcher>>,
    stop: Arc<AtomicBool>,
}

impl Drop for WorkspaceWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

impl WorkspaceWatcher {
    /// Watch `root` and everything in it (on Linux, see [`linux_watches`]).
    /// Every debounced batch bumps `revisions` and then calls `on_change`
    /// with the domains that moved (e.g. to wake the UI); `on_change` runs
    /// on the watcher's thread.
    pub fn start(
        root: &Path,
        revisions: Revisions,
        on_change: impl Fn(&[Domain]) + Send + 'static,
    ) -> anyhow::Result<WorkspaceWatcher> {
        let root: PathBuf = root.to_path_buf();
        let pending: Arc<Mutex<Pending>> = Arc::default();
        let sink = pending.clone();
        let root2 = root.clone();
        let warned = AtomicBool::new(false);
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let ev = match res {
                Ok(ev) => ev,
                // Events lost (the queue overflowed, say): said once.
                Err(e) => {
                    if !warned.swap(true, Ordering::Relaxed) {
                        crate::store::log_warn(&format!("watching {}: {e}", root2.display()));
                    }
                    return;
                }
            };
            if matches!(ev.kind, EventKind::Access(_)) {
                return;
            }
            // Linux watches folder by folder: one made at the top is
            // watched from the watcher's own thread (not from here, which
            // would wait on itself).
            let appeared = matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(notify::event::ModifyKind::Name(_)));
            let folders: Vec<(PathBuf, bool)> = if cfg!(target_os = "linux") && appeared {
                ev.paths.iter().filter_map(|p| new_folder_watch(&root2, p)).filter(|(p, _)| p.is_dir()).map(|(p, m)| (p, m == RecursiveMode::Recursive)).collect()
            } else {
                Vec::new()
            };
            let domains: Vec<Domain> = ev.paths.iter().flat_map(|p| domains_of(&root2, p)).collect();
            if domains.is_empty() && folders.is_empty() {
                return;
            }
            if let Ok(mut p) = sink.lock() {
                let now = Instant::now();
                p.domains.extend(domains);
                p.folders.extend(folders);
                p.first.get_or_insert(now);
                p.last = Some(now);
            }
        })?;
        let watcher = Arc::new(Mutex::new(watcher));
        if cfg!(target_os = "linux") {
            watcher.lock().map_err(|_| anyhow::anyhow!("watcher poisoned"))?.watch(&root, RecursiveMode::NonRecursive)?;
        } else {
            // One subscription for the whole tree (FSEvents, ReadDirectoryChangesW).
            watcher.lock().map_err(|_| anyhow::anyhow!("watcher poisoned"))?.watch(&root, RecursiveMode::Recursive)?;
        }
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        let w2 = watcher.clone();
        std::thread::Builder::new().name("cosmo-watch".into()).spawn(move || {
            // The folders, off the caller's thread: adding inotify watches
            // walks every folder below.
            if cfg!(target_os = "linux") {
                for (path, mode) in linux_watches(&root).into_iter().skip(1) {
                    watch_logged(&w2, &path, mode);
                }
            }
            while !stop2.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(50));
                let (batch, folders) = {
                    let Ok(mut p) = pending.lock() else { break };
                    let quiet = p.last.is_some_and(|t| t.elapsed() >= DEBOUNCE);
                    let overdue = p.first.is_some_and(|t| t.elapsed() >= MAX_DELAY);
                    if !(quiet || overdue) {
                        continue;
                    }
                    p.first = None;
                    p.last = None;
                    (p.domains.drain().collect::<Vec<Domain>>(), std::mem::take(&mut p.folders))
                };
                for (path, recursive) in folders {
                    watch_logged(&w2, &path, if recursive { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive });
                }
                if batch.is_empty() {
                    continue;
                }
                for d in &batch {
                    revisions.bump(*d);
                }
                on_change(&batch);
            }
        })?;
        Ok(WorkspaceWatcher { _watcher: watcher, stop })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_map_to_domains() {
        let root = Path::new("/w");
        let c = |p: &str| classify(root, &root.join(p));
        assert_eq!(c(".cosmo/tasks.json"), Some(Domain::Tasks));
        assert_eq!(c(".cosmo/inbox.json"), Some(Domain::Inbox));
        assert_eq!(c(".cosmo/memory/notes.md"), Some(Domain::Memory));
        assert_eq!(c(".cosmo/bus/outbox.jsonl"), Some(Domain::Runs));
        assert_eq!(c(".cosmo/runs/r-1.json"), None);
        assert_eq!(c(".cosmo/tasks.json.lock"), None);
        assert_eq!(c(".cosmo/requirements.json"), Some(Domain::Design));
        assert_eq!(c(".git/HEAD"), Some(Domain::Git));
        assert_eq!(c(".git/objects/ab/cdef"), None);
        assert_eq!(c("src/main.rs"), Some(Domain::Git));
        assert_eq!(c("target/debug/x"), None);
        let all = |p: &str| domains_of(root, &root.join(p)).collect::<Vec<_>>();
        assert_eq!(all("src/main.rs"), vec![Domain::Git]);
        assert_eq!(all("diagrams/system.cosmo.json"), vec![Domain::Git, Domain::Design]);
        assert_eq!(all("ux/flows.cosmo.json"), vec![Domain::Git, Domain::Design]);
        assert_eq!(all("docs/architecture.md"), vec![Domain::Git, Domain::Design]);
        assert_eq!(all("documents/x.md"), vec![Domain::Git]);
        assert_eq!(all(".cosmo/requirements.json"), vec![Domain::Design]);
        assert_eq!(all("target/debug/x"), vec![]);
    }

    /// Build output and dependencies say nothing at any depth (a `build`
    /// branch under `.git` still does), and neither do screen thumbnails.
    #[test]
    fn ignored_folders_at_any_depth_and_thumbnails() {
        let root = Path::new("/w");
        let c = |p: &str| classify(root, &root.join(p));
        assert_eq!(c("packages/web/node_modules/react/index.js"), None);
        assert_eq!(c("crates/app/target/debug/app"), None);
        assert_eq!(c("apps/site/.next/cache/x"), None);
        assert_eq!(c("src/builder.rs"), Some(Domain::Git), "only whole names");
        assert_eq!(c(".git/refs/heads/build"), Some(Domain::Git));
        assert_eq!(c(".cosmo/ui/.thumbs/login.png"), None);
        assert_eq!(c(".cosmo/ui/screens.json"), Some(Domain::Design));
    }

    /// On Linux the root's own entries, each top-level folder but ignored
    /// ones, and only what is read of `.git` are watched; folders made at
    /// the top later are watched the same way.
    #[test]
    fn linux_watches_skip_what_is_never_read() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-watch-plan"));
        for d in ["src/deep", "node_modules/x", ".git/objects/ab", ".git/refs/heads", ".cosmo"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        let plan: Vec<(String, bool)> = linux_watches(&root).into_iter().map(|(p, m)| (p.strip_prefix(&root).unwrap().display().to_string().replace('\\', "/"), m == RecursiveMode::Recursive)).collect();
        let want: Vec<(String, bool)> = [("", false), (".cosmo", true), (".git", false), (".git/refs", true), ("src", true)].iter().map(|(p, r)| (p.to_string(), *r)).collect();
        assert_eq!(plan, want);
        assert_eq!(new_folder_watch(&root, &root.join("docs")), Some((root.join("docs"), RecursiveMode::Recursive)));
        assert_eq!(new_folder_watch(&root, &root.join(".git/worktrees")), Some((root.join(".git/worktrees"), RecursiveMode::Recursive)));
        assert_eq!(new_folder_watch(&root, &root.join("dist")), None);
        assert_eq!(new_folder_watch(&root, &root.join("src/new")), None, "inside a watched folder already");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A change is reported within [`MAX_DELAY`] even while others keep
    /// coming closer together than [`DEBOUNCE`].
    #[test]
    fn steady_changes_are_still_reported() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-watch-steady"));
        std::fs::create_dir_all(root.join("src")).unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        let w = WorkspaceWatcher::start(&root, Revisions::new(), move |d| {
            let _ = tx.send(d.to_vec());
        })
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        let started = Instant::now();
        let mut reported = None;
        let mut n = 0;
        while started.elapsed() < Duration::from_secs(4) && reported.is_none() {
            std::fs::write(root.join("src").join(format!("f{}.txt", n % 4)), n.to_string()).unwrap();
            n += 1;
            std::thread::sleep(Duration::from_millis(50));
            if rx.try_recv().is_ok() {
                reported = Some(started.elapsed());
            }
        }
        drop(w);
        let at = reported.expect("reported while changes kept coming");
        assert!(at < Duration::from_secs(3), "{at:?}");
        let _ = std::fs::remove_dir_all(&root);
    }
}
