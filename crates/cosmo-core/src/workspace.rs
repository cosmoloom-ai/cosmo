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
    /// the process id of the running Cosmo that has it open (0 when it
    /// cannot be told). A lock left by a Cosmo that is gone is taken over;
    /// one this process holds already is shared. When the lock cannot be
    /// written at all (a read-only folder) the workspace opens without one.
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

/// `.cosmo/app.lock`, held while this app has the workspace open.
///
/// What counts is the operating system's lock on the open file: it goes
/// with the process however that ends, so a file left by a crash (whose
/// process id may belong to another program after a restart) never keeps
/// a workspace shut. The file names the holder's process, for the message.
/// On a file system without such locks the process id in the file decides
/// while that process runs. Every hold of one workspace in this process
/// shares the lock; the last one dropped lets go.
#[derive(Debug)]
pub struct WorkspaceLock {
    /// `None` when the lock could not be written at all.
    _hold: Option<std::sync::Arc<Hold>>,
}

#[derive(Debug)]
struct Hold {
    path: PathBuf,
    /// The file, locked; `None` on a file system without locks (the
    /// process id in the file alone).
    file: Option<std::fs::File>,
    /// What this hold wrote.
    text: String,
}

impl WorkspaceLock {
    fn acquire(path: &Path) -> std::result::Result<WorkspaceLock, u32> {
        use std::io::{Seek, Write};
        use std::sync::{Arc, Mutex, Weak};
        use std::sync::atomic::{AtomicU64, Ordering};
        /// This process's holds, so a workspace opened again shares its lock.
        static HELD: Mutex<Vec<Weak<Hold>>> = Mutex::new(Vec::new());
        static HOLDS: AtomicU64 = AtomicU64::new(0);
        let unlocked = WorkspaceLock { _hold: None };
        let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
        held.retain(|w| w.strong_count() > 0);
        if let Some(hold) = held.iter().filter_map(Weak::upgrade).find(|h| h.path == path) {
            return Ok(WorkspaceLock { _hold: Some(hold) });
        }
        let me = std::process::id();
        let text = format!("{me} {}\n", HOLDS.fetch_add(1, Ordering::Relaxed));
        let mut file = match std::fs::OpenOptions::new().read(true).write(true).create(true).truncate(false).open(path) {
            Ok(f) => f,
            Err(e) => {
                crate::store::log_warn(&format!("could not lock {}: {e}", path.display()));
                return Ok(unlocked);
            }
        };
        // A lock just let go can linger a moment in a process being started
        // (it shares the open file until it runs its program): a few tries.
        let mut tries = 0;
        let locked = loop {
            match file.try_lock() {
                Err(std::fs::TryLockError::WouldBlock) if tries < 10 => {
                    tries += 1;
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                other => break other,
            }
        };
        let file = match locked {
            Ok(()) => {
                let written = file.set_len(0).and_then(|_| file.rewind()).and_then(|_| file.write_all(text.as_bytes())).and_then(|_| file.sync_all());
                if written.is_err() {
                    return Ok(unlocked);
                }
                Some(file)
            }
            Err(std::fs::TryLockError::WouldBlock) => return Err(holder(path)),
            // No locks here (some network file systems): the process id decides.
            Err(std::fs::TryLockError::Error(_)) => {
                drop(file);
                if let Some(pid) = live_writer(path).filter(|p| *p != me) {
                    return Err(pid);
                }
                if crate::store::write_atomic(path, text.as_bytes()).is_err() {
                    return Ok(unlocked);
                }
                None
            }
        };
        let hold = Arc::new(Hold { path: path.to_path_buf(), file, text });
        held.push(Arc::downgrade(&hold));
        Ok(WorkspaceLock { _hold: Some(hold) })
    }
}

/// The process holding the lock file at `path`: the id it wrote just after
/// taking the lock (an empty file is read again for a moment), else the
/// running app that has the workspace open (on Windows the lock keeps
/// others from reading the file); 0 when neither says.
fn holder(path: &Path) -> u32 {
    for _ in 0..10 {
        let Ok(text) = std::fs::read_to_string(path) else { break };
        if let Some(pid) = text.split_whitespace().next().and_then(|p| p.parse().ok()) {
            return pid;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let root = path.parent().and_then(Path::parent);
    root.and_then(|r| crate::control::instances().into_iter().find(|i| i.workspaces.iter().any(|w| crate::git::same_path(w, r)))).map_or(0, |i| i.pid)
}

/// The process that wrote the lock file, if it still runs: a process with
/// that id that started after the file was written is another program.
fn live_writer(path: &Path) -> Option<u32> {
    let pid: u32 = std::fs::read_to_string(path).ok()?.split_whitespace().next()?.parse().ok()?;
    let written = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
    let written = written.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
    started_by(pid, written).then_some(pid)
}

impl Drop for Hold {
    fn drop(&mut self) {
        match &self.file {
            // Still locked: nobody else wrote it. Emptied (and left in place:
            // removing a file another process may have open and be about to
            // lock would let two take it); the lock goes with the handle.
            Some(f) => {
                let _ = f.set_len(0);
            }
            None => {
                if std::fs::read_to_string(&self.path).unwrap_or_default() == self.text {
                    let _ = std::fs::remove_file(&self.path);
                }
            }
        }
    }
}

/// Unix time process `pid` started, as the system tells it (`None` when it
/// does not: not running, or another user's process it will not show).
pub fn process_started(pid: u32) -> Option<i64> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};
    let pid = Pid::from_u32(pid);
    let mut sys = System::new();
    sys.refresh_processes_specifics(ProcessesToUpdate::Some(&[pid]), ProcessRefreshKind::new());
    sys.process(pid).map(|p| p.start_time() as i64).filter(|t| *t > 0)
}

/// Is process `pid` running, and the one that was already running at Unix
/// time `at` (when it wrote something)? A process with that id that started
/// later is another program that got the id after the writer ended (after a
/// restart, say). When the start time is unknown, running is enough.
pub fn started_by(pid: u32, at: i64) -> bool {
    // Start times are whole seconds, and clocks round: a little slack.
    process_alive(pid) && process_started(pid).is_none_or(|t| t <= at + 2)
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

    /// The operating system's lock decides, not a process id in a file:
    /// a file left behind is taken over (even when its id is a running
    /// program's now), a workspace opened again in this process shares the
    /// hold, and a hold on the file elsewhere keeps the workspace shut.
    #[test]
    fn one_app_per_workspace_and_stale_locks_are_taken_over() {
        use std::io::Write;
        let root = std::env::temp_dir().join(crate::model::new_id("cosmo-ws-lock"));
        std::fs::create_dir_all(&root).unwrap();
        let ws = Workspace::open(&root).unwrap();
        let file = ws.store.path(LOCK_FILE);
        // On Windows a lock keeps the file from being read, even here.
        let content = || if cfg!(unix) { std::fs::read_to_string(&file).unwrap() } else { String::new() };
        let me = format!("{} ", std::process::id());

        // Left by an app that is gone; its id now a running program's.
        let mut child = std::process::Command::new(if cfg!(windows) { "cmd" } else { "sh" })
            .args(if cfg!(windows) { ["/C", "ping -n 30 127.0.0.1 >NUL"] } else { ["-c", "sleep 30"] })
            .spawn()
            .unwrap();
        std::fs::write(&file, format!("{} 0\n", child.id())).unwrap();
        let first = ws.lock().expect("an id in a file is no hold");
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(cfg!(windows) || content().starts_with(&me));

        // This process again (the workspace reopened): the same hold.
        let second = ws.lock().expect("ours");
        drop(first);
        let elsewhere = || std::fs::OpenOptions::new().read(true).write(true).open(&file).unwrap();
        assert!(matches!(elsewhere().try_lock(), Err(std::fs::TryLockError::WouldBlock)), "still held");
        drop(second);
        assert_eq!(content(), "", "released");

        // Held elsewhere (as another app would). A process another test is
        // starting may share the file a moment longer: a few tries.
        let other = elsewhere();
        let mut tries = 0;
        while other.try_lock().is_err() && tries < 100 {
            tries += 1;
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        (&other).write_all(b"4242 0\n").unwrap();
        let refused = ws.lock().unwrap_err();
        assert!(cfg!(windows) || refused == 4242, "{refused}");
        drop(other);
        drop(ws.lock().expect("free once the other lets go"));
        let _ = std::fs::remove_dir_all(root);
    }

    /// A process id is only the writer's while that process started before
    /// the write.
    #[test]
    fn a_reused_process_id_is_not_the_writer() {
        let me = std::process::id();
        let started = process_started(me).expect("this process's start time");
        assert!(started <= crate::model::now() + 2);
        assert!(started_by(me, crate::model::now()));
        assert!(!started_by(me, started - 60), "started after the write: another program");
    }
}
