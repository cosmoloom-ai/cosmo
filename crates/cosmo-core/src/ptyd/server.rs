//! The core itself: owns the PTYs, runs an emulator per session (it
//! answers the programs' queries and gives attaching windows the screen),
//! and streams output to the windows attached to each session.

use super::{Event, Info, Op, PROTOCOL, Request, SessionInfo, TAG_HISTORY, TAG_INPUT, TAG_JSON, TAG_OUTPUT, TAG_SNAPSHOT, info_path, ipc, keyed, new_token, unkey};
use crate::vt::Vt;
use anyhow::{Context, Result, bail};
use portable_pty::{MasterPty, PtySize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::time::{Duration, Instant};

/// With no window attached and nothing running, the core ends after this.
const IDLE_EXIT: Duration = Duration::from_secs(60);
/// Output waiting for a window past this is not queued: the window misses
/// it and gets the session's screen again once it has caught up
/// ([`CAUGHT_UP`]). Cutting the window off instead would make it think
/// every session it shows had ended. (Small in unit tests, which fill it.)
const MAX_QUEUED: usize = if cfg!(test) { 256 * 1024 } else { 64 * 1024 * 1024 };
/// A window that has fallen behind gets its missed sessions' screens once
/// less than this waits for it.
const CAUGHT_UP: usize = MAX_QUEUED / 4;
/// Replies, events and screens are always queued; a window that lets even
/// those pile up this far has stopped reading for good and is cut off.
const HARD_LIMIT: usize = 4 * MAX_QUEUED;
/// A window must prove it may attach within this, in a small first frame.
const HELLO_WITHIN: Duration = Duration::from_secs(5);
const HELLO_MAX_BYTES: usize = 64 * 1024;
/// While a window is attached, an ended session it does not show is
/// dropped this long after its program ended (the window already loaded
/// what it shows; a session it never claims would stay for ever).
const EXITED_KEEP: Duration = Duration::from_secs(60 * 60);
/// A saved screen larger than this is not kept (the app saves at most 8 MB).
const HISTORY_MAX_BYTES: usize = 32 * 1024 * 1024;

type ClientId = u64;

/// A window attached to the core.
struct Peer {
    tx: mpsc::Sender<Vec<u8>>,
    queued: Arc<AtomicUsize>,
    conn: ipc::Conn,
    /// Sessions whose output this window missed while too far behind:
    /// each gets its screen again once the window catches up.
    behind: Mutex<HashSet<String>>,
}

impl Peer {
    fn push(&self, tag: u8, body: &[u8]) {
        let mut frame = Vec::with_capacity(5 + body.len());
        frame.extend_from_slice(&((body.len() + 1) as u32).to_le_bytes());
        frame.push(tag);
        frame.extend_from_slice(body);
        self.queued.fetch_add(frame.len(), Ordering::Relaxed);
        let _ = self.tx.send(frame);
    }

    /// Queue a reply, an event or a screen.
    fn send(&self, tag: u8, body: &[u8]) {
        if self.queued.load(Ordering::Relaxed) > HARD_LIMIT {
            self.conn.shutdown();
            return;
        }
        self.push(tag, body);
    }

    /// Queue session `key`'s output (`body`: keyed). A window too far
    /// behind misses it, and the session is marked for a fresh screen.
    fn output(&self, key: &str, body: &[u8]) {
        let Ok(mut behind) = self.behind.lock() else { return };
        if behind.contains(key) {
            return;
        }
        if self.queued.load(Ordering::Relaxed) + body.len() > MAX_QUEUED {
            behind.insert(key.to_string());
            return;
        }
        drop(behind);
        self.push(TAG_OUTPUT, body);
    }

    /// Session `key` missed output here and the window has caught up
    /// enough to take its screen again.
    fn ready_to_catch_up(&self, key: &str) -> bool {
        self.queued.load(Ordering::Relaxed) < CAUGHT_UP && self.behind.lock().is_ok_and(|b| b.contains(key))
    }

    fn caught_up(&self, key: &str) {
        if let Ok(mut b) = self.behind.lock() {
            b.remove(key);
        }
    }

    fn event(&self, e: &Event) {
        if let Ok(body) = serde_json::to_vec(e) {
            self.send(TAG_JSON, &body);
        }
    }
}

struct Term {
    vt: Vt,
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn portable_pty::Child + Send + Sync>,
    tree: Option<crate::process::ProcessTree>,
    exit: Option<bool>,
    /// When the program was seen to end, and how; its last output is
    /// still let in before the windows hear of it.
    ended_at: Option<Instant>,
    ended_ok: bool,
    last_output: Instant,
    subs: Vec<ClientId>,
    /// Temporary-file images for the windows (`inline_images::KittyRelay`).
    relay: crate::inline_images::KittyRelay,
}

/// A session's emulator in the core. On macOS a shared-memory image can be
/// read only once, so the core leaves those to the window (whose emulator
/// gets the same bytes); on Linux the relay copies them.
fn session_vt(cols: u16, rows: u16) -> Vt {
    let mut vt = Vt::new(cols, rows);
    if cfg!(target_os = "macos") {
        vt.set_kitty_shared_memory(false);
    }
    vt
}

/// A [`TAG_SNAPSHOT`] body for session `key` as `t` is now: its size,
/// whether its program ended, and the VT bytes that rebuild its screen,
/// history and images in a fresh emulator.
fn snapshot_body(key: &str, t: &Term) -> Vec<u8> {
    let mut snap = t.vt.snapshot();
    // Its images too (Kitty commands; see `Vt::image_snapshot`).
    snap.extend(t.vt.image_snapshot());
    let (cols, rows) = t.vt.size();
    let mut rest = Vec::with_capacity(5 + snap.len());
    rest.extend_from_slice(&cols.to_le_bytes());
    rest.extend_from_slice(&rows.to_le_bytes());
    rest.push(match t.exit {
        None => 0,
        Some(true) => 1,
        Some(false) => 2,
    });
    rest.extend_from_slice(&snap);
    keyed(key, &rest)
}

/// Windows attached to session `key` that missed its output while behind
/// and have caught up: each gets its screen as it is now, then the live
/// output again (the caller holds the session's lock, so nothing comes
/// between).
fn catch_up(key: &str, t: &Term, peers: &HashMap<ClientId, Peer>) {
    let mut body: Option<Vec<u8>> = None;
    for id in &t.subs {
        if let Some(p) = peers.get(id)
            && p.ready_to_catch_up(key)
        {
            p.caught_up(key);
            p.send(TAG_SNAPSHOT, body.get_or_insert_with(|| snapshot_body(key, t)));
        }
    }
}

struct Session {
    key: String,
    program: String,
    cwd: PathBuf,
    started: i64,
    pid: Option<u32>,
    meta: Value,
    term: Mutex<Term>,
    /// Bytes to the program (typed input, the emulator's replies), written
    /// by the session's own thread so a program that stops reading never
    /// blocks the core.
    input: mpsc::Sender<Vec<u8>>,
}

/// A running core.
pub struct Core {
    dir: PathBuf,
    token: String,
    listener: ipc::Listener,
    /// Held while the core runs: one core per folder.
    _lock: std::fs::File,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    peers: Mutex<HashMap<ClientId, Peer>>,
    next_peer: AtomicU64,
    stopping: AtomicBool,
    /// Ends the process when idle or told to stop (`--pty-daemon`);
    /// a core in a test thread only stops accepting.
    exits_process: bool,
}

/// Run the core in `dir` until it is told to stop or stays idle
/// (`--pty-daemon`). Fails when another core runs there.
pub fn run(dir: &Path) -> Result<()> {
    #[cfg(unix)]
    unsafe {
        // Server ignores hangups: closing the terminal Cosmo was
        // started from must not end the sessions.
        libc::signal(libc::SIGHUP, libc::SIG_IGN);
    }
    let core = start(dir, true)?;
    core.accept_loop();
    Ok(())
}

/// Start a core in `dir`, accepting in a thread of this process (tests).
/// It never ends the process; [`Op::Shutdown`] stops it.
pub fn spawn_in_thread(dir: &Path) -> Result<Arc<Core>> {
    let core = start(dir, false)?;
    let c = core.clone();
    std::thread::Builder::new().name("ptyd-accept".into()).spawn(move || c.accept_loop())?;
    Ok(core)
}

fn start(dir: &Path, exits_process: bool) -> Result<Arc<Core>> {
    std::fs::create_dir_all(dir)?;
    let lock = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(dir.join("ptyd.lock"))?;
    if lock.try_lock().is_err() {
        bail!("a background core already runs in {}", dir.display());
    }
    let listener = ipc::Listener::bind(dir).context("could not listen")?;
    let core = Arc::new(Core {
        dir: dir.to_path_buf(),
        token: new_token(),
        listener,
        _lock: lock,
        sessions: Mutex::new(HashMap::new()),
        peers: Mutex::new(HashMap::new()),
        next_peer: AtomicU64::new(1),
        stopping: AtomicBool::new(false),
        exits_process,
    });
    let info = Info { pid: std::process::id(), protocol: PROTOCOL, version: env!("CARGO_PKG_VERSION").into(), token: core.token.clone() };
    write_private(&info_path(dir), &serde_json::to_vec_pretty(&info)?)?;
    let c = core.clone();
    std::thread::Builder::new().name("ptyd-reaper".into()).spawn(move || c.reaper())?;
    Ok(core)
}

/// `ptyd.json`: readable by the user only.
fn write_private(path: &Path, bytes: &[u8]) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.create(true).truncate(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts.open(&tmp)?;
        f.write_all(bytes)?;
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

fn now_unix() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or_default()
}

impl Core {
    fn accept_loop(self: Arc<Self>) {
        loop {
            let accepted = self.listener.accept();
            if self.stopping.load(Ordering::Relaxed) {
                break;
            }
            match accepted {
                Ok(conn) => {
                    let c = self.clone();
                    let _ = std::thread::Builder::new().name("ptyd-peer".into()).spawn(move || c.serve_peer(conn));
                }
                Err(e) => {
                    crate::store::log_warn(&format!("background core: accept: {e}"));
                    std::thread::sleep(Duration::from_millis(100));
                }
            }
        }
    }

    fn serve_peer(self: Arc<Self>, conn: ipc::Conn) {
        let (Ok(mut reader), Ok(mut writer), Ok(closer)) = (conn.try_clone(), conn.try_clone(), conn.try_clone()) else { return };
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let queued = Arc::new(AtomicUsize::new(0));
        let q = queued.clone();
        let _ = std::thread::Builder::new().name("ptyd-peer-out".into()).spawn(move || {
            for frame in rx {
                q.fetch_sub(frame.len(), Ordering::Relaxed);
                if writer.write_all(&frame).is_err() {
                    writer.shutdown();
                    break;
                }
            }
        });
        let peer = Peer { tx, queued, conn: closer, behind: Mutex::new(HashSet::new()) };
        // The first frame proves the window may attach: small, and soon
        // (a client that never says anything holds no thread for ever).
        conn.set_read_timeout(Some(HELLO_WITHIN));
        let hello = match ipc::read_frame_within(&mut reader, HELLO_MAX_BYTES) {
            Ok(Some((TAG_JSON, body))) => serde_json::from_slice::<Request>(&body).ok(),
            _ => None,
        };
        conn.set_read_timeout(None);
        let Some(Request { seq, op: Op::Hello { token, protocol } }) = hello else {
            conn.shutdown();
            return;
        };
        if token != self.token || protocol != PROTOCOL {
            peer.event(&Event::Reply { seq, error: Some("refused".into()), data: Value::Null });
            std::thread::sleep(Duration::from_millis(50));
            conn.shutdown();
            return;
        }
        peer.event(&Event::Reply { seq, error: None, data: json!({ "pid": std::process::id(), "version": env!("CARGO_PKG_VERSION") }) });
        let id = self.next_peer.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut p) = self.peers.lock() {
            p.insert(id, peer);
        }
        // Saved screens for sessions this window is about to start.
        let mut histories: HashMap<String, Vec<u8>> = HashMap::new();
        while let Ok(Some((tag, body))) = ipc::read_frame(&mut reader) {
            match tag {
                TAG_HISTORY => {
                    if let Some((key, bytes)) = unkey(&body)
                        && bytes.len() <= HISTORY_MAX_BYTES
                    {
                        histories.insert(key, bytes.to_vec());
                    }
                }
                TAG_INPUT => {
                    if let Some((key, bytes)) = unkey(&body)
                        && let Some(s) = self.session(&key)
                    {
                        let _ = s.input.send(bytes.to_vec());
                    }
                }
                TAG_JSON => {
                    let Ok(req) = serde_json::from_slice::<Request>(&body) else { continue };
                    let seq = req.seq;
                    let history = match &req.op {
                        Op::Spawn { key, .. } => histories.remove(key).unwrap_or_default(),
                        _ => Vec::new(),
                    };
                    let answer = self.handle(id, req.op, &history);
                    if seq != 0 {
                        let (error, data) = match answer {
                            Ok(d) => (None, d),
                            Err(e) => (Some(format!("{e:#}")), Value::Null),
                        };
                        self.to_peer(id, |p| p.event(&Event::Reply { seq, error, data }));
                    }
                }
                _ => {}
            }
        }
        // Detached: its sessions keep running.
        if let Ok(mut p) = self.peers.lock() {
            p.remove(&id);
        }
        for s in self.all() {
            if let Ok(mut t) = s.term.lock() {
                t.subs.retain(|c| *c != id);
            }
        }
        conn.shutdown();
    }

    fn to_peer(&self, id: ClientId, f: impl FnOnce(&Peer)) {
        if let Ok(p) = self.peers.lock()
            && let Some(p) = p.get(&id)
        {
            f(p);
        }
    }

    fn session(&self, key: &str) -> Option<Arc<Session>> {
        self.sessions.lock().ok()?.get(key).cloned()
    }

    fn all(&self) -> Vec<Arc<Session>> {
        self.sessions.lock().map(|s| s.values().cloned().collect()).unwrap_or_default()
    }

    /// Do what a window asked; `history` is the saved screen a spawn
    /// starts with ([`TAG_HISTORY`]).
    fn handle(self: &Arc<Self>, peer: ClientId, op: Op, history: &[u8]) -> Result<Value> {
        match op {
            Op::Hello { .. } => Ok(Value::Null),
            Op::Spawn { key, program, args, cwd, env, cols, rows, meta } => {
                if let Some(old) = self.session(&key) {
                    if old.term.lock().is_ok_and(|t| t.exit.is_none()) {
                        bail!("session {key} already runs");
                    }
                    self.forget(&key);
                }
                let pty = crate::term::open_pty(&program, &args, &cwd, &env, cols, rows)?;
                // The saved screen first, as the window shows it; the
                // program's output follows (its thread starts below).
                let mut vt = session_vt(cols, rows);
                crate::term::preload_vt(&mut vt, history);
                let pid = pty.child.process_id();
                let (input, input_rx) = mpsc::channel::<Vec<u8>>();
                let mut writer = pty.writer;
                std::thread::Builder::new().name("ptyd-input".into()).spawn(move || {
                    for bytes in input_rx {
                        if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
                            break;
                        }
                    }
                })?;
                let session = Arc::new(Session {
                    key: key.clone(),
                    program,
                    cwd,
                    started: now_unix(),
                    pid,
                    meta,
                    term: Mutex::new(Term {
                        vt,
                        master: pty.master,
                        child: pty.child,
                        tree: pty.tree,
                        exit: None,
                        ended_at: None,
                        ended_ok: false,
                        last_output: Instant::now(),
                        subs: vec![peer],
                        relay: Default::default(),
                    }),
                    input,
                });
                if let Ok(mut s) = self.sessions.lock() {
                    s.insert(key, session.clone());
                }
                let mut reader = pty.reader;
                let core = self.clone();
                // Only a weak hold: a forgotten session's emulator goes at
                // once, even while a process it started (one that ignored
                // the hangup) keeps the terminal open and this read waiting.
                let session = Arc::downgrade(&session);
                std::thread::Builder::new().name("ptyd-output".into()).spawn(move || {
                    let mut buf = vec![0u8; 64 * 1024];
                    loop {
                        let n = match reader.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => n,
                        };
                        let Some(session) = session.upgrade() else { break };
                        core.output(&session, &buf[..n]);
                    }
                })?;
                Ok(json!({ "pid": pid }))
            }
            Op::Attach { key } => {
                let s = self.session(&key).with_context(|| format!("no session {key}"))?;
                let mut t = s.term.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
                // Snapshot and subscription under one lock: the window
                // gets the screen, then every byte after it, in order.
                let body = snapshot_body(&key, &t);
                if !t.subs.contains(&peer) {
                    t.subs.push(peer);
                }
                self.to_peer(peer, |p| {
                    p.caught_up(&key);
                    p.send(TAG_SNAPSHOT, &body);
                });
                Ok(json!({ "exited": t.exit, "pid": s.pid }))
            }
            Op::Detach { key } => {
                if let Some(s) = self.session(&key)
                    && let Ok(mut t) = s.term.lock()
                {
                    t.subs.retain(|c| *c != peer);
                }
                Ok(Value::Null)
            }
            Op::Resize { key, cols, rows, cell_w, cell_h } => {
                let s = self.session(&key).with_context(|| format!("no session {key}"))?;
                let mut t = s.term.lock().map_err(|_| anyhow::anyhow!("poisoned"))?;
                let (cols, rows) = (cols.max(2), rows.max(2));
                if t.vt.size() != (cols, rows) {
                    let px = |cells: u16, cell: u32| (cells as u32 * cell).min(u16::MAX as u32) as u16;
                    let _ = t.master.resize(PtySize { rows, cols, pixel_width: px(cols, cell_w), pixel_height: px(rows, cell_h) });
                }
                t.vt.resize(cols, rows, cell_w, cell_h);
                Ok(Value::Null)
            }
            Op::Kill { key } => {
                let s = self.session(&key).with_context(|| format!("no session {key}"))?;
                kill_soon(&s);
                Ok(Value::Null)
            }
            Op::Forget { key } => {
                self.forget(&key);
                Ok(Value::Null)
            }
            Op::List => {
                let mut list: Vec<SessionInfo> = self
                    .all()
                    .iter()
                    .map(|s| {
                        let (exited, attached) = s.term.lock().map(|t| (t.exit, t.subs.len())).unwrap_or((Some(false), 0));
                        SessionInfo { key: s.key.clone(), pid: s.pid, program: s.program.clone(), cwd: s.cwd.clone(), started: s.started, exited, meta: s.meta.clone(), attached }
                    })
                    .collect();
                list.sort_by(|a, b| a.started.cmp(&b.started).then_with(|| a.key.cmp(&b.key)));
                Ok(json!({ "sessions": list }))
            }
            Op::Theme { theme } => {
                let theme = theme.theme();
                crate::vt::set_app_theme(&theme);
                for s in self.all() {
                    let replies = s.term.lock().map(|mut t| {
                        t.vt.set_theme(&theme);
                        t.vt.take_replies()
                    });
                    if let Ok(r) = replies
                        && !r.is_empty()
                    {
                        let _ = s.input.send(r);
                    }
                }
                Ok(Value::Null)
            }
            Op::Shutdown => {
                self.stop();
                Ok(Value::Null)
            }
        }
    }

    /// Output from a session's program: into its emulator, out to the
    /// windows attached, the emulator's replies back to the program.
    fn output(&self, s: &Session, bytes: &[u8]) {
        let replies = {
            let Ok(mut t) = s.term.lock() else { return };
            // The emulator deletes a temporary-file image once read: the
            // windows get the output with their own copy of it.
            let forward = if t.subs.is_empty() {
                t.relay.reset();
                Vec::new()
            } else {
                t.relay.relay(bytes)
            };
            t.vt.write(bytes);
            t.last_output = Instant::now();
            let _ = t.vt.take_title_changed();
            let _ = t.vt.take_clipboard();
            if !t.subs.is_empty()
                && let Ok(peers) = self.peers.lock()
            {
                if !forward.is_empty() {
                    let frame = keyed(&s.key, &forward);
                    for id in &t.subs {
                        if let Some(p) = peers.get(id) {
                            p.output(&s.key, &frame);
                        }
                    }
                }
                catch_up(&s.key, &t, &peers);
            }
            t.vt.take_replies()
        };
        if !replies.is_empty() {
            let _ = s.input.send(replies);
        }
    }

    /// Drop session `key`: no window hears from it again, and its program
    /// (if it still runs) is stopped. Its emulator goes with the last hold
    /// (its output thread holds none).
    fn forget(&self, key: &str) {
        let s = self.sessions.lock().ok().and_then(|mut m| m.remove(key));
        if let Some(s) = s {
            if let Ok(mut t) = s.term.lock() {
                t.subs.clear();
            }
            kill_soon(&s);
        }
    }

    /// Notice programs that ended (after their last output) and tell the
    /// windows; end the core when it has been idle long enough.
    fn reaper(self: Arc<Self>) {
        let mut idle_since: Option<Instant> = None;
        while !self.stopping.load(Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(100));
            let attached = self.peers.lock().is_ok_and(|p| !p.is_empty());
            for s in self.all() {
                let ended = {
                    let Ok(mut t) = s.term.lock() else { continue };
                    // A window that caught up while this session was quiet.
                    if !t.subs.is_empty()
                        && let Ok(peers) = self.peers.lock()
                    {
                        catch_up(&s.key, &t, &peers);
                    }
                    // History nobody touches shrinks (a tenth, for long
                    // ones); reading it brings it back.
                    t.vt.compress_when_idle();
                    if t.exit.is_some() {
                        let unclaimed = attached && t.subs.is_empty() && t.ended_at.is_some_and(|at| at.elapsed() >= EXITED_KEEP);
                        drop(t);
                        if unclaimed {
                            self.forget(&s.key);
                        }
                        continue;
                    }
                    if t.ended_at.is_none()
                        && let Ok(Some(status)) = t.child.try_wait()
                    {
                        t.ended_at = Some(Instant::now());
                        t.ended_ok = status.success();
                        // Unix: its group is signalled now, never later, when
                        // its id may belong to another process.
                        if let Some(tree) = &t.tree {
                            tree.leader_exited();
                        }
                    }
                    // Its last words reach the screen first (they explain a failure).
                    match t.ended_at {
                        Some(at) if at.elapsed() >= Duration::from_secs(1) || (at.elapsed() >= Duration::from_millis(200) && t.last_output.elapsed() >= Duration::from_millis(200)) => {
                            t.exit = Some(t.ended_ok);
                            Some((t.ended_ok, t.subs.clone()))
                        }
                        _ => None,
                    }
                };
                if let Some((success, subs)) = ended
                    && let Ok(peers) = self.peers.lock()
                {
                    for id in subs {
                        if let Some(p) = peers.get(&id) {
                            p.event(&Event::Exited { key: s.key.clone(), success });
                        }
                    }
                }
            }
            if self.exits_process {
                let running = self.all().iter().any(|s| s.term.lock().is_ok_and(|t| t.exit.is_none()));
                let attached = self.peers.lock().is_ok_and(|p| !p.is_empty());
                if running || attached {
                    idle_since = None;
                } else if idle_since.get_or_insert_with(Instant::now).elapsed() >= IDLE_EXIT {
                    self.stop();
                }
            }
        }
    }

    /// What a session's screen and history take (tests).
    #[cfg(test)]
    pub(crate) fn memory(&self, key: &str) -> Option<crate::vt::Memory> {
        let session = self.sessions.lock().ok()?.get(key).cloned()?;
        session.term.lock().ok().map(|t| t.vt.memory())
    }

    /// Every session ends, then the core.
    pub fn stop(&self) {
        if self.stopping.swap(true, Ordering::Relaxed) {
            return;
        }
        // Every session hangs up together, then what is left is killed
        // here, before the process ends (no thread would outlive it).
        let all = self.all();
        let hung: Vec<Option<i32>> = all.iter().map(|s| hang_up(s)).collect();
        if !all.is_empty() {
            std::thread::sleep(crate::term::HANGUP_GRACE);
        }
        for (s, foreground) in all.iter().zip(hung) {
            kill_rest(s, foreground);
        }
        let _ = std::fs::remove_file(info_path(&self.dir));
        if self.exits_process {
            // Let the reply reach the window first.
            std::thread::spawn(|| {
                std::thread::sleep(Duration::from_millis(200));
                std::process::exit(0);
            });
        } else {
            // Wake the accept loop so it sees the stop.
            let _ = ipc::Conn::connect(&self.dir);
        }
    }

    pub fn session_keys(&self) -> Vec<String> {
        self.all().iter().map(|s| s.key.clone()).collect()
    }

    /// End every window's connection, as a core of an older build did to a
    /// window that fell behind (tests: the window makes it again).
    #[cfg(test)]
    pub(crate) fn drop_connections(&self) {
        if let Ok(p) = self.peers.lock() {
            for peer in p.values() {
                peer.conn.shutdown();
            }
        }
    }
}

/// Stop a session's program and everything it started: hung up now (a
/// shell passes that on to its jobs), what is left killed a moment later
/// on a thread of its own ([`crate::term::hang_up`]).
fn kill_soon(s: &Arc<Session>) {
    let foreground = hang_up(s);
    let s = s.clone();
    let _ = std::thread::Builder::new().name("ptyd-kill".into()).spawn(move || {
        std::thread::sleep(crate::term::HANGUP_GRACE);
        kill_rest(&s, foreground);
    });
}

/// Hang up session `s`'s program; its terminal's foreground job, if any.
fn hang_up(s: &Session) -> Option<i32> {
    let mut t = s.term.lock().ok()?;
    let t = &mut *t;
    crate::term::hang_up(&mut *t.child, &*t.master, t.tree.as_ref())
}

/// Kill what is left of session `s`'s programs after [`hang_up`].
fn kill_rest(s: &Session, foreground: Option<i32>) {
    if let Ok(mut t) = s.term.lock() {
        let t = &mut *t;
        crate::term::kill_rest(&mut *t.child, t.tree.as_ref(), foreground);
    }
}
