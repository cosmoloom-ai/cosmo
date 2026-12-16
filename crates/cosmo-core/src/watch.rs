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
        "target" | "node_modules" | ".venv" | "dist" | "build" | ".next" => None,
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

/// A running watcher. Dropping it stops watching.
pub struct WorkspaceWatcher {
    _watcher: notify::RecommendedWatcher,
    stop: Arc<AtomicBool>,
}

impl Drop for WorkspaceWatcher {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

impl WorkspaceWatcher {
    /// Watch `root` recursively. Every debounced batch bumps `revisions` and
    /// then calls `on_change` with the domains that moved (e.g. to wake the
    /// UI); `on_change` runs on the watcher's thread.
    pub fn start(
        root: &Path,
        revisions: Revisions,
        on_change: impl Fn(&[Domain]) + Send + 'static,
    ) -> anyhow::Result<WorkspaceWatcher> {
        let root: PathBuf = root.to_path_buf();
        let pending: Arc<Mutex<(HashSet<Domain>, Option<Instant>)>> = Arc::new(Mutex::new((HashSet::new(), None)));
        let sink = pending.clone();
        let root2 = root.clone();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let Ok(ev) = res else { return };
            if matches!(ev.kind, EventKind::Access(_)) {
                return;
            }
            let domains: Vec<Domain> = ev.paths.iter().flat_map(|p| domains_of(&root2, p)).collect();
            if domains.is_empty() {
                return;
            }
            if let Ok(mut p) = sink.lock() {
                p.0.extend(domains);
                p.1 = Some(Instant::now());
            }
        })?;
        watcher.watch(&root, RecursiveMode::Recursive)?;
        let stop = Arc::new(AtomicBool::new(false));
        let stop2 = stop.clone();
        std::thread::Builder::new().name("cosmo-watch".into()).spawn(move || {
            while !stop2.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(50));
                let batch: Vec<Domain> = {
                    let Ok(mut p) = pending.lock() else { break };
                    match p.1 {
                        Some(t) if t.elapsed() >= DEBOUNCE => {
                            p.1 = None;
                            p.0.drain().collect()
                        }
                        _ => continue,
                    }
                };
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
}
