//! The `.cosmo` folder inside a workspace. Every file Cosmo owns lives here,
//! as plain JSON or Markdown, so Claude Code, Codex, Antigravity and people
//! can all read it.

use anyhow::{Context, Result};
use serde::{Serialize, de::DeserializeOwned};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug)]
pub struct Store {
    root: PathBuf,
}

impl Store {
    pub const DIR: &'static str = ".cosmo";

    pub fn new(workspace: &Path) -> Self {
        Self { root: workspace.join(Self::DIR) }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    pub fn memory_dir(&self) -> PathBuf {
        self.path("memory")
    }
    /// The user's own notes (Project › Notes); agents do not read them.
    pub fn notes_dir(&self) -> PathBuf {
        self.path("notes")
    }
    pub fn bus_dir(&self) -> PathBuf {
        self.path("bus")
    }
    pub fn runs_dir(&self) -> PathBuf {
        self.path("runs")
    }
    pub fn worktrees_dir(&self) -> PathBuf {
        self.path("worktrees")
    }
    pub fn diagrams_dir(&self) -> PathBuf {
        self.path("diagrams")
    }
    pub fn skills_dir(&self) -> PathBuf {
        self.path("skills")
    }
    pub fn plugins_dir(&self) -> PathBuf {
        self.path("plugins")
    }

    /// Create the folder layout and a `.gitignore` for runtime-only files.
    pub fn ensure(&self) -> Result<()> {
        for dir in [
            self.root.clone(),
            self.memory_dir(),
            self.bus_dir(),
            self.runs_dir(),
            self.diagrams_dir(),
            self.skills_dir(),
            self.plugins_dir(),
        ] {
            fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
        }
        let ignore = self.path(".gitignore");
        if !ignore.exists() {
            fs::write(&ignore, "bus/\nruns/\nworktrees/\n*.lock\n*.tmp~\n*.corrupt-*\n")?;
        }
        Ok(())
    }

    pub fn read_json<T: DeserializeOwned + Default>(&self, rel: &str) -> T {
        read_json(&self.path(rel))
    }

    pub fn write_json<T: Serialize>(&self, rel: &str, value: &T) -> Result<()> {
        let path = self.path(rel);
        let _lock = FileLock::acquire(&path);
        write_json(&path, value)
    }

    /// Locked read-modify-write of a `.cosmo` JSON file (see [`update_json`]).
    pub fn update_json<T, R>(&self, rel: &str, f: impl FnOnce(&mut T) -> R) -> Result<R>
    where
        T: Serialize + DeserializeOwned + Default,
    {
        update_json(&self.path(rel), f)
    }

    pub fn read_text(&self, rel: &str) -> String {
        fs::read_to_string(self.path(rel)).unwrap_or_default()
    }

    pub fn write_text(&self, rel: &str, text: &str) -> Result<()> {
        write_atomic(&self.path(rel), text.as_bytes())
    }
}

/// For a saved field whose type a newer Cosmo may extend, such as an enum
/// given a new value (`#[serde(deserialize_with = "crate::store::or_default")]`):
/// a value this build cannot read becomes the default, instead of an error
/// that would make the whole file unreadable and have it kept aside. Input
/// (CLI, MCP) still parses the type strictly.
pub fn or_default<'de, D: serde::Deserializer<'de>, T: DeserializeOwned + Default>(d: D) -> std::result::Result<T, D::Error> {
    Ok(lenient(d)?.unwrap_or_default())
}

/// [`or_default`] for a field with its own fallback: `None` for a value this
/// build cannot read.
pub fn lenient<'de, D: serde::Deserializer<'de>, T: DeserializeOwned>(d: D) -> std::result::Result<Option<T>, D::Error> {
    use serde::Deserialize;
    Ok(serde_json::from_value(serde_json::Value::deserialize(d)?).ok())
}

/// Read a JSON file for display. A missing or empty file gives the default.
/// A file that is not UTF-8 text or does not parse is kept as
/// `<name>.corrupt-<unix time>` and the default is returned, so one bad write
/// never stops the app (logged, no popup). Never write what this returns back
/// over the file: use [`update_json`], which refuses to.
pub fn read_json<T: DeserializeOwned + Default>(path: &Path) -> T {
    try_read_json(path).unwrap_or_else(|e| {
        log_warn(&format!("{e:#}"));
        T::default()
    })
}

/// Read a JSON file, failing instead of guessing. A missing or empty file
/// gives the default. A damaged file (not UTF-8, not valid JSON) is moved
/// aside as `<name>.corrupt-<unix time>` and is an error; so is a file that
/// exists but cannot be read (permissions, another program holding it), which
/// is left where it is.
pub fn try_read_json<T: DeserializeOwned + Default>(path: &Path) -> Result<T> {
    let _p = crate::perf::probe("json", || path.display().to_string());
    let bytes = match fs::read(path) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(T::default()),
        Err(e) => return Err(e).with_context(|| format!("could not read {}", path.display())),
    };
    let text = match String::from_utf8(bytes) {
        Ok(t) => t,
        Err(e) => {
            let kept = quarantine(path);
            anyhow::bail!("{} is not UTF-8 text ({e}); kept as {}", path.display(), kept.display());
        }
    };
    // A UTF-8 byte-order mark (Notepad, PowerShell 5.1 `Set-Content -Encoding utf8`) is not JSON;
    // without this a hand-edited config was treated as corrupt and replaced by the defaults.
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    if text.trim().is_empty() {
        return Ok(T::default());
    }
    match serde_json::from_str(text) {
        Ok(v) => Ok(v),
        Err(e) => {
            let kept = quarantine(path);
            anyhow::bail!("{} is not valid JSON ({e}); kept as {}", path.display(), kept.display())
        }
    }
}

/// Move a damaged file aside as `<name>.corrupt-<unix time>`. Keeps
/// the three newest recovery copies of a file, pruning older ones only once
/// the new copy is safely written; they are never restored by themselves.
fn quarantine(path: &Path) -> PathBuf {
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let target = path.with_file_name(format!("{name}.corrupt-{}", crate::model::now()));
    let kept = fs::rename(path, &target).is_ok() || fs::copy(path, &target).is_ok();
    if kept {
        prune_copies(path, &format!("{name}.corrupt-"), RECOVERY_COPIES);
    }
    target
}

/// Recovery copies kept per file (`session-backups/`).
pub const RECOVERY_COPIES: usize = 3;

/// Remove all but the `keep` newest siblings of `path` named `<prefix><n>`.
fn prune_copies(path: &Path, prefix: &str, keep: usize) {
    let Some(dir) = path.parent() else { return };
    let Ok(rd) = fs::read_dir(dir) else { return };
    let mut copies: Vec<(i64, PathBuf)> = rd
        .flatten()
        .filter_map(|e| {
            let n = e.file_name().to_string_lossy().strip_prefix(prefix)?.parse::<i64>().ok()?;
            Some((n, e.path()))
        })
        .collect();
    copies.sort_by_key(|c| std::cmp::Reverse(c.0));
    for (_, p) in copies.into_iter().skip(keep) {
        let _ = fs::remove_file(p);
    }
}

/// Rolling layout snapshots: after a save, a copy of `path` goes to
/// `session-snapshots/` beside it when there is none yet or the newest is
/// at least 15 minutes old (by its time, so the interval survives
/// restarts) and differs; at most 48 are kept. Never restored by
/// themselves: a layout lost to a bad save is copied back by hand.
pub fn rolling_snapshot(path: &Path) {
    rolling_snapshot_every(path, std::time::Duration::from_secs(15 * 60));
}

pub const SNAPSHOTS_KEPT: usize = 48;

fn rolling_snapshot_every(path: &Path, every: std::time::Duration) {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name().map(|n| n.to_string_lossy().to_string())) else { return };
    let Ok(now_bytes) = fs::read(path) else { return };
    let snaps = dir.join("session-snapshots");
    let prefix = format!("{name}.");
    let newest = fs::read_dir(&snaps).ok().and_then(|rd| {
        rd.flatten()
            .filter_map(|e| {
                let n = e.file_name().to_string_lossy().strip_prefix(&prefix)?.parse::<i64>().ok()?;
                Some((n, e.path()))
            })
            .max_by_key(|c| c.0)
    });
    if let Some((n, p)) = &newest {
        let age = crate::model::now().saturating_sub(*n);
        if age < every.as_secs() as i64 || fs::read(p).is_ok_and(|b| b == now_bytes) {
            return;
        }
    }
    let _ = fs::create_dir_all(&snaps);
    let target = snaps.join(format!("{name}.{}", crate::model::now()));
    if write_atomic(&target, &now_bytes).is_ok() {
        prune_copies(&target, &prefix, SNAPSHOTS_KEPT);
    }
}

pub fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let text = serde_json::to_string_pretty(value)?;
    write_atomic(path, text.as_bytes())
}

/// Read, change and write a JSON file under its lock, so the app and the
/// `cosmo` CLI never lose each other's updates. When the file cannot be read
/// or does not parse nothing is written (a damaged file is kept aside first,
/// see [`try_read_json`]): defaults never replace real data. Nor is it
/// when the lock cannot be had within a few seconds.
pub fn update_json<T, R>(path: &Path, f: impl FnOnce(&mut T) -> R) -> Result<R>
where
    T: Serialize + DeserializeOwned + Default,
{
    // Without the lock another writer's update could be lost: fail instead.
    let _lock = FileLock::try_acquire(path)?;
    let mut value: T = try_read_json(path)?;
    let out = f(&mut value);
    write_json(path, &value)?;
    Ok(out)
}

/// Write `value` over a JSON file the caller read earlier and holds whole
/// (settings), under the file's lock. Nothing is written when the file on
/// disk cannot be read or does not parse (a damaged file is kept aside
/// first, see [`try_read_json`]): what the caller holds may be the defaults
/// [`read_json`] fell back to, and those never replace real data. Nor is it
/// when the lock cannot be had within a few seconds.
pub fn replace_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    // Without the lock another writer's update could be lost: fail instead.
    let _lock = FileLock::try_acquire(path)?;
    try_read_json::<serde_json::Value>(path)?;
    write_json(path, value)
}

/// Set some top-level fields of a JSON object file under its lock, leaving
/// the others as they are on disk (settings another Cosmo may have changed
/// meanwhile). Nothing is written when the file cannot be read, does not
/// parse (see [`try_read_json`]) or is not an object, nor when the lock
/// cannot be had within a few seconds.
pub fn set_json_fields(path: &Path, fields: &[(&str, serde_json::Value)]) -> Result<()> {
    // Without the lock another writer's update could be lost: fail instead.
    let _lock = FileLock::try_acquire(path)?;
    let mut value: serde_json::Value = try_read_json(path)?;
    if value.is_null() {
        value = serde_json::Value::Object(Default::default());
    }
    let Some(map) = value.as_object_mut() else { anyhow::bail!("{} is not a JSON object", path.display()) };
    for (k, v) in fields {
        map.insert((*k).to_string(), v.clone());
    }
    write_json(path, &value)
}

/// Write through a temp file and rename, so readers never see half a file.
/// The temp name is unique per process and call, so two writers never share it.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<()> {
    swap(path, bytes, None, None).map(drop)
}

/// [`replace_file`] over a file the caller read as `before` and changed:
/// nothing is written (`Ok(false)`) when it no longer holds exactly that.
pub fn replace_unchanged(path: &Path, bytes: &[u8], before: &[u8]) -> Result<bool> {
    replace_file(path, bytes, Some(before))
}

/// Write a file of the user's (one they edit, their `CLAUDE.md`, a file
/// with conflicts resolved) as [`write_atomic`] does, so a crash or a full
/// disk leaves the old file whole, keeping what makes it theirs:
/// - a symlink stays a link: the file it points at is written;
/// - the file keeps its permissions (a script stays executable);
/// - a file with other hard links is written in place, as a rename would
///   split it from them;
/// - with `before` (what the caller read and changed), nothing is written
///   (`Ok(false)`) when the file no longer holds exactly that, someone
///   having changed it meanwhile. The check comes just before the rename,
///   not with it.
///
/// A write that fails or is refused leaves no temp file behind.
/// `Ok(true)`: written.
pub fn replace_file(path: &Path, bytes: &[u8], before: Option<&[u8]>) -> Result<bool> {
    let target = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let meta = fs::metadata(&target).ok();
    #[cfg(unix)]
    if meta.as_ref().is_some_and(|m| std::os::unix::fs::MetadataExt::nlink(m) > 1) {
        if before.is_some_and(|before| fs::read(&target).ok().as_deref() != Some(before)) {
            return Ok(false);
        }
        let written = (|| {
            use std::io::Write;
            let mut f = fs::OpenOptions::new().write(true).truncate(true).open(&target)?;
            f.write_all(bytes)?;
            sync(&f)
        })();
        written.with_context(|| format!("write {}", target.display()))?;
        return Ok(true);
    }
    swap(&target, bytes, before, meta.map(|m| m.permissions()))
}

/// Write `bytes` to a temp file beside `path` (with `perms`, when given)
/// and rename it over `path`; with `before`, only while `path` still holds
/// exactly that (`Ok(false)` otherwise).
fn swap(path: &Path, bytes: &[u8], before: Option<&[u8]>, perms: Option<fs::Permissions>) -> Result<bool> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.{}-{}.tmp~", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    // The bytes reach the disk before the rename does: after a power loss
    // or a system crash the file is the old one or the new one, never an
    // empty one.
    let written = (|| {
        use std::io::Write;
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        if let Some(perms) = perms {
            f.set_permissions(perms)?;
        }
        sync(&f)
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e).with_context(|| format!("write {}", tmp.display()));
    }
    if let Some(before) = before
        && fs::read(path).ok().as_deref() != Some(before)
    {
        let _ = fs::remove_file(&tmp);
        return Ok(false);
    }
    // Windows refuses to replace a file another process has open for a
    // moment (antivirus, a reader): retry briefly before giving up.
    let mut tries = 0;
    loop {
        match fs::rename(&tmp, path) {
            Ok(()) => {
                // The rename itself is in the folder: on Unix that is synced
                // too (best effort; some file systems refuse).
                #[cfg(unix)]
                if let Some(dir) = path.parent().and_then(|d| fs::File::open(d).ok()) {
                    let _ = sync(&dir);
                }
                return Ok(true);
            }
            Err(_) if tries < 20 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                return Err(e).with_context(|| format!("replace {}", path.display()));
            }
        }
    }
}

/// Flush a file's data to the disk. On Unix a plain `fsync`: `sync_all` on
/// macOS is `F_FULLFSYNC`, which also waits for the drive's own cache and
/// costs tens of milliseconds per settings save on the UI thread.
fn sync(f: &fs::File) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::fd::AsRawFd;
        // SAFETY: `fsync` on a descriptor this `File` owns and keeps open.
        if unsafe { libc::fsync(f.as_raw_fd()) } == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
    }
    #[cfg(not(unix))]
    {
        f.sync_all()
    }
}

/// Append one line to a file under its lock (JSONL logs shared by the app
/// and the CLI).
pub fn append_line(path: &Path, line: &str) -> Result<()> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let _lock = FileLock::acquire(path);
    let mut f = fs::OpenOptions::new().create(true).append(true).open(path)?;
    let mut buf = line.trim_end_matches('\n').to_string();
    buf.push('\n');
    f.write_all(buf.as_bytes())?;
    Ok(())
}

/// A simple cross-process lock: `<file>.lock`, created exclusively, holding
/// the holder's process id and a mark of this hold. A lock whose process is
/// gone, or older than [`FileLock::STALE`], belongs to a crashed writer and
/// is taken over. If the lock cannot be had within a few seconds,
/// [`FileLock::acquire`] goes on without it (logged) rather than hanging;
/// [`FileLock::try_acquire`] fails.
pub struct FileLock {
    /// The lock file and what this hold wrote in it; `None`: not held.
    held: Option<(PathBuf, String)>,
}

impl FileLock {
    pub const STALE: std::time::Duration = std::time::Duration::from_secs(10);

    /// Take the lock, or go on without it after a few seconds (logged).
    pub fn acquire(file: &Path) -> FileLock {
        FileLock::try_acquire(file).unwrap_or_else(|e| {
            log_warn(&format!("{e:#}; writing without the lock"));
            FileLock { held: None }
        })
    }

    /// Take the lock, or fail when it cannot be had within a few seconds.
    pub fn try_acquire(file: &Path) -> Result<FileLock> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static HOLDS: AtomicU64 = AtomicU64::new(0);
        let name = file.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let path = file.with_file_name(format!("{name}.lock"));
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut f) => {
                    use std::io::Write;
                    let mark = format!("{} {}", std::process::id(), HOLDS.fetch_add(1, Ordering::Relaxed));
                    if f.write_all(mark.as_bytes()).is_ok() {
                        return Ok(FileLock { held: Some((path, mark)) });
                    }
                    // A lock no one can tell is ours would wait out `STALE`.
                    drop(f);
                    let _ = fs::remove_file(&path);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    // Its writer is gone (crashed or killed): taken over at
                    // once instead of after `STALE`. Removed only if still the
                    // same hold, so two takers never remove each other's.
                    let held = fs::read_to_string(&path).unwrap_or_default();
                    let pid = held.split_whitespace().next().and_then(|p| p.parse::<u32>().ok());
                    if pid.is_some_and(|p| p != std::process::id() && !crate::workspace::process_alive(p))
                        && fs::read_to_string(&path).is_ok_and(|now| now == held)
                        && fs::remove_file(&path).is_ok()
                    {
                        continue;
                    }
                    let stale = fs::metadata(&path)
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.elapsed().ok())
                        .is_some_and(|age| age > Self::STALE);
                    // (A lock that cannot be removed waits out the deadline
                    // below instead of spinning.)
                    if stale && fs::remove_file(&path).is_ok() {
                        continue;
                    }
                }
                Err(_) => {}
            }
            if std::time::Instant::now() >= deadline {
                anyhow::bail!("could not lock {}", file.display());
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
}

impl Drop for FileLock {
    /// Removes the lock only while it is still this hold's: a writer that
    /// took it over as stale has its own now, and removing that would let a
    /// third one in beside it.
    fn drop(&mut self) {
        if let Some((path, mark)) = self.held.take()
            && fs::read_to_string(&path).is_ok_and(|now| now == mark)
        {
            let _ = fs::remove_file(path);
        }
    }
}

/// A warning for the log, never a popup: stderr and `<config dir>/cosmo/cosmo.log`.
pub fn log_warn(msg: &str) {
    log_at(LogLevel::Warn, msg);
}

/// A note for the log that is kept only with `COSMO_LOG=debug`.
pub fn log_debug(msg: &str) {
    log_at(LogLevel::Debug, msg);
}

/// How much goes to the log: `COSMO_LOG=off|warn|debug`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum LogLevel {
    Off,
    Warn,
    Debug,
}

pub fn log_level() -> LogLevel {
    match std::env::var("COSMO_LOG").unwrap_or_default().trim().to_ascii_lowercase().as_str() {
        "off" | "none" | "0" => LogLevel::Off,
        "debug" | "trace" | "all" => LogLevel::Debug,
        _ => LogLevel::Warn,
    }
}

/// The log of this program: `cosmo.log` for the app, `cosmo-cli.log` for
/// the `cosmo` command (one log per process).
pub fn log_path() -> PathBuf {
    let cli = std::env::current_exe().ok().and_then(|e| e.file_stem().map(|s| s.to_string_lossy().to_string())).is_some_and(|s| s == "cosmo");
    crate::config::AppConfig::dir().join(if cli { "cosmo-cli.log" } else { "cosmo.log" })
}

/// Logs past 1 MB are rotated: `x.log` → `x.log.1` → `x.log.2` (the oldest goes).
pub const LOG_KEEP: usize = 2;

fn rotate_log(path: &Path) {
    for i in (1..LOG_KEEP).rev() {
        let _ = fs::rename(path.with_extension(format!("log.{i}")), path.with_extension(format!("log.{}", i + 1)));
    }
    let _ = fs::rename(path, path.with_extension("log.1"));
}

/// The log files, newest first (for crash reports).
pub fn log_files() -> Vec<PathBuf> {
    let path = log_path();
    std::iter::once(path.clone()).chain((1..=LOG_KEEP).map(|i| path.with_extension(format!("log.{i}")))).filter(|p| p.exists()).collect()
}

fn log_at(level: LogLevel, msg: &str) {
    use std::io::Write;
    let wanted = log_level();
    if level > wanted || wanted == LogLevel::Off {
        return;
    }
    eprintln!("cosmo: {msg}");
    let path = log_path();
    if let Some(dir) = path.parent() {
        let _ = fs::create_dir_all(dir);
    }
    if fs::metadata(&path).map(|m| m.len() > 1 << 20).unwrap_or(false) {
        rotate_log(&path);
    }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&path) {
        let tag = if level == LogLevel::Debug { " debug" } else { "" };
        let _ = writeln!(f, "{}{tag} {msg}", crate::model::now());
    }
}

/// Insert or replace a block delimited by Cosmo markers in a text file
/// (`CLAUDE.md`, `AGENTS.md`), leaving everything else the user wrote
/// untouched. The file is the user's: a symlink is written through (the
/// link stays), a file that cannot be read or is not UTF-8 text is an error
/// (never replaced by the block alone), its line endings and permissions
/// are kept, and it is not written when the block is already there. When it
/// changes while being written the block goes in once more on what it holds
/// then.
pub fn upsert_managed_block(path: &Path, body: &str) -> Result<()> {
    use crate::trust::{Located, locate};
    let target = match locate(path) {
        Located::At(target) => target,
        Located::Absent => path.to_path_buf(),
        Located::Broken => anyhow::bail!("{} is not a file Cosmo can write to", path.display()),
    };
    for _ in 0..2 {
        let raw = match fs::read(&target) {
            Ok(raw) => Some(raw),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e).with_context(|| format!("could not read {}", target.display())),
        };
        let existing = match &raw {
            Some(raw) => std::str::from_utf8(raw).with_context(|| format!("{} is not UTF-8 text", target.display()))?,
            None => "",
        };
        let next = with_managed_block(existing, body);
        let Some(raw) = &raw else { return write_atomic(&target, next.as_bytes()) };
        if next == existing || replace_file(&target, next.as_bytes(), Some(raw))? {
            return Ok(());
        }
    }
    anyhow::bail!("{} kept changing while Cosmo wrote to it", path.display())
}

/// `existing` with Cosmo's block holding `body`: in place of the block it
/// has, else after its text; in its line endings (`\r\n` when it uses them).
fn with_managed_block(existing: &str, body: &str) -> String {
    const BEGIN: &str = "<!-- cosmo:begin -->";
    const END: &str = "<!-- cosmo:end -->";
    let nl = if existing.contains("\r\n") { "\r\n" } else { "\n" };
    let block = format!("{BEGIN}{nl}{}{nl}{END}", body.trim().lines().collect::<Vec<_>>().join(nl));
    match (existing.find(BEGIN), existing.find(END)) {
        (Some(a), Some(b)) if b > a => format!("{}{}{}", &existing[..a], block, &existing[b + END.len()..]),
        _ if existing.trim().is_empty() => format!("{block}{nl}"),
        _ => format!("{}{nl}{nl}{block}{nl}", existing.trim_end()),
    }
}

/// The workspace a folder belongs to: the nearest folder above it (or
/// itself) with a `.cosmo` folder; `cwd` when there is none. Cosmo's own
/// folder in the home directory (`~/.cosmo`, where worktrees live) is not
/// a workspace marker: without this every folder under the home directory
/// that is not a workspace counted as one at `~`.
pub fn find_workspace(cwd: &Path) -> PathBuf {
    find_workspace_in(cwd, &own_folders())
}

/// Cosmo's own folders in the home: `~/.cosmo`, and the real home's too
/// while a test run moves the home ([`crate::home`]): its temp folders are
/// under the real home.
fn own_folders() -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = crate::worktrees::default_base().parent().map(Path::to_path_buf).into_iter().collect();
    v.extend(dirs::home_dir().map(|h| h.join(".cosmo")));
    v
}

fn find_workspace_in(cwd: &Path, own: &[PathBuf]) -> PathBuf {
    let real = |p: &Path| crate::git::canonical(p);
    let mut dir = cwd;
    loop {
        let marker = dir.join(Store::DIR);
        if marker.is_dir() && !dir.ends_with("worktrees") && !own.iter().any(|g| crate::git::same_path(&real(&marker), &real(g))) {
            return dir.to_path_buf();
        }
        match dir.parent() {
            Some(p) => dir = p,
            None => return cwd.to_path_buf(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `~/.cosmo` (Cosmo's worktrees) never makes the home folder a
    /// workspace; a real workspace above the folder still does.
    #[test]
    fn workspace_lookup_skips_cosmos_own_folder() {
        let home = std::env::temp_dir().join(crate::model::new_id("cosmo-find-ws"));
        let global = home.join(".cosmo");
        fs::create_dir_all(global.join("worktrees")).unwrap();
        let loose = home.join("code").join("app");
        fs::create_dir_all(&loose).unwrap();
        // Cosmo's own folders too: the temp folder may be under the home folder.
        let own: Vec<PathBuf> = std::iter::once(global.clone()).chain(own_folders()).collect();
        assert_eq!(find_workspace_in(&loose, &own), loose, "no workspace: the folder itself");
        let ws = home.join("code");
        fs::create_dir_all(ws.join(Store::DIR)).unwrap();
        assert_eq!(find_workspace_in(&loose, &own), ws);
        let wt = global.join("worktrees").join("repo");
        fs::create_dir_all(&wt).unwrap();
        assert_eq!(find_workspace_in(&wt, &own), wt);
        let _ = fs::remove_dir_all(&home);
    }

    /// Recovery copies (three newest kept) and rolling layout
    /// snapshots (first at once, then only after the interval and when
    /// changed, 48 kept).
    #[test]
    fn recovery_copies_and_rolling_snapshots() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-store-snap"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("terminals.json");
        for n in [10, 20, 30, 40] {
            fs::write(dir.join(format!("terminals.json.corrupt-{n}")), "x").unwrap();
        }
        fs::write(&file, "{ not json").unwrap();
        assert!(try_read_json::<Vec<String>>(&file).is_err());
        let copies: Vec<_> = fs::read_dir(&dir).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains(".corrupt-")).collect();
        assert_eq!(copies.len(), RECOVERY_COPIES);
        assert!(!dir.join("terminals.json.corrupt-10").exists() && !dir.join("terminals.json.corrupt-20").exists());

        let snaps = dir.join("session-snapshots");
        fs::write(&file, "[1]").unwrap();
        rolling_snapshot(&file);
        assert_eq!(fs::read_dir(&snaps).unwrap().count(), 1, "the first save is copied at once");
        fs::write(&file, "[2]").unwrap();
        rolling_snapshot(&file);
        assert_eq!(fs::read_dir(&snaps).unwrap().count(), 1, "not again within 15 minutes");
        // Older snapshots (by name): a changed file is copied, an unchanged one not.
        for e in fs::read_dir(&snaps).unwrap().flatten() {
            fs::rename(e.path(), snaps.join("terminals.json.1000")).unwrap();
        }
        rolling_snapshot(&file);
        assert_eq!(fs::read_dir(&snaps).unwrap().count(), 2);
        for i in 0..60 {
            fs::write(snaps.join(format!("terminals.json.{}", 2000 + i)), format!("[{i}]")).unwrap();
        }
        fs::write(&file, "[new]").unwrap();
        rolling_snapshot_every(&file, std::time::Duration::ZERO);
        assert_eq!(fs::read_dir(&snaps).unwrap().count(), SNAPSHOTS_KEPT);
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn managed_block_is_replaced_in_place() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("AGENTS.md");
        fs::write(&file, "# Mine\n").unwrap();
        upsert_managed_block(&file, "one").unwrap();
        upsert_managed_block(&file, "two").unwrap();
        let text = fs::read_to_string(&file).unwrap();
        assert!(text.starts_with("# Mine"));
        assert!(text.contains("two") && !text.contains("one"));
        fs::remove_dir_all(dir).ok();
    }

    /// The user's CLAUDE.md / AGENTS.md: kept through a symlink, in its own
    /// line endings, never replaced when it cannot be read as text, and not
    /// written again when nothing changes.
    #[test]
    fn managed_block_respects_the_users_file() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-block"));
        fs::create_dir_all(&dir).unwrap();
        let crlf = dir.join("CLAUDE.md");
        fs::write(&crlf, "# Mine\r\nline\r\n").unwrap();
        upsert_managed_block(&crlf, "a\nb").unwrap();
        assert_eq!(fs::read_to_string(&crlf).unwrap(), "# Mine\r\nline\r\n\r\n<!-- cosmo:begin -->\r\na\r\nb\r\n<!-- cosmo:end -->\r\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let before = fs::metadata(&crlf).unwrap().ino();
            upsert_managed_block(&crlf, "a\nb").unwrap();
            assert_eq!(fs::metadata(&crlf).unwrap().ino(), before, "unchanged: not written");
            let real = dir.join("shared.md");
            fs::write(&real, "# Shared\n").unwrap();
            let link = dir.join("AGENTS.md");
            std::os::unix::fs::symlink(&real, &link).unwrap();
            upsert_managed_block(&link, "x").unwrap();
            assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "the link stays");
            assert!(fs::read_to_string(&real).unwrap().starts_with("# Shared\n\n<!-- cosmo:begin -->\nx\n"));
        }
        let binary = dir.join("GEMINI.md");
        fs::write(&binary, b"# Mine \xff\xfe\n").unwrap();
        assert!(upsert_managed_block(&binary, "x").is_err());
        assert_eq!(fs::read(&binary).unwrap(), b"# Mine \xff\xfe\n");
        let fresh = dir.join("new").join("AGENTS.md");
        upsert_managed_block(&fresh, "y").unwrap();
        assert_eq!(fs::read_to_string(&fresh).unwrap(), "<!-- cosmo:begin -->\ny\n<!-- cosmo:end -->\n");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn replace_unchanged_keeps_a_file_someone_changed() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-swap"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("f.txt");
        fs::write(&file, "theirs").unwrap();
        assert!(!replace_unchanged(&file, b"mine", b"before").unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), "theirs");
        assert!(replace_unchanged(&file, b"mine", b"theirs").unwrap());
        assert_eq!(fs::read_to_string(&file).unwrap(), "mine");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1, "no temp file left");
        fs::remove_dir_all(dir).ok();
    }

    /// The check against what was read holds through a symlink and for a
    /// file with other hard links (written in place) as well; the link
    /// stays, the permissions too, and nothing is left beside the file.
    #[cfg(unix)]
    #[test]
    fn replace_file_keeps_links_and_permissions_and_refuses_a_changed_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-replace"));
        fs::create_dir_all(&dir).unwrap();
        let real = dir.join("run.sh");
        fs::write(&real, "one").unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o750)).unwrap();
        let link = dir.join("link.sh");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        assert!(!replace_file(&link, b"two", Some(b"other")).unwrap(), "changed since it was read");
        assert_eq!(fs::read_to_string(&real).unwrap(), "one");
        assert!(replace_file(&link, b"two", Some(b"one")).unwrap());
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink(), "the link stays");
        assert_eq!(fs::read_to_string(&real).unwrap(), "two");
        assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o750);
        let hard = dir.join("hard.sh");
        fs::hard_link(&real, &hard).unwrap();
        assert!(!replace_file(&real, b"three", Some(b"one")).unwrap());
        assert_eq!(fs::read_to_string(&hard).unwrap(), "two");
        assert!(replace_file(&real, b"three", Some(b"two")).unwrap());
        assert_eq!(fs::read_to_string(&hard).unwrap(), "three", "still one file");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 3, "no temp or backup file left");
        fs::remove_dir_all(dir).ok();
    }

    /// Settings saves held off by another writer's lock fail after a few
    /// seconds instead of writing without it: the file stays as it was.
    #[test]
    fn settings_saves_never_write_without_the_lock() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-settings-lock"));
        fs::create_dir_all(&dir).unwrap();
        let (whole, fields) = (dir.join("config.json"), dir.join("app.json"));
        for f in [&whole, &fields] {
            fs::write(f, r#"{"a": 1}"#).unwrap();
            // A live writer (this process, another hold) has it.
            fs::write(f.with_file_name(format!("{}.lock", f.file_name().unwrap().to_string_lossy())), format!("{} 999999998", std::process::id())).unwrap();
        }
        let t = std::time::Instant::now();
        let replaced = std::thread::spawn({
            let whole = whole.clone();
            move || replace_json(&whole, &serde_json::json!({"a": 2}))
        });
        let set = set_json_fields(&fields, &[("a", serde_json::json!(2))]);
        let replaced = replaced.join().unwrap();
        assert!(t.elapsed() >= std::time::Duration::from_secs(3));
        for (res, f) in [(replaced, &whole), (set, &fields)] {
            assert!(res.unwrap_err().to_string().contains("could not lock"));
            assert_eq!(fs::read_to_string(f).unwrap(), r#"{"a": 1}"#, "not written without the lock");
        }
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn json_with_a_byte_order_mark_reads_normally() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("config.json");
        fs::write(&file, "\u{feff}42").unwrap();
        assert_eq!(read_json::<u32>(&file), 42);
        assert!(file.exists(), "a BOM must not get the file quarantined");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn corrupt_json_is_kept_aside_and_reads_as_default() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("tasks.json");
        fs::write(&file, "[{\"id\": ").unwrap();
        let v: Vec<serde_json::Value> = read_json(&file);
        assert!(v.is_empty());
        assert!(!file.exists());
        let kept = fs::read_dir(&dir).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("tasks.json.corrupt-"));
        assert!(kept, "the damaged file is kept");
        fs::remove_dir_all(dir).ok();
    }

    fn kept(dir: &Path, prefix: &str) -> Option<PathBuf> {
        fs::read_dir(dir).unwrap().flatten().map(|e| e.path()).find(|p| p.file_name().unwrap().to_string_lossy().starts_with(prefix))
    }

    #[test]
    fn update_refuses_a_file_that_does_not_parse_and_never_writes_defaults() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("tasks.json");
        fs::write(&file, "[{\"id\": \"t-1\"},").unwrap();
        let mut ran = false;
        let res = update_json(&file, |v: &mut Vec<serde_json::Value>| {
            ran = true;
            v.clear();
        });
        assert!(res.is_err() && !ran, "the change is not applied to a default list");
        assert!(!file.exists(), "nothing written in its place");
        let kept = kept(&dir, "tasks.json.corrupt-").expect("the damaged file is kept aside");
        assert_eq!(fs::read_to_string(kept).unwrap(), "[{\"id\": \"t-1\"},");
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn a_file_that_is_not_utf8_is_kept_aside_and_update_fails() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("inbox.json");
        let bytes = b"[\"caf\xe9\"]".to_vec(); // Latin-1, not UTF-8
        fs::write(&file, &bytes).unwrap();
        assert!(update_json(&file, |v: &mut Vec<String>| v.push("new".into())).is_err());
        assert!(!file.exists());
        assert_eq!(fs::read(kept(&dir, "inbox.json.corrupt-").unwrap()).unwrap(), bytes);
        // Display reads of such a file give the default and quarantine it too.
        fs::write(&file, &bytes).unwrap();
        assert!(read_json::<Vec<String>>(&file).is_empty());
        assert!(!file.exists());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn update_of_a_file_it_cannot_read_fails_and_leaves_it_alone() {
        // A folder where the file should be: reading fails with an error other than "not found".
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        let file = dir.join("pipeline.json");
        fs::create_dir_all(&file).unwrap();
        assert!(update_json(&file, |n: &mut u32| *n += 1).is_err());
        assert!(file.is_dir(), "not moved aside: it may be fine once readable");
        assert!(try_read_json::<u32>(&file).is_err());
        fs::remove_dir_all(dir).ok();
    }

    /// Settings held whole (config.json, app.json) are written over a file
    /// that reads, or a missing one; never over one that cannot be read.
    #[test]
    fn replace_writes_only_over_a_readable_or_missing_file() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        let file = dir.join("config.json");
        replace_json(&file, &1u32).unwrap();
        replace_json(&file, &2u32).unwrap();
        assert_eq!(read_json::<u32>(&file), 2);
        // Damaged: kept aside, nothing written; the next save starts afresh.
        fs::write(&file, "{\"theme\": ").unwrap();
        assert!(replace_json(&file, &3u32).is_err());
        assert!(!file.exists() && kept(&dir, "config.json.corrupt-").is_some());
        replace_json(&file, &4u32).unwrap();
        assert_eq!(read_json::<u32>(&file), 4);
        // Unreadable (a folder in its place): left alone.
        let blocked = dir.join("app.json");
        fs::create_dir_all(&blocked).unwrap();
        assert!(replace_json(&blocked, &5u32).is_err());
        assert!(blocked.is_dir());
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn update_of_a_missing_or_empty_file_starts_from_the_default() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        let file = dir.join("n.json");
        update_json(&file, |n: &mut u32| *n += 1).unwrap();
        fs::write(&file, "  \n").unwrap();
        update_json(&file, |n: &mut u32| *n += 1).unwrap();
        assert_eq!(read_json::<u32>(&file), 1);
        fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn locked_updates_from_threads_all_land() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-test"));
        let file = dir.join("n.json");
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let file = file.clone();
                std::thread::spawn(move || {
                    for _ in 0..10 {
                        update_json(&file, |n: &mut u32| *n += 1).unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(read_json::<u32>(&file), 80);
        fs::remove_dir_all(dir).ok();
    }

    /// A lock whose process is gone is taken over at once, not after
    /// `STALE`; the new hold carries this process's id.
    #[test]
    fn a_dead_writers_lock_is_taken_over_at_once() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-lock"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("n.json");
        let lock = dir.join("n.json.lock");
        // No system hands out a process id this high.
        fs::write(&lock, "2000000000").unwrap();
        let t = std::time::Instant::now();
        let held = FileLock::acquire(&file);
        assert!(held.held.is_some());
        assert!(t.elapsed() < std::time::Duration::from_secs(1));
        assert!(fs::read_to_string(&lock).unwrap().starts_with(&format!("{} ", std::process::id())));
        drop(held);
        assert!(!lock.exists());
        fs::remove_dir_all(dir).ok();
    }

    /// A hold taken over (as stale) is the new holder's: the old one's end
    /// leaves it. An update that cannot get the lock writes nothing.
    #[test]
    fn a_lock_taken_over_stays_with_its_new_holder() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-lock-over"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("n.json");
        let lock = dir.join("n.json.lock");
        let old = FileLock::acquire(&file);
        // Another writer decided it was stale and took it.
        let theirs = format!("{} 999999999", std::process::id());
        fs::write(&lock, &theirs).unwrap();
        drop(old);
        assert_eq!(fs::read_to_string(&lock).unwrap(), theirs, "the new holder's lock stays");
        fs::write(&file, "1").unwrap();
        let t = std::time::Instant::now();
        assert!(update_json(&file, |n: &mut u32| *n += 1).is_err());
        assert!(t.elapsed() >= std::time::Duration::from_secs(3));
        assert_eq!(fs::read_to_string(&file).unwrap(), "1", "not written without the lock");
        fs::remove_dir_all(dir).ok();
    }

    /// Setting some fields keeps the others as they are on disk; a missing
    /// file starts as an object; a file that is not an object is left alone.
    #[test]
    fn set_fields_keeps_the_rest() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-fields"));
        let file = dir.join("s.json");
        set_json_fields(&file, &[("a", serde_json::json!(1))]).unwrap();
        fs::write(&file, r#"{"a": 1, "b": "kept"}"#).unwrap();
        set_json_fields(&file, &[("a", serde_json::json!([2]))]).unwrap();
        let v: serde_json::Value = read_json(&file);
        assert_eq!(v, serde_json::json!({"a": [2], "b": "kept"}));
        fs::write(&file, "[1]").unwrap();
        assert!(set_json_fields(&file, &[("a", serde_json::json!(3))]).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "[1]");
        fs::remove_dir_all(dir).ok();
    }
}
