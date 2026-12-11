//! The app's side of the background core: one connection per app process,
//! carrying every session it shows.

use super::{Event, Info, Op, PROTOCOL, Request, SessionInfo, TAG_INPUT, TAG_JSON, TAG_OUTPUT, TAG_SNAPSHOT, WireTheme, ipc, keyed, read_info, unkey};
use crate::vt::Theme;
use anyhow::{Context, Result, bail};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak, mpsc};
use std::time::{Duration, Instant};

/// Where a session's output goes in the app.
pub trait Sink: Send + Sync {
    fn output(&self, bytes: &[u8]);
    /// The screen when attaching (VT bytes for a fresh emulator of
    /// `cols`×`rows`) and whether its program already ended.
    fn snapshot(&self, cols: u16, rows: u16, bytes: &[u8], exited: Option<bool>);
    fn exited(&self, success: bool);
}

type Answer = std::result::Result<Value, String>;

struct Inner {
    writer: Mutex<ipc::Conn>,
    closer: ipc::Conn,
    pending: Mutex<HashMap<u64, mpsc::Sender<Answer>>>,
    sinks: Mutex<HashMap<String, Arc<dyn Sink>>>,
    seq: AtomicU64,
    alive: AtomicBool,
    dir: PathBuf,
}

impl Drop for Inner {
    fn drop(&mut self) {
        self.closer.shutdown();
    }
}

/// A connection to the core.
#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

const CALL_TIMEOUT: Duration = Duration::from_secs(20);

impl Client {
    /// Attach to the core running in `dir`.
    pub fn connect(dir: &Path) -> Result<Client> {
        let info: Info = read_info(dir).context("no background core")?;
        if info.protocol != PROTOCOL {
            bail!("the background core speaks protocol {} (this app {PROTOCOL})", info.protocol);
        }
        let conn = ipc::Conn::connect(dir).context("could not reach the background core")?;
        let mut reader = conn.try_clone()?;
        let closer = conn.try_clone()?;
        let inner = Arc::new(Inner {
            writer: Mutex::new(conn),
            closer,
            pending: Mutex::new(HashMap::new()),
            sinks: Mutex::new(HashMap::new()),
            seq: AtomicU64::new(1),
            alive: AtomicBool::new(true),
            dir: dir.to_path_buf(),
        });
        let weak: Weak<Inner> = Arc::downgrade(&inner);
        std::thread::Builder::new().name("ptyd-client".into()).spawn(move || {
            while let Ok(Some((tag, body))) = ipc::read_frame(&mut reader) {
                let Some(inner) = weak.upgrade() else { return };
                inner.dispatch(tag, &body);
            }
            if let Some(inner) = weak.upgrade() {
                inner.lost();
            }
        })?;
        let client = Client { inner };
        client.call(Op::Hello { token: info.token, protocol: PROTOCOL }, Duration::from_secs(5)).context("the background core refused this app")?;
        Ok(client)
    }

    /// Start the core (`program --pty-daemon`, detached from this process,
    /// so it outlives it) and attach to it.
    pub fn start(dir: &Path, program: &Path) -> Result<Client> {
        std::fs::create_dir_all(dir)?;
        let mut child = spawn_core(dir, program)?;
        let mut deadline = Instant::now() + Duration::from_secs(10);
        let mut ended = false;
        let out = loop {
            match Client::connect(dir) {
                Ok(c) => break Ok(c),
                Err(e) if Instant::now() >= deadline => break Err(e.context("the background core did not start")),
                Err(_) => {
                    // It ended at once: another core holds the folder (one
                    // started at the same moment comes up shortly), or one
                    // of another protocol runs there. Not long to wait.
                    if !ended && child.try_wait().ok().flatten().is_some() {
                        ended = true;
                        deadline = deadline.min(Instant::now() + Duration::from_secs(3));
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
        };
        // Reaped when it ends while this process still runs.
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        out
    }

    /// Attach, starting the core first when none runs.
    pub fn connect_or_start(dir: &Path, program: &Path) -> Result<Client> {
        Client::connect(dir).or_else(|_| Client::start(dir, program))
    }

    pub fn alive(&self) -> bool {
        self.inner.alive.load(Ordering::Relaxed)
    }

    pub fn dir(&self) -> &Path {
        &self.inner.dir
    }

    fn send(&self, tag: u8, body: &[u8]) -> Result<()> {
        if !self.alive() {
            bail!("the background core is gone");
        }
        let mut w = self.inner.writer.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
        if let Err(e) = ipc::write_frame(&mut *w, tag, body) {
            drop(w);
            self.inner.lost();
            return Err(e.into());
        }
        Ok(())
    }

    fn call(&self, op: Op, timeout: Duration) -> Result<Value> {
        let seq = self.inner.seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        if let Ok(mut p) = self.inner.pending.lock() {
            p.insert(seq, tx);
        }
        let body = serde_json::to_vec(&Request { seq, op })?;
        if let Err(e) = self.send(TAG_JSON, &body) {
            if let Ok(mut p) = self.inner.pending.lock() {
                p.remove(&seq);
            }
            return Err(e);
        }
        let answer = rx.recv_timeout(timeout);
        if let Ok(mut p) = self.inner.pending.lock() {
            p.remove(&seq);
        }
        match answer {
            Ok(Ok(v)) => Ok(v),
            Ok(Err(e)) => bail!("{e}"),
            Err(_) => bail!("the background core did not answer"),
        }
    }

    /// A request without an answer.
    fn tell(&self, op: Op) {
        if let Ok(body) = serde_json::to_vec(&Request { seq: 0, op }) {
            let _ = self.send(TAG_JSON, &body);
        }
    }

    /// Start `program` in a new session `key`; its output goes to `sink`.
    /// Returns the program's process id.
    #[allow(clippy::too_many_arguments)]
    pub fn spawn(&self, key: &str, program: &str, args: &[String], cwd: &Path, env: &[(String, String)], cols: u16, rows: u16, meta: Value, sink: Arc<dyn Sink>) -> Result<Option<u32>> {
        let before = self.add_sink(key, sink);
        let op = Op::Spawn { key: key.into(), program: program.into(), args: args.to_vec(), cwd: cwd.to_path_buf(), env: env.to_vec(), cols, rows, meta };
        match self.call(op, CALL_TIMEOUT) {
            Ok(v) => Ok(v.get("pid").and_then(Value::as_u64).map(|p| p as u32)),
            Err(e) => {
                self.restore_sink(key, before);
                Err(e)
            }
        }
    }

    /// Attach to session `key`: `sink` gets its screen as it is, then its
    /// output. Returns `Some(success)` when its program already ended.
    pub fn attach(&self, key: &str, sink: Arc<dyn Sink>) -> Result<Option<bool>> {
        let before = self.add_sink(key, sink);
        match self.call(Op::Attach { key: key.into() }, CALL_TIMEOUT) {
            Ok(v) => Ok(v.get("exited").and_then(Value::as_bool)),
            Err(e) => {
                self.restore_sink(key, before);
                Err(e)
            }
        }
    }

    /// Stop showing session `key` here; it keeps running.
    pub fn detach(&self, key: &str) {
        if self.remove_sink(key) {
            self.tell(Op::Detach { key: key.into() });
        }
    }

    pub fn input(&self, key: &str, bytes: &[u8]) {
        if !bytes.is_empty() {
            let _ = self.send(TAG_INPUT, &keyed(key, bytes));
        }
    }

    pub fn resize(&self, key: &str, cols: u16, rows: u16, cell_w: u32, cell_h: u32) {
        self.tell(Op::Resize { key: key.into(), cols, rows, cell_w, cell_h });
    }

    /// Stop the session's program and everything it started.
    pub fn kill(&self, key: &str) -> Result<()> {
        self.call(Op::Kill { key: key.into() }, CALL_TIMEOUT).map(|_| ())
    }

    /// Drop the session from the core (killed first if it runs).
    pub fn forget(&self, key: &str) {
        self.remove_sink(key);
        self.tell(Op::Forget { key: key.into() });
    }

    pub fn list(&self) -> Result<Vec<SessionInfo>> {
        let v = self.call(Op::List, CALL_TIMEOUT)?;
        Ok(serde_json::from_value(v.get("sessions").cloned().unwrap_or_default())?)
    }

    pub fn set_theme(&self, theme: &Theme) {
        self.tell(Op::Theme { theme: WireTheme::from(theme) });
    }

    /// Quit completely: every session ends and the core stops.
    pub fn shutdown(&self) -> Result<()> {
        let r = self.call(Op::Shutdown, CALL_TIMEOUT).map(|_| ());
        // Its sessions ended with it.
        self.inner.lost();
        r
    }

    /// Returns the sink it replaces.
    fn add_sink(&self, key: &str, sink: Arc<dyn Sink>) -> Option<Arc<dyn Sink>> {
        self.inner.sinks.lock().ok().and_then(|mut s| s.insert(key.to_string(), sink))
    }

    /// A refused spawn or attach leaves the sink that was there.
    fn restore_sink(&self, key: &str, before: Option<Arc<dyn Sink>>) {
        if let Ok(mut s) = self.inner.sinks.lock() {
            match before {
                Some(b) => s.insert(key.to_string(), b),
                None => s.remove(key),
            };
        }
    }

    fn remove_sink(&self, key: &str) -> bool {
        self.inner.sinks.lock().is_ok_and(|mut s| s.remove(key).is_some())
    }
}

impl Inner {
    fn sink(&self, key: &str) -> Option<Arc<dyn Sink>> {
        self.sinks.lock().ok()?.get(key).cloned()
    }

    fn dispatch(&self, tag: u8, body: &[u8]) {
        match tag {
            TAG_OUTPUT => {
                if let Some((key, bytes)) = unkey(body)
                    && let Some(s) = self.sink(&key)
                {
                    s.output(bytes);
                }
            }
            TAG_SNAPSHOT => {
                if let Some((key, rest)) = unkey(body)
                    && rest.len() >= 5
                    && let Some(s) = self.sink(&key)
                {
                    let cols = u16::from_le_bytes([rest[0], rest[1]]);
                    let rows = u16::from_le_bytes([rest[2], rest[3]]);
                    let exited = match rest[4] {
                        1 => Some(true),
                        2 => Some(false),
                        _ => None,
                    };
                    s.snapshot(cols, rows, &rest[5..], exited);
                }
            }
            TAG_JSON => match serde_json::from_slice::<Event>(body) {
                Ok(Event::Reply { seq, error, data }) => {
                    let tx = self.pending.lock().ok().and_then(|mut p| p.remove(&seq));
                    if let Some(tx) = tx {
                        let _ = tx.send(error.map_or(Ok(data), Err));
                    }
                }
                Ok(Event::Exited { key, success }) => {
                    if let Some(s) = self.sink(&key) {
                        s.exited(success);
                    }
                }
                Err(_) => {}
            },
            _ => {}
        }
    }

    /// The connection ended: the sessions shown here end too (a core that
    /// went away took its programs with it).
    fn lost(&self) {
        if !self.alive.swap(false, Ordering::Relaxed) {
            return;
        }
        if let Ok(mut p) = self.pending.lock() {
            p.clear();
        }
        let sinks: Vec<Arc<dyn Sink>> = self.sinks.lock().map(|mut s| s.drain().map(|(_, v)| v).collect()).unwrap_or_default();
        for s in sinks {
            s.exited(false);
        }
    }
}

/// Windows: the core runs from its own copy of the program, in
/// `<dir>/bin` (`cosmo-core-<size>-<mtime>.exe`, one per build), so it never
/// holds the install: an update or a new build replaces the app's files
/// while agents keep running, and the installer, which stops programs
/// named like the app, leaves it alone. The program needs nothing beside
/// it. Copies no core runs any more are removed.
#[cfg(windows)]
fn stable_copy(dir: &Path, program: &Path) -> PathBuf {
    let Ok(meta) = std::fs::metadata(program) else { return program.to_path_buf() };
    let stamp = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or_default();
    let bin = dir.join("bin");
    let name = format!("cosmo-core-{}-{stamp:x}.exe", meta.len());
    let copy = bin.join(&name);
    if !copy.is_file() {
        let tmp = bin.join(format!("{name}.tmp"));
        let made = std::fs::create_dir_all(&bin).and_then(|_| std::fs::copy(program, &tmp)).and_then(|_| std::fs::rename(&tmp, &copy));
        if made.is_err() {
            let _ = std::fs::remove_file(&tmp);
            return program.to_path_buf();
        }
    }
    if let Ok(rd) = std::fs::read_dir(&bin) {
        for e in rd.flatten().filter(|e| e.file_name().to_string_lossy() != name) {
            // Fails while a core still runs from it.
            let _ = std::fs::remove_file(e.path());
        }
    }
    copy
}

/// Start `program --pty-daemon` for `dir`, detached: its own session
/// (Unix) or process group without a console window, out of this
/// process's job when allowed (Windows), so closing the app (or the
/// terminal it was started from) leaves it running.
fn spawn_core(dir: &Path, program: &Path) -> Result<std::process::Child> {
    use std::process::{Command, Stdio};
    let make = |program: &Path| {
        let mut cmd = Command::new(program);
        cmd.arg("--pty-daemon").env("COSMO_PTYD_DIR", dir).current_dir(dir).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        cmd
    };
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let copy = stable_copy(dir, program);
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        let child = make(&copy)
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB)
            .spawn()
            .or_else(|_| make(&copy).creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP).spawn())
            .with_context(|| format!("could not start {}", program.display()))?;
        Ok(child)
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let mut cmd = make(program);
        // SAFETY: setsid is async-signal-safe and runs only in the child.
        unsafe {
            cmd.pre_exec(|| {
                libc::setsid();
                Ok(())
            });
        }
        cmd.spawn().with_context(|| format!("could not start {}", program.display()))
    }
}

#[cfg(all(test, windows))]
mod core_copy_tests {
    use super::stable_copy;
    use std::os::windows::fs::OpenOptionsExt as _;
    use std::path::{Path, PathBuf};

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir).map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect()).unwrap_or_default();
        v.sort();
        v
    }

    #[test]
    fn the_core_runs_from_its_own_copy_outside_the_install() {
        let root = std::env::temp_dir().join(format!("cosmo-core-copy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (install, dir) = (root.join("install"), root.join("ptyd"));
        std::fs::create_dir_all(&install).unwrap();
        let program = install.join("cosmo-desktop.exe");
        std::fs::write(&program, "version one").unwrap();

        // Copied once into <dir>/bin, then reused.
        let first = stable_copy(&dir, &program);
        assert_eq!(first.parent(), Some(dir.join("bin").as_path()));
        assert!(first.file_name().unwrap().to_string_lossy().starts_with("cosmo-core-"));
        assert_eq!(std::fs::read_to_string(&first).unwrap(), "version one");
        assert_eq!(stable_copy(&dir, &program), first);
        assert_eq!(names(&dir.join("bin")).len(), 1);

        // While a core runs from it (held open without sharing), an update
        // makes a new copy and the old one stays.
        let held = std::fs::OpenOptions::new().read(true).share_mode(0).open(&first).unwrap();
        std::fs::write(&program, "version two, longer").unwrap();
        let second = stable_copy(&dir, &program);
        assert_ne!(second, first);
        assert_eq!(std::fs::read_to_string(&second).unwrap(), "version two, longer");
        assert_eq!(names(&dir.join("bin")).len(), 2);
        // The install's own program is free: it can be replaced.
        std::fs::write(&program, "version three, longer still").unwrap();

        // Once no core runs from the old copies, the next start removes them.
        drop(held);
        let third = stable_copy(&dir, &program);
        assert_eq!(names(&dir.join("bin")), [third.file_name().unwrap().to_string_lossy().to_string()]);

        // No program to copy: the program itself.
        let missing = PathBuf::from(&root).join("nope.exe");
        assert_eq!(stable_copy(&dir, &missing), missing);
        let _ = std::fs::remove_dir_all(&root);
    }
}
