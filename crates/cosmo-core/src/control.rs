//! How the `cosmo` CLI talks to a running Cosmo app.
//!
//! Every app has a folder `<config dir>/control/<pid>/`:
//!
//! - `app.json` describes it ([`Instance`]: pid, start time, version, open
//!   workspaces, the active one, its socket) and is rewritten when those change;
//! - `req/<id>.json` is a request a client dropped there (written under a
//!   temporary name and renamed, so the app never reads half a file);
//! - `resp/<id>.json` is the app's answer, which the client reads and deletes.
//!
//! The app also listens on a local socket (a named pipe on Windows,
//! [`crate::control_socket`]; `socket` in `app.json`, `COSMO_SOCKET_PATH` in
//! its terminals): one JSON line each way, answered at once, and the only way
//! to stream `events.subscribe`. Clients try the socket first and fall back
//! to the folder.
//!
//! Both carry the same messages: a [`Request`] `{id, method, params,
//! workspace}` and a [`Response`] `{id, result}` or `{id, error: {code,
//! message}}`. The methods are listed in [`METHODS`] and
//! [`crate::pane_api::METHODS`] (`cosmo api schema`).

use crate::config::AppConfig;
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// A running app, as its `app.json` says.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Instance {
    pub pid: u32,
    /// Unix time the app started.
    pub started: i64,
    pub version: String,
    /// Open workspaces, in sidebar order.
    pub workspaces: Vec<PathBuf>,
    pub active: Option<PathBuf>,
    /// The socket (or pipe) it answers on, when it listens.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub socket: Option<String>,
}

/// A call to the app.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Request {
    pub id: String,
    pub method: String,
    pub params: Value,
    /// The folder the caller works in (its `COSMO_WORKSPACE`, else where it
    /// started), so "this workspace" means the caller's.
    pub workspace: Option<PathBuf>,
}

/// Why a call failed: a short code (`not_found`, `invalid_params`, …) and a
/// sentence for people.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ErrorBody {
    pub code: String,
    pub message: String,
}

/// The app's answer to one request.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Response {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ErrorBody>,
}

impl Response {
    pub fn ok(id: &str, result: Value) -> Response {
        Response { id: id.to_string(), result: Some(result), error: None }
    }

    pub fn err(id: &str, code: &str, message: impl Into<String>) -> Response {
        Response { id: id.to_string(), result: None, error: Some(ErrorBody { code: code.to_string(), message: message.into() }) }
    }

    /// The result, or the app's error.
    fn into_outcome(self) -> std::result::Result<Value, CallError> {
        match (self.error, self.result) {
            (Some(e), _) => Err(CallError::App(e)),
            (None, v) => Ok(v.unwrap_or(Value::Null)),
        }
    }
}

/// The folders of one app.
struct Mailbox {
    base: PathBuf,
}

impl Mailbox {
    fn all() -> PathBuf {
        AppConfig::dir().join("control")
    }

    fn of(pid: u32) -> Mailbox {
        Mailbox { base: Mailbox::all().join(pid.to_string()) }
    }

    fn card(&self) -> PathBuf {
        self.base.join("app.json")
    }

    fn inbox(&self) -> PathBuf {
        self.base.join("req")
    }

    fn outbox(&self) -> PathBuf {
        self.base.join("resp")
    }

    /// A message's file name for request id `id`.
    fn file(id: &str) -> String {
        format!("{}.json", crate::model::slug(id))
    }
}

/// The socket this app answers on, once it listens.
static SOCKET: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// The socket (pipe) of this app, for its terminals (`COSMO_SOCKET_PATH`).
pub fn socket_path() -> Option<&'static str> {
    SOCKET.get().map(String::as_str)
}

/// When this app started (Unix time), the same in every `app.json` it
/// writes: the system's start time of this process, so a client can tell
/// it from a later process that got the same id ([`Instance::running`]).
fn started() -> i64 {
    static STARTED: std::sync::OnceLock<i64> = std::sync::OnceLock::new();
    *STARTED.get_or_init(|| crate::workspace::process_started(std::process::id()).unwrap_or_else(crate::model::now))
}

impl Instance {
    /// Is this app still running: its process lives and is the one that
    /// wrote the card (not a later program with the same id, after a
    /// restart say).
    pub fn running(&self) -> bool {
        crate::workspace::started_by(self.pid, self.started)
    }
}

/// Answer files nobody came for (a client that gave up waiting) and
/// half-written requests (a client that died) go after this long.
const STALE_MESSAGE: Duration = Duration::from_secs(5 * 60);

/// The app's end. Dropping it removes the app's folder.
pub struct Server {
    mailbox: Mailbox,
    /// What `app.json` last said about the workspaces (written only on change).
    announced: Option<String>,
    socket: Option<crate::control_socket::Side>,
    /// When the folders were last cleared of stale messages.
    swept: std::cell::Cell<Instant>,
}

impl Server {
    /// Make this app's folder (and clear those of apps no longer running)
    /// and start listening.
    pub fn start() -> Result<Server> {
        let me = std::process::id();
        for entry in std::fs::read_dir(Mailbox::all()).into_iter().flatten().flatten() {
            let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else { continue };
            // Its card says when it started; without one (being written)
            // a running process with that id is enough.
            let card = std::fs::read_to_string(entry.path().join("app.json")).ok().and_then(|t| serde_json::from_str::<Instance>(&t).ok());
            let alive = match card {
                Some(c) => Instance { pid, ..c }.running(),
                None => crate::workspace::process_alive(pid),
            };
            if pid != me && !alive {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
        let mailbox = Mailbox::of(me);
        std::fs::create_dir_all(mailbox.inbox())?;
        std::fs::create_dir_all(mailbox.outbox())?;
        let endpoint = crate::control_socket::endpoint(&AppConfig::dir(), me);
        let socket = match crate::control_socket::Side::start(&endpoint) {
            Ok(side) => {
                let _ = SOCKET.set(side.endpoint().to_string());
                Some(side)
            }
            Err(e) => {
                crate::store::log_warn(&format!("control socket {endpoint}: {e}"));
                None
            }
        };
        let mut server = Server { mailbox, announced: None, socket, swept: std::cell::Cell::new(Instant::now()) };
        server.announce(&[], None);
        Ok(server)
    }

    /// Send an event to the `events.subscribe` connections that want it.
    pub fn emit(&self, event: &Value) {
        if let Some(s) = &self.socket {
            s.emit(event);
        }
    }

    /// Whether anyone subscribed to events.
    pub fn has_subscribers(&self) -> bool {
        self.socket.as_ref().is_some_and(|s| s.has_subscribers())
    }

    /// Say which workspaces are open (`app.json` is written only on change).
    pub fn announce(&mut self, workspaces: &[PathBuf], active: Option<&Path>) {
        let key = serde_json::to_string(&(workspaces, active)).unwrap_or_default();
        if self.announced.as_deref() == Some(key.as_str()) {
            return;
        }
        let card = Instance {
            pid: std::process::id(),
            started: started(),
            version: env!("CARGO_PKG_VERSION").into(),
            workspaces: workspaces.to_vec(),
            active: active.map(Path::to_path_buf),
            socket: self.socket.as_ref().map(|s| s.endpoint().to_string()),
        };
        if crate::store::write_json(&self.mailbox.card(), &card).is_ok() {
            self.announced = Some(key);
        }
    }

    /// The requests waiting (files oldest first, then the socket's); each is
    /// taken once.
    pub fn take(&self) -> Vec<Request> {
        if self.swept.get().elapsed() >= Duration::from_secs(60) {
            self.swept.set(Instant::now());
            self.sweep();
        }
        let mut files: Vec<PathBuf> = std::fs::read_dir(self.mailbox.inbox()).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json")).collect();
        files.sort();
        let mut taken: Vec<Request> = files
            .iter()
            .filter_map(|path| {
                let text = std::fs::read_to_string(path);
                let _ = std::fs::remove_file(path);
                serde_json::from_str(&text.ok()?).ok()
            })
            .collect();
        if let Some(s) = &self.socket {
            taken.extend(s.take());
        }
        taken
    }

    /// Delete answers older than [`STALE_MESSAGE`] (their client gave up)
    /// and half-written requests as old (their client died mid-write).
    fn sweep(&self) {
        for dir in [self.mailbox.outbox(), self.mailbox.inbox()] {
            for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
                let path = e.path();
                // A finished request is the app's to take, however old.
                let request = dir == self.mailbox.inbox() && path.extension().is_some_and(|x| x == "json");
                let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age >= STALE_MESSAGE);
                if old && !request {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }

    /// Answer a request, on the socket when it came from there, else as a file.
    pub fn respond(&self, resp: &Response) {
        if self.socket.as_ref().is_some_and(|s| s.respond(resp)) {
            return;
        }
        let path = self.mailbox.outbox().join(Mailbox::file(&resp.id));
        if let Err(e) = crate::store::write_json(&path, resp) {
            crate::store::log_warn(&format!("control answer not written: {e:#}"));
        }
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.mailbox.base);
    }
}

/// The running apps (folders whose process lives), newest first.
pub fn instances() -> Vec<Instance> {
    let mut found: Vec<Instance> = std::fs::read_dir(Mailbox::all())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| serde_json::from_str::<Instance>(&std::fs::read_to_string(e.path().join("app.json")).ok()?).ok())
        .filter(Instance::running)
        .collect();
    found.sort_by_key(|i| std::cmp::Reverse(i.started));
    found
}

/// The app to talk to: the one with `workspace` (or a workspace containing
/// it) open, else the newest.
pub fn pick(list: &[Instance], workspace: Option<&Path>) -> Option<Instance> {
    let holding = workspace.and_then(|ws| list.iter().find(|i| i.workspaces.iter().any(|w| crate::git::inside(ws, w))));
    holding.or(list.first()).cloned()
}

/// Why a call failed.
#[derive(Debug)]
pub enum CallError {
    /// No app is running.
    NotRunning,
    Timeout,
    /// The app answered with an error.
    App(ErrorBody),
    Io(anyhow::Error),
}

impl std::fmt::Display for CallError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            CallError::NotRunning => f.write_str("Cosmo is not running (open the app first)"),
            CallError::Timeout => f.write_str("Cosmo did not answer in time"),
            CallError::App(e) => write!(f, "{} ({})", e.message, e.code),
            CallError::Io(e) => write!(f, "{e:#}"),
        }
    }
}

/// The socket to try: `COSMO_SOCKET_PATH`, else the app's own.
fn socket_of(inst: &Instance) -> Option<String> {
    std::env::var("COSMO_SOCKET_PATH").ok().filter(|s| !s.is_empty()).or_else(|| inst.socket.clone())
}

/// Send one request to `inst` and wait for its answer.
pub fn call(inst: &Instance, method: &str, params: Value, workspace: Option<&Path>, timeout: Duration) -> std::result::Result<Value, CallError> {
    let req = Request { id: crate::model::new_id("req"), method: method.into(), params, workspace: workspace.map(Path::to_path_buf) };
    if let Some(endpoint) = socket_of(inst) {
        use crate::control_socket::CallFailure;
        match crate::control_socket::call(&endpoint, &req, timeout) {
            Ok(resp) => return resp.into_outcome(),
            Err(CallFailure::Timeout) => return Err(CallError::Timeout),
            Err(CallFailure::Io(e)) => return Err(CallError::Io(e.into())),
            // Nobody listens there: use the folder.
            Err(CallFailure::Connect(_)) => {}
        }
    }
    by_file(inst, &req, timeout)
}

/// A request through the app's folder.
fn by_file(inst: &Instance, req: &Request, timeout: Duration) -> std::result::Result<Value, CallError> {
    let mailbox = Mailbox::of(inst.pid);
    if !mailbox.inbox().is_dir() {
        return Err(CallError::NotRunning);
    }
    let name = Mailbox::file(&req.id);
    let drop_off = || -> Result<()> {
        let staging = mailbox.inbox().join(format!(".{name}.tmp"));
        std::fs::write(&staging, serde_json::to_string(req)?).with_context(|| format!("write {}", staging.display()))?;
        std::fs::rename(&staging, mailbox.inbox().join(&name))?;
        Ok(())
    };
    drop_off().map_err(CallError::Io)?;
    let answer = mailbox.outbox().join(&name);
    let give_up = Instant::now() + timeout;
    loop {
        if let Some(resp) = std::fs::read_to_string(&answer).ok().and_then(|t| serde_json::from_str::<Response>(&t).ok()) {
            let _ = std::fs::remove_file(&answer);
            return resp.into_outcome();
        }
        if Instant::now() >= give_up {
            let _ = std::fs::remove_file(mailbox.inbox().join(&name));
            return Err(CallError::Timeout);
        }
        if !crate::workspace::process_alive(inst.pid) {
            return Err(CallError::NotRunning);
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

/// `events.subscribe`: `on_line` gets the acknowledgement, then every event,
/// until it returns false or the app goes. Needs the socket.
pub fn subscribe(inst: &Instance, params: Value, workspace: Option<&Path>, on_line: impl FnMut(Value) -> bool) -> std::result::Result<(), CallError> {
    let endpoint = socket_of(inst).ok_or(CallError::NotRunning)?;
    let req = Request { id: crate::model::new_id("sub"), method: "events.subscribe".into(), params, workspace: workspace.map(Path::to_path_buf) };
    crate::control_socket::subscribe(&endpoint, &req, on_line).map_err(CallError::App)
}

/// One method, for `cosmo api schema`: its name, what it does, its
/// parameters (name, JSON type, required, description) and what it returns.
pub struct Method {
    pub name: &'static str,
    pub summary: &'static str,
    pub params: &'static [(&'static str, &'static str, bool, &'static str)],
    pub returns: &'static str,
}

/// The app's own methods (terminals by id, sessions, files, notices…).
pub const METHODS: &[Method] = &[
    Method { name: "app.ping", summary: "Is the app there: its version and pid.", params: &[], returns: "{version, pid, protocol}" },
    Method { name: "workspace.open", summary: "Open a folder as a workspace (or bring it to the front).", params: &[("path", "string", true, "folder")], returns: "{root}" },
    Method { name: "workspace.show", summary: "One open workspace.", params: &[("root", "string", false, "default: the caller's")], returns: "{root, name, branch, agents, terminals}" },
    Method { name: "terminal.list", summary: "A workspace's terminals.", params: &[], returns: "[{id, n, name, cwd, running, title}]" },
    Method { name: "terminal.show", summary: "One terminal, with how long it has been quiet.", params: &[("id", "string", true, "terminal id")], returns: "{id, name, cwd, running, title, quiet_ms}" },
    Method { name: "terminal.read", summary: "A terminal's screen as text.", params: &[("id", "string", true, "terminal id"), ("limit", "integer", false, "last N lines")], returns: "{lines: [string]}" },
    Method { name: "terminal.send", summary: "Type text into a terminal.", params: &[("id", "string", true, "terminal id"), ("text", "string", true, "text"), ("enter", "boolean", false, "press Enter after")], returns: "{}" },
    Method { name: "terminal.create", summary: "Open a terminal (it takes the focus only when asked).", params: &[("cwd", "string", false, "folder"), ("focus", "boolean", false, "show it")], returns: "{id}" },
    Method { name: "terminal.split", summary: "Split a terminal right or down.", params: &[("id", "string", true, "terminal id"), ("direction", "string", false, "right | down")], returns: "{id}" },
    Method { name: "terminal.focus", summary: "Show a terminal.", params: &[("id", "string", true, "terminal id")], returns: "{}" },
    Method { name: "terminal.rename", summary: "Name a terminal; an empty name clears it.", params: &[("id", "string", true, "terminal id"), ("name", "string", false, "the name; empty or missing: back to \"Terminal N\"")], returns: "{}" },
    Method { name: "terminal.close", summary: "Close a terminal (its shell ends).", params: &[("id", "string", true, "terminal id")], returns: "{}" },
    Method { name: "agent.show", summary: "One session.", params: &[("id", "string", true, "run id")], returns: "{id, title, agent, state, …}" },
    Method { name: "agent.read", summary: "A session's terminal as text.", params: &[("id", "string", true, "run id"), ("limit", "integer", false, "last N lines")], returns: "{text, lines}" },
    Method { name: "agent.send", summary: "A message for a session (typed in, or it resumes the session).", params: &[("id", "string", true, "run id"), ("text", "string", true, "message")], returns: "{}" },
    Method { name: "agent.focus", summary: "Show a session.", params: &[("id", "string", true, "run id")], returns: "{}" },
    Method { name: "file.open", summary: "Open a file in the code view.", params: &[("path", "string", true, "file"), ("line", "integer", false, "line"), ("focus", "boolean", false, "bring the window forward")], returns: "{}" },
    Method { name: "file.diff", summary: "Show a file's changes in Source Control.", params: &[("path", "string", true, "file")], returns: "{}" },
    Method { name: "notification.show", summary: "Show an in-app notice.", params: &[("title", "string", true, "title"), ("body", "string", false, "text"), ("sound", "string", false, "none | done | request")], returns: "{}" },
    Method { name: "config.reload", summary: "Read settings, shortcuts and theme files again.", params: &[], returns: "{warnings: [string]}" },
    Method { name: "ports.list", summary: "Listening ports of the workspace's terminals and agents.", params: &[("all", "boolean", false, "every port on this computer")], returns: "[{port, pid, process, address, owner}]" },
    Method { name: "window.title", summary: "Set (without a title: clear) the window title override.", params: &[("title", "string", false, "title")], returns: "{}" },
    Method {
        name: "plugin.pane.open",
        summary: "Open an installed plugin's pane.",
        params: &[("plugin_id", "string", true, "plugin id"), ("entrypoint", "string", true, "pane id"), ("placement", "string", false, "overlay | popup | split | tab | zoomed")],
        returns: "{plugin_id, entrypoint, placement}",
    },
    Method { name: "plugin.action.list", summary: "Installed plugins' actions.", params: &[], returns: "[{id, title, enabled, command}]" },
    Method {
        name: "plugin.action.invoke",
        summary: "Run a plugin action about what the window shows.",
        params: &[("action_id", "string", true, "plugin.id.action, or a bare action id"), ("plugin_id", "string", false, "plugin id"), ("selected_text", "string", false, "a selection for the context")],
        returns: "{action, command, context}",
    },
    Method { name: "automation.run", summary: "Run a scheduled automation now (its precheck is skipped).", params: &[("id", "string", true, "automation id"), ("rerun", "string", false, "the run this one repeats")], returns: "{id, status, session}" },
];

/// Every method: the app's own, then the workspace / tab / terminal / agent /
/// layout / event ones ([`crate::pane_api::METHODS`]).
pub fn all_methods() -> impl Iterator<Item = &'static Method> {
    METHODS.iter().chain(crate::pane_api::METHODS.iter())
}

/// The error codes answers use.
const ERRORS: &[&str] = &[
    "not_found", "invalid_params", "unknown_method", "no_workspace", "failed", "timeout", "agent_not_found", "agent_blocked", "agent_not_ready", "agent_prompt_stalled", "agent_not_running", "name_taken", "invalid_key", "invalid_request", "invalid_source",
    "invalid_agent", "no_agent_here",
];

/// `cosmo api schema --json`: the protocol as JSON Schema fragments.
pub fn schema_json() -> Value {
    let methods: Vec<Value> = all_methods()
        .map(|m| {
            let properties: serde_json::Map<String, Value> = m.params.iter().map(|(n, ty, _, d)| (n.to_string(), json!({ "type": ty, "description": d }))).collect();
            let required: Vec<&str> = m.params.iter().filter(|p| p.2).map(|p| p.0).collect();
            json!({ "method": m.name, "description": m.summary, "params": { "type": "object", "properties": properties, "required": required }, "result": m.returns })
        })
        .collect();
    let text = json!({ "type": "string" });
    json!({
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "Cosmo control protocol",
        "request": { "type": "object", "required": ["id", "method"], "properties": { "id": text, "method": text, "params": { "type": "object" }, "workspace": text } },
        "response": { "type": "object", "properties": { "id": text, "result": {}, "error": { "type": "object", "properties": { "code": text, "message": text } } } },
        "errors": ERRORS,
        "events": crate::pane_api::EVENTS,
        "methods": methods,
    })
}

/// A required, non-empty string parameter.
pub fn param_str<'a>(params: &'a Value, name: &str) -> std::result::Result<&'a str, ErrorBody> {
    match params.get(name).and_then(Value::as_str) {
        Some(s) if !s.is_empty() => Ok(s),
        _ => Err(ErrorBody { code: "invalid_params".into(), message: format!("`{name}` is required") }),
    }
}

/// Whether a method exists (the app answers `unknown_method` otherwise).
pub fn known(method: &str) -> bool {
    all_methods().any(|m| m.name == method)
}

/// Whether `inst`'s request folder is there (tests, doctor).
pub fn reachable(inst: &Instance) -> Result<()> {
    if !Mailbox::of(inst.pid).inbox().is_dir() {
        bail!("no request folder for pid {}", inst.pid);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_goes_through_the_app_folder_and_back() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let mut server = Server::start().unwrap();
        let ws = std::env::temp_dir().join("cosmo-control-ws");
        server.announce(std::slice::from_ref(&ws), Some(&ws));
        let running = instances();
        let me = running.iter().find(|i| i.pid == std::process::id()).cloned().unwrap();
        assert!(reachable(&me).is_ok());
        assert_eq!(pick(&running, Some(&ws.join("src"))).unwrap().pid, std::process::id(), "the app with the caller's workspace");
        // The "app" answers on another thread.
        let app = std::thread::spawn(move || {
            let until = Instant::now() + Duration::from_secs(5);
            loop {
                if let Some(r) = server.take().first() {
                    let resp = if r.method == "app.ping" { Response::ok(&r.id, json!({ "pid": 1 })) } else { Response::err(&r.id, "unknown_method", "no") };
                    server.respond(&resp);
                    return server;
                }
                assert!(Instant::now() < until, "no request arrived");
                std::thread::sleep(Duration::from_millis(10));
            }
        });
        assert_eq!(call(&me, "app.ping", json!({}), None, Duration::from_secs(5)).unwrap()["pid"], 1);
        drop(app.join().unwrap());
        assert!(!instances().iter().any(|i| i.pid == std::process::id()), "the folder goes with the app");
    }

    /// Answers nobody came for and half-written requests go once stale; a
    /// whole request waits for the app however old.
    #[test]
    fn stale_messages_are_swept() {
        let _turn = crate::config::workspace_trust::TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        let server = Server::start().unwrap();
        let old = std::time::SystemTime::now() - STALE_MESSAGE - Duration::from_secs(1);
        let put = |path: PathBuf, stale: bool| {
            std::fs::write(&path, "{}").unwrap();
            if stale {
                std::fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
            }
            path
        };
        let gone = [put(server.mailbox.outbox().join("a.json"), true), put(server.mailbox.inbox().join(".b.json.tmp"), true)];
        let kept = [put(server.mailbox.outbox().join("c.json"), false), put(server.mailbox.inbox().join("d.json"), true)];
        server.sweep();
        assert!(gone.iter().all(|p| !p.exists()) && kept.iter().all(|p| p.exists()));
    }

    /// An app's card is its process's only while that process started
    /// before the card says (not a later program with the same id).
    #[test]
    fn a_card_belongs_to_the_process_that_wrote_it() {
        let me = Instance { pid: std::process::id(), started: started(), ..Instance::default() };
        assert!(me.running());
        assert!(!Instance { started: started() - 120, ..me }.running(), "this process started after that card");
    }

    #[test]
    fn the_schema_lists_every_method_once() {
        let s = schema_json();
        let mut names: Vec<&str> = s["methods"].as_array().unwrap().iter().filter_map(|m| m["method"].as_str()).collect();
        let total = names.len();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), total, "no method twice");
        assert!(known("terminal.read") && known("pane.input") && !known("terminal.nope"));
        assert!(param_str(&json!({ "id": "x" }), "id").is_ok());
        assert_eq!(param_str(&json!({ "id": "" }), "id").unwrap_err().code, "invalid_params");
        assert_eq!(Response::err("1", "failed", "x").into_outcome().unwrap_err().to_string(), "x (failed)");
        assert_eq!(Response::default().into_outcome().unwrap(), Value::Null);
    }
}
