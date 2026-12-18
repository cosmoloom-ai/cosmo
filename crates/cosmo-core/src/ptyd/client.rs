//! The app's side of the background core: one connection per app process,
//! carrying every session it shows. A connection that drops is made again,
//! and every session shown here attached again (its screen sent whole),
//! before any of them is said to have ended: only a core that is gone for
//! good ends them.

use super::{Event, Info, Op, PROTOCOL, Request, SessionInfo, TAG_HISTORY, TAG_INPUT, TAG_JSON, TAG_OUTPUT, TAG_SNAPSHOT, WireTheme, ipc, keyed, read_info, unkey};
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
    /// `cols`×`rows`) and whether its program already ended. It comes again,
    /// whole, after this process missed output (it fell behind, or the
    /// connection was made again): the screen starts over from it.
    fn snapshot(&self, cols: u16, rows: u16, bytes: &[u8], exited: Option<bool>);
    fn exited(&self, success: bool);
    /// The core went away and did not come back (or no longer has the
    /// session): its program ended with it, not by itself. By default the
    /// same as a failed exit.
    fn lost(&self) {
        self.exited(false);
    }
}

type Answer = std::result::Result<Value, String>;

/// Who waits for a reply.
enum Pending {
    /// A caller blocked in [`Inner::call`].
    Call(mpsc::Sender<Answer>),
    /// An attach nobody waits for ([`Client::attach_soon`]): if the core
    /// refuses it, the sink hears that the session is gone.
    Attach(String, Arc<dyn Sink>),
    /// A kill or forget nobody waits for ([`Client::order`]): sent again
    /// on the next connection if this one drops before the core answers.
    Order(Op),
}

/// The connection of the moment.
#[derive(Default)]
struct Link {
    writer: Option<ipc::Conn>,
    closer: Option<ipc::Conn>,
    /// Bumped with every connection and every deliberate close: a reader
    /// whose connection ends acts only if its connection is still the one.
    epoch: u64,
    /// The core accepted this connection (until then, [`Inner::open`]
    /// decides what a failure means).
    accepted: bool,
}

struct Inner {
    link: Mutex<Link>,
    pending: Mutex<HashMap<u64, Pending>>,
    sinks: Mutex<HashMap<String, Arc<dyn Sink>>>,
    /// Kills and forgets asked for while the connection was down (or not
    /// answered before it dropped), sent once it is back.
    deferred: Mutex<Vec<Op>>,
    /// The theme last set, sent again on a new connection.
    theme: Mutex<Option<WireTheme>>,
    seq: AtomicU64,
    /// Connected, and the core accepted this app.
    alive: AtomicBool,
    /// Quit completely, or the core is gone for good: a dropped connection
    /// is not made again.
    closing: AtomicBool,
    dir: PathBuf,
}

impl Drop for Inner {
    fn drop(&mut self) {
        if let Ok(l) = self.link.get_mut()
            && let Some(c) = &l.closer
        {
            c.shutdown();
        }
    }
}

/// A connection to the core.
#[derive(Clone)]
pub struct Client {
    inner: Arc<Inner>,
}

/// What attaching found.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Attached {
    /// `Some(success)` when its program already ended.
    pub exited: Option<bool>,
    /// Its program's process id (a core of an older build does not say).
    pub pid: Option<u32>,
}

const CALL_TIMEOUT: Duration = Duration::from_secs(20);
const HELLO_TIMEOUT: Duration = Duration::from_secs(5);
/// Waits between tries to make a dropped connection again (about six
/// seconds in all): a core that went away for good takes its sessions
/// with it, and only then do they end here.
const RECONNECT_WAITS: [Duration; 7] = [
    Duration::from_millis(50),
    Duration::from_millis(200),
    Duration::from_millis(500),
    Duration::from_secs(1),
    Duration::from_secs(1),
    Duration::from_secs(1),
    Duration::from_secs(2),
];

impl Client {
    /// Attach to the core running in `dir`.
    pub fn connect(dir: &Path) -> Result<Client> {
        let inner = Arc::new(Inner {
            link: Mutex::new(Link::default()),
            pending: Mutex::new(HashMap::new()),
            sinks: Mutex::new(HashMap::new()),
            deferred: Mutex::new(Vec::new()),
            theme: Mutex::new(None),
            seq: AtomicU64::new(1),
            alive: AtomicBool::new(false),
            closing: AtomicBool::new(false),
            dir: dir.to_path_buf(),
        });
        inner.open()?;
        Ok(Client { inner })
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

    /// Connected now (false while a dropped connection is being made again).
    pub fn alive(&self) -> bool {
        self.inner.alive.load(Ordering::Relaxed)
    }

    pub fn dir(&self) -> &Path {
        &self.inner.dir
    }

    /// A request without an answer, gone if the connection is down.
    fn tell(&self, op: Op) {
        if let Ok(body) = serde_json::to_vec(&Request { seq: 0, op }) {
            let _ = self.inner.send(TAG_JSON, &body);
        }
    }

    /// A kill or forget nobody waits for, but that must reach the core: one
    /// asked for while the connection is down, or not answered before it
    /// dropped, goes again once it is back.
    fn order(&self, op: Op) {
        self.inner.order(op);
    }

    /// Start `program` in a new session `key`; its output goes to `sink`.
    /// Returns the program's process id.
    #[allow(clippy::too_many_arguments)]
    pub fn spawn(&self, key: &str, program: &str, args: &[String], cwd: &Path, env: &[(String, String)], cols: u16, rows: u16, meta: Value, sink: Arc<dyn Sink>) -> Result<Option<u32>> {
        self.spawn_with_history(key, program, args, cwd, env, cols, rows, meta, &[], sink)
    }

    /// [`Self::spawn`] below a saved screen (`history`, VT bytes): the
    /// core keeps it above the program's output, so a window that attaches
    /// later gets it back ([`TAG_HISTORY`]). The sink does not get it: the
    /// caller shows it already.
    #[allow(clippy::too_many_arguments)]
    pub fn spawn_with_history(&self, key: &str, program: &str, args: &[String], cwd: &Path, env: &[(String, String)], cols: u16, rows: u16, meta: Value, history: &[u8], sink: Arc<dyn Sink>) -> Result<Option<u32>> {
        if !history.is_empty() {
            self.inner.send(TAG_HISTORY, &keyed(key, history))?;
        }
        let before = self.add_sink(key, sink);
        let op = Op::Spawn { key: key.into(), program: program.into(), args: args.to_vec(), cwd: cwd.to_path_buf(), env: env.to_vec(), cols, rows, meta };
        match self.inner.call(op, CALL_TIMEOUT) {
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
        self.attach_info(key, sink).map(|a| a.exited)
    }

    /// [`Self::attach`], with the program's process id.
    pub fn attach_info(&self, key: &str, sink: Arc<dyn Sink>) -> Result<Attached> {
        let before = self.add_sink(key, sink);
        match self.inner.call(Op::Attach { key: key.into() }, CALL_TIMEOUT) {
            Ok(v) => Ok(Attached { exited: v.get("exited").and_then(Value::as_bool), pid: v.get("pid").and_then(Value::as_u64).map(|p| p as u32) }),
            Err(e) => {
                self.restore_sink(key, before);
                Err(e)
            }
        }
    }

    /// Attach to session `key` without waiting: `sink` gets its screen when
    /// the core has made it, then its output; if the core has no such
    /// session, [`Sink::lost`].
    pub fn attach_soon(&self, key: &str, sink: Arc<dyn Sink>) {
        self.add_sink(key, sink.clone());
        self.inner.attach_soon(key, sink);
    }

    /// Stop showing session `key` here (through `sink`, the one attached;
    /// another attached since stays); it keeps running.
    pub fn detach(&self, key: &str, sink: &Arc<dyn Sink>) {
        let removed = self.inner.sinks.lock().is_ok_and(|mut s| {
            let ours = s.get(key).is_some_and(|x| Arc::ptr_eq(x, sink));
            ours && s.remove(key).is_some()
        });
        if removed {
            self.tell(Op::Detach { key: key.into() });
        }
    }

    pub fn input(&self, key: &str, bytes: &[u8]) {
        if !bytes.is_empty() {
            let _ = self.inner.send(TAG_INPUT, &keyed(key, bytes));
        }
    }

    pub fn resize(&self, key: &str, cols: u16, rows: u16, cell_w: u32, cell_h: u32) {
        self.tell(Op::Resize { key: key.into(), cols, rows, cell_w, cell_h });
    }

    /// Stop the session's program and everything it started.
    pub fn kill(&self, key: &str) -> Result<()> {
        self.inner.call(Op::Kill { key: key.into() }, CALL_TIMEOUT).map(|_| ())
    }

    /// [`Self::kill`] without waiting for the core's answer (it reports the
    /// end as for any exit).
    pub fn kill_soon(&self, key: &str) {
        self.order(Op::Kill { key: key.into() });
    }

    /// Drop the session from the core (killed first if it runs).
    pub fn forget(&self, key: &str) {
        self.remove_sink(key);
        self.order(Op::Forget { key: key.into() });
    }

    pub fn list(&self) -> Result<Vec<SessionInfo>> {
        let v = self.inner.call(Op::List, CALL_TIMEOUT)?;
        Ok(serde_json::from_value(v.get("sessions").cloned().unwrap_or_default())?)
    }

    pub fn set_theme(&self, theme: &Theme) {
        let wire = WireTheme::from(theme);
        if let Ok(mut t) = self.inner.theme.lock() {
            *t = Some(wire.clone());
        }
        self.tell(Op::Theme { theme: wire });
    }

    /// Quit completely: every session ends and the core stops.
    pub fn shutdown(&self) -> Result<()> {
        self.inner.closing.store(true, Ordering::Relaxed);
        let r = self.inner.call(Op::Shutdown, CALL_TIMEOUT).map(|_| ());
        // Its sessions ended with it.
        self.inner.end_all();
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
    /// Connect to the core and prove this app may attach. The proof goes
    /// first, on the new connection alone: nothing else may reach the core
    /// before it (the core would refuse the connection).
    fn open(self: &Arc<Self>) -> Result<()> {
        let info: Info = read_info(&self.dir).context("no background core")?;
        if info.protocol != PROTOCOL {
            bail!("the background core speaks protocol {} (this app {PROTOCOL})", info.protocol);
        }
        let mut conn = ipc::Conn::connect(&self.dir).context("could not reach the background core")?;
        let mut reader = conn.try_clone()?;
        let closer = conn.try_clone()?;
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        if let Ok(mut p) = self.pending.lock() {
            p.insert(seq, Pending::Call(tx));
        }
        let hello = serde_json::to_vec(&Request { seq, op: Op::Hello { token: info.token, protocol: PROTOCOL } })?;
        if let Err(e) = ipc::write_frame(&mut conn, TAG_JSON, &hello) {
            self.forget_pending(seq);
            return Err(anyhow::Error::from(e).context("the background core refused this app"));
        }
        let epoch = {
            let mut l = self.link.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
            if let Some(old) = l.closer.take() {
                old.shutdown();
            }
            l.epoch += 1;
            l.writer = Some(conn);
            l.closer = Some(closer);
            l.epoch
        };
        let weak: Weak<Inner> = Arc::downgrade(self);
        let started = std::thread::Builder::new().name("ptyd-client".into()).spawn(move || {
            while let Ok(Some((tag, body))) = ipc::read_frame(&mut reader) {
                let Some(inner) = weak.upgrade() else { return };
                inner.dispatch(tag, &body);
            }
            after_drop(&weak, epoch);
        });
        let answer = match started {
            Ok(_) => rx.recv_timeout(HELLO_TIMEOUT).map_err(|_| "no answer".to_string()).and_then(|a| a),
            Err(e) => Err(e.to_string()),
        };
        self.forget_pending(seq);
        // Accepted, unless the connection ended meanwhile.
        let answer = answer.and_then(|_| {
            let mut l = self.link.lock().map_err(|_| "poisoned".to_string())?;
            if l.epoch != epoch {
                return Err("the connection ended".to_string());
            }
            l.accepted = true;
            self.alive.store(true, Ordering::Relaxed);
            Ok(())
        });
        if let Err(e) = answer {
            self.close_link(epoch);
            bail!("the background core refused this app: {e}");
        }
        Ok(())
    }

    fn forget_pending(&self, seq: u64) {
        if let Ok(mut p) = self.pending.lock() {
            p.remove(&seq);
        }
    }

    /// End connection `epoch` on purpose (if it is still the one): it is
    /// not made again.
    fn close_link(&self, epoch: u64) {
        if let Ok(mut l) = self.link.lock()
            && l.epoch == epoch
        {
            l.epoch += 1;
            l.accepted = false;
            l.writer = None;
            if let Some(c) = l.closer.take() {
                c.shutdown();
            }
            self.alive.store(false, Ordering::Relaxed);
        }
    }

    fn send(&self, tag: u8, body: &[u8]) -> Result<()> {
        if !self.alive.load(Ordering::Relaxed) {
            bail!("the background core is gone");
        }
        let mut l = self.link.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
        let Some(w) = l.writer.as_mut() else { bail!("the background core is gone") };
        if let Err(e) = ipc::write_frame(w, tag, body) {
            // Its reader sees the end too and makes the connection again.
            if let Some(c) = &l.closer {
                c.shutdown();
            }
            return Err(e.into());
        }
        Ok(())
    }

    fn call(&self, op: Op, timeout: Duration) -> Result<Value> {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        if let Ok(mut p) = self.pending.lock() {
            p.insert(seq, Pending::Call(tx));
        }
        let body = serde_json::to_vec(&Request { seq, op })?;
        if let Err(e) = self.send(TAG_JSON, &body) {
            self.forget_pending(seq);
            return Err(e);
        }
        let answer = rx.recv_timeout(timeout);
        self.forget_pending(seq);
        match answer {
            Ok(Ok(v)) => Ok(v),
            Ok(Err(e)) => bail!("{e}"),
            Err(_) => bail!("the background core did not answer"),
        }
    }

    fn order(&self, op: Op) {
        if self.closing.load(Ordering::Relaxed) {
            return;
        }
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut p) = self.pending.lock() {
            p.insert(seq, Pending::Order(op.clone()));
        }
        let sent = serde_json::to_vec(&Request { seq, op: op.clone() }).map_err(anyhow::Error::from).and_then(|body| self.send(TAG_JSON, &body));
        if sent.is_err() {
            self.forget_pending(seq);
            if let Ok(mut d) = self.deferred.lock() {
                d.push(op);
            }
        }
    }

    /// The connection dropped: callers waiting for answers hear now (their
    /// senders go); orders not answered yet go again with the next one.
    fn drop_pending(&self) {
        let pending: Vec<Pending> = self.pending.lock().map(|mut p| p.drain().map(|(_, v)| v).collect()).unwrap_or_default();
        let again: Vec<Op> = pending
            .into_iter()
            .filter_map(|p| match p {
                Pending::Order(op) => Some(op),
                _ => None,
            })
            .collect();
        if !again.is_empty()
            && let Ok(mut d) = self.deferred.lock()
        {
            d.extend(again);
        }
    }

    fn attach_soon(&self, key: &str, sink: Arc<dyn Sink>) {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut p) = self.pending.lock() {
            p.insert(seq, Pending::Attach(key.to_string(), sink));
        }
        let sent = serde_json::to_vec(&Request { seq, op: Op::Attach { key: key.into() } }).map_err(anyhow::Error::from).and_then(|body| self.send(TAG_JSON, &body));
        if sent.is_err() {
            // The sink stays: it is attached again with the connection.
            self.forget_pending(seq);
        }
    }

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
                    let waiting = self.pending.lock().ok().and_then(|mut p| p.remove(&seq));
                    match waiting {
                        Some(Pending::Call(tx)) => {
                            let _ = tx.send(error.map_or(Ok(data), Err));
                        }
                        // Refused: no such session (any more).
                        Some(Pending::Attach(key, sink)) if error.is_some() => {
                            let ours = self.sinks.lock().is_ok_and(|mut s| {
                                let ours = s.get(&key).is_some_and(|x| Arc::ptr_eq(x, &sink));
                                ours && s.remove(&key).is_some()
                            });
                            if ours {
                                sink.lost();
                            }
                        }
                        _ => {}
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

    /// The connection is back: the theme again, every session shown here
    /// attached again (each gets its screen whole), then what was asked
    /// for while it was down.
    fn reattach(&self) {
        let theme = self.theme.lock().ok().and_then(|t| t.clone());
        if let Some(theme) = theme
            && let Ok(body) = serde_json::to_vec(&Request { seq: 0, op: Op::Theme { theme } })
        {
            let _ = self.send(TAG_JSON, &body);
        }
        let sinks: Vec<(String, Arc<dyn Sink>)> = self.sinks.lock().map(|s| s.iter().map(|(k, v)| (k.clone(), v.clone())).collect()).unwrap_or_default();
        for (key, sink) in sinks {
            self.attach_soon(&key, sink);
        }
        let deferred = self.deferred.lock().map(|mut d| std::mem::take(&mut *d)).unwrap_or_default();
        for op in deferred {
            self.order(op);
        }
    }

    /// The core is gone for good (or quit completely): the sessions shown
    /// here end with it.
    fn end_all(&self) {
        self.closing.store(true, Ordering::Relaxed);
        self.alive.store(false, Ordering::Relaxed);
        if let Ok(mut l) = self.link.lock() {
            l.epoch += 1;
            l.accepted = false;
            l.writer = None;
            if let Some(c) = l.closer.take() {
                c.shutdown();
            }
        }
        if let Ok(mut p) = self.pending.lock() {
            p.clear();
        }
        if let Ok(mut d) = self.deferred.lock() {
            d.clear();
        }
        let sinks: Vec<Arc<dyn Sink>> = self.sinks.lock().map(|mut s| s.drain().map(|(_, v)| v).collect()).unwrap_or_default();
        for s in sinks {
            s.lost();
        }
    }
}

/// Connection `epoch` ended (on the reader's thread). Unless it was ended
/// on purpose or replaced, the connection is made again a few times over a
/// few seconds; the sessions shown here end only if the core never comes
/// back. Holds the client only while it tries.
fn after_drop(weak: &Weak<Inner>, epoch: u64) {
    {
        let Some(inner) = weak.upgrade() else { return };
        let Ok(mut l) = inner.link.lock() else { return };
        if l.epoch != epoch {
            return;
        }
        // Not accepted yet: `open` sees the new epoch and fails by itself.
        let accepted = std::mem::take(&mut l.accepted);
        l.epoch += 1;
        l.writer = None;
        if let Some(c) = l.closer.take() {
            c.shutdown();
        }
        drop(l);
        if !accepted {
            return;
        }
        inner.alive.store(false, Ordering::Relaxed);
        inner.drop_pending();
        if inner.closing.load(Ordering::Relaxed) {
            inner.end_all();
            return;
        }
    }
    for wait in RECONNECT_WAITS {
        std::thread::sleep(wait);
        let Some(inner) = weak.upgrade() else { return };
        if inner.closing.load(Ordering::Relaxed) {
            break;
        }
        if inner.open().is_ok() {
            inner.reattach();
            return;
        }
    }
    if let Some(inner) = weak.upgrade() {
        crate::store::log_warn("background core: the connection did not come back; its sessions ended");
        inner.end_all();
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
        // Its shells start with the environment the user has, not what the
        // app set for itself.
        crate::process::scrub_own_env(&mut cmd);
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
