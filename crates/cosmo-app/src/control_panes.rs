//! The app's answers to the workspace / tab / terminal / agent / layout /
//! event methods of the control protocol ([`cosmo_core::pane_api`] holds the
//! parts that need no window).
//!
//! What the names mean in Cosmo: a workspace is an open folder; a tab is one
//! terminal layout of the Terminal place; a terminal ("pane" in the CLI) is
//! one shell of a layout; an agent is a session of the Agents place, with a
//! terminal of its own (`ws1.agent1`) that reads, input and waits reach too.
//!
//! Every answer is computed from a fresh [`Room`] list (what is open now).
//! Handles are numbered in a [`Book`] that lives as long as the app.
//! Requests that wait (an agent getting ready or reaching a status, output
//! appearing, a workspace opening) are parked and finished from [`tick`], so
//! the window never blocks. Events are the differences between two
//! [`Picture`]s of what is open, taken on consecutive ticks while someone
//! subscribes.

use crate::control_api::Reply;
use crate::state::{AppState, Place, UiRequest};
use cosmo_core::control::{ErrorBody, Request, Response, param_str};
use cosmo_core::git::same_path;
use cosmo_core::orchestrator::{RunInfo, RunSpec, RunState};
use cosmo_core::pane_api::{self as api, Handle, Matcher, Notes, Plan, ReadSource};
use cosmo_core::panes::{Dir, Pane};
use cosmo_core::term::TermSession;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

/// The protocol version `app.snapshot` reports.
const PROTOCOL: u32 = 2;

fn fail(code: &str, message: impl Into<String>) -> ErrorBody {
    ErrorBody { code: code.into(), message: message.into() }
}

fn gone(what: &str) -> ErrorBody {
    fail("not_found", format!("{what} not found"))
}

// ---- the book: handle numbers and what outlives one request ----------------------------------

/// Numbers handed out to keys, once each.
#[derive(Default)]
struct Counter {
    given: HashMap<String, u32>,
    last: u32,
}

impl Counter {
    fn number(&mut self, key: &str) -> u32 {
        if let Some(n) = self.given.get(key) {
            return *n;
        }
        self.last += 1;
        self.given.insert(key.to_string(), self.last);
        self.last
    }
}

/// One workspace's numbers.
#[derive(Default)]
struct Numbers {
    terminals: Counter,
    agents: Counter,
    /// The tab number each terminal belongs to (a layout keeps its number
    /// while any of its terminals lives).
    tab_of: HashMap<String, u32>,
    last_tab: u32,
}

enum Waiting {
    WorkspaceOpen { path: PathBuf, name: Option<String>, focus: bool, return_to: Option<PathBuf> },
    Output { term: Term, matcher: Matcher, source: ReadSource, lines: Option<u32> },
    Ready { root: PathBuf, run: String, argv: Vec<String> },
    Status { root: PathBuf, run: String, until: Vec<String> },
    /// A prompt sent: first the agent must show work (within five seconds
    /// when it was not working), then reach one of `until`.
    Prompted { root: PathBuf, run: String, until: Vec<String>, stall_at: Option<Instant>, started: bool },
}

struct Parked {
    request: String,
    what: Waiting,
    until: Option<Instant>,
}

#[derive(Default)]
struct Book {
    workspaces: Counter,
    numbers: HashMap<u32, Numbers>,
    /// Addressable agent names, by run id.
    names: HashMap<String, String>,
    /// Display notes, by terminal id, run id or `ws<N>`.
    notes: HashMap<String, Notes>,
    /// Each run's last status and the change number it got then.
    statuses: HashMap<String, (&'static str, u64)>,
    changes: u64,
    parked: Vec<Parked>,
    last_picture: Option<Picture>,
}

static BOOK: LazyLock<Mutex<Book>> = LazyLock::new(Default::default);

fn book() -> std::sync::MutexGuard<'static, Book> {
    BOOK.lock().unwrap_or_else(|e| e.into_inner())
}

impl Book {
    fn ws_number(&mut self, root: &Path) -> u32 {
        // Paths compare loosely (case, separators): key by the first spelling seen.
        let known = self.workspaces.given.iter().find(|(k, _)| same_path(Path::new(k.as_str()), root)).map(|(_, n)| *n);
        known.unwrap_or_else(|| self.workspaces.number(&root.display().to_string()))
    }

    /// The change number of a run's status: it moves when the status does.
    fn status_change(&mut self, run: &str, status: &'static str) -> u64 {
        match self.statuses.get(run) {
            Some((s, n)) if *s == status => *n,
            _ => {
                self.changes += 1;
                self.statuses.insert(run.to_string(), (status, self.changes));
                self.changes
            }
        }
    }

    fn notes_json(&self, key: &str) -> Option<Value> {
        self.notes.get(key).and_then(Notes::as_json)
    }
}

// ---- what is open ------------------------------------------------------------------------

struct TermView {
    id: String,
    n: u32,
    tab: u32,
    cwd: PathBuf,
    custom_name: Option<String>,
    name: String,
    restore_error: Option<String>,
    session: Option<Arc<TermSession>>,
    /// Its shell is being started (`Shells::starting`): it counts as running.
    starting: bool,
    /// An agent found in it (started by hand, or reporting): label, status, session id.
    agent: Option<(String, &'static str, Option<String>)>,
}

struct TabView {
    n: u32,
    layout: Pane,
    name: String,
}

struct AgentView {
    run: RunInfo,
    n: u32,
}

/// An open workspace as the protocol sees it.
struct Room {
    root: PathBuf,
    n: u32,
    position: usize,
    name: String,
    git: bool,
    active: bool,
    tabs: Vec<TabView>,
    terms: Vec<TermView>,
    agents: Vec<AgentView>,
    shown_term: Option<String>,
    shown_run: Option<String>,
}

impl Room {
    fn handle(&self) -> String {
        Handle::Workspace(self.n).to_string()
    }
    fn term(&self, id: &str) -> Option<&TermView> {
        self.terms.iter().find(|t| t.id == id)
    }
    fn term_handle(&self, t: &TermView) -> String {
        Handle::Terminal(self.n, t.n).to_string()
    }
    fn tab_handle(&self, n: u32) -> String {
        Handle::Tab(self.n, n).to_string()
    }
    fn agent_handle(&self, a: &AgentView) -> String {
        Handle::Agent(self.n, a.n).to_string()
    }
    fn tab_holding(&self, term: &str) -> Option<&TabView> {
        self.tabs.iter().find(|t| t.layout.contains(term))
    }
    /// The active terminal: the one shown, else the first.
    fn active_term(&self) -> Option<&TermView> {
        self.shown_term.as_deref().and_then(|id| self.term(id)).or(self.terms.first())
    }
}

/// Every open workspace, numbered.
fn rooms(s: &mut AppState, b: &mut Book) -> Vec<Room> {
    let active_root = s.ws.as_ref().map(|w| w.root.clone());
    let custom = s.prefs.sidebar.ws_names.clone();
    let open: Vec<(PathBuf, String, bool)> = s.open_list().iter().map(|w| (w.root().to_path_buf(), w.ws.name(), w.ws.is_git())).collect();
    let mut out = Vec::with_capacity(open.len());
    for (position, (root, folder_name, git)) in open.into_iter().enumerate() {
        let n = b.ws_number(&root);
        let active = active_root.as_deref().is_some_and(|a| same_path(a, &root));
        let runs = s.orch_at(&root).map(|o| o.runs()).unwrap_or_default();
        let (layouts, mut terms) = match s.shells_at(&root) {
            Some(sh) => {
                let terms = sh
                    .list()
                    .iter()
                    .map(|x| TermView {
                        id: x.id().to_string(),
                        n: 0,
                        tab: 0,
                        cwd: x.entry.cwd.clone(),
                        custom_name: x.entry.name.clone(),
                        name: crate::places::terminal::shell_name(&x.entry),
                        restore_error: x.error.clone(),
                        session: x.session.clone(),
                        starting: sh.starting(x.id()),
                        agent: sh.agents.get(x.id()).map(|a| (a.label.clone(), api::status(a.state, sh.agents.is_unseen(x.id())), a.session_id.clone())),
                    })
                    .collect::<Vec<_>>();
                (sh.layouts().to_vec(), terms)
            }
            None => (Vec::new(), Vec::new()),
        };
        let nums = b.numbers.entry(n).or_default();
        let mut taken: Vec<u32> = Vec::new();
        let mut tabs = Vec::with_capacity(layouts.len());
        for layout in layouts {
            let members: Vec<String> = layout.terminals().into_iter().map(str::to_string).collect();
            let kept = members.iter().filter_map(|m| nums.tab_of.get(m).copied()).filter(|t| !taken.contains(t)).min();
            let tab_n = kept.unwrap_or_else(|| {
                nums.last_tab += 1;
                nums.last_tab
            });
            taken.push(tab_n);
            for m in &members {
                nums.tab_of.insert(m.clone(), tab_n);
            }
            let name = members.first().and_then(|m| terms.iter().find(|t| &t.id == m)).map(|t| t.name.clone()).unwrap_or_default();
            tabs.push(TabView { n: tab_n, layout, name });
        }
        for t in terms.iter_mut() {
            t.n = nums.terminals.number(&t.id);
            t.tab = nums.tab_of.get(&t.id).copied().unwrap_or(0);
        }
        // Terminals and sessions that are gone give up their entries (their
        // ids never come back, and numbers are never handed out again):
        // the book stays as large as what is open.
        if nums.terminals.given.len() > terms.len() {
            let ids: std::collections::HashSet<&str> = terms.iter().map(|t| t.id.as_str()).collect();
            nums.terminals.given.retain(|id, _| ids.contains(id.as_str()));
        }
        let in_tabs: std::collections::HashSet<&str> = tabs.iter().flat_map(|t| t.layout.terminals()).collect();
        if nums.tab_of.len() > in_tabs.len() {
            nums.tab_of.retain(|id, _| in_tabs.contains(id.as_str()));
        }
        if nums.agents.given.len() > runs.len() {
            let ids: std::collections::HashSet<&str> = runs.iter().map(|r| r.id.as_str()).collect();
            nums.agents.given.retain(|id, _| ids.contains(id.as_str()));
        }
        let agents = runs.into_iter().map(|run| AgentView { n: nums.agents.number(&run.id), run }).collect();
        let (shown_term, shown_run) = if active { (s.selected_shell.clone(), s.selected_run.clone()) } else { (None, None) };
        let name = custom.get(&root.display().to_string()).cloned().unwrap_or(folder_name);
        out.push(Room { root, n, position: position + 1, name, git, active, tabs, terms, agents, shown_term, shown_run });
    }
    // A name and a status number go when their session does.
    let live: std::collections::HashSet<&str> = out.iter().flat_map(|r| r.agents.iter().map(|a| a.run.id.as_str())).collect();
    b.names.retain(|id, _| live.contains(id.as_str()));
    if b.statuses.len() > live.len() {
        b.statuses.retain(|id, _| live.contains(id.as_str()));
    }
    out
}

// ---- records --------------------------------------------------------------------------------

fn live_statuses(r: &Room) -> Vec<&'static str> {
    r.agents.iter().filter(|a| a.run.state.is_live()).map(|a| api::status(a.run.state, a.run.unseen)).collect()
}

fn workspace_rec(b: &Book, r: &Room) -> Value {
    let mut v = json!({
        "handle": r.handle(),
        "root": r.root,
        "name": r.name,
        "number": r.position,
        "active": r.active,
        "git": r.git,
        "status": api::rollup(live_statuses(r)),
        "active_tab": r.active_term().map(|t| r.tab_handle(t.tab)),
        "counts": { "terminals": r.terms.len(), "tabs": r.tabs.len(), "agents": r.agents.iter().filter(|a| a.run.state.is_live()).count() },
    });
    if let Some(n) = b.notes_json(&r.handle()) {
        v["notes"] = n;
    }
    v
}

fn tab_rec(r: &Room, t: &TabView) -> Value {
    let members = t.layout.terminals();
    let statuses: Vec<&str> = members.iter().filter_map(|id| r.term(id)).filter_map(|x| x.agent.as_ref().map(|a| a.1)).collect();
    json!({
        "handle": r.tab_handle(t.n),
        "workspace": r.handle(),
        "number": r.tabs.iter().position(|x| x.n == t.n).map_or(0, |i| i + 1),
        "name": t.name,
        "active": r.active && r.shown_term.as_deref().is_some_and(|s| t.layout.contains(s)),
        "terminals": members.len(),
        "status": api::rollup(statuses),
    })
}

fn term_rec(b: &Book, r: &Room, t: &TermView) -> Value {
    // A shell being started counts as running (what is sent to it waits).
    let running = t.starting || t.session.as_ref().is_some_and(|s| s.try_wait().is_none());
    let (title, shell_cwd, revision) = t.session.as_ref().map(|s| (s.title(), s.with(|vt| vt.pwd()).flatten(), s.generation())).unwrap_or_default();
    let mut v = json!({
        "handle": r.term_handle(t),
        "id": t.id,
        "workspace": r.handle(),
        "tab": r.tab_handle(t.tab),
        "active": r.active && r.shown_term.as_deref() == Some(t.id.as_str()),
        "name": t.name,
        "cwd": t.cwd,
        "running": running,
        "revision": revision,
        "status": t.agent.as_ref().map_or("unknown", |a| a.1),
    });
    if let Some(n) = &t.custom_name {
        v["custom_name"] = json!(n);
    }
    if let Some((label, status, session)) = &t.agent {
        v["agent"] = json!({ "label": label, "status": status, "session": session });
    }
    if !title.is_empty() {
        v["title"] = json!(title);
    }
    if let Some(d) = shell_cwd {
        v["shell_cwd"] = json!(d);
    }
    if let Some(e) = &t.restore_error {
        v["restore_error"] = json!(e);
    }
    if let Some(n) = b.notes_json(&t.id) {
        v["notes"] = n;
    }
    v
}

fn agent_rec(b: &mut Book, r: &Room, a: &AgentView) -> Value {
    let run = &a.run;
    let status = api::status(run.state, run.unseen);
    let change = b.status_change(&run.id, status);
    let mut v = json!({
        "handle": r.agent_handle(a),
        "id": run.id,
        "workspace": r.handle(),
        "kind": run.agent.id(),
        "kind_label": run.agent.label(),
        "title": run.title,
        "status": status,
        "state": format!("{:?}", run.state).to_lowercase(),
        "live": run.state.is_live(),
        "needs_you": run.state.needs_you(),
        "unseen": run.unseen,
        "starting": run.starting || run.state == RunState::Queued,
        "ready": !run.starting && run.state.is_live() && run.state != RunState::Queued,
        "status_seq": change,
        "active": r.active && r.shown_run.as_deref() == Some(run.id.as_str()),
        "cwd": run.cwd,
        "role": run.role,
        "model": run.model,
        "branch": run.branch,
        "task": run.task_id,
        "crew": run.crew_id,
        "parent": run.parent,
        "started": run.started,
        "last_line": run.last_line,
        // The saved machine it runs on (SSH, WSL), else null.
        "machine": cosmo_core::remote::badge_of(&run.cwd),
    });
    if let Some(n) = b.names.get(&run.id) {
        v["name"] = json!(n);
    }
    if matches!(status, "idle" | "done") {
        v["finished_seq"] = json!(change);
    }
    if let Some(n) = b.notes_json(&run.id) {
        v["notes"] = n;
    }
    v
}

/// A tab's split tree.
fn tree_rec(r: &Room, t: &TabView) -> Value {
    let leaf = |id: &str| match r.term(id) {
        Some(x) => json!({ "handle": r.term_handle(x), "name": x.custom_name, "cwd": x.cwd }),
        None => json!({}),
    };
    let active = r.shown_term.as_deref().filter(|s| t.layout.contains(s)).or(t.layout.terminals().first().copied()).and_then(|id| r.term(id)).map(|x| r.term_handle(x));
    json!({ "tab": r.tab_handle(t.n), "workspace": r.handle(), "active": active, "tree": api::export_tree(&t.layout, &leaf) })
}

/// A tab's geometry in cells.
fn geometry_rec(r: &Room, t: &TabView) -> Value {
    let size = t.layout.terminals().first().and_then(|id| r.term(id)).and_then(|x| x.session.as_ref()).and_then(|s| s.with(|vt| vt.size())).unwrap_or((120, 40));
    let handle = |id: &str| r.term(id).map(|x| r.term_handle(x)).unwrap_or_default();
    let (terminals, dividers) = api::geometry(&t.layout, size.0, size.1, &handle);
    json!({ "tab": r.tab_handle(t.n), "cols": size.0, "rows": size.1, "terminals": terminals, "dividers": dividers })
}

// ---- finding what a request names ------------------------------------------------------------

/// A terminal: a shell's, or an agent session's own.
#[derive(Clone)]
enum Term {
    Shell { root: PathBuf, id: String },
    Run { root: PathBuf, run: String },
}

fn room_by<'a>(rs: &'a [Room], s: &str) -> Option<&'a Room> {
    match Handle::parse(s) {
        Some(Handle::Workspace(n)) => rs.iter().find(|r| r.n == n),
        Some(_) => None,
        None => rs.iter().find(|r| same_path(&r.root, Path::new(s))),
    }
}

fn room_at<'a>(rs: &'a [Room], root: &Path) -> Option<&'a Room> {
    rs.iter().find(|r| same_path(&r.root, root))
}

/// A terminal by handle (`ws1.term2`, `ws1.agent1`) or by terminal / run id.
fn find_term(rs: &[Room], s: &str) -> Option<Term> {
    match Handle::parse(s) {
        Some(Handle::Terminal(w, n)) => {
            let r = rs.iter().find(|r| r.n == w)?;
            r.terms.iter().find(|t| t.n == n).map(|t| Term::Shell { root: r.root.clone(), id: t.id.clone() })
        }
        Some(Handle::Agent(w, n)) => {
            let r = rs.iter().find(|r| r.n == w)?;
            r.agents.iter().find(|a| a.n == n).map(|a| Term::Run { root: r.root.clone(), run: a.run.id.clone() })
        }
        Some(_) => None,
        None => rs.iter().find_map(|r| {
            if r.term(s).is_some() {
                Some(Term::Shell { root: r.root.clone(), id: s.to_string() })
            } else {
                r.agents.iter().any(|a| a.run.id == s).then(|| Term::Run { root: r.root.clone(), run: s.to_string() })
            }
        }),
    }
}

/// The workspace a request is about: the one it names, else the one the
/// CLI runs in, else the active one.
fn target_room<'a>(rs: &'a [Room], req: &Request) -> Result<&'a Room, ErrorBody> {
    if let Some(w) = req.params["workspace"].as_str().filter(|s| !s.is_empty()) {
        return room_by(rs, w).ok_or_else(|| gone(&format!("workspace {w}")));
    }
    if let Some(dir) = &req.workspace
        && let Some(r) = rs.iter().find(|r| cosmo_core::git::inside(dir, &r.root))
    {
        return Ok(r);
    }
    rs.iter().find(|r| r.active).or(rs.first()).ok_or_else(|| fail("no_workspace", "no workspace is open"))
}

/// A shell terminal: the one named, else the caller's, else the active one
/// of the request's workspace.
fn target_shell<'a>(rs: &'a [Room], req: &Request, named: Option<&str>) -> Result<(&'a Room, &'a TermView), ErrorBody> {
    let wanted = named.or_else(|| req.params["caller"].as_str()).filter(|s| !s.is_empty());
    let Some(wanted) = wanted else {
        let r = target_room(rs, req)?;
        return r.active_term().map(|t| (r, t)).ok_or_else(|| gone("terminal (open one first)"));
    };
    match find_term(rs, wanted) {
        Some(Term::Shell { root, id }) => {
            let r = room_at(rs, &root).ok_or_else(|| gone("workspace"))?;
            Ok((r, r.term(&id).ok_or_else(|| gone(&format!("terminal {wanted}")))?))
        }
        Some(Term::Run { .. }) => Err(fail("invalid_params", format!("{wanted} is an agent's terminal, not part of a tab"))),
        None => Err(gone(&format!("terminal {wanted}"))),
    }
}

fn target_tab<'a>(rs: &'a [Room], s: &str) -> Result<(&'a Room, &'a TabView), ErrorBody> {
    let Some(Handle::Tab(w, n)) = Handle::parse(s) else { return Err(gone(&format!("tab {s}"))) };
    let r = rs.iter().find(|r| r.n == w).ok_or_else(|| gone(&format!("tab {s}")))?;
    r.tabs.iter().find(|t| t.n == n).map(|t| (r, t)).ok_or_else(|| gone(&format!("tab {s}")))
}

/// An agent by name, its terminal handle or its run id.
fn target_agent<'a>(rs: &'a [Room], b: &Book, s: &str) -> Result<(&'a Room, &'a AgentView), ErrorBody> {
    let run = match b.names.iter().find(|(_, n)| n.as_str() == s) {
        Some((id, _)) => Some(id.clone()),
        None => match find_term(rs, s) {
            Some(Term::Run { run, .. }) => Some(run),
            _ => None,
        },
    };
    run.and_then(|run| rs.iter().find_map(|r| r.agents.iter().find(|a| a.run.id == run).map(|a| (r, a)))).ok_or_else(|| fail("agent_not_found", format!("no agent {s}")))
}

fn session(s: &mut AppState, t: &Term) -> Option<Arc<TermSession>> {
    match t {
        Term::Shell { root, id } => s.shells_at(root)?.get(id)?.session.clone(),
        Term::Run { root, run } => s.orch_at(root)?.terminal(run),
    }
}

/// A shell terminal whose shell is still being started
/// (`Shells::starting`): its workspace and id. One that waits for its
/// workspace to be shown (`Shells::waiting`) starts now: it is needed.
fn starting_shell(s: &mut AppState, t: &Term) -> Option<(PathBuf, String)> {
    match t {
        Term::Shell { root, id } => {
            let sh = s.shells_at(root)?;
            sh.wake(id);
            sh.starting(id).then(|| (root.clone(), id.clone()))
        }
        _ => None,
    }
}

fn term_handle(rs: &[Room], t: &Term) -> String {
    match t {
        Term::Shell { root, id } => room_at(rs, root).and_then(|r| r.term(id).map(|x| r.term_handle(x))).unwrap_or_default(),
        Term::Run { root, run } => room_at(rs, root).and_then(|r| r.agents.iter().find(|a| &a.run.id == run).map(|a| r.agent_handle(a))).unwrap_or_default(),
    }
}

fn read_rec(rs: &[Room], t: &Term, ts: &TermSession, source: ReadSource, lines: Option<u32>, ansi: bool) -> Value {
    let got = ts.with(|vt| api::read(vt, source, lines, ansi)).unwrap_or(api::ReadText { text: String::new(), truncated: false });
    json!({
        "terminal": term_handle(rs, t),
        "source": source.name(),
        "format": if ansi { "ansi" } else { "text" },
        "text": got.text,
        "revision": ts.generation(),
        "truncated": got.truncated,
    })
}

fn u32_param(v: &Value) -> Option<u32> {
    v.as_u64().map(|n| n.min(u32::MAX as u64) as u32)
}

/// The longest any wait lasts, whatever it asked for (or with no
/// `timeout_ms` at all): a wait is worked out on every tick, on the window's
/// thread, until it ends.
const MAX_WAIT: Duration = Duration::from_secs(60 * 60);

/// The most lines an output wait reads, each tick, to look for its match.
const MAX_WAIT_LINES: u32 = 5000;

/// `ms` from now, at most [`MAX_WAIT`] (a huge `timeout_ms` would overflow).
fn deadline_in(ms: u64) -> Instant {
    Instant::now() + Duration::from_millis(ms).min(MAX_WAIT)
}

fn deadline_of(p: &Value) -> Option<Instant> {
    p["timeout_ms"].as_u64().map(deadline_in)
}

fn show_shell(s: &mut AppState, root: &Path, id: &str) {
    s.activate(root);
    s.selected_shell = Some(id.to_string());
    s.place = Place::Terminal;
}

fn text_param<'a>(p: &'a Value, k: &str) -> Option<&'a str> {
    p[k].as_str().filter(|s| !s.trim().is_empty())
}

// ---- the methods ------------------------------------------------------------------------------

/// The methods answered here (and the app's own `agent.read` / `agent.focus`).
pub fn handles(method: &str) -> bool {
    matches!(method, "agent.read" | "agent.focus") || api::METHODS.iter().any(|m| m.name == method)
}

/// Answer one request.
pub fn answer(s: &mut AppState, req: &Request) -> Result<Reply, ErrorBody> {
    let mut b = book();
    let rs = rooms(s, &mut b);
    let p = &req.params;
    let ok = |v: Value| Ok(Reply::Value(v));
    let (group, verb) = req.method.split_once('.').unwrap_or((req.method.as_str(), ""));
    match group {
        "app" => app_method(s, &mut b, &rs, verb).map(Reply::Value),
        "workspace" => workspace_method(s, &mut b, rs, req, verb),
        "tab" => tab_method(s, &mut b, rs, req, verb).map(Reply::Value),
        "pane" => pane_method(s, &mut b, rs, req, verb),
        "layout" => layout_method(s, &mut b, rs, req, verb).map(Reply::Value),
        "agent" => agent_method(s, &mut b, rs, req, verb),
        "detect" => {
            let list = if p["reload"].as_bool() == Some(true) { cosmo_core::detect::reload() } else { cosmo_core::detect::list() };
            let agents: Vec<Value> = list.iter().map(|a| json!({ "agent": a.agent, "origin": a.origin.label(), "revision": a.rules.revision, "warning": a.warning })).collect();
            ok(json!({ "dir": cosmo_core::detect::override_dir(), "agents": agents }))
        }
        "events" => {
            api::check_subscriptions(p)?;
            // A terminal filter must name a terminal that exists.
            for sub in p["subscriptions"].as_array().into_iter().flatten() {
                if let Some(t) = sub["terminal"].as_str()
                    && find_term(&rs, t).is_none()
                {
                    return Err(gone(&format!("terminal {t}")));
                }
            }
            if b.last_picture.is_none() {
                b.last_picture = Some(picture(&mut b, &rs));
            }
            ok(json!({ "subscribed": true }))
        }
        _ => Err(fail("unknown_method", format!("unknown method `{}`", req.method))),
    }
}

fn app_method(s: &mut AppState, b: &mut Book, rs: &[Room], verb: &str) -> Result<Value, ErrorBody> {
    match verb {
        "snapshot" => Ok(snapshot(b, rs)),
        "tree" => {
            let mut list = Vec::with_capacity(rs.len());
            for r in rs {
                let mut w = workspace_rec(b, r);
                w["tabs"] = r
                    .tabs
                    .iter()
                    .map(|t| {
                        let mut tv = tab_rec(r, t);
                        tv["terminals"] = t.layout.terminals().iter().filter_map(|id| r.term(id)).map(|x| term_rec(b, r, x)).collect();
                        tv
                    })
                    .collect();
                w["agents"] = r.agents.iter().map(|a| agent_rec(b, r, a)).collect();
                list.push(w);
            }
            Ok(json!({ "workspaces": list }))
        }
        "status" => {
            let active = rs.iter().find(|r| r.active);
            let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
            for a in rs.iter().flat_map(|r| r.agents.iter()).filter(|a| a.run.state.is_live()) {
                *counts.entry(api::status(a.run.state, a.run.unseen)).or_default() += 1;
            }
            Ok(json!({
                "version": env!("CARGO_PKG_VERSION"),
                "pid": std::process::id(),
                "window_active": s.window_active,
                "place": format!("{:?}", s.place).to_lowercase(),
                "workspace": active.map(|r| json!({ "handle": r.handle(), "root": r.root })),
                "terminal": active.and_then(|r| r.shown_term.as_deref().and_then(|id| r.term(id)).map(|t| r.term_handle(t))),
                "agent": active.and_then(|r| r.shown_run.clone()),
                "workspaces": rs.len(),
                "agents": counts,
                "inbox": s.inbox_total(),
                "socket": cosmo_core::control::socket_path(),
            }))
        }
        _ => Err(fail("unknown_method", format!("unknown method `app.{verb}`"))),
    }
}

fn workspace_method(s: &mut AppState, b: &mut Book, rs: Vec<Room>, req: &Request, verb: &str) -> Result<Reply, ErrorBody> {
    let p = &req.params;
    if verb == "list" {
        return Ok(Reply::Value(json!({ "workspaces": rs.iter().map(|r| workspace_rec(b, r)).collect::<Vec<_>>() })));
    }
    if verb == "create" {
        let cwd = p["cwd"].as_str().map(PathBuf::from).or_else(|| req.workspace.clone()).ok_or_else(|| fail("invalid_params", "`cwd` is required"))?;
        if !cwd.is_dir() {
            return Err(gone(&format!("folder {}", cwd.display())));
        }
        if !s.is_open(&cwd) {
            s.request(UiRequest::OpenPath(cwd.clone()));
        }
        let what = Waiting::WorkspaceOpen { path: cwd, name: text_param(p, "name").map(str::to_string), focus: p["focus"].as_bool() == Some(true), return_to: s.ws.as_ref().map(|w| w.root.clone()) };
        b.parked.push(Parked { request: req.id.clone(), what, until: Some(Instant::now() + Duration::from_secs(20)) });
        return Ok(Reply::Later);
    }
    let named = param_str(p, "workspace")?;
    let r = room_by(&rs, named).ok_or_else(|| gone(&format!("workspace {named}")))?;
    let (root, handle) = (r.root.clone(), r.handle());
    match verb {
        "get" => {}
        "focus" => {
            s.activate(&root);
            s.changed();
        }
        "rename" => {
            let name = p["name"].as_str().map(str::trim).unwrap_or_default().to_string();
            let key = root.display().to_string();
            if name.is_empty() {
                s.prefs.sidebar.ws_names.remove(&key);
            } else {
                s.prefs.sidebar.ws_names.insert(key, name);
            }
            s.save_prefs();
            s.changed();
        }
        "close" => {
            s.close_workspace_at(&root);
            s.changed();
            return Ok(Reply::Value(json!({ "closed": true })));
        }
        "annotate" => {
            b.notes.entry(handle).or_default().annotate(p, false, Instant::now())?;
        }
        _ => return Err(fail("unknown_method", format!("unknown method `workspace.{verb}`"))),
    }
    let rs = rooms(s, b);
    let r = room_at(&rs, &root).ok_or_else(|| gone("workspace"))?;
    Ok(Reply::Value(workspace_rec(b, r)))
}

fn tab_method(s: &mut AppState, b: &mut Book, rs: Vec<Room>, req: &Request, verb: &str) -> Result<Value, ErrorBody> {
    let p = &req.params;
    match verb {
        "list" => {
            let r = target_room(&rs, req)?;
            Ok(json!({ "tabs": r.tabs.iter().map(|t| tab_rec(r, t)).collect::<Vec<_>>() }))
        }
        "create" => {
            let root = target_room(&rs, req)?.root.clone();
            let cwd = p["cwd"].as_str().map(PathBuf::from).unwrap_or_else(|| root.clone());
            let id = s.open_shell_in(&root, &cwd, None).ok_or_else(|| fail("failed", "the terminal did not start"))?;
            if let (Some(name), Some(sh)) = (text_param(p, "name"), s.shells_at(&root)) {
                sh.rename(&id, Some(name));
            }
            if p["focus"].as_bool() == Some(true) {
                show_shell(s, &root, &id);
            }
            s.changed();
            let rs = rooms(s, b);
            let r = room_at(&rs, &root).ok_or_else(|| gone("workspace"))?;
            let t = r.term(&id).ok_or_else(|| fail("failed", "the terminal did not start"))?;
            let tab = r.tab_holding(&id).ok_or_else(|| fail("failed", "the terminal has no tab"))?;
            Ok(json!({ "tab": tab_rec(r, tab), "terminal": term_rec(b, r, t) }))
        }
        "get" | "focus" | "rename" | "close" => {
            let named = param_str(p, "tab")?;
            let (r, tab) = target_tab(&rs, named)?;
            let root = r.root.clone();
            let members: Vec<String> = tab.layout.terminals().into_iter().map(str::to_string).collect();
            let shown = r.shown_term.clone();
            match verb {
                "focus" => {
                    let to = shown.filter(|x| members.contains(x)).or(members.first().cloned()).unwrap_or_default();
                    show_shell(s, &root, &to);
                    s.changed();
                }
                "rename" => {
                    let name = p["name"].as_str().unwrap_or_default().to_string();
                    if let (Some(sh), Some(first)) = (s.shells_at(&root), members.first()) {
                        sh.rename(first, Some(&name));
                    }
                    s.changed();
                }
                "close" => {
                    if let Some(sh) = s.shells_at(&root) {
                        members.iter().for_each(|m| sh.close(m));
                    }
                    s.changed();
                    return Ok(json!({ "closed": true }));
                }
                _ => {}
            }
            let rs = rooms(s, b);
            let (r, tab) = target_tab(&rs, named)?;
            Ok(tab_rec(r, tab))
        }
        _ => Err(fail("unknown_method", format!("unknown method `tab.{verb}`"))),
    }
}

/// After a layout change: the record of the terminal's tab, with its
/// geometry, as a fresh read sees it.
fn layout_after(s: &mut AppState, b: &mut Book, root: &Path, term: &str) -> Result<Value, ErrorBody> {
    let rs = rooms(s, b);
    let r = room_at(&rs, root).ok_or_else(|| gone("workspace"))?;
    let tab = r.tab_holding(term).ok_or_else(|| gone("tab"))?;
    Ok(geometry_rec(r, tab))
}

fn pane_method(s: &mut AppState, b: &mut Book, rs: Vec<Room>, req: &Request, verb: &str) -> Result<Reply, ErrorBody> {
    let p = &req.params;
    let named = text_param(p, "terminal");
    let value = |v: Value| Ok(Reply::Value(v));
    match verb {
        "list" => {
            let everything = p["workspace"].is_null() && req.workspace.is_none();
            let terms: Vec<Value> = if everything { rs.iter().flat_map(|r| r.terms.iter().map(|t| term_rec(b, r, t)).collect::<Vec<_>>()).collect() } else { target_room(&rs, req).map(|r| r.terms.iter().map(|t| term_rec(b, r, t)).collect()).unwrap_or_default() };
            value(json!({ "terminals": terms }))
        }
        "get" => {
            let (r, t) = target_shell(&rs, req, named)?;
            value(term_rec(b, r, t))
        }
        "geometry" => {
            let (r, t) = target_shell(&rs, req, named)?;
            let tab = r.tab_holding(&t.id).ok_or_else(|| gone("tab"))?;
            let mut edges = serde_json::Map::new();
            let mut neighbors = serde_json::Map::new();
            for (word, d) in [("left", Dir::Left), ("right", Dir::Right), ("up", Dir::Up), ("down", Dir::Down)] {
                let next = tab.layout.neighbor(&t.id, d);
                edges.insert(word.into(), json!(next.is_none()));
                neighbors.insert(word.into(), json!(next.and_then(|id| r.term(&id)).map(|x| r.term_handle(x))));
            }
            value(json!({ "terminal": r.term_handle(t), "edges": edges, "neighbors": neighbors, "layout": geometry_rec(r, tab) }))
        }
        "focus" => {
            let (r, t) = target_shell(&rs, req, named)?;
            let root = r.root.clone();
            let to = match text_param(p, "direction").map(api::dir).transpose()? {
                None => Some(t.id.clone()),
                Some(d) => r.tab_holding(&t.id).and_then(|tab| tab.layout.neighbor(&t.id, d)),
            };
            let shown = to.as_deref().and_then(|id| r.term(id)).map(|x| r.term_handle(x));
            if let Some(id) = &to {
                show_shell(s, &root, id);
                s.changed();
            }
            let mut out = json!({ "changed": to.is_some(), "terminal": shown });
            if to.is_none() {
                out["reason"] = json!("no terminal in that direction");
            }
            value(out)
        }
        "split" => {
            let (r, t) = target_shell(&rs, req, named)?;
            let axis = api::split_axis(text_param(p, "direction").unwrap_or("right"))?;
            let (root, target) = (r.root.clone(), t.id.clone());
            let cwd = p["cwd"].as_str().map(PathBuf::from).unwrap_or_else(|| t.session.as_ref().and_then(|x| x.with(|vt| vt.pwd()).flatten()).unwrap_or_else(|| t.cwd.clone()));
            let ratio = p["ratio"].as_f64().map(|x| x as f32);
            let sh = s.shells_at(&root).ok_or_else(|| fail("no_workspace", "no terminals here"))?;
            let new = sh.split_in(&target, axis, Some(&cwd), None).map_err(|e| fail("failed", format!("{e:#}")))?;
            if let Some(ratio) = ratio
                && let Some(layout) = sh.layout_mut(&new)
                && let Some(path) = layout.path_to(&target)
                && let Some((i, parent)) = path.split_last()
            {
                layout.set_ratio(parent, *i, ratio);
                sh.save();
            }
            if p["focus"].as_bool() == Some(true) {
                show_shell(s, &root, &new);
            }
            s.changed();
            let rs = rooms(s, b);
            let r = room_at(&rs, &root).ok_or_else(|| gone("workspace"))?;
            value(term_rec(b, r, r.term(&new).ok_or_else(|| gone("the new terminal"))?))
        }
        "resize" => {
            let (r, t) = target_shell(&rs, req, named)?;
            let d = api::dir(param_str(p, "direction")?)?;
            let amount = p["amount"].as_f64().unwrap_or(0.05) as f32;
            let (root, id) = (r.root.clone(), t.id.clone());
            let sh = s.shells_at(&root).ok_or_else(|| fail("no_workspace", "no terminals here"))?;
            let changed = sh.layout_mut(&id).is_some_and(|l| l.resize_toward(&id, d, amount));
            if changed {
                sh.save();
                s.changed();
            }
            let mut out = json!({ "changed": changed, "layout": layout_after(s, b, &root, &id)? });
            if !changed {
                out["reason"] = json!("nothing to resize on that side");
            }
            value(out)
        }
        "swap" => {
            let (r, t) = target_shell(&rs, req, named)?;
            let tab = r.tab_holding(&t.id).ok_or_else(|| gone("tab"))?;
            let other = match (text_param(p, "with"), text_param(p, "direction")) {
                (Some(w), _) => match find_term(&rs, w) {
                    Some(Term::Shell { id, .. }) => Some(id),
                    _ => return Err(gone(&format!("terminal {w}"))),
                },
                (None, Some(d)) => tab.layout.neighbor(&t.id, api::dir(d)?),
                (None, None) => return Err(fail("invalid_params", "give `direction` or `with`")),
            };
            let reason = match &other {
                None => Some("no terminal in that direction"),
                Some(o) if *o == t.id => Some("that is the same terminal"),
                Some(o) if !tab.layout.contains(o) => Some("the terminals are in different tabs"),
                Some(_) => None,
            };
            let (root, id) = (r.root.clone(), t.id.clone());
            if reason.is_none()
                && let (Some(o), Some(sh)) = (other.as_ref(), s.shells_at(&root))
                && let Some(l) = sh.layout_mut(&id)
            {
                l.swap(&id, o);
                sh.save();
                s.changed();
            }
            let mut out = json!({ "changed": reason.is_none(), "layout": layout_after(s, b, &root, &id)? });
            if let Some(why) = reason {
                out["reason"] = json!(why);
            }
            value(out)
        }
        "rename" | "close" => {
            let (r, t) = target_shell(&rs, req, Some(param_str(p, "terminal")?))?;
            let (root, id) = (r.root.clone(), t.id.clone());
            let sh = s.shells_at(&root).ok_or_else(|| fail("no_workspace", "no terminals here"))?;
            if verb == "close" {
                sh.close(&id);
                s.changed();
                return value(json!({ "closed": true }));
            }
            sh.rename(&id, Some(p["name"].as_str().unwrap_or_default()));
            s.changed();
            let rs = rooms(s, b);
            let r = room_at(&rs, &root).ok_or_else(|| gone("workspace"))?;
            value(term_rec(b, r, r.term(&id).ok_or_else(|| gone("terminal"))?))
        }
        "annotate" => {
            let named = param_str(p, "terminal")?;
            let term = find_term(&rs, named).ok_or_else(|| gone(&format!("terminal {named}")))?;
            // `for_agent`: title, agent label and status texts only while that agent runs there.
            let labels = match (&term, text_param(p, "for_agent")) {
                (_, None) => true,
                (Term::Run { run, .. }, Some(want)) => rs.iter().flat_map(|r| r.agents.iter()).find(|a| &a.run.id == run).is_some_and(|a| a.run.agent.id() == want || cosmo_core::orchestrator::agent_by_name(want) == Some(a.run.agent)),
                (Term::Shell { root, id }, Some(want)) => room_at(&rs, root).and_then(|r| r.term(id)).and_then(|t| t.agent.as_ref()).is_some_and(|a| a.0 == want),
            };
            let key = match &term {
                Term::Shell { id, .. } => id.clone(),
                Term::Run { run, .. } => run.clone(),
            };
            b.notes.entry(key).or_default().annotate(p, labels, Instant::now())?;
            match &term {
                Term::Shell { root, id } => {
                    let r = room_at(&rs, root).ok_or_else(|| gone("workspace"))?;
                    value(term_rec(b, r, r.term(id).ok_or_else(|| gone("terminal"))?))
                }
                Term::Run { run, .. } => {
                    let (r, a) = rs.iter().find_map(|r| r.agents.iter().find(|a| &a.run.id == run).map(|a| (r, a))).ok_or_else(|| gone("agent"))?;
                    value(agent_rec(b, r, a))
                }
            }
        }
        "read" | "input" | "wait" => {
            let named = param_str(p, "terminal")?;
            let term = find_term(&rs, named).ok_or_else(|| gone(&format!("terminal {named}")))?;
            // A shell still starting (off the window's thread) has no screen
            // yet: input waits for it, a read finds nothing, a wait goes on.
            let starting = starting_shell(s, &term);
            let ts = session(s, &term);
            if ts.is_none() && starting.is_none() {
                return Err(fail("failed", "the terminal is not running"));
            }
            match verb {
                "read" => {
                    let source = ReadSource::parse(p["source"].as_str())?;
                    let ansi = p["format"].as_str() == Some("ansi");
                    let Some(ts) = ts else {
                        return value(json!({ "terminal": term_handle(&rs, &term), "source": source.name(), "format": if ansi { "ansi" } else { "text" }, "text": "", "revision": 0, "truncated": false }));
                    };
                    value(read_rec(&rs, &term, &ts, source, u32_param(&p["lines"]), ansi))
                }
                "input" => {
                    let names = api::keys_param(&p["keys"]);
                    let keys = if names.is_empty() { Vec::new() } else { api::parse_keys(&names)? };
                    let text = p["text"].as_str().unwrap_or_default().to_string();
                    if text.is_empty() && keys.is_empty() {
                        return Err(fail("invalid_params", "give `text`, `keys` or both"));
                    }
                    let send = move |ts: &Arc<TermSession>| {
                        let mut bytes = if text.is_empty() { Vec::new() } else { ts.with(|vt| vt.encode_paste(&text)).unwrap_or_default() };
                        bytes.extend(ts.with(|vt| api::encode_keys(vt, &keys)).unwrap_or_default());
                        ts.input(&bytes);
                    };
                    match (ts, starting) {
                        (Some(ts), _) => send(&ts),
                        (None, Some((root, id))) => {
                            if let Some(sh) = s.shells_at(&root) {
                                sh.with_session(&id, send);
                            }
                        }
                        (None, None) => {}
                    }
                    value(json!({}))
                }
                _ => {
                    let matcher = Matcher::from_params(p)?;
                    // Recent output is searched with soft wraps joined.
                    let source = match ReadSource::parse(p["source"].as_str())? {
                        ReadSource::Recent => ReadSource::RecentUnwrapped,
                        other => other,
                    };
                    let what = Waiting::Output { term, matcher, source, lines: u32_param(&p["lines"]).map(|n| n.min(MAX_WAIT_LINES)) };
                    park(s, b, req, what, deadline_of(p))
                }
            }
        }
        _ => Err(fail("unknown_method", format!("unknown method `pane.{verb}`"))),
    }
}

fn layout_method(s: &mut AppState, b: &mut Book, rs: Vec<Room>, req: &Request, verb: &str) -> Result<Value, ErrorBody> {
    let p = &req.params;
    match verb {
        "get" => {
            let (r, tab) = match text_param(p, "tab") {
                Some(t) => target_tab(&rs, t)?,
                None => {
                    let (r, t) = target_shell(&rs, req, text_param(p, "terminal"))?;
                    (r, r.tab_holding(&t.id).ok_or_else(|| gone("tab"))?)
                }
            };
            Ok(tree_rec(r, tab))
        }
        "apply" => {
            let plan = Plan::parse(&p["tree"])?;
            let replacing = text_param(p, "tab").map(|t| target_tab(&rs, t)).transpose()?;
            let r = match replacing {
                Some((r, _)) => r,
                None => target_room(&rs, req)?,
            };
            let root = r.root.clone();
            let old: Vec<String> = replacing.map(|(_, t)| t.layout.terminals().into_iter().map(str::to_string).collect()).unwrap_or_default();
            let wanted = plan.terminals();
            let folder = |t: &api::PlannedTerminal| t.cwd.as_ref().map(PathBuf::from).unwrap_or_else(|| root.clone());
            let first = s.open_shell_in(&root, &folder(wanted[0]), None).ok_or_else(|| fail("failed", "the terminal did not start"))?;
            let mut ids = vec![first.clone()];
            let sh = s.shells_at(&root).ok_or_else(|| fail("no_workspace", "no terminals here"))?;
            for t in &wanted[1..] {
                match sh.split_in(&first, cosmo_core::panes::Axis::Row, Some(&folder(t)), None) {
                    Ok(id) => ids.push(id),
                    Err(e) => {
                        ids.iter().for_each(|id| sh.close(id));
                        return Err(fail("failed", format!("{e:#}")));
                    }
                }
            }
            if let (Some(tree), Some(layout)) = (plan.build(&mut ids.clone().into_iter()), sh.layout_mut(&first)) {
                *layout = tree;
            }
            for (t, id) in wanted.iter().zip(&ids) {
                if let Some(name) = &t.name {
                    sh.rename(id, Some(name));
                }
                if let Some(cmd) = &t.command {
                    // Typed once its shell (started off this thread) has printed its prompt.
                    sh.run_line(id, &api::command_line(cmd));
                }
            }
            sh.save();
            old.iter().for_each(|id| sh.close(id));
            if p["focus"].as_bool() == Some(true) {
                show_shell(s, &root, &first);
            }
            s.changed();
            let rs = rooms(s, b);
            let r = room_at(&rs, &root).ok_or_else(|| gone("workspace"))?;
            Ok(tree_rec(r, r.tab_holding(&first).ok_or_else(|| gone("tab"))?))
        }
        "ratio" => {
            let named = param_str(p, "tab")?;
            let (r, tab) = target_tab(&rs, named)?;
            let ratio = p["ratio"].as_f64().ok_or_else(|| fail("invalid_params", "`ratio` is required"))? as f32;
            let split: Vec<usize> = p["split"].as_array().map(|a| a.iter().filter_map(|x| x.as_u64().map(|n| n as usize)).collect()).unwrap_or_default();
            let divider = p["divider"].as_u64().unwrap_or(0) as usize;
            let (root, first) = (r.root.clone(), tab.layout.terminals().first().map(|x| x.to_string()).unwrap_or_default());
            let sh = s.shells_at(&root).ok_or_else(|| fail("no_workspace", "no terminals here"))?;
            if !sh.layout_mut(&first).is_some_and(|l| l.set_ratio(&split, divider, ratio)) {
                return Err(gone("divider"));
            }
            sh.save();
            s.changed();
            let rs = rooms(s, b);
            let r = room_at(&rs, &root).ok_or_else(|| gone("workspace"))?;
            Ok(tree_rec(r, r.tab_holding(&first).ok_or_else(|| gone("tab"))?))
        }
        _ => Err(fail("unknown_method", format!("unknown method `layout.{verb}`"))),
    }
}

fn agent_method(s: &mut AppState, b: &mut Book, rs: Vec<Room>, req: &Request, verb: &str) -> Result<Reply, ErrorBody> {
    let p = &req.params;
    let value = |v: Value| Ok(Reply::Value(v));
    match verb {
        "list" => {
            let only = if p["workspace"].is_null() && req.workspace.is_none() { None } else { Some(target_room(&rs, req)?.n) };
            let mut list = Vec::new();
            for r in rs.iter().filter(|r| only.is_none_or(|n| n == r.n)) {
                for a in &r.agents {
                    list.push(agent_rec(b, r, a));
                }
            }
            value(json!({ "agents": list }))
        }
        "start" => start_agent(s, b, &rs, req),
        "report" | "release" => report(s, &rs, req, verb),
        "explain" => explain(s, b, &rs, req).map(Reply::Value),
        _ => {
            // The app's own `agent.read` / `agent.focus` call it `id`.
            let named = text_param(p, "agent").or_else(|| text_param(p, "id")).ok_or_else(|| fail("invalid_params", "`agent` is required"))?;
            let (r, a) = target_agent(&rs, b, named)?;
            let (root, run) = (r.root.clone(), a.run.id.clone());
            match verb {
                "get" => value(agent_rec(b, r, a)),
                "read" => {
                    let term = Term::Run { root: root.clone(), run: run.clone() };
                    let source = ReadSource::parse(p["source"].as_str())?;
                    let lines = u32_param(&p["lines"]).or(u32_param(&p["limit"]));
                    let rec = match session(s, &term) {
                        Some(ts) => read_rec(&rs, &term, &ts, source, lines, p["format"].as_str() == Some("ansi")),
                        // A finished session: its saved log.
                        None => {
                            let log = s.orch_at(&root).map(|o| o.log(&run)).unwrap_or_default();
                            let got = api::last_lines(&log.join("\n"), lines);
                            json!({ "terminal": term_handle(&rs, &term), "source": source.name(), "format": "text", "text": got.text, "revision": 0, "truncated": got.truncated })
                        }
                    };
                    let mut rec = rec;
                    // `lines`: what `cosmo agent read` prints.
                    rec["lines"] = rec["text"].as_str().unwrap_or_default().lines().collect::<Vec<_>>().into();
                    value(rec)
                }
                "focus" => {
                    s.activate(&root);
                    s.selected_run = Some(run);
                    s.place = Place::Agents;
                    s.changed();
                    value(json!({}))
                }
                "input" => {
                    let keys = api::parse_keys(&api::keys_param(&p["keys"]))?;
                    let ts = s.orch_at(&root).and_then(|o| o.terminal(&run)).ok_or_else(|| fail("agent_not_running", "the agent is not running"))?;
                    let bytes = ts.with(|vt| api::encode_keys(vt, &keys)).unwrap_or_default();
                    ts.input(&bytes);
                    value(json!({}))
                }
                "rename" => {
                    match text_param(p, "name") {
                        Some(name) if !api::valid_agent_name(name) => return Err(fail("invalid_params", "a name is [a-z][a-z0-9_-]{0,31}")),
                        Some(name) if b.names.iter().any(|(id, n)| n == name && *id != run) => return Err(fail("name_taken", format!("another agent is called {name}"))),
                        Some(name) => {
                            b.names.insert(run.clone(), name.to_string());
                        }
                        None => {
                            b.names.remove(&run);
                        }
                    }
                    s.changed();
                    value(agent_rec(b, r, a))
                }
                "prompt" => {
                    let text = param_str(p, "text")?.to_string();
                    if a.run.state == RunState::Waiting {
                        return Err(fail("agent_blocked", "the agent waits for an answer: read it, then answer with `agent send-keys`"));
                    }
                    let was_working = a.run.state == RunState::Working;
                    let wait = p.get("wait").filter(|w| !w.is_null()).map(|w| api::until_states(&w["until"]).map(|u| (u, deadline_of(w)))).transpose()?;
                    s.orch_at(&root).ok_or_else(|| fail("no_workspace", "no agents here"))?.send_to_session(&run, &text).map_err(|e| fail("failed", format!("{e:#}")))?;
                    s.changed();
                    match wait {
                        None => {
                            let rs = rooms(s, b);
                            let (r, a) = target_agent(&rs, b, &run)?;
                            value(agent_rec(b, r, a))
                        }
                        Some((until, deadline)) => {
                            let stall_at = (!was_working).then(|| Instant::now() + Duration::from_secs(5));
                            park(s, b, req, Waiting::Prompted { root, run, until, stall_at, started: was_working }, deadline)
                        }
                    }
                }
                "wait" => {
                    let until = api::until_states(&p["until"])?;
                    park(s, b, req, Waiting::Status { root, run, until }, deadline_of(p))
                }
                _ => Err(fail("unknown_method", format!("unknown method `agent.{verb}`"))),
            }
        }
    }
}

fn start_agent(s: &mut AppState, b: &mut Book, rs: &[Room], req: &Request) -> Result<Reply, ErrorBody> {
    let p = &req.params;
    let name = param_str(p, "name")?.to_string();
    if !api::valid_agent_name(&name) {
        return Err(fail("invalid_params", "a name is [a-z][a-z0-9_-]{0,31}"));
    }
    if b.names.values().any(|n| *n == name) {
        return Err(fail("name_taken", format!("another agent is called {name}")));
    }
    let kind_word = param_str(p, "kind")?;
    let kind = cosmo_core::orchestrator::agent_by_name(kind_word).ok_or_else(|| fail("invalid_params", format!("unknown agent kind `{kind_word}`")))?;
    let timeout = p["timeout_ms"].as_u64().unwrap_or(30_000);
    if !(3001..=300_000).contains(&timeout) {
        return Err(fail("invalid_params", "`timeout_ms` is more than 3000 and at most 300000"));
    }
    // A terminal says where: the agent runs in that folder, in its own terminal.
    let (root, from_term) = match text_param(p, "terminal") {
        Some(t) => {
            let (r, x) = target_shell(rs, req, Some(t))?;
            (r.root.clone(), Some(x.session.as_ref().and_then(|ts| ts.with(|vt| vt.pwd()).flatten()).unwrap_or_else(|| x.cwd.clone())))
        }
        None => (target_room(rs, req)?.root.clone(), None),
    };
    let cwd = p["cwd"].as_str().map(PathBuf::from).or(from_term);
    let provider = s.config.provider(kind);
    let seat = cosmo_core::crew::Seat { role: "agent".into(), agent: kind, model: provider.default_model.clone(), effort: provider.default_effort, permission: provider.default_permission, instructions: String::new() };
    let argv = vec![provider.command.clone()];
    // It runs where it is started: no worktree of its own.
    let spec = RunSpec { title: name.clone(), prompt: p["prompt"].as_str().unwrap_or_default().to_string(), seat, cwd, placement: cosmo_core::tasks::Placement::Main, is_leader: true, plain: true, ..RunSpec::default() };
    let run = s.orch_at(&root).ok_or_else(|| fail("no_workspace", "no agents here"))?.start(spec);
    b.names.insert(run.clone(), name);
    s.changed();
    park(s, b, req, Waiting::Ready { root, run, argv }, Some(deadline_in(timeout)))
}

/// `agent.report` / `agent.release`: an agent's hook or plugin about itself.
fn report(s: &mut AppState, rs: &[Room], req: &Request, verb: &str) -> Result<Reply, ErrorBody> {
    use cosmo_core::agent_report::ReportState;
    let p = &req.params;
    let named = text_param(p, "terminal").or_else(|| text_param(p, "caller")).ok_or_else(|| fail("invalid_params", "`terminal` is required"))?;
    let term = find_term(rs, named).ok_or_else(|| gone(&format!("terminal {named}")))?;
    let (source, agent, seq) = (param_str(p, "source")?, param_str(p, "agent")?, p["seq"].as_u64());
    // The agent actually running there: one found in a shell's foreground,
    // or the session's own.
    let running = match &term {
        Term::Shell { root, id } => s.shells_at(root).and_then(|x| x.agents.get(id)).filter(|a| a.process.is_some()).map(|a| a.label.clone()),
        Term::Run { run, .. } => rs.iter().flat_map(|r| r.agents.iter()).find(|a| &a.run.id == run).and_then(|a| cosmo_core::detect::catalogue_label(a.run.agent.id())).map(str::to_string),
    };
    let ts = session(s, &term).ok_or_else(|| fail("failed", "the terminal is not running"))?;
    let refused = |e: cosmo_core::agent_report::Refused| fail(e.code(), e.message());
    let applied = if verb == "release" {
        ts.with_reports(|r| r.release(source, agent, seq)).unwrap_or(false)
    } else {
        match text_param(p, "state") {
            Some(word) => {
                let state = ReportState::parse(word).ok_or_else(|| fail("invalid_params", "`state` is idle, working, blocked or unknown"))?;
                ts.with_reports(|r| r.report(source, agent, state, p["message"].as_str(), p["session"].as_str(), seq, running.as_deref())).unwrap_or(Ok(false)).map_err(refused)?
            }
            None => {
                let id = text_param(p, "session").ok_or_else(|| fail("invalid_params", "give `state`, `session` or both"))?;
                ts.with_reports(|r| r.report_session(source, agent, id, seq)).unwrap_or(Ok(false)).map_err(refused)?
            }
        }
    };
    Ok(Reply::Value(json!({ "applied": applied })))
}

/// `agent.explain`: a session, or a shell terminal with an agent in it.
fn explain(s: &mut AppState, b: &mut Book, rs: &[Room], req: &Request) -> Result<Value, ErrorBody> {
    let named = text_param(&req.params, "agent").ok_or_else(|| fail("invalid_params", "`agent` is required"))?;
    let (term, label, status) = match target_agent(rs, b, named) {
        Ok((r, a)) => {
            let label = cosmo_core::detect::catalogue_label(a.run.agent.id()).unwrap_or(a.run.agent.id()).to_string();
            (Term::Run { root: r.root.clone(), run: a.run.id.clone() }, label, Some(api::status(a.run.state, a.run.unseen)))
        }
        Err(not_agent) => match find_term(rs, named) {
            Some(Term::Shell { root, id }) => {
                let label = s.shells_at(&root).and_then(|x| x.agents.get(&id)).map(|a| a.label.clone()).ok_or_else(|| fail("no_agent_here", format!("no agent was found running in {named}")))?;
                (Term::Shell { root, id }, label, None)
            }
            _ => return Err(not_agent),
        },
    };
    let ts = session(s, &term).ok_or_else(|| fail("failed", "the terminal is not running"))?;
    let mut e = ts.explain(&label);
    if let Some(st) = status {
        // The session's status after Cosmo's other signals (hooks, questions, helpers).
        e["session_status"] = json!(st);
    }
    Ok(e)
}

// ---- waits ------------------------------------------------------------------------------------

/// Park a wait for [`tick`], unless it is over already. One without a
/// deadline still ends after [`MAX_WAIT`].
fn park(s: &mut AppState, b: &mut Book, req: &Request, what: Waiting, until: Option<Instant>) -> Result<Reply, ErrorBody> {
    let mut parked = Parked { request: req.id.clone(), what, until: Some(until.unwrap_or_else(|| Instant::now() + MAX_WAIT)) };
    match settle(s, b, &mut None, &mut parked) {
        Some(Ok(v)) => Ok(Reply::Value(v)),
        Some(Err(e)) => Err(e),
        None => {
            b.parked.push(parked);
            Ok(Reply::Later)
        }
    }
}

/// What is open, worked out once and shared by every wait settled before
/// anything changes (a tick settles them all at once). `None`: not yet.
type Shared = Option<Vec<Room>>;

fn rooms_once<'a>(s: &mut AppState, b: &mut Book, rs: &'a mut Shared) -> &'a [Room] {
    rs.get_or_insert_with(|| rooms(s, b))
}

fn run_info(s: &mut AppState, b: &mut Book, rs: &mut Shared, root: &Path, run: &str) -> Option<RunInfo> {
    room_at(rooms_once(s, b, rs), root)?.agents.iter().find(|a| a.run.id == run).map(|a| a.run.clone())
}

fn agent_now(s: &mut AppState, b: &mut Book, rs: &mut Shared, run: &str) -> Option<Value> {
    let rs = rooms_once(s, b, rs);
    let (r, a) = target_agent(rs, b, run).ok()?;
    Some(agent_rec(b, r, a))
}

/// Is a parked wait over? `None`: not yet. `rs` is what is open (worked
/// out here when `None`).
fn settle(s: &mut AppState, b: &mut Book, rs: &mut Shared, w: &mut Parked) -> Option<Result<Value, ErrorBody>> {
    let now = Instant::now();
    let late = w.until.is_some_and(|d| now >= d);
    let timeout = |msg: &str| late.then(|| Err(fail("timeout", msg.to_string())));
    match &mut w.what {
        Waiting::WorkspaceOpen { path, name, focus, return_to } => {
            let canonical = std::fs::canonicalize(&*path).ok();
            let Some(root) = s.order.iter().find(|x| same_path(x, path) || canonical.as_ref().is_some_and(|c| same_path(x, c))).cloned() else {
                return timeout(&format!("{} did not open (is it open in another Cosmo window?)", path.display()));
            };
            if let Some(n) = name {
                s.prefs.sidebar.ws_names.insert(root.display().to_string(), n.clone());
                s.save_prefs();
            }
            let first = s.open_shell_in(&root, &root, None);
            if *focus {
                s.activate(&root);
                if let Some(id) = &first {
                    show_shell(s, &root, id);
                }
            } else if let Some(back) = return_to.as_ref().filter(|x| !same_path(x, &root)) {
                s.activate(back);
            }
            s.changed();
            // A workspace and a terminal more: worked out again.
            *rs = None;
            let rs = rooms_once(s, b, rs);
            let r = room_at(rs, &root)?;
            let term = first.as_deref().and_then(|id| r.term(id));
            let tab = first.as_deref().and_then(|id| r.tab_holding(id));
            Some(Ok(json!({ "workspace": workspace_rec(b, r), "tab": tab.map(|t| tab_rec(r, t)), "terminal": term.map(|t| term_rec(b, r, t)) })))
        }
        Waiting::Output { term, matcher, source, lines } => {
            let Some(ts) = session(s, term) else {
                // A shell still starting has no output yet.
                if starting_shell(s, term).is_some() {
                    return timeout("no matching output in time");
                }
                return Some(Err(fail("failed", "the terminal closed")));
            };
            let rec = read_rec(rooms_once(s, b, rs), term, &ts, *source, Some(lines.unwrap_or(api::RECENT_ROWS)), false);
            if let Some(line) = matcher.find(rec["text"].as_str().unwrap_or_default()) {
                return Some(Ok(json!({ "terminal": rec["terminal"], "line": line, "revision": ts.generation(), "text": rec["text"] })));
            }
            timeout("no matching output in time")
        }
        Waiting::Ready { root, run, argv } => {
            let Some(info) = run_info(s, b, rs, root, run) else { return Some(Err(fail("agent_not_running", "the session is gone"))) };
            if !info.state.is_live() {
                return Some(Err(fail("agent_not_running", format!("the agent exited while starting: {}", info.last_line))));
            }
            let up = !info.starting && info.state != RunState::Queued;
            if info.state == RunState::Waiting || (up && info.screen_prompt) {
                return Some(Err(fail("agent_not_ready", "the agent shows a prompt or dialog: read it and answer with `agent send-keys`")));
            }
            if up {
                let argv = argv.clone();
                let run = run.clone();
                return agent_now(s, b, rs, &run).map(|a| Ok(json!({ "agent": a, "argv": argv })));
            }
            timeout("the agent was not ready in time")
        }
        Waiting::Status { root, run, until } => {
            let Some(info) = run_info(s, b, rs, root, run) else { return Some(Err(fail("agent_not_running", "the session is gone"))) };
            if until.iter().any(|u| u == api::status(info.state, info.unseen)) {
                let run = run.clone();
                return agent_now(s, b, rs, &run).map(Ok);
            }
            timeout("the agent did not reach that status in time")
        }
        Waiting::Prompted { root, run, until, stall_at, started } => {
            let Some(info) = run_info(s, b, rs, root, run) else { return Some(Err(fail("agent_not_running", "the session is gone"))) };
            let status = api::status(info.state, info.unseen);
            if matches!(status, "working" | "blocked") {
                *started = true;
            }
            if !*started {
                if stall_at.is_some_and(|at| now >= at) {
                    return Some(Err(fail("agent_prompt_stalled", "no work started within five seconds of the prompt: read the agent before trying again")));
                }
                return timeout("the agent did not start in time");
            }
            if until.iter().any(|u| u == status) {
                let run = run.clone();
                return agent_now(s, b, rs, &run).map(Ok);
            }
            timeout("the agent did not reach that status in time")
        }
    }
}

/// Once per tick: finished waits (their answers), expired notes and —
/// while someone subscribes — the events since the last tick. Waits whose
/// client went away are dropped unanswered.
pub fn tick(s: &mut AppState, want_events: bool) -> (Vec<Response>, Vec<Value>) {
    let mut b = book();
    let mut answers = Vec::new();
    let cancelled = cosmo_core::control_socket::take_cancelled();
    if !cancelled.is_empty() {
        b.parked.retain(|w| !cancelled.contains(&w.request));
    }
    // What is open, worked out at most once for every wait and the events.
    let mut rs: Shared = None;
    for mut w in std::mem::take(&mut b.parked) {
        match settle(s, &mut b, &mut rs, &mut w) {
            Some(Ok(v)) => answers.push(Response::ok(&w.request, v)),
            Some(Err(e)) => answers.push(Response { id: w.request.clone(), result: None, error: Some(e) }),
            None => b.parked.push(w),
        }
    }
    let now = Instant::now();
    b.notes.values_mut().for_each(|n| {
        n.expire(now);
    });
    b.notes.retain(|_, n| !n.is_empty());
    let mut events = Vec::new();
    if want_events {
        let rs = rs.unwrap_or_else(|| rooms(s, &mut b));
        let current = picture(&mut b, &rs);
        if let Some(before) = b.last_picture.take() {
            events = changes(&before, &current);
        }
        b.last_picture = Some(current);
    } else {
        b.last_picture = None;
    }
    (answers, events)
}

// ---- snapshots and events -----------------------------------------------------------------------

fn snapshot(b: &mut Book, rs: &[Room]) -> Value {
    let active = rs.iter().find(|r| r.active);
    let mut agents = Vec::new();
    for r in rs {
        for a in &r.agents {
            agents.push(agent_rec(b, r, a));
        }
    }
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "protocol": PROTOCOL,
        "active": {
            "workspace": active.map(Room::handle),
            "tab": active.and_then(|r| r.active_term().map(|t| r.tab_handle(t.tab))),
            "terminal": active.and_then(|r| r.active_term().map(|t| r.term_handle(t))),
        },
        "workspaces": rs.iter().map(|r| workspace_rec(b, r)).collect::<Vec<_>>(),
        "tabs": rs.iter().flat_map(|r| r.tabs.iter().map(move |t| tab_rec(r, t))).collect::<Vec<_>>(),
        "terminals": rs.iter().flat_map(|r| r.terms.iter().map(|t| term_rec(b, r, t)).collect::<Vec<_>>()).collect::<Vec<_>>(),
        "layouts": rs.iter().flat_map(|r| r.tabs.iter().map(move |t| tree_rec(r, t))).collect::<Vec<_>>(),
        "agents": agents,
    })
}

/// What was open at one tick, keyed by handle.
#[derive(Clone, Default, PartialEq)]
struct Picture {
    /// workspace → (name, record)
    workspaces: BTreeMap<String, (String, Value)>,
    active_workspace: Option<String>,
    /// tab → (workspace, name, record)
    tabs: BTreeMap<String, (String, String, Value)>,
    active_tab: Option<(String, String)>,
    /// terminal → (workspace, record)
    terminals: BTreeMap<String, (String, Value)>,
    active_terminal: Option<(String, String)>,
    /// terminal with an agent → (workspace, agent kind, status, record)
    agents: BTreeMap<String, (String, String, String, Value)>,
    /// tab → (workspace, tree without the focus)
    layouts: BTreeMap<String, (String, Value)>,
}

fn picture(b: &mut Book, rs: &[Room]) -> Picture {
    let mut pic = Picture::default();
    for r in rs {
        let ws = r.handle();
        pic.workspaces.insert(ws.clone(), (r.name.clone(), workspace_rec(b, r)));
        if r.active {
            pic.active_workspace = Some(ws.clone());
            if let Some(t) = r.shown_term.as_deref().and_then(|id| r.term(id)) {
                pic.active_terminal = Some((r.term_handle(t), ws.clone()));
                pic.active_tab = Some((r.tab_handle(t.tab), ws.clone()));
            }
        }
        for t in &r.tabs {
            let handle = r.tab_handle(t.n);
            pic.tabs.insert(handle.clone(), (ws.clone(), t.name.clone(), tab_rec(r, t)));
            let mut tree = tree_rec(r, t);
            // Focus moves are events of their own.
            tree["active"] = Value::Null;
            pic.layouts.insert(handle, (ws.clone(), tree));
        }
        for t in &r.terms {
            let rec = term_rec(b, r, t);
            let handle = r.term_handle(t);
            if let Some((label, status, _)) = &t.agent {
                pic.agents.insert(handle.clone(), (ws.clone(), label.clone(), status.to_string(), json!({})));
            }
            pic.terminals.insert(handle, (ws.clone(), rec));
        }
        for a in &r.agents {
            let rec = agent_rec(b, r, a);
            pic.agents.insert(r.agent_handle(a), (ws.clone(), a.run.agent.id().to_string(), rec["status"].as_str().unwrap_or("unknown").to_string(), rec));
        }
    }
    pic
}

fn event(name: &str, fields: Value) -> Value {
    let mut v = fields;
    v["event"] = json!(name);
    v
}

/// The events between two pictures.
fn changes(a: &Picture, b: &Picture) -> Vec<Value> {
    let mut out = Vec::new();
    for (ws, (name, rec)) in &b.workspaces {
        match a.workspaces.get(ws) {
            None => out.push(event("workspace.opened", json!({ "workspace": ws, "record": rec }))),
            Some((old, _)) if old != name => out.push(event("workspace.renamed", json!({ "workspace": ws, "name": name }))),
            Some(_) => {}
        }
    }
    for ws in a.workspaces.keys().filter(|k| !b.workspaces.contains_key(*k)) {
        out.push(event("workspace.closed", json!({ "workspace": ws })));
    }
    if b.active_workspace != a.active_workspace
        && let Some(ws) = &b.active_workspace
    {
        out.push(event("workspace.activated", json!({ "workspace": ws })));
    }
    for (tab, (ws, name, rec)) in &b.tabs {
        match a.tabs.get(tab) {
            None => out.push(event("tab.opened", json!({ "tab": tab, "workspace": ws, "record": rec }))),
            Some((_, old, _)) if old != name => out.push(event("tab.renamed", json!({ "tab": tab, "workspace": ws, "name": name }))),
            Some(_) => {}
        }
    }
    for (tab, (ws, _, _)) in a.tabs.iter().filter(|(k, _)| !b.tabs.contains_key(*k)) {
        out.push(event("tab.closed", json!({ "tab": tab, "workspace": ws })));
    }
    if b.active_tab != a.active_tab
        && let Some((tab, ws)) = &b.active_tab
    {
        out.push(event("tab.activated", json!({ "tab": tab, "workspace": ws })));
    }
    for (t, (ws, rec)) in b.terminals.iter().filter(|(k, _)| !a.terminals.contains_key(*k)) {
        out.push(event("terminal.opened", json!({ "terminal": t, "workspace": ws, "record": rec })));
    }
    for (t, (ws, rec)) in a.terminals.iter().filter(|(k, _)| !b.terminals.contains_key(*k)) {
        let exited = rec["running"].as_bool() == Some(false);
        out.push(event(if exited { "terminal.exited" } else { "terminal.closed" }, json!({ "terminal": t, "workspace": ws })));
    }
    if b.active_terminal != a.active_terminal
        && let Some((t, ws)) = &b.active_terminal
    {
        out.push(event("terminal.activated", json!({ "terminal": t, "workspace": ws })));
    }
    for (t, (ws, kind, status, rec)) in &b.agents {
        let mut fields = json!({ "terminal": t, "workspace": ws, "agent": kind, "status": status });
        for k in ["title", "notes", "name"] {
            if !rec[k].is_null() {
                fields[k] = rec[k].clone();
            }
        }
        match a.agents.get(t) {
            None => {
                out.push(event("agent.appeared", json!({ "terminal": t, "workspace": ws, "agent": kind })));
                out.push(event("agent.status", fields));
            }
            Some((_, _, old, _)) if old != status => out.push(event("agent.status", fields)),
            Some(_) => {}
        }
    }
    for (t, (ws, kind, _, _)) in a.agents.iter().filter(|(k, _)| !b.agents.contains_key(*k)) {
        out.push(event("agent.left", json!({ "terminal": t, "workspace": ws, "agent": kind })));
    }
    for (tab, (ws, tree)) in &b.layouts {
        if a.layouts.get(tab).is_some_and(|(_, old)| old != tree) {
            out.push(event("layout.changed", json!({ "tab": tab, "workspace": ws, "layout": tree })));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pic(terms: &[&str], agents: &[(&str, &str)]) -> Picture {
        let mut p = Picture { active_workspace: Some("ws1".into()), ..Default::default() };
        p.workspaces.insert("ws1".into(), ("shop".into(), json!({ "handle": "ws1" })));
        for t in terms {
            p.terminals.insert(t.to_string(), ("ws1".into(), json!({ "handle": t, "running": true })));
        }
        for (t, st) in agents {
            p.agents.insert(t.to_string(), ("ws1".into(), "claude".into(), st.to_string(), json!({ "title": "fix" })));
        }
        p
    }

    #[test]
    fn events_are_what_changed_between_ticks() {
        let a = pic(&["ws1.term1"], &[("ws1.agent1", "working")]);
        let b = pic(&["ws1.term1", "ws1.term2"], &[("ws1.agent1", "idle"), ("ws1.agent2", "working")]);
        let ev = changes(&a, &b);
        let names: Vec<&str> = ev.iter().filter_map(|e| e["event"].as_str()).collect();
        assert!(names.contains(&"terminal.opened") && names.contains(&"agent.appeared"), "{names:?}");
        let status: Vec<&Value> = ev.iter().filter(|e| e["event"] == "agent.status").collect();
        assert_eq!(status.len(), 2);
        assert!(status.iter().any(|e| e["terminal"] == "ws1.agent1" && e["status"] == "idle" && e["title"] == "fix"));
        let back = changes(&b, &a);
        assert!(back.iter().any(|e| e["event"] == "terminal.closed" && e["terminal"] == "ws1.term2"));
        assert!(back.iter().any(|e| e["event"] == "agent.left" && e["terminal"] == "ws1.agent2"));
        assert!(changes(&a, &a).is_empty());
        let mut renamed = a.clone();
        renamed.workspaces.insert("ws1".into(), ("shop2".into(), json!({})));
        assert_eq!(changes(&a, &renamed)[0]["event"], "workspace.renamed");
        // Subscriptions narrow by any field of the event.
        let filters = vec![json!({ "event": "agent.status", "terminal": "ws1.agent1", "status": "idle" })];
        assert_eq!(ev.iter().filter(|e| cosmo_core::control_socket::matches_any(&filters, e)).count(), 1);
    }

    /// However long a wait asks for, it ends within the longest wait (and
    /// a huge `timeout_ms` does not overflow).
    #[test]
    fn waits_end_within_the_longest_wait() {
        assert!(deadline_in(u64::MAX) <= Instant::now() + MAX_WAIT);
        assert!(deadline_of(&json!({ "timeout_ms": 10 })).unwrap() <= Instant::now() + Duration::from_millis(10));
        assert!(deadline_of(&json!({})).is_none());
    }

    #[test]
    fn numbers_and_status_changes_stick() {
        let mut c = Counter::default();
        assert_eq!((c.number("a"), c.number("b"), c.number("a")), (1, 2, 1));
        let mut b = Book::default();
        let x = b.ws_number(Path::new("/x"));
        assert_eq!(b.ws_number(Path::new("/y")), x + 1);
        assert_eq!(b.ws_number(Path::new("/x")), x);
        let first = b.status_change("r1", "working");
        assert_eq!(b.status_change("r1", "working"), first);
        assert!(b.status_change("r1", "idle") > first);
    }
}
