//! The local socket under the control channel (socket transport:
//! newline-delimited JSON over a Unix domain socket, a named pipe on
//! Windows). [`crate::control`] serves its requests through it next to the
//! request files; this module only moves bytes:
//!
//! - [`serve`] listens on an endpoint and hands every connection to a
//!   handler on its own thread;
//! - [`connect`] opens a connection to one.
//!
//! A connection is used by one thread at a time (read a request, write its
//! answer): Windows serialises synchronous reads and writes on a pipe, so a
//! reader blocked on one would hold back a writer on another thread.

use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// One connection (either end).
#[cfg(unix)]
pub type Stream = std::os::unix::net::UnixStream;
#[cfg(windows)]
pub type Stream = std::fs::File;

/// A second handle on the same connection (a buffered reader next to the
/// writer; never used at the same time).
pub fn try_clone(s: &Stream) -> io::Result<Stream> {
    s.try_clone()
}

/// Where app `pid` with config folder `config` listens: a socket file in its
/// control folder on Unix (a short one in the temp folder when that path is
/// too long for a socket), a pipe named after both on Windows.
pub fn endpoint(config: &std::path::Path, pid: u32) -> String {
    #[cfg(windows)]
    {
        format!(r"\\.\pipe\cosmo-{:08x}-{pid}", fnv(&config.display().to_string()))
    }
    #[cfg(unix)]
    {
        let path = config.join("control").join(pid.to_string()).join("cosmo.sock");
        // sockaddr_un holds about 104 bytes on macOS, 108 on Linux.
        if path.as_os_str().len() < 100 {
            return path.display().to_string();
        }
        // Too long: a folder of this user's in the temp folder (made
        // private by `serve`, never the shared temp folder itself).
        // SAFETY: geteuid has no preconditions.
        let user = unsafe { libc::geteuid() };
        std::env::temp_dir().join(format!("cosmo-{user}")).join(format!("{:08x}-{pid}.sock", fnv(&config.display().to_string()))).display().to_string()
    }
}

/// FNV-1a: a stable short tag for a folder.
fn fnv(s: &str) -> u32 {
    let mut h: u32 = 0x811c_9dc5;
    for b in s.bytes() {
        h ^= b as u32;
        h = h.wrapping_mul(0x0100_0193);
    }
    h
}

/// A listening endpoint; dropping it stops listening (connections already
/// open finish on their own).
pub struct Listener {
    endpoint: String,
    stop: Arc<AtomicBool>,
}

impl Listener {
    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        // Wake the accept loop blocked on the next connection.
        let _ = connect(&self.endpoint);
        #[cfg(unix)]
        let _ = std::fs::remove_file(&self.endpoint);
    }
}

/// Most connections served at once; one more is closed as it comes. A
/// client that opens connection after connection (or many that hang) gets
/// no more threads than this.
const MAX_CONNECTIONS: usize = 64;

/// Listen on `endpoint`; `handler` runs on a thread of its own for every
/// connection (up to [`MAX_CONNECTIONS`] at a time).
pub fn serve(endpoint: &str, handler: impl Fn(Stream) + Send + Sync + 'static) -> io::Result<Listener> {
    use std::sync::atomic::AtomicUsize;
    /// Gives a connection's place back however its handler ends.
    struct Leave(Arc<AtomicUsize>);
    impl Drop for Leave {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }
    let stop = Arc::new(AtomicBool::new(false));
    let live = Arc::new(AtomicUsize::new(0));
    let handler = Arc::new(move |s: Stream| {
        let _leave = Leave(live.clone());
        if live.fetch_add(1, Ordering::SeqCst) < MAX_CONNECTIONS {
            handler(s);
        }
    });
    imp::serve(endpoint, stop.clone(), handler)?;
    Ok(Listener { endpoint: endpoint.to_string(), stop })
}

/// Run a connection's handler on a thread of its own; when the system has
/// no thread to give, the connection is closed instead (the accept loop
/// goes on).
fn spawn_handler(handler: &Arc<dyn Fn(Stream) + Send + Sync>, conn: Stream) {
    let h = handler.clone();
    let _ = std::thread::Builder::new().name("cosmo-control-conn".into()).spawn(move || h(conn));
}

/// Open a connection to `endpoint`.
pub fn connect(endpoint: &str) -> io::Result<Stream> {
    imp::connect(endpoint)
}

#[cfg(unix)]
mod imp {
    use super::*;
    use std::os::unix::net::{UnixListener, UnixStream};

    /// The socket's folder, only this user's: made with mode 0700, or —
    /// when it is there already — accepted only as a real folder (not a
    /// link) owned by this user, and set back to 0700. Anything else is
    /// refused, and with it the socket.
    pub(super) fn private_folder(dir: &std::path::Path) -> io::Result<()> {
        use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
        if let Some(up) = dir.parent() {
            std::fs::create_dir_all(up)?;
        }
        match std::fs::DirBuilder::new().mode(0o700).create(dir) {
            Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
            _ => {}
        }
        let meta = std::fs::symlink_metadata(dir)?;
        // SAFETY: geteuid has no preconditions.
        if !meta.is_dir() || meta.file_type().is_symlink() || meta.uid() != unsafe { libc::geteuid() } {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, format!("{} is not a private folder of this user", dir.display())));
        }
        if meta.mode() & 0o077 != 0 {
            std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
        }
        Ok(())
    }

    pub fn serve(endpoint: &str, stop: Arc<AtomicBool>, handler: Arc<dyn Fn(Stream) + Send + Sync>) -> io::Result<()> {
        // Its folder is private (see `private_folder`), so the socket is
        // out of others' reach from the moment it exists.
        let folder = std::path::Path::new(endpoint).parent().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "socket path without a folder"))?;
        private_folder(folder)?;
        // A socket file left by an app that is gone.
        if UnixStream::connect(endpoint).is_err() {
            let _ = std::fs::remove_file(endpoint);
        }
        let listener = UnixListener::bind(endpoint)?;
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(endpoint, std::fs::Permissions::from_mode(0o600))?;
        }
        std::thread::Builder::new().name("cosmo-control-socket".into()).spawn(move || {
            for conn in listener.incoming() {
                if stop.load(Ordering::SeqCst) {
                    break;
                }
                if let Ok(conn) = conn {
                    spawn_handler(&handler, conn);
                }
            }
        })?;
        Ok(())
    }

    pub fn connect(endpoint: &str) -> io::Result<Stream> {
        UnixStream::connect(endpoint)
    }
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::os::windows::io::{FromRawHandle, RawHandle};
    use windows_sys::Win32::Foundation::{CloseHandle, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, GetLastError, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::Pipes::{ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT};

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn create(name: &[u16], first: bool) -> io::Result<HANDLE> {
        let mode = PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
        // SAFETY: `name` is NUL-terminated UTF-16; default security (this
        // user, administrators and the system); local clients only.
        let h = unsafe { CreateNamedPipeW(name.as_ptr(), mode, PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS, PIPE_UNLIMITED_INSTANCES, 64 * 1024, 64 * 1024, 0, std::ptr::null()) };
        if h == INVALID_HANDLE_VALUE { Err(io::Error::last_os_error()) } else { Ok(h) }
    }

    pub fn serve(endpoint: &str, stop: Arc<AtomicBool>, handler: Arc<dyn Fn(Stream) + Send + Sync>) -> io::Result<()> {
        let name = wide(endpoint);
        // The first instance now, so a client can connect as soon as this returns.
        let first = create(&name, true)? as usize;
        std::thread::Builder::new().name("cosmo-control-pipe".into()).spawn(move || {
            let mut next = Some(first as HANDLE);
            loop {
                let h = match next.take() {
                    Some(h) => h,
                    None => match create(&name, false) {
                        Ok(h) => h,
                        Err(_) => {
                            if stop.load(Ordering::SeqCst) {
                                break;
                            }
                            std::thread::sleep(std::time::Duration::from_millis(200));
                            continue;
                        }
                    },
                };
                // SAFETY: `h` is a pipe handle we own; no overlapped I/O.
                let ok = unsafe { ConnectNamedPipe(h, std::ptr::null_mut()) } != 0 || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                if stop.load(Ordering::SeqCst) {
                    unsafe { CloseHandle(h) };
                    break;
                }
                if !ok {
                    unsafe { CloseHandle(h) };
                    continue;
                }
                // SAFETY: the File owns the connected handle from here.
                let file = unsafe { std::fs::File::from_raw_handle(h as RawHandle) };
                spawn_handler(&handler, file);
            }
        })?;
        Ok(())
    }

    pub fn connect(endpoint: &str) -> io::Result<Stream> {
        // Every instance busy for a moment (the server makes the next one
        // right after a connection): try again shortly.
        let mut tries = 0;
        loop {
            match std::fs::OpenOptions::new().read(true).write(true).open(endpoint) {
                Ok(f) => return Ok(f),
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && tries < 50 => {
                    tries += 1;
                    std::thread::sleep(std::time::Duration::from_millis(20));
                }
                Err(e) => return Err(e),
            }
        }
    }
}

// ---- the app's side: requests in, answers and events out -------------------

use crate::control::{ErrorBody, Request, Response};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::sync::Mutex;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, SyncSender, channel, sync_channel};
use std::time::Duration;

/// Called (on the connection's thread) when a request arrived on the
/// socket: the app answers at once instead of at its next quarter-second
/// poll, and needs no faster timer to notice.
static WAKER: Mutex<Option<Box<dyn Fn() + Send>>> = Mutex::new(None);

/// What to call when a socket request arrives (the app wakes its poll);
/// replaces the one set before.
pub fn set_waker(wake: impl Fn() + Send + 'static) {
    *WAKER.lock().unwrap_or_else(|e| e.into_inner()) = Some(Box::new(wake));
}

fn wake() {
    if let Some(w) = WAKER.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        w();
    }
}

/// How request ids given to the app begin: `sock-<connection>-<n>`.
const ID_PREFIX: &str = "sock-";

/// Connections numbered across every [`Side`] of the process, so request
/// ids never repeat (cancellations are process-wide).
static CONNS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Socket requests whose client went away after the app took them, for
/// the app to drop their waits ([`take_cancelled`]).
static CANCELLED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The requests (ids the app got) whose socket client went away before
/// their answer; each is given once. The app drops the waits it parked
/// for them instead of working them out until their deadline.
pub fn take_cancelled() -> Vec<String> {
    std::mem::take(&mut *CANCELLED.lock().unwrap_or_else(|e| e.into_inner()))
}

/// A new connection's first request comes within this, or it is closed.
#[cfg(unix)]
const FIRST_REQUEST_WITHIN: Duration = Duration::from_secs(10);
/// An answer or an event is written within this, or the connection is
/// closed (a client that stopped reading).
#[cfg(unix)]
const WRITE_WITHIN: Duration = Duration::from_secs(10);
/// The longest request line read; a longer one closes the connection.
const MAX_LINE: u64 = 8 << 20;
/// Events a subscriber may fall behind by; one further behind is dropped.
const BACKLOG: usize = 256;

/// An `events.subscribe` connection: its subscriptions and where its events go.
struct Sub {
    /// The connection's number: it removes its subscription as it ends.
    conn: u64,
    filters: Vec<Value>,
    tx: SyncSender<Value>,
}

/// A request the app has not answered yet.
struct Waiter {
    /// The client's own id.
    client_id: String,
    tx: Sender<Response>,
    /// For `events.subscribe`: its entries and where its events go, made a
    /// subscriber before the answer leaves (no event falls in between).
    sub: Option<Sub>,
}

#[derive(Default)]
struct Hub {
    queue: Mutex<Vec<Request>>,
    /// Request id given to the app → who asked.
    waiting: Mutex<HashMap<String, Waiter>>,
    subs: Mutex<Vec<Sub>>,
    stop: AtomicBool,
}

/// The socket half of the app's control server.
pub struct Side {
    hub: Arc<Hub>,
    listener: Listener,
}

impl Side {
    pub fn start(endpoint: &str) -> io::Result<Side> {
        let hub = Arc::new(Hub::default());
        let h = hub.clone();
        let listener = serve(endpoint, move |s| connection(s, &h))?;
        Ok(Side { hub, listener })
    }

    pub fn endpoint(&self) -> &str {
        self.listener.endpoint()
    }

    /// The requests that came in on the socket, oldest first.
    pub fn take(&self) -> Vec<Request> {
        self.hub.queue.lock().map(|mut q| std::mem::take(&mut *q)).unwrap_or_default()
    }

    /// Answer a socket request; false when `resp` is not one. The answer to
    /// a request whose client went away goes nowhere (still true).
    pub fn respond(&self, resp: &Response) -> bool {
        let Some(w) = self.hub.waiting.lock().ok().and_then(|mut w| w.remove(&resp.id)) else { return resp.id.starts_with(ID_PREFIX) };
        if let Some(sub) = w.sub.filter(|_| resp.error.is_none())
            && let Ok(mut subs) = self.hub.subs.lock()
        {
            subs.push(sub);
        }
        let mut r = resp.clone();
        r.id = w.client_id;
        let _ = w.tx.send(r);
        true
    }

    /// Push an event (`{event, data}`) to every subscriber that asked for it.
    /// A subscriber that went, or is [`BACKLOG`] events behind (not
    /// reading), is dropped; its connection then closes.
    pub fn emit(&self, event: &Value) {
        if let Ok(mut subs) = self.hub.subs.lock() {
            subs.retain(|s| !matches_any(&s.filters, event) || s.tx.try_send(event.clone()).is_ok());
        }
    }

    /// Anyone subscribed (events are worked out only then).
    pub fn has_subscribers(&self) -> bool {
        self.hub.subs.lock().is_ok_and(|s| !s.is_empty())
    }
}

impl Drop for Side {
    fn drop(&mut self) {
        self.hub.stop.store(true, Ordering::SeqCst);
    }
}

/// Does one of a subscription's entries take `event`? An entry names the
/// event (`event`) and may narrow it by any of the event's fields
/// (`terminal`, `status`, …); a field the event does not carry narrows
/// nothing.
pub fn matches_any(filters: &[Value], event: &Value) -> bool {
    let name = event["event"].as_str().unwrap_or_default();
    filters.iter().any(|f| {
        let Some(entry) = f.as_object() else { return false };
        entry.get("event").and_then(Value::as_str) == Some(name) && entry.iter().filter(|(k, _)| k.as_str() != "event").all(|(k, want)| event.get(k).is_none_or(|have| have == want))
    })
}

fn write_line(w: &mut Stream, v: &impl serde::Serialize) -> bool {
    let Ok(mut text) = serde_json::to_string(v) else { return false };
    text.push('\n');
    w.write_all(text.as_bytes()).and_then(|_| w.flush()).is_ok()
}

/// Whether the client at the other end of `s` is still there, asked
/// without waiting (nothing else tells a thread that waits for the app).
/// With `drain`, what the client sent meanwhile is read and thrown away (a
/// subscription reads nothing more); without, it stays for the next read.
#[cfg(unix)]
fn still_there(s: &Stream, drain: bool) -> bool {
    use std::os::fd::AsRawFd;
    let mut buf = [0u8; 4096];
    let (len, flags) = if drain { (buf.len(), libc::MSG_DONTWAIT) } else { (1, libc::MSG_DONTWAIT | libc::MSG_PEEK) };
    // A client that keeps sending is there; a few reads tell.
    for _ in 0..16 {
        // SAFETY: a connected socket we own and a buffer at least `len` long.
        let n = unsafe { libc::recv(s.as_raw_fd(), buf.as_mut_ptr().cast(), len, flags) };
        match n {
            // Closed by the client.
            0 => return false,
            n if n > 0 && drain => continue,
            n if n > 0 => return true,
            _ => {
                let e = io::Error::last_os_error();
                return matches!(e.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted);
            }
        }
    }
    true
}

#[cfg(windows)]
fn still_there(s: &Stream, drain: bool) -> bool {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::Pipes::PeekNamedPipe;
    let mut avail = 0u32;
    // SAFETY: a pipe handle we own; only the count of waiting bytes is asked for.
    let ok = unsafe { PeekNamedPipe(s.as_raw_handle() as _, std::ptr::null_mut(), 0, std::ptr::null_mut(), &mut avail, std::ptr::null_mut()) } != 0;
    if !ok {
        // The client closed its end.
        return false;
    }
    if drain && avail > 0 {
        // Exactly what is waiting: the read does not block.
        let mut buf = vec![0u8; avail.min(64 * 1024) as usize];
        let _ = (&*s).read(&mut buf);
    }
    true
}

/// One client (one connection): its requests are served, then any
/// subscription it made goes with it, so the app stops working out events
/// for nobody.
fn connection(s: Stream, hub: &Arc<Hub>) {
    let conn = CONNS.fetch_add(1, Ordering::SeqCst);
    serve_client(s, hub, conn);
    if let Ok(mut subs) = hub.subs.lock() {
        subs.retain(|s| s.conn != conn);
    }
}

/// Requests one per line, each answered before the next is read; after a
/// successful `events.subscribe` only events go out.
fn serve_client(s: Stream, hub: &Hub, conn: u64) {
    // Pipes have no time limits on Windows.
    #[cfg(unix)]
    {
        let _ = s.set_read_timeout(Some(FIRST_REQUEST_WITHIN));
        let _ = s.set_write_timeout(Some(WRITE_WITHIN));
    }
    let Ok(read) = try_clone(&s) else { return };
    let mut reader = BufReader::new(read);
    let mut w = s;
    let mut n = 0u64;
    loop {
        let mut line = String::new();
        match (&mut reader).take(MAX_LINE).read_line(&mut line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }
        if line.len() as u64 >= MAX_LINE && !line.ends_with('\n') {
            let _ = write_line(&mut w, &Response::err("", "invalid_request", format!("a request is at most {} MiB", MAX_LINE >> 20)));
            return;
        }
        if line.trim().is_empty() {
            continue;
        }
        // It asked something: it may now take its time between requests.
        #[cfg(unix)]
        if n == 0 {
            let _ = w.set_read_timeout(None);
        }
        let v: Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => {
                let id = serde_json::from_str::<Value>(&line).ok().and_then(|v| v["id"].as_str().map(str::to_string)).unwrap_or_default();
                if !write_line(&mut w, &Response::err(&id, "invalid_request", format!("not JSON: {e}"))) {
                    return;
                }
                continue;
            }
        };
        let client_id = v["id"].as_str().unwrap_or_default().to_string();
        let Some(method) = v["method"].as_str().filter(|m| !m.is_empty()).map(str::to_string) else {
            if !write_line(&mut w, &Response::err(&client_id, "invalid_request", "`method` is required")) {
                return;
            }
            continue;
        };
        n += 1;
        let id = format!("{ID_PREFIX}{conn}-{n}");
        let params = if v["params"].is_null() { json!({}) } else { v["params"].clone() };
        let (tx, rx) = channel();
        let (sub, events) = if method == "events.subscribe" {
            let (etx, erx) = sync_channel(BACKLOG);
            (Some(Sub { conn, filters: params["subscriptions"].as_array().cloned().unwrap_or_default(), tx: etx }), Some(erx))
        } else {
            (None, None)
        };
        if let Ok(mut wt) = hub.waiting.lock() {
            wt.insert(id.clone(), Waiter { client_id, tx, sub });
        }
        let workspace = v["workspace"].as_str().map(std::path::PathBuf::from);
        if let Ok(mut q) = hub.queue.lock() {
            q.push(Request { id: id.clone(), method, params, workspace });
        }
        wake();
        let Some(resp) = recv(&rx, hub, || still_there(&w, false)) else {
            give_up(hub, &id);
            return;
        };
        let ok = resp.error.is_none();
        if !write_line(&mut w, &resp) {
            return;
        }
        if let Some(erx) = events.filter(|_| ok) {
            while let Some(ev) = recv(&erx, hub, || still_there(&w, true)) {
                if !write_line(&mut w, &ev) {
                    return;
                }
            }
            return;
        }
    }
}

/// A request whose client went away (or whose app stopped) before the
/// answer: forgotten here; still queued, it never reaches the app; taken
/// already, the app hears of it ([`take_cancelled`]).
fn give_up(hub: &Hub, id: &str) {
    if let Ok(mut wt) = hub.waiting.lock() {
        wt.remove(id);
    }
    let queued = hub.queue.lock().is_ok_and(|mut q| {
        let before = q.len();
        q.retain(|r| r.id != id);
        q.len() < before
    });
    if !queued {
        let mut gone = CANCELLED.lock().unwrap_or_else(|e| e.into_inner());
        // Read every poll; a bound for an app that stopped reading.
        if gone.len() >= 4096 {
            gone.drain(..1024);
        }
        gone.push(id.to_string());
    }
}

/// The next message; `None` once the app stopped, the sender went, or
/// `here` (asked every half second while nothing comes) says the client left.
fn recv<T>(rx: &Receiver<T>, hub: &Hub, mut here: impl FnMut() -> bool) -> Option<T> {
    loop {
        match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(v) => return Some(v),
            Err(RecvTimeoutError::Timeout) if !hub.stop.load(Ordering::SeqCst) && here() => continue,
            Err(_) => return None,
        }
    }
}

// ---- the CLI's side ----------------------------------------------------------

/// Why a socket call did not get an answer.
pub enum CallFailure {
    /// Nobody listens there (fall back to the request files).
    Connect(io::Error),
    Timeout,
    Io(io::Error),
}

/// Send `req` and wait up to `timeout` for its answer.
pub fn call(endpoint: &str, req: &Request, timeout: Duration) -> Result<Response, CallFailure> {
    let s = connect(endpoint).map_err(CallFailure::Connect)?;
    let mut w = try_clone(&s).map_err(CallFailure::Io)?;
    let line = serde_json::to_string(req).map_err(|e| CallFailure::Io(io::Error::other(e)))?;
    w.write_all(format!("{line}\n").as_bytes()).map_err(CallFailure::Io)?;
    // The read runs on a thread of its own so a pipe (no read timeouts on
    // Windows) cannot hold the caller past its deadline.
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        let r = BufReader::new(s).read_line(&mut line).map(|_| line);
        let _ = tx.send(r);
    });
    match rx.recv_timeout(timeout) {
        Ok(Ok(line)) if !line.trim().is_empty() => serde_json::from_str(&line).map_err(|e| CallFailure::Io(io::Error::other(e))),
        Ok(Ok(_)) => Err(CallFailure::Io(io::Error::new(io::ErrorKind::UnexpectedEof, "the app closed the connection"))),
        Ok(Err(e)) => Err(CallFailure::Io(e)),
        Err(_) => {
            // Closed, so the app stops waiting on it too (and the read ends).
            #[cfg(unix)]
            let _ = w.shutdown(std::net::Shutdown::Both);
            Err(CallFailure::Timeout)
        }
    }
}

/// `events.subscribe` over the socket: `on_event` gets every event line
/// until it returns false or the app goes. The first answer is the
/// subscription's acknowledgement (or its error, returned).
pub fn subscribe(endpoint: &str, req: &Request, mut on_event: impl FnMut(Value) -> bool) -> Result<(), ErrorBody> {
    let fail = |m: String| ErrorBody { code: "failed".into(), message: m };
    let s = connect(endpoint).map_err(|e| fail(format!("cannot reach Cosmo at {endpoint}: {e}")))?;
    let mut w = try_clone(&s).map_err(|e| fail(e.to_string()))?;
    let line = serde_json::to_string(req).map_err(|e| fail(e.to_string()))?;
    w.write_all(format!("{line}\n").as_bytes()).map_err(|e| fail(e.to_string()))?;
    let mut reader = BufReader::new(s);
    let mut first = true;
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Err(_) => return Ok(()),
            Ok(_) => {}
        }
        let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
        if first {
            first = false;
            if let Some(e) = v.get("error").filter(|e| !e.is_null()) {
                return Err(serde_json::from_value(e.clone()).unwrap_or_else(|_| fail(e.to_string())));
            }
        }
        if !on_event(v) {
            return Ok(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines_go_both_ways() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-sock"));
        let ep = endpoint(&dir, std::process::id());
        let listener = serve(&ep, |s| {
            let mut r = BufReader::new(try_clone(&s).unwrap());
            let mut w = s;
            let mut line = String::new();
            while r.read_line(&mut line).unwrap_or(0) > 0 {
                let _ = w.write_all(format!("echo:{}", line).as_bytes());
                line.clear();
            }
        })
        .unwrap();
        for word in ["one", "two"] {
            let c = connect(listener.endpoint()).unwrap();
            let mut w = try_clone(&c).unwrap();
            w.write_all(format!("{word}\n").as_bytes()).unwrap();
            let mut line = String::new();
            BufReader::new(c).read_line(&mut line).unwrap();
            assert_eq!(line, format!("echo:{word}\n"));
        }
        drop(listener);
        assert!(connect(&ep).is_err(), "nobody listens after the drop");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// The socket's folder is this user's alone: made 0700, an open one is
    /// closed again, a link in its place is refused.
    #[cfg(unix)]
    #[test]
    fn the_socket_folder_is_private() {
        use std::os::unix::fs::PermissionsExt;
        let base = std::env::temp_dir().join(crate::model::new_id("cosmo-priv"));
        let dir = base.join("a").join("b");
        imp::private_folder(&dir).unwrap();
        let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&dir), 0o700);
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        imp::private_folder(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700, "an open folder is closed again");
        let link = base.join("link");
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        assert!(imp::private_folder(&link).is_err(), "a link is not the folder");
        std::fs::remove_dir_all(&base).ok();
    }

    /// Requests reach the app's queue with ids of their own and answers go
    /// back with the client's id; a subscription gets the events it asked
    /// for, after its acknowledgement.
    #[test]
    fn requests_answers_and_subscriptions() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-side"));
        let side = Arc::new(Side::start(&endpoint(&dir, std::process::id() + 7)).unwrap());
        let ep = side.endpoint().to_string();
        let app = side.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let st = stop.clone();
        let woken = Arc::new(AtomicBool::new(false));
        let w = woken.clone();
        set_waker(move || w.store(true, Ordering::SeqCst));
        // The "app": answers pings, acknowledges subscriptions.
        let t = std::thread::spawn(move || {
            while !st.load(Ordering::SeqCst) {
                for r in app.take() {
                    assert!(r.id.starts_with("sock-"));
                    let resp = match r.method.as_str() {
                        "app.ping" => Response::ok(&r.id, json!({"pong": true})),
                        "events.subscribe" => Response::ok(&r.id, json!({"subscribed": true})),
                        _ => Response::err(&r.id, "unknown_method", "no"),
                    };
                    assert!(app.respond(&resp));
                }
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        let req = |m: &str| Request { id: "mine".into(), method: m.into(), params: json!({"subscriptions": [{"event": "terminal.opened"}]}), workspace: None };
        let resp = call(&ep, &req("app.ping"), Duration::from_secs(5)).ok().unwrap();
        assert_eq!(resp.id, "mine");
        assert_eq!(resp.result.unwrap()["pong"], true);
        let resp = call(&ep, &req("nope"), Duration::from_secs(5)).ok().unwrap();
        assert_eq!(resp.error.unwrap().code, "unknown_method");
        assert!(woken.load(Ordering::SeqCst), "a request wakes the app");
        let (tx, rx) = channel();
        let ep2 = ep.clone();
        std::thread::spawn(move || {
            let _ = subscribe(&ep2, &req("events.subscribe"), |v| tx.send(v).is_ok());
        });
        let ack = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(ack["result"]["subscribed"], true);
        assert!(side.has_subscribers());
        side.emit(&json!({"event": "terminal.closed", "terminal": "ws1.term1"}));
        side.emit(&json!({"event": "terminal.opened", "terminal": "ws1.term2"}));
        let ev = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(ev["event"], "terminal.opened", "only what it asked for");
        stop.store(true, Ordering::SeqCst);
        t.join().unwrap();
        std::fs::remove_dir_all(&dir).ok();
    }

    /// Wait up to five seconds for `done`.
    fn soon(mut done: impl FnMut() -> bool) -> bool {
        let until = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < until {
            if done() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    /// A client that leaves is noticed without any answer or event for it:
    /// its subscription goes (no events worked out for nobody), its waiting
    /// request is handed to the app as cancelled, and one the app has not
    /// taken yet never reaches it.
    #[test]
    fn clients_that_leave_are_let_go() {
        let dir = std::env::temp_dir().join(crate::model::new_id("cosmo-gone"));
        let side = Side::start(&endpoint(&dir, std::process::id() + 11)).unwrap();
        let send = |line: &str| {
            let c = connect(side.endpoint()).unwrap();
            try_clone(&c).unwrap().write_all(format!("{line}\n").as_bytes()).unwrap();
            c
        };
        let taken = |method: &str| -> Option<String> {
            let mut id = None;
            soon(|| {
                id = side.take().into_iter().find(|r| r.method == method).map(|r| r.id);
                id.is_some()
            });
            id
        };

        // A subscription whose filter nothing matches.
        let c = send(r#"{"id":"s","method":"events.subscribe","params":{"subscriptions":[{"event":"never"}]}}"#);
        let id = taken("events.subscribe").expect("the subscription reached the app");
        assert!(side.respond(&Response::ok(&id, json!({"subscribed": true}))));
        let mut ack = String::new();
        BufReader::new(try_clone(&c).unwrap()).read_line(&mut ack).unwrap();
        assert!(side.has_subscribers());
        drop(c);
        assert!(soon(|| !side.has_subscribers()), "the subscription went with its client");

        // A request the app took and parked.
        let c = send(r#"{"id":"w","method":"pane.wait"}"#);
        let id = taken("pane.wait").unwrap();
        drop(c);
        let mut cancelled = Vec::new();
        assert!(soon(|| {
            cancelled.extend(take_cancelled());
            cancelled.contains(&id)
        }));
        assert!(side.respond(&Response::ok(&id, json!({}))), "a late answer goes nowhere, not to a file");

        // Gone before the app looked.
        drop(send(r#"{"id":"q","method":"app.ping"}"#));
        std::thread::sleep(Duration::from_millis(1500));
        assert!(side.take().is_empty(), "never reached the app");
        std::fs::remove_dir_all(&dir).ok();
    }
}
