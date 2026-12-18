//! Shared app state: settings, the open workspaces, their agent runtimes,
//! the place on screen and the selected session. Views observe this entity
//! and refresh when it notifies (`revision` bumps when files changed).
//!
//! Several workspaces can be open at once. One is *active*: its data sits in the plain fields
//! (`ws`, `orch`, `runs`, `inbox`, `shells`, …), which every page reads. The
//! others are [`Parked`]: their orchestrators, terminals and watchers keep
//! running and the app ticks them too, so their agents go on and their
//! Inbox items and statuses stay current. [`AppState::activate`] swaps one
//! in; `order` is the sidebar order of all of them.

use crate::prefs::UiPrefs;
use cosmo_core::attention::Notice;
use cosmo_core::config::AppConfig;
use cosmo_core::events::{Domain, Snapshot};
use cosmo_core::git::same_path;
use cosmo_core::inbox::{self, InboxItem, InboxState};
use cosmo_core::orchestrator::{ChatView, Orchestrator, RunInfo, RunSpec};
use cosmo_core::providers::{AgentKind, detect, models};
use cosmo_core::session::{APPROVE, DENY, Quote};
use cosmo_core::shells::Shells;
use cosmo_core::watch::WorkspaceWatcher;
use cosmo_core::workspace::{Workspace, WorkspaceLock};
use gpui_kit::*;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// Sub-views of Project.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProjectView {
    Plan,
    Diagrams,
    /// The OpenAPI / AsyncAPI files in `contracts/`, listed under Diagrams.
    Contracts,
    Screens,
    Code,
    Manifest,
    Memory,
    Skills,
    /// The user's own notes (`.cosmo/notes`).
    Notes,
}

impl ProjectView {
    /// Every Project view, for the palette. Code is not in it: it has its
    /// own item in the sidebar. Manifest opens as the Plan's first page
    /// (`places::project`).
    pub const ALL: [ProjectView; 8] = [ProjectView::Plan, ProjectView::Diagrams, ProjectView::Contracts, ProjectView::Screens, ProjectView::Manifest, ProjectView::Memory, ProjectView::Skills, ProjectView::Notes];

    pub fn key(self) -> &'static str {
        match self {
            ProjectView::Plan => "project.plan",
            ProjectView::Diagrams => "project.diagrams",
            ProjectView::Contracts => "project.contracts",
            ProjectView::Screens => "project.screens",
            ProjectView::Code => "project.code",
            ProjectView::Manifest => "project.manifest",
            ProjectView::Memory => "project.memory",
            ProjectView::Skills => "project.skills",
            ProjectView::Notes => "project.notes",
        }
    }

}

/// How an Allow once / Deny card is answered.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answer {
    /// The agent's own permission request (`Orchestrator::answer_permission`).
    Permission { run: String, request: String },
    /// An approval asked through `cosmo ask --approval` (an Inbox item).
    Inbox(String),
}

/// Lines the user quoted to agents from each file (the code viewer's
/// "Sent" marks). Kept for the app's lifetime.
#[derive(Default)]
pub struct Feeds {
    quoted: HashMap<String, Vec<(u32, u32)>>,
}

impl Feeds {
    pub fn quoted_lines(&mut self, q: &Quote) {
        self.quoted.entry(q.path.clone()).or_default().push((q.start, q.end));
    }

    pub fn quoted(&self, path: &str) -> Vec<(u32, u32)> {
        self.quoted.get(path).cloned().unwrap_or_default()
    }
}

/// Git segments.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GitView {
    /// Source Control: the checkout's changes, commit, push, PR.
    Changes,
    History,
    Pulls,
    Issues,
    Ci,
}

/// Tabs of the Agents place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HubTab {
    Sessions,
    Tasks,
    Activity,
    Crews,
    Catalog,
    /// Every agent's conversations on disk (session history).
    History,
    /// Rate-limit windows and token stats (usage and Stats).
    Usage,
    /// Scheduled automations (Automations page).
    Automations,
}

/// The places. `Agents` is the selected session; `Hub` is the Agents page
/// (every session, the crews and the agent catalogue); `Terminal` is the
/// selected plain shell terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Place {
    Agents,
    Hub(HubTab),
    Project(ProjectView),
    Git(GitView),
    Terminal,
    /// Tabs and panes of a worktree (`places::tabs`).
    Tabs,
}

/// What the New task / New session launcher opens with.
#[derive(Clone, Debug, Default)]
pub struct LaunchOpts {
    pub prefill: String,
    /// A plain session: no task brief, the text is optional.
    pub session: bool,
    pub agent: Option<cosmo_core::providers::AgentKind>,
    /// Preselect this crew.
    pub crew: Option<String>,
    /// Run in this folder (a worktree from the sidebar) instead of choosing.
    pub cwd: Option<std::path::PathBuf>,
    /// Stay on the current page once the session starts (Tabs opens it as
    /// a tab of its own) instead of showing it on the Agents page.
    pub stay: bool,
}

/// Something only the root view can do (it owns the overlays).
#[derive(Clone, Debug)]
pub enum UiRequest {
    /// Open the New task launcher, optionally prefilled.
    NewTask(String),
    /// Open the launcher with options (New session, a crew, a folder).
    Launch(LaunchOpts),
    /// Open the crew editor (`None` = a new crew).
    Crew(Option<String>),
    Settings,
    Inbox,
    NewWorktree,
    /// Open a folder as another workspace (or switch to it when it is open).
    OpenPath(std::path::PathBuf),
    /// Close this workspace (`None`: the active one); asks first when
    /// agents or terminals run there.
    CloseWorkspace(Option<std::path::PathBuf>),
    /// Remove a session from the list (workspace root, run id), after the
    /// app's own "Remove …?" dialog.
    RemoveRun(std::path::PathBuf, String),
    /// Ask "Trust …?" about this workspace now (a "Trust this workspace"
    /// button where git information is missing).
    Trust(std::path::PathBuf),
}

/// An open workspace that is not on screen. Everything keeps running: the
/// app ticks its orchestrator and terminals, its watcher wakes the app.
pub struct Parked {
    ws: Workspace,
    orch: Orchestrator,
    shells: Shells,
    runs: Vec<RunInfo>,
    inbox: Vec<InboxItem>,
    inbox_open: usize,
    selected_run: Option<String>,
    selected_shell: Option<String>,
    place: Place,
    base: String,
    _watcher: Option<WorkspaceWatcher>,
    seen: Snapshot,
}

impl Parked {
    /// Pick up what moved (runs always, the Inbox when its files changed).
    fn refresh(&mut self) {
        let now = self.ws.events.snapshot();
        let moved = self.seen.changed(&now);
        self.seen = now;
        if moved.contains(&Domain::Inbox) || self.inbox.is_empty() {
            self.inbox = inbox::load(&self.ws.store);
            self.inbox_open = open_count(&self.inbox);
        }
        self.runs = self.orch.runs();
        if self.selected_shell.as_ref().is_some_and(|id| self.shells.get(id).is_none()) {
            self.selected_shell = None;
            if self.place == Place::Terminal {
                self.place = Place::Agents;
            }
        }
    }

    fn stop(&mut self) {
        self.orch.shutdown();
        self.shells.shutdown();
    }

    /// The window closes: what the background core runs keeps running.
    fn detach(&mut self) {
        self.orch.detach();
        self.shells.detach();
    }
}

/// One open workspace as the sidebar, the Inbox and the palette read it
/// (the active one or a parked one).
pub struct OpenWs<'a> {
    pub ws: &'a Workspace,
    pub runs: &'a [RunInfo],
    pub inbox: &'a [InboxItem],
    pub shells: Option<&'a Shells>,
    pub active: bool,
}

impl OpenWs<'_> {
    pub fn root(&self) -> &Path {
        &self.ws.root
    }

    /// A session, or an agent started by hand in one of the terminals
    /// (`cosmo_core::shell_agents`) as notices read it.
    pub fn run(&self, id: &str) -> Option<&RunInfo> {
        self.runs.iter().find(|r| r.id == id).or_else(|| self.shells?.agents.run(id))
    }
}

/// What runs in a workspace (asked before closing it).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Busy {
    pub agents: usize,
    pub terminals: usize,
}

impl Busy {
    pub fn any(self) -> bool {
        self.agents + self.terminals > 0
    }
}

fn open_count(items: &[InboxItem]) -> usize {
    items.iter().filter(|i| i.state == InboxState::Open).count()
}

/// Bring back the sessions that ran when Cosmo last left this workspace,
/// But only: in a workspace the user trusted, sessions this
/// installation noted as running ([`cosmo_core::config::live_runs`]; a run
/// record that came with the repository is never started by itself), and
/// whose folder is the workspace or one of its git worktrees. Returns how
/// many started.
fn resume_known(orch: &mut Orchestrator, root: &Path) -> usize {
    if !cosmo_core::config::workspace_trust::is_trusted(root) {
        return 0;
    }
    let known = cosmo_core::config::live_runs::get(root);
    if known.is_empty() {
        return 0;
    }
    let mut places = vec![root.to_path_buf()];
    places.extend(cosmo_core::worktrees::list(root).into_iter().filter(|w| !w.prunable).map(|w| w.path));
    let ids: Vec<String> = orch
        .runs()
        .into_iter()
        .filter(|r| known.contains(&r.id) && !r.state.is_live() && places.iter().any(|p| cosmo_core::git::inside(&r.cwd, p)))
        .map(|r| r.id)
        .collect();
    ids.iter().filter(|id| orch.wants_reopen(id) && orch.reopen(id)).count()
}

/// Running terminals; one whose shell is being started counts.
fn live_shells(shells: &Shells) -> usize {
    shells.list().iter().filter(|s| shells.live(s.id())).count()
}

/// Chats [`AppState::chat`] keeps copies of.
const CHATS_KEPT: usize = 8;

pub struct AppState {
    pub config: AppConfig,
    pub prefs: UiPrefs,
    /// The active workspace (its pages are on screen).
    pub ws: Option<Workspace>,
    pub orch: Option<Orchestrator>,
    pub runs: Vec<RunInfo>,
    pub inbox: Vec<InboxItem>,
    pub inbox_open: usize,
    pub place: Place,
    pub selected_run: Option<String>,
    /// Plain shell terminals of the workspace, and the one on screen.
    pub shells: Option<Shells>,
    pub selected_shell: Option<String>,
    /// Lines quoted to agents (the code viewer's "Sent" marks).
    pub feeds: Feeds,
    /// Each run's chat, cloned only when its revision moved.
    chats: HashMap<String, ChatView>,
    /// The base branch of the main checkout (for change counts).
    pub base: String,
    /// Watches the workspace on disk; set when files change.
    watcher: Option<WorkspaceWatcher>,
    pub wake: Arc<AtomicBool>,
    /// Domain revisions the views have been told about.
    seen: Snapshot,
    /// Short-lived message at the bottom of the window: (text, is_error).
    pub toast: Option<(SharedString, bool)>,
    /// Sessions that started needing the user or finished a turn, per
    /// workspace root (the app turns them into toasts and sounds).
    pub notices: Vec<(PathBuf, Notice)>,
    /// The app's window has the focus (a session on screen counts as seen
    /// only then).
    pub window_active: bool,
    pub request: Option<UiRequest>,
    /// Bumped on every change views should reload from disk.
    pub revision: u64,
    /// The other open workspaces, running in the background.
    parked: Vec<Parked>,
    /// Roots of every open workspace, in sidebar order (the active one too).
    pub order: Vec<PathBuf>,
    /// Each open workspace's `.cosmo/app.lock` (one Cosmo per workspace).
    locks: Vec<(PathBuf, WorkspaceLock)>,
    /// Per workspace, the running sessions last noted in
    /// [`cosmo_core::config::live_runs`] (written only when they change).
    noted_live: HashMap<PathBuf, Vec<String>>,
    /// The saved workspaces are being opened at startup: the settings are
    /// written at its end ([`AppState::end_startup`]); `recent_dirty`: the
    /// recent folders changed meanwhile.
    starting: bool,
    recent_dirty: bool,
    /// Scheduled automations of the open workspaces ([`crate::automations`]).
    pub automations: crate::automations::Scheduler,
    /// One-shot jobs answering in a session ([`crate::oneshot_sessions`]).
    pub asking: Vec<crate::oneshot_sessions::Asking>,
}

impl AppState {
    pub fn new(config: AppConfig) -> Self {
        cosmo_core::oneshot::serve();
        Self {
            config,
            prefs: UiPrefs::load(),
            ws: None,
            orch: None,
            runs: vec![],
            inbox: vec![],
            inbox_open: 0,
            place: Place::Agents,
            selected_run: None,
            shells: None,
            selected_shell: None,
            feeds: Feeds::default(),
            chats: HashMap::new(),
            base: String::new(),
            watcher: None,
            wake: Arc::new(AtomicBool::new(false)),
            seen: Snapshot::default(),
            toast: None,
            request: None,
            revision: 0,
            parked: vec![],
            order: vec![],
            locks: vec![],
            noted_live: HashMap::new(),
            starting: false,
            recent_dirty: false,
            automations: Default::default(),
            asking: vec![],
            notices: vec![],
            window_active: true,
        }
    }

    /// Open a workspace next to the ones already open and make it active
    /// (an open one just becomes active). `lock` is its
    /// [`Workspace::lock`], held while it stays open.
    pub fn open_workspace(&mut self, ws: Workspace, lock: WorkspaceLock) {
        if self.is_open(&ws.root) {
            // The newer hold is the one in the file: keep it (the older one
            // then leaves the file alone when dropped).
            match self.locks.iter_mut().find(|(r, _)| same_path(r, &ws.root)) {
                Some(held) => held.1 = lock,
                None => self.locks.push((ws.root.clone(), lock)),
            }
            self.activate(&ws.root);
            return;
        }
        // Its sessions' folders are checked against its worktrees below:
        // `git` lists them meanwhile.
        cosmo_core::worktrees::prefetch(&ws.root);
        self.locks.push((ws.root.clone(), lock));
        if let Some(p) = self.park_active() {
            self.parked.push(p);
        }
        if self.config.touch_recent(&ws.root) {
            self.save_recent();
        }
        let wake = self.wake.clone();
        self.watcher = ws.watch(move |_| wake.store(true, Ordering::Relaxed)).ok();
        self.seen = ws.events.snapshot();
        cosmo_core::perf::phase("open: watcher");
        let mut orch = Orchestrator::new(ws.clone(), self.config.clone());
        cosmo_core::perf::phase("open: sessions loaded");
        // Sessions that ran when Cosmo last quit come back,
        // only the ones this Cosmo started, in a trusted workspace.
        resume_known(&mut orch, &ws.root);
        self.orch = Some(orch);
        // At startup the workspaces open one after the other and only one
        // is shown: the others attach the shells the background core still
        // runs, and start new ones when first shown ([`Self::unpark`]).
        self.shells = Some(if self.starting { Shells::restore_waiting(&ws.store) } else { Shells::restore(&ws.store) });
        cosmo_core::perf::phase("open: terminals restored");
        self.selected_shell = None;
        self.inbox = inbox::load(&ws.store);
        self.inbox_open = open_count(&self.inbox);
        self.order.push(ws.root.clone());
        // Crew rows (sidebar, session header) show each crew's own badge.
        crate::ui::note_crews(&cosmo_core::crew::load(&ws.store));
        self.ws = Some(ws);
        // Saved sessions show at once, not after the first tick.
        self.runs = self.orch.as_ref().map(|o| o.runs()).unwrap_or_default();
        self.chats.clear();
        self.selected_run = None;
        self.base = String::new();
        self.place = Place::Agents;
        self.save_open();
        self.revision += 1;
    }

    /// Is this folder open (active or in the background)?
    pub fn is_open(&self, root: &Path) -> bool {
        self.order.iter().any(|r| same_path(r, root))
    }

    /// Is this the active workspace?
    pub fn is_active(&self, root: &Path) -> bool {
        self.ws.as_ref().is_some_and(|w| same_path(&w.root, root))
    }

    /// Every open workspace in sidebar order.
    pub fn open_list(&self) -> Vec<OpenWs<'_>> {
        self.order
            .iter()
            .filter_map(|root| {
                if let Some(ws) = self.ws.as_ref().filter(|w| same_path(&w.root, root)) {
                    return Some(OpenWs { ws, runs: &self.runs, inbox: &self.inbox, shells: self.shells.as_ref(), active: true });
                }
                let p = self.parked.iter().find(|p| same_path(&p.ws.root, root))?;
                Some(OpenWs { ws: &p.ws, runs: &p.runs, inbox: &p.inbox, shells: Some(&p.shells), active: false })
            })
            .collect()
    }

    /// Open Inbox items of every open workspace (the Inbox button's count).
    pub fn inbox_total(&self) -> usize {
        self.inbox_open + self.parked.iter().map(|p| p.inbox_open).sum::<usize>()
    }

    /// Agents and terminals still running in every open workspace (asked
    /// before quitting).
    pub fn busy_all(&self) -> Busy {
        self.order.iter().map(|r| self.busy(r)).fold(Busy::default(), |a, b| Busy { agents: a.agents + b.agents, terminals: a.terminals + b.terminals })
    }

    /// Stop every running agent of every open workspace; the app and the
    /// terminals keep running. How many stopped.
    pub fn stop_all_agents(&mut self) -> usize {
        let live: Vec<(PathBuf, Vec<String>)> = self.open_list().iter().map(|w| (w.root().to_path_buf(), w.runs.iter().filter(|r| r.state.is_live()).map(|r| r.id.clone()).collect())).collect();
        let mut n = 0;
        for (root, ids) in live {
            if let Some(o) = self.orch_at(&root) {
                for id in ids {
                    o.stop(&id);
                    n += 1;
                }
            }
        }
        self.files_changed();
        n
    }

    /// Titles of the agents running in `folder` (or below it) of an open
    /// workspace, and how many of its terminals run there (asked before
    /// deleting a worktree).
    pub fn running_in(&self, root: &Path, folder: &Path) -> (Vec<String>, usize) {
        let list = self.open_list();
        let Some(w) = list.iter().find(|w| same_path(w.root(), root)) else { return (vec![], 0) };
        let agents = w.runs.iter().filter(|r| r.state.is_live() && cosmo_core::git::inside(&r.cwd, folder)).map(|r| r.title.clone()).collect();
        let shells = w.shells.map(|s| s.list().iter().filter(|t| cosmo_core::git::inside(&t.entry.cwd, folder) && s.live(t.id())).count()).unwrap_or_default();
        (agents, shells)
    }

    /// Note which sessions run in each open workspace, in Cosmo's own
    /// settings ([`cosmo_core::config::live_runs`]): the ones that run when
    /// Cosmo quits (or crashes) come back when the workspace opens again.
    fn note_live(&mut self) {
        let now: Vec<(PathBuf, Vec<String>)> = self
            .open_list()
            .iter()
            .map(|w| (w.root().to_path_buf(), w.runs.iter().filter(|r| r.state.is_live()).map(|r| r.id.clone()).collect()))
            .collect();
        for (root, ids) in now {
            let known = self.noted_live.get(&root);
            if known == Some(&ids) || (known.is_none() && ids.is_empty()) {
                continue;
            }
            if cosmo_core::config::live_runs::set(&root, &ids).is_ok() {
                self.noted_live.insert(root, ids);
            }
        }
    }

    /// The user trusted a workspace that is open: the sessions this Cosmo
    /// had running there when it last quit come back now.
    pub fn resume_trusted(&mut self, root: &Path) {
        if self.is_active(root) {
            if let Some(o) = self.orch.as_mut() {
                resume_known(o, root);
            }
            self.changed();
        } else if let Some(p) = self.parked.iter_mut().find(|p| same_path(&p.ws.root, root)) {
            resume_known(&mut p.orch, root);
            p.refresh();
        }
    }

    /// Trust in the workspace at `root` was given or taken back: what shows
    /// its git (the sidebar's counts, Source Control, the Changes panel)
    /// reads it again now, or drops it, as if the repository had moved.
    pub fn trust_changed(&mut self, root: &Path) {
        if self.is_active(root) {
            if let Some(ws) = self.ws.as_ref() {
                ws.events.bump(Domain::Git);
                ws.events.bump(Domain::Worktrees);
            }
            self.changed();
        } else if let Some(p) = self.parked.iter_mut().find(|p| same_path(&p.ws.root, root)) {
            p.ws.events.bump(Domain::Git);
            p.ws.events.bump(Domain::Worktrees);
            p.refresh();
        }
    }

    /// Stop the agents and close the terminals running in `folder` (or
    /// below it) of an open workspace (a worktree about to be deleted).
    pub fn stop_in(&mut self, root: &Path, folder: &Path) {
        let (orch, shells) = if self.is_active(root) {
            (self.orch.as_mut(), self.shells.as_mut())
        } else if let Some(p) = self.parked.iter_mut().find(|p| same_path(&p.ws.root, root)) {
            (Some(&mut p.orch), Some(&mut p.shells))
        } else {
            (None, None)
        };
        if let Some(o) = orch {
            let ids: Vec<String> = o.runs().into_iter().filter(|r| r.state.is_live() && cosmo_core::git::inside(&r.cwd, folder)).map(|r| r.id).collect();
            for id in ids {
                o.stop(&id);
            }
        }
        if let Some(s) = shells {
            let ids: Vec<String> = s.list().iter().filter(|t| cosmo_core::git::inside(&t.entry.cwd, folder)).map(|t| t.id().to_string()).collect();
            for id in ids {
                s.close(&id);
            }
        }
        if let Some(p) = self.parked.iter_mut().find(|p| same_path(&p.ws.root, root)) {
            p.refresh();
        }
        self.changed();
    }

    /// Agents and terminals still running in a workspace.
    pub fn busy(&self, root: &Path) -> Busy {
        self.open_list()
            .into_iter()
            .find(|w| same_path(w.root(), root))
            .map(|w| Busy { agents: w.runs.iter().filter(|r| r.state.is_live()).count(), terminals: w.shells.map(live_shells).unwrap_or_default() })
            .unwrap_or_default()
    }

    /// Take the active workspace's data out of the plain fields.
    fn park_active(&mut self) -> Option<Parked> {
        let ws = self.ws.take()?;
        let orch = self.orch.take()?;
        let shells = self.shells.take()?;
        self.chats.clear();
        Some(Parked {
            ws,
            orch,
            shells,
            runs: std::mem::take(&mut self.runs),
            inbox: std::mem::take(&mut self.inbox),
            inbox_open: std::mem::take(&mut self.inbox_open),
            selected_run: self.selected_run.take(),
            selected_shell: self.selected_shell.take(),
            place: std::mem::replace(&mut self.place, Place::Agents),
            base: std::mem::take(&mut self.base),
            _watcher: self.watcher.take(),
            seen: std::mem::take(&mut self.seen),
        })
    }

    fn unpark(&mut self, mut p: Parked) {
        p.refresh();
        self.ws = Some(p.ws);
        self.orch = Some(p.orch);
        self.shells = Some(p.shells);
        // Shown: its terminals' new shells start ([`Shells::restore_waiting`]).
        if let Some(s) = self.shells.as_mut() {
            s.wake_all();
        }
        self.runs = p.runs;
        self.inbox = p.inbox;
        self.inbox_open = p.inbox_open;
        self.selected_run = p.selected_run;
        self.selected_shell = p.selected_shell;
        self.place = p.place;
        self.base = p.base;
        self.watcher = p._watcher;
        self.seen = p.seen;
        self.chats.clear();
    }

    /// Bring an open workspace to the front (its pages, its selection and
    /// place as they were). `false` when it is not open.
    pub fn activate(&mut self, root: &Path) -> bool {
        if self.is_active(root) {
            return true;
        }
        let Some(i) = self.parked.iter().position(|p| same_path(&p.ws.root, root)) else { return false };
        let target = self.parked.remove(i);
        if let Some(cur) = self.park_active() {
            self.parked.push(cur);
        }
        self.unpark(target);
        if self.config.touch_recent(root) {
            self.save_recent();
        }
        self.save_open();
        self.revision += 1;
        true
    }

    /// Startup opens the saved workspaces: what they change in the settings
    /// is written once, by [`AppState::end_startup`], not after each one.
    pub fn begin_startup(&mut self) {
        self.starting = true;
    }

    pub fn end_startup(&mut self) {
        self.starting = false;
        // The workspace shown: its terminals' new shells start.
        if let Some(s) = self.shells.as_mut() {
            s.wake_all();
        }
        if std::mem::take(&mut self.recent_dirty) {
            self.save_recent();
        }
        self.save_open();
    }

    /// Write the recent folders (only them: see [`AppConfig::save_recent`]).
    fn save_recent(&mut self) {
        if self.starting {
            self.recent_dirty = true;
            return;
        }
        if let Err(e) = self.config.save_recent() {
            cosmo_core::store::log_warn(&format!("recent folders not saved: {e:#}"));
        }
    }

    /// The window closes or the app quits: save sessions; agents and
    /// terminals in the background core keep running (the next start
    /// attaches to them again, detach), the rest stop. The open
    /// list stays saved for the next start.
    pub fn shutdown(&mut self) {
        // What runs now comes back next time (noted before it stops).
        self.note_live();
        if let Some(o) = self.orch.as_mut() {
            o.detach();
        }
        // Terminals the core does not keep end with the app and come back
        // as new shells.
        if let Some(s) = self.shells.as_mut() {
            s.detach();
        }
        for p in &mut self.parked {
            p.detach();
        }
        cosmo_core::term::kill_all();
        // Port forwards to saved machines are the app's own ssh processes.
        cosmo_core::remote::ssh::forwards::stop_all();
    }

    /// "Quit Completely": every agent and terminal of every
    /// workspace stops, the background core too. Running sessions resume
    /// on the next start as after a restart.
    pub fn shutdown_completely(&mut self) {
        self.note_live();
        if let Some(o) = self.orch.as_mut() {
            o.shutdown();
        }
        if let Some(s) = self.shells.as_mut() {
            s.shutdown();
        }
        for p in &mut self.parked {
            p.stop();
        }
        cosmo_core::term::quit_completely();
        cosmo_core::remote::ssh::forwards::stop_all();
    }

    /// Close one workspace: its agents and terminals stop (the caller asked
    /// the user first). Closing the active one makes its neighbour active.
    pub fn close_workspace_at(&mut self, root: &Path) {
        let Some(ix) = self.order.iter().position(|r| same_path(r, root)) else { return };
        self.order.remove(ix);
        if self.is_active(root) {
            if let Some(mut p) = self.park_active() {
                p.stop();
            }
            self.watcher = None;
            self.seen = Snapshot::default();
            if let Some(next) = self.order.get(ix.min(self.order.len().saturating_sub(1))).cloned()
                && let Some(i) = self.parked.iter().position(|p| same_path(&p.ws.root, &next))
            {
                let p = self.parked.remove(i);
                self.unpark(p);
            }
        } else if let Some(i) = self.parked.iter().position(|p| same_path(&p.ws.root, root)) {
            let mut p = self.parked.remove(i);
            p.stop();
        }
        // Another Cosmo may open it now.
        self.locks.retain(|(r, _)| !same_path(r, root));
        // Its sessions were stopped on purpose: they do not come back when
        // it opens again ([`resume_known`]).
        self.noted_live.retain(|r, _| !same_path(r, root));
        let _ = cosmo_core::config::live_runs::set(root, &[]);
        self.save_open();
        self.revision += 1;
    }

    /// Remove a session (with its crew members) of an open workspace for
    /// good (`Orchestrator::remove`: a running one stops first). Returns
    /// how many sessions went.
    pub fn remove_run(&mut self, root: &Path, id: &str) -> usize {
        if self.is_active(root) {
            let gone = self.orch.as_mut().map(|o| o.remove(id)).unwrap_or_default();
            for g in &gone {
                self.chats.remove(g);
            }
            self.changed();
            return gone.len();
        }
        let Some(p) = self.parked.iter_mut().find(|p| same_path(&p.ws.root, root)) else { return 0 };
        let gone = p.orch.remove(id);
        if p.selected_run.as_ref().is_some_and(|s| gone.contains(s)) {
            p.selected_run = None;
        }
        p.refresh();
        gone.len()
    }

    /// Remember which workspaces are open (restored on the next start).
    /// Move an open workspace to position `to` of the sidebar (
    /// drag to reorder); the order is saved and Ctrl+1..9 follow it.
    pub fn move_workspace(&mut self, root: &Path, to: usize) {
        let Some(from) = self.order.iter().position(|r| same_path(r, root)) else { return };
        let r = self.order.remove(from);
        self.order.insert(to.min(self.order.len()), r);
        self.save_open();
        self.revision += 1;
    }

    /// Open a terminal in `cwd` of an open workspace, on screen or in the
    /// background, without showing it; `command` is typed into it once its
    /// shell is up (default tabs and Setup terminal).
    pub fn open_shell_in(&mut self, root: &Path, cwd: &Path, command: Option<String>) -> Option<String> {
        let opened = {
            let shells = if self.is_active(root) { self.shells.as_mut()? } else { &mut self.parked.iter_mut().find(|p| same_path(&p.ws.root, root))?.shells };
            shells.open(cwd).inspect(|id| {
                // Typed once its shell (started off this thread) has printed its prompt.
                if let Some(cmd) = command.filter(|c| !c.trim().is_empty()) {
                    shells.run_line(id, &cmd);
                }
            })
        };
        let id = match opened {
            Ok(id) => id,
            Err(e) => {
                self.toast(format!("{e:#}"), true);
                return None;
            }
        };
        self.revision += 1;
        Some(id)
    }

    /// Remember which workspaces are open and the active one (restored on
    /// the next start). Written only when they changed, and only those
    /// fields ([`UiPrefs::save_open`]): another Cosmo's preferences stay.
    fn save_open(&mut self) {
        let open = Some(self.order.clone());
        let active = self.ws.as_ref().map(|w| w.root.clone());
        if self.starting || (self.prefs.open_workspaces == open && self.prefs.active_workspace == active) {
            return;
        }
        self.prefs.open_workspaces = open;
        self.prefs.active_workspace = active;
        self.prefs.save_open();
    }

    /// One tick of every workspace's runtime. Returns whether anything moved
    /// (the caller then runs [`AppState::changed`]).
    pub fn tick(&mut self) -> bool {
        let mut changed = false;
        // The session on screen in a focused window is seen; parked
        // workspaces show none ([`cosmo_core::attention`]).
        let viewing = self.viewing();
        let focused = self.window_active;
        changed |= self.orch.as_mut().is_some_and(|o| o.set_viewing(viewing.as_deref(), focused));
        for p in &mut self.parked {
            p.orch.set_viewing(None, focused);
        }
        // Selecting a finished session only shows it; its agent starts again
        // only when the user sends it a message ([`AppState::send_to_run`]).
        changed |= self.orch.as_mut().is_some_and(|o| o.tick());
        if let (Some(o), Some(ws)) = (self.orch.as_mut(), self.ws.as_ref()) {
            self.notices.extend(o.take_notices().into_iter().map(|n| (ws.root.clone(), n)));
        }
        self.note_live();
        // Terminals whose shell exited close; agents started by hand in
        // them are followed like sessions (the terminal on screen is seen).
        let shell_on_screen = self.selected_shell.clone().filter(|_| self.place == Place::Terminal);
        changed |= self.shells.as_mut().is_some_and(|t| t.agents.set_viewing(shell_on_screen.as_deref(), focused));
        // The workspace shown has no shell waiting (`unpark` started them;
        // this is for any other way it came to the front).
        if let Some(t) = self.shells.as_mut() {
            t.wake_all();
        }
        changed |= self.shells.as_mut().is_some_and(|t| t.tick());
        if let (Some(t), Some(ws)) = (self.shells.as_mut(), self.ws.as_ref()) {
            self.notices.extend(t.agents.take_notices().into_iter().map(|n| (ws.root.clone(), n)));
        }
        // Automations that are due start ([`crate::automations`]).
        changed |= crate::automations::tick(self);
        // One-shot jobs of agents with no headless mode run as sessions.
        changed |= crate::oneshot_sessions::tick(self);
        // A workspace watcher saw files change (any workspace: they share the flag).
        let woke = self.wake.swap(false, Ordering::Relaxed);
        changed |= woke;
        for p in &mut self.parked {
            let mut moved = p.orch.tick();
            self.notices.extend(p.orch.take_notices().into_iter().map(|n| (p.ws.root.clone(), n)));
            p.shells.agents.set_viewing(None, focused);
            moved |= p.shells.tick();
            self.notices.extend(p.shells.agents.take_notices().into_iter().map(|n| (p.ws.root.clone(), n)));
            if moved || woke {
                p.refresh();
                changed = true;
            }
        }
        changed
    }

    pub fn save_config(&mut self) {
        // The settings file's lock can refuse (another write holds it): the
        // change then holds only until Cosmo quits, so it is said.
        if let Err(e) = self.config.save() {
            cosmo_core::store::log_warn(&format!("settings not saved: {e:#}"));
            self.toast(crate::i18n::tf("config.not_saved", &[("error", &format!("{e:#}"))]), true);
        }
        cosmo_core::term::set_background(self.config.keep_running_in_background && !cfg!(test), None);
        cosmo_core::shells::set_history(self.config.terminal_history);
        if let Some(o) = self.orch.as_mut() {
            o.set_config(self.config.clone());
        }
        for p in &mut self.parked {
            p.orch.set_config(self.config.clone());
        }
    }

    pub fn save_prefs(&self) {
        self.prefs.save();
    }

    /// Revision of one domain (for views that reload only on their data).
    pub fn domain(&self, d: Domain) -> u64 {
        self.ws.as_ref().map(|w| w.events.get(d)).unwrap_or_default()
    }

    /// Something changed: refresh runs and, when files moved, the Inbox and
    /// the views that read files (`revision`).
    pub fn changed(&mut self) {
        let now = self.ws.as_ref().map(|w| w.events.snapshot()).unwrap_or_default();
        let moved = self.seen.changed(&now);
        self.seen = now;
        if let Some(ws) = &self.ws
            && (moved.contains(&Domain::Inbox) || self.inbox.is_empty())
        {
            self.inbox = inbox::load(&ws.store);
            self.inbox_open = open_count(&self.inbox);
        }
        if let Some(o) = &self.orch {
            self.runs = o.runs();
        }
        if self.selected_run.as_ref().is_some_and(|id| !self.runs.iter().any(|r| &r.id == id)) {
            self.selected_run = None;
        }
        // A terminal whose shell exited is gone (its pane closes); in
        // a split, the pane that took its place is shown instead.
        if self.selected_shell.as_ref().is_some_and(|id| self.shells.as_ref().is_none_or(|s| s.get(id).is_none())) {
            let next = self.selected_shell.as_deref().and_then(|id| self.shells.as_ref()?.successor(id)).map(str::to_string);
            self.selected_shell = next;
            if self.selected_shell.is_none() && self.place == Place::Terminal {
                self.place = Place::Agents;
            }
        }
        // Not `Git`: every save in the repository moves it, and the views
        // that show the repository follow `domain(Domain::Git)` themselves
        // (Git, Contracts, Changes, Code), so the design pages do not reload
        // on each save.
        let files = [Domain::Tasks, Domain::Inbox, Domain::Memory, Domain::Crews, Domain::Design, Domain::Worktrees];
        if moved.iter().any(|d| files.contains(d)) {
            self.revision += 1;
        }
    }

    /// Read every open workspace's Inbox again (after the app wrote items).
    pub fn reload_inboxes(&mut self) {
        for p in &mut self.parked {
            p.inbox = inbox::load(&p.ws.store);
            p.inbox_open = open_count(&p.inbox);
        }
        if let Some(ws) = &self.ws {
            self.inbox = inbox::load(&ws.store);
            self.inbox_open = open_count(&self.inbox);
        }
        self.files_changed();
    }

    /// Force views that read files to reload (after the app wrote one).
    pub fn files_changed(&mut self) {
        self.changed();
        self.revision += 1;
    }

    /// The chat of a run (cached; cloned from core only when it moved;
    /// at most [`CHATS_KEPT`] are kept).
    pub fn chat(&mut self, run_id: &str) -> Option<&ChatView> {
        let o = self.orch.as_ref()?;
        let rev = o.chat_revision(run_id);
        let stale = self.chats.get(run_id).is_none_or(|c| c.revision != rev);
        if stale && let Some(view) = o.chat(run_id) {
            // Each is a copy of a whole conversation (up to megabytes):
            // only the chats looked at lately are kept.
            if self.chats.len() >= CHATS_KEPT && !self.chats.contains_key(run_id) {
                self.chats.clear();
            }
            self.chats.insert(run_id.to_string(), view);
        }
        self.chats.get(run_id)
    }

    pub fn toast(&mut self, text: impl Into<SharedString>, error: bool) {
        self.toast = Some((text.into(), error));
    }

    /// Ask installed agents' CLIs for their models, off the UI thread, and
    /// cache the answer in the settings. Without `force` only listings older
    /// than a day are refreshed (see `cosmo_core::providers::models`);
    /// `force` (the Refresh button) also reports the result.
    pub fn refresh_models(&mut self, only: Option<AgentKind>, force: bool, cx: &mut Context<Self>) {
        let kinds: Vec<AgentKind> = AgentKind::all().filter(|k| only.is_none_or(|o| o == *k)).collect();
        for kind in kinds {
            let settings = self.config.provider(kind);
            if detect::installed(kind) != Some(true) || !models::begin(&settings, force) {
                continue;
            }
            let job = crate::ui::blocking(cx, move || models::list(&settings));
            cx.spawn(async move |this, cx| {
                let res = job.await;
                models::finish(kind);
                let _ = this.update(cx, |s, cx| {
                    match res {
                        Some(Ok(list)) => {
                            let count = list.len().to_string();
                            s.config.provider_mut(kind).listed = Some(models::ListedModels { at: models::now_secs(), models: list });
                            s.save_config();
                            if force {
                                s.toast(crate::i18n::tf("models.refreshed", &[("agent", kind.label()), ("count", &count)]), false);
                            }
                        }
                        Some(Err(e)) if force => s.toast(format!("{}: {e}", kind.label()), true),
                        _ => {}
                    }
                    cx.notify();
                });
            })
            .detach();
        }
        cx.notify();
    }

    pub fn request(&mut self, r: UiRequest) {
        self.request = Some(r);
    }

    pub fn run(&self, id: &str) -> Option<&RunInfo> {
        self.runs.iter().find(|r| r.id == id)
    }

    /// The session the Agents page shows, if it is on screen. One the page
    /// picked by itself (nothing selected) becomes the selection, so that
    /// seeing it (which makes it less urgent) does not move the page on.
    pub fn viewing(&mut self) -> Option<String> {
        if self.place != Place::Agents || self.ws.is_none() {
            return None;
        }
        let id = self.current_run()?.id.clone();
        self.selected_run.get_or_insert_with(|| id.clone());
        Some(id)
    }

    /// The selected session, or the most urgent one.
    pub fn current_run(&self) -> Option<&RunInfo> {
        if let Some(r) = self.selected_run.as_deref().and_then(|id| self.run(id)) {
            return Some(r);
        }
        self.runs.iter().max_by_key(|r| (crate::ui::Status::of_run(r).urgency(), r.started))
    }

    /// Open a plain shell terminal in `cwd` (the workspace by default) and
    /// show it.
    pub fn open_shell(&mut self, cwd: Option<std::path::PathBuf>) -> Option<String> {
        let root = self.ws.as_ref().map(|w| w.root.clone())?;
        // `terminal.new_cwd`: follow the folder asked for (else the
        // workspace), or home, the workspace or a fixed folder.
        let cwd = cosmo_core::term_settings::get().start_dir(&cwd.unwrap_or_else(|| root.clone()), &root);
        match self.shells.as_mut()?.open(&cwd) {
            Ok(id) => {
                self.selected_shell = Some(id.clone());
                self.place = Place::Terminal;
                Some(id)
            }
            Err(e) => {
                self.toast(format!("{e:#}"), true);
                None
            }
        }
    }

    /// Close a terminal (its shell and what it started end now).
    pub fn close_shell(&mut self, id: &str) {
        if let Some(s) = self.shells.as_mut() {
            s.close(id);
        }
        self.changed();
    }

    /// Start a run the user asked for (the launcher, a menu) and show it: a
    /// worktree it needs is made even in a workspace not trusted.
    pub fn start_run(&mut self, spec: RunSpec) -> Option<String> {
        let id = cosmo_core::git::user_asked(|| self.orch.as_mut().map(|o| o.start(spec)))?;
        self.selected_run = Some(id.clone());
        self.place = Place::Agents;
        self.changed();
        Some(id)
    }

    /// Answer an Inbox item (from the drawer or a chat card: both read the
    /// same item, so both clear). The item may belong to a workspace in the
    /// background: its own orchestrator answers it there.
    pub fn answer(&mut self, item_id: &str, reply: &str) -> anyhow::Result<()> {
        let active = self.inbox.iter().any(|i| i.id == item_id);
        if !active && let Some(p) = self.parked.iter_mut().find(|p| p.inbox.iter().any(|i| i.id == item_id)) {
            p.orch.answer(item_id, reply)?;
            p.inbox = inbox::load(&p.ws.store);
            p.inbox_open = open_count(&p.inbox);
            p.refresh();
            self.revision += 1;
            return Ok(());
        }
        match self.orch.as_mut() {
            Some(o) => o.answer(item_id, reply)?,
            None => anyhow::bail!("no workspace"),
        }
        self.files_changed();
        Ok(())
    }

    /// Allow once / Deny on a chat card or an Inbox approval.
    pub fn decide(&mut self, answer: &Answer, allow: bool) -> anyhow::Result<()> {
        match answer {
            Answer::Permission { run, request } => match self.orch.as_mut() {
                Some(o) => o.answer_permission(run, request, allow)?,
                None => anyhow::bail!("no workspace"),
            },
            Answer::Inbox(id) => return self.answer(id, if allow { APPROVE } else { DENY }),
        }
        self.files_changed();
        Ok(())
    }

    /// A message for a session: typed into a running agent, or a finished
    /// one's conversation is resumed.
    pub fn send_to_run(&mut self, run_id: &str, text: &str) -> anyhow::Result<()> {
        match self.orch.as_mut() {
            Some(o) => o.send_to_session(run_id, text)?,
            None => anyhow::bail!("no workspace"),
        }
        self.changed();
        Ok(())
    }

    /// A message for every session of a crew.
    pub fn send_to_crew(&mut self, crew_id: &str, text: &str) -> anyhow::Result<usize> {
        let n = match self.orch.as_mut() {
            Some(o) => o.send_to_crew(crew_id, text)?,
            None => anyhow::bail!("no workspace"),
        };
        self.changed();
        Ok(n)
    }

    /// A message for every running session (of one crew): see
    /// [`Orchestrator::broadcast`].
    pub fn broadcast(&mut self, text: &str, crew: Option<&str>) -> anyhow::Result<usize> {
        let n = match self.orch.as_mut() {
            Some(o) => o.broadcast(text, crew)?,
            None => anyhow::bail!("no workspace"),
        };
        self.changed();
        Ok(n)
    }

    /// An open workspace's terminals, active or in the background (the
    /// `cosmo terminal` commands reach both without switching).
    pub fn shells_at(&mut self, root: &Path) -> Option<&mut Shells> {
        if self.is_active(root) {
            return self.shells.as_mut();
        }
        self.parked.iter_mut().find(|p| same_path(&p.ws.root, root)).map(|p| &mut p.shells)
    }

    /// An open workspace's agent runtime, active or in the background.
    pub fn orch_at(&mut self, root: &Path) -> Option<&mut Orchestrator> {
        if self.is_active(root) {
            return self.orch.as_mut();
        }
        self.parked.iter_mut().find(|p| same_path(&p.ws.root, root)).map(|p| &mut p.orch)
    }
}
