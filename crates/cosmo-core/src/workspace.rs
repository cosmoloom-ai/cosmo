//! An opened project folder.
//!
//! One Cosmo app at a time works in a workspace: it holds
//! `.cosmo/app.lock` ([`Workspace::lock`]) while the workspace is open, so a
//! second app never drains the same outbox or resumes the same sessions.

use crate::events::{Domain, Revisions};
use crate::store::Store;
use anyhow::Result;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Workspace {
    pub root: PathBuf,
    pub store: Store,
    /// Per-domain change counters for this workspace (see [`crate::events`]).
    pub events: Revisions,
}

impl Workspace {
    pub fn open(root: &Path) -> Result<Self> {
        let root = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        // `\\?\UNC\server\share` (a WSL share) is `\\server\share`.
        let text = root.to_string_lossy().to_string();
        let root = match text.strip_prefix(r"\\?\UNC\") {
            Some(rest) => PathBuf::from(format!(r"\\{rest}")),
            None => PathBuf::from(text.trim_start_matches(r"\\?\")),
        };
        let store = Store::new(&root);
        store.ensure()?;
        crate::memory::ensure_readme(&store)?;
        // Every agent finds Cosmo's skills in `.cosmo/skills` without a sync.
        if let Err(e) = crate::plugins::install_skills(&store) {
            crate::store::log_warn(&format!("could not write the built-in skills: {e}"));
        }
        Ok(Self { root, store, events: Revisions::new() })
    }

    /// Start watching `.cosmo/` and the repository; changes bump
    /// [`Workspace::events`] and then call `on_change` (on the watcher's
    /// thread). Keep the returned watcher alive as long as the workspace is open.
    pub fn watch(&self, on_change: impl Fn(&[Domain]) + Send + 'static) -> Result<crate::watch::WorkspaceWatcher> {
        crate::watch::WorkspaceWatcher::start(&self.root, self.events.clone(), on_change)
    }

    pub fn name(&self) -> String {
        self.root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| self.root.display().to_string())
    }

    pub fn is_git(&self) -> bool {
        self.root.join(".git").exists()
    }

    /// Commands that come with the repository and run on this machine once
    /// the user trusts the workspace ([`crate::config::workspace_trust`]).
    pub fn repo_code(&self) -> RepoCode {
        let cfg = crate::git::worktree_config_as_written(&self.store);
        let hooks = crate::plugins::workspace_hooks(&self.store).into_iter().map(|(id, h)| (id, h.event.name().to_string(), h.command.display())).collect();
        RepoCode { setup: cfg.setup, archive: cfg.archive, hooks }
    }

    /// Take this workspace for this app (see the module docs). `Err` holds
    /// the process id of the running Cosmo that has it open. A lock left by
    /// a Cosmo that is gone is taken over; one this process holds already
    /// is taken again. When the lock cannot be written at all (a read-only
    /// folder) the workspace opens without one.
    pub fn lock(&self) -> std::result::Result<WorkspaceLock, u32> {
        WorkspaceLock::acquire(&self.store.path(LOCK_FILE))
    }
}

/// Commands from `.cosmo/worktree.json` and the workspace's enabled plugins.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RepoCode {
    pub setup: Vec<String>,
    pub archive: Vec<String>,
    /// (plugin id, event, command).
    pub hooks: Vec<(String, String, String)>,
}

impl RepoCode {
    pub fn is_empty(&self) -> bool {
        self.setup.is_empty() && self.archive.is_empty() && self.hooks.is_empty()
    }
}

const LOCK_FILE: &str = "app.lock";

/// `.cosmo/app.lock`, held while this app has the workspace open: the
/// process id and a token of this hold. Removed when dropped (only if it
/// is still this hold's).
#[derive(Debug)]
pub struct WorkspaceLock {
    path: PathBuf,
    /// What this hold wrote; empty when the lock could not be written.
    text: String,
}

impl WorkspaceLock {
    fn acquire(path: &Path) -> std::result::Result<WorkspaceLock, u32> {
        use std::io::Write;
        use std::sync::atomic::{AtomicU64, Ordering};
        static HOLDS: AtomicU64 = AtomicU64::new(0);
        let me = std::process::id();
        let text = format!("{me} {}\n", HOLDS.fetch_add(1, Ordering::Relaxed));
        let unlocked = || WorkspaceLock { path: path.to_path_buf(), text: String::new() };
        for _ in 0..20 {
            match std::fs::OpenOptions::new().write(true).create_new(true).open(path) {
                Ok(mut f) => {
                    if f.write_all(text.as_bytes()).and_then(|_| f.sync_all()).is_err() {
                        drop(f);
                        let _ = std::fs::remove_file(path);
                        return Ok(unlocked());
                    }
                    return Ok(WorkspaceLock { path: path.to_path_buf(), text });
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let held = std::fs::read_to_string(path).unwrap_or_default();
                    match held.split_whitespace().next().and_then(|p| p.parse::<u32>().ok()) {
                        // This process (a workspace opened again): take it.
                        Some(pid) if pid == me => {
                            if crate::store::write_atomic(path, text.as_bytes()).is_err() {
                                return Ok(unlocked());
                            }
                            return Ok(WorkspaceLock { path: path.to_path_buf(), text });
                        }
                        Some(pid) if process_alive(pid) => return Err(pid),
                        // Its Cosmo is gone: stale.
                        Some(_) => remove_if_unchanged(path, &held),
                        // Being written right now, or damaged: stale once old.
                        None => {
                            let old = std::fs::metadata(path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() >= 2);
                            if old {
                                remove_if_unchanged(path, &held);
                            } else {
                                std::thread::sleep(std::time::Duration::from_millis(100));
                            }
                        }
                    }
                }
                Err(e) => {
                    crate::store::log_warn(&format!("could not lock {}: {e}", path.display()));
                    return Ok(unlocked());
                }
            }
        }
        Ok(unlocked())
    }
}

fn remove_if_unchanged(path: &Path, seen: &str) {
    if std::fs::read_to_string(path).unwrap_or_default() == seen {
        let _ = std::fs::remove_file(path);
    }
}

impl Drop for WorkspaceLock {
    fn drop(&mut self) {
        if !self.text.is_empty() {
            remove_if_unchanged(&self.path, &self.text);
        }
    }
}

/// Is process `pid` running?
#[cfg(unix)]
pub fn process_alive(pid: u32) -> bool {
    let Ok(pid) = i32::try_from(pid) else { return false };
    if pid <= 0 {
        return false;
    }
    // SAFETY: signal 0 only checks that the process exists.
    let r = unsafe { libc::kill(pid, 0) };
    r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

/// Is process `pid` running?
#[cfg(windows)]
pub fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ACCESS_DENIED, GetLastError};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    const STILL_ACTIVE: u32 = 259;
    // SAFETY: plain Win32 calls; the handle is closed on every path.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return GetLastError() == ERROR_ACCESS_DENIED;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(h, &mut code) != 0;
        CloseHandle(h);
        ok && code == STILL_ACTIVE
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_app_per_workspace_and_stale_locks_are_taken_over() {
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-ws-lock"));
        std::fs::create_dir_all(&root).unwrap();
        let ws = Workspace::open(&root).unwrap();
        let file = ws.store.path(LOCK_FILE);
        let first = ws.lock().expect("free");
        assert!(std::fs::read_to_string(&file).unwrap().starts_with(&format!("{} ", std::process::id())));
        // This process again (the workspace reopened): taken; the older hold
        // no longer removes it.
        let second = ws.lock().expect("ours");
        drop(first);
        assert!(file.exists());
        drop(second);
        assert!(!file.exists(), "released");

        // Another running process holds it.
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "sh" })
            .args(if cfg!(windows) { ["/C", "ping -n 30 127.0.0.1 >NUL"] } else { ["-c", "sleep 30"] })
            .spawn()
            .unwrap();
        std::fs::write(&file, format!("{} 0\n", child.id())).unwrap();
        assert_eq!(ws.lock().unwrap_err(), child.id());
        child.kill().unwrap();
        child.wait().unwrap();
        // Its process is gone: stale, taken over.
        let third = ws.lock().expect("stale lock taken over");
        assert!(std::fs::read_to_string(&file).unwrap().starts_with(&format!("{} ", std::process::id())));
        drop(third);
        let _ = std::fs::remove_dir_all(root);
    }
}
