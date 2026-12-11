//! Root view: the v2 shell (sidebar, strip, sheet), the three places
//! (Agents, Project, Git), the overlays (New task, palette, settings, crew,
//! new worktree), the Inbox drawer and toasts. Drives the agent runtimes of
//! every open workspace on a timer. Opening a folder adds it as another
//! workspace; the pages show the active one. A workspace another Cosmo has
//! open is not opened ([`Workspace::lock`]). A workspace not trusted yet is
//! asked about once per start when it brings scripts of its own or agents'
//! folder trust would be pre-answered there (asked per repository);
//! until then its scripts do not run. Quitting or closing the window while
//! agents or terminals run asks first.

use crate::agents::AgentsView;
use crate::overlays::crew::{CrewEditor, CrewEvent};
use crate::overlays::keymap::{KeymapEvent, KeymapHelp};
use crate::overlays::launcher::{Launcher, LauncherEvent};
use crate::overlays::settings::{SettingsEvent, SettingsModal};
use crate::overlays::worktree::{NewWorktree, WorktreeEvent};
use crate::palette::{Command, Palette, PaletteEvent};
use crate::places::agents::AgentsPlace;
use crate::places::git::GitPlace;
use crate::places::project::ProjectPlace;
use crate::places::terminal::TerminalPlace;
use crate::shell::sidebar::{Sidebar, SidebarEvent};
use crate::shell::{breadcrumb, inbox_button, logo, window_controls};
use crate::state::{AppState, GitView, HubTab, LaunchOpts, Place, ProjectView, UiRequest};
use crate::theme::{self, pal};
use crate::ui::motion;
use crate::ui::*;
use crate::{CloseWindow, NewSession, NewTask, NewTerminal, NewWorktreeAction, NextAgent, OpenFolder, OpenSettings, PreviousAgent, Quit, SelectSession, SelectWorkspace, ShowKeymap, ToggleChanges, ToggleInbox, TogglePalette, ToggleTheme};
use crate::notices::{History, NoticePanel, PanelEvent};
use crate::sound::Sound;
use crate::status_bar::{PortsEvent, PortsPanel, StatusBar, StatusEvent};
use crate::{OpenNotificationTarget, QuitCompletely, ReloadConfig, RunCustomCommand, ShowPorts, ToggleKeepAwake, ToggleNotifications};
use cosmo_core::attention::NoticeKind;
use cosmo_core::config::{AppConfig, ThemePref, workspace_trust};
use cosmo_core::git::same_path;
use cosmo_core::inbox::{InboxKind, InboxState};
use cosmo_core::workspace::Workspace;
use gpui_kit::assets::IconName;
use gpui_kit::*;
use std::collections::HashSet;
use std::path::PathBuf;
use std::time::{Duration, Instant};

enum Overlay {
    Palette(Entity<Palette>),
    Launcher(Entity<Launcher>),
    Settings(Entity<SettingsModal>),
    Crew(Entity<CrewEditor>),
    Worktree(Entity<NewWorktree>),
    Keymap(Entity<KeymapHelp>),
    Ports(Entity<PortsPanel>),
    /// Workspace Board (`overlays::board`).
    Board(Entity<crate::overlays::board::WorkspaceBoard>),
    /// Resource Manager (`overlays::resources`).
    Resources(Entity<crate::overlays::resources::ResourceManager>),
    /// Mobile emulator pane (`overlays::emulator`).
    Emulator(Entity<crate::overlays::emulator::EmulatorPane>),
}

/// What a toast stands for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum ToastKind {
    /// An open Inbox item (question, approval, failure): goes when answered.
    Item,
    /// A session started needing the user ("needs attention").
    NeedsYou,
    /// A session finished its turn out of sight ("finished").
    Finished,
}

/// "Claude needs you" / "Claude finished" toast; a click opens the session.
struct NeedToast {
    /// The workspace it belongs to.
    root: PathBuf,
    kind: ToastKind,
    /// The Inbox item (kind `Item`).
    item_id: String,
    run_id: Option<String>,
    title: String,
    sub: String,
    at: Instant,
}

impl NeedToast {
    /// Toast times: 8 s for needs-you, 5 s for finished.
    fn ttl(&self) -> Duration {
        match self.kind {
            ToastKind::Finished => Duration::from_secs(5),
            ToastKind::Item | ToastKind::NeedsYou => Duration::from_secs(8),
        }
    }
}

pub struct CosmoApp {
    state: Entity<AppState>,
    pub focus_handle: FocusHandle,
    sidebar: Entity<Sidebar>,
    sidebar_hidden: bool,
    agents: Option<Entity<AgentsView>>,
    hub: Option<Entity<AgentsPlace>>,
    project: Option<Entity<ProjectPlace>>,
    git: Option<Entity<GitPlace>>,
    terminal: Option<Entity<TerminalPlace>>,
    /// Tabs and panes of a worktree.
    tabs: Option<Entity<crate::places::tabs::TabsPlace>>,
    overlay: Option<Overlay>,
    /// The Inbox drawer is open (`ui/surfaces/inbox.js`).
    inbox: bool,
    needs: Vec<NeedToast>,
    seen_items: HashSet<String>,
    /// Workspaces whose items were already open when they opened (those do
    /// not toast).
    seen_roots: Vec<PathBuf>,
    /// The workspace the page views were made for: they are made again
    /// when another one becomes active.
    shown_root: Option<PathBuf>,
    /// Closing this workspace would stop agents or terminals: asking first.
    close_ask: Option<PathBuf>,
    /// "Remove this agent?" (workspace root, run id), from the sidebar's
    /// menu or the palette.
    remove_ask: Option<(PathBuf, String)>,
    /// Quitting (`true`) or closing the window (`false`) would stop agents
    /// or terminals: asking first.
    quit_ask: Option<bool>,
    /// "Quit completely?" is open.
    quit_all_ask: bool,
    /// The user confirmed; the window may close.
    close_confirmed: bool,
    /// Workspaces to ask "Trust …?" about, with the commands they bring
    /// (and how many sessions wait to come back); the first one is on screen.
    trust_queue: Vec<(PathBuf, cosmo_core::workspace::RepoCode, usize)>,
    /// Workspaces asked about since the app started (asked once).
    trust_asked: Vec<PathBuf>,
    detect_gen: u64,
    toast_since: Option<Instant>,
    /// New worktree in a folder inside a repository: offer to open the repository.
    repo_offer: Option<PathBuf>,
    /// Times the sidebar was hidden or shown (its slide plays per toggle, not at start).
    side_toggles: u32,
    /// The sidebar is sliding shut (toggle number): drawn until the slide ends.
    side_closing: Option<u32>,
    /// A theme fade ran at the last frame (`theme::fading`).
    theme_fading: bool,
    /// Notification history (the bell) and its open panel.
    history: Entity<History>,
    bell: Option<Entity<NoticePanel>>,
    /// Status bar.
    status: Entity<StatusBar>,
    /// Requests from the `cosmo` CLI (`cosmo_core::control`).
    control: Option<cosmo_core::control::Server>,
    /// Session notices held for the toast delay (root, notice, when).
    held: Vec<(PathBuf, cosmo_core::attention::Notice, Instant)>,
    /// A crash report from the last run, offered once.
    crash: Option<(PathBuf, String)>,
    /// First-run onboarding, over everything.
    onboarding: Option<Entity<crate::overlays::onboarding::OnboardingFlow>>,
    /// What's new after an update.
    whats_new: Option<Entity<crate::updater::WhatsNew>>,
    /// `cosmo window title` (`window_title.set`); `None`: the template.
    title_override: Option<String>,
    last_title: String,
    _tick: Task<()>,
    _subs: Vec<Subscription>,
}

impl CosmoApp {
    pub fn new(config: AppConfig, initial: Option<PathBuf>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        // Which agent CLIs are installed: checked once in the background.
        cosmo_core::providers::detect::refresh(&config);
        let state = cx.new(|_| AppState::new(config));
        cosmo_core::perf::phase("app state");
        crate::ui::motion::apply_reduce_motion(state.read(cx).prefs.reduce_motion, cx);
        crate::overlays::inbox::register(&state, cx);
        let sidebar = cx.new(|cx| Sidebar::new(state.clone(), window, cx));
        cosmo_core::perf::phase("sidebar");
        // Whether the sidebar was open is remembered.
        let sidebar_hidden = state.read(cx).prefs.sidebar.hidden;
        let subs = vec![
            cx.observe_in(&state, window, |this, state, window, cx| {
                if state.read(cx).toast.is_some() && this.toast_since.is_none() {
                    this.toast_since = Some(Instant::now());
                }
                // Another workspace came to the front: its pages are made
                // anew (before a request opens something over them).
                this.sync_views(cx);
                if let Some(req) = state.update(cx, |s, _| s.request.take()) {
                    this.handle(req, window, cx);
                }
                cx.notify();
            }),
            cx.subscribe(&sidebar, |this, _, ev: &SidebarEvent, cx| match ev {
                SidebarEvent::Collapse => this.set_sidebar_hidden(true, cx),
            }),
            // A session on screen counts as seen only while the window has
            // the focus (the active tab is marked seen when you come back).
            cx.observe_window_activation(window, |this, window, cx| {
                let active = window.is_window_active();
                this.state.update(cx, |s, _| s.window_active = active);
            }),
            cx.observe_window_appearance(window, |this, window, cx| {
                if this.state.read(cx).config.theme == ThemePref::System {
                    theme::apply(ThemePref::System, Some(window), cx);
                    cx.notify();
                }
            }),
        ];
        // Agents stop and sessions are saved when the window closes or the
        // app quits; while agents or terminals run, the user is asked first.
        let this = cx.weak_entity();
        window.on_window_should_close(cx, move |_, cx| this.update(cx, |this, cx| this.may_close(false, cx)).unwrap_or(true));
        let st = state.clone();
        let quit = cx.on_app_quit(move |_, cx| {
            st.update(cx, |s, _| s.shutdown());
            async {}
        });
        let tick = cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(Duration::from_millis(400)).await;
                if this.update(cx, |this, cx| this.tick(cx)).is_err() {
                    break;
                }
            }
        });
        let history = cx.new(|_| if cfg!(test) { History::default() } else { History::load() });
        let status = cx.new(|cx| StatusBar::new(state.clone(), cx));
        // Automatic workspace cleanup: hourly, only once a rule is on.
        if !cfg!(test) {
            crate::overlays::cleanup::start_scheduler(state.clone(), cx);
        }
        // The user's look (named theme, accent, colours) before the first frame.
        crate::theme::set_look(&state.read(cx).prefs.look);
        crate::theme::apply(state.read(cx).config.theme, Some(window), cx);
        let mut subs = subs;
        subs.push(cx.subscribe_in(&status, window, |this, _, ev: &StatusEvent, window, cx| match ev {
            StatusEvent::OpenPorts => this.show_ports(&ShowPorts, window, cx),
        }));
        // CLI requests that need the window (open a file, the title) are
        // answered here, every quarter second.
        let poll = cx.spawn_in(window, async move |this, cx| {
            loop {
                // A request on the control socket is answered at once.
                for _ in 0..10 {
                    cx.background_executor().timer(Duration::from_millis(25)).await;
                    if cosmo_core::control_socket::take_wake() {
                        break;
                    }
                }
                if this.update_in(cx, |this, window, cx| this.poll(window, cx)).is_err() {
                    break;
                }
            }
        });
        poll.detach();
        let mut this = Self {
            state,
            focus_handle: cx.focus_handle(),
            sidebar,
            sidebar_hidden,
            agents: None,
            hub: None,
            project: None,
            git: None,
            terminal: None,
            tabs: None,
            overlay: None,
            inbox: false,
            needs: vec![],
            seen_items: HashSet::new(),
            seen_roots: vec![],
            shown_root: None,
            close_ask: None,
            remove_ask: None,
            quit_ask: None,
            quit_all_ask: false,
            close_confirmed: false,
            trust_queue: vec![],
            trust_asked: vec![],
            detect_gen: cosmo_core::providers::detect::generation(),
            toast_since: None,
            repo_offer: None,
            side_toggles: 0,
            side_closing: None,
            theme_fading: false,
            history,
            bell: None,
            status,
            control: if cfg!(test) { None } else { cosmo_core::control::Server::start().map_err(|e| cosmo_core::store::log_warn(&format!("cosmo CLI requests: {e:#}"))).ok() },
            held: vec![],
            crash: if cfg!(test) { None } else { crate::crash::pending() },
            onboarding: None,
            whats_new: None,
            title_override: None,
            last_title: String::new(),
            _tick: tick,
            _subs: subs,
        };
        this._subs.push(quit);
        cosmo_core::perf::phase("app fields");
        // Tabs: the global tab actions and pop-out windows act on this window.
        crate::places::tabs::register(&this.state, window, cx);
        // In-app updates; a ready one goes in place as the app quits.
        crate::updater::install(this.state.clone(), cx);
        this._subs.push(cx.on_app_quit(|_, cx| {
            crate::updater::on_quit(cx);
            async {}
        }));
        cosmo_core::perf::phase("tabs, updater");
        // A new install: the onboarding; after an update: its notes, once.
        if crate::overlays::onboarding::due(&this.state.read(cx).prefs) {
            this.show_onboarding(&crate::ShowOnboarding, window, cx);
        } else if let Some(n) = crate::updater::startup_notes() {
            this.open_whats_new(n.version, &n.notes, window, cx);
        }
        // A file path Ctrl/Cmd+clicked in a terminal opens in the code
        // viewer (file links).
        let me = cx.weak_entity();
        cx.set_global(crate::ui::terminal::FileOpener(std::rc::Rc::new(move |path, line, window, cx| {
            if me.update(cx, |this, cx| this.open_file(path, line, window, cx)).is_err() {
                crate::ui::system::open(path, cx);
            }
        })));
        // Task and session ids in terminals open their session (clickable
        // task ids): a run id, or the newest run of a task.
        let (known_state, open_state) = (this.state.downgrade(), this.state.downgrade());
        let run_for = |s: &AppState, id: &str| -> Option<String> {
            if s.runs.iter().any(|r| r.id == id) {
                return Some(id.to_string());
            }
            s.runs.iter().filter(|r| r.task_id.as_deref() == Some(id)).max_by_key(|r| r.started).map(|r| r.id.clone())
        };
        // Installed plugins: context, actions, link handlers, panes, events.
        crate::plugin_host::install(&this.state, cx);
        cx.set_global(crate::ui::terminal::SessionLinks {
            known: std::rc::Rc::new(move |id, cx| known_state.upgrade().is_some_and(|s| run_for(s.read(cx), id).is_some())),
            open: std::rc::Rc::new(move |id, _window, cx| {
                let Some(state) = open_state.upgrade() else { return };
                state.update(cx, |s, cx| {
                    if let Some(run) = run_for(s, id) {
                        s.selected_run = Some(run);
                        s.place = Place::Agents;
                        cx.notify();
                    }
                });
            }),
        });
        cosmo_core::perf::phase("onboarding, links, plugins");
        let (paths, active) = this.start_workspaces(initial, cx);
        for path in paths {
            this.request_open(path, cx);
        }
        cosmo_core::perf::phase("workspaces opened");
        if let Some(active) = active {
            this.state.update(cx, |s, _| s.activate(&active));
        }
        if this.has_ws(cx) {
            this.sync_views(cx);
            this.dev_start(window, cx);
        }
        cosmo_core::perf::phase("views");
        this.check_skill_updates(cx);
        // Config warnings: values that fell back to their defaults.
        let warnings = cosmo_core::config::take_warnings();
        if !warnings.is_empty() {
            this.state.update(cx, |s, _| s.toast(crate::i18n::tf("config.warnings", &[("list", &warnings.join("; "))]), true));
        }
        this
    }

    /// When this Cosmo ships newer skills than the agents on this computer
    /// have, say so ("update available" nudge); the update itself is
    /// reviewed and applied from Project › Skills.
    fn check_skill_updates(&mut self, cx: &mut Context<Self>) {
        if cfg!(test) {
            return;
        }
        let job = crate::ui::blocking(cx, cosmo_core::skill_places::global_updates);
        let state = self.state.clone();
        cx.spawn(async move |_, cx| {
            if let Some(n) = job.await
                && n > 0
            {
                state.update(cx, |s, cx| {
                    s.toast(t("skills.updates_available"), false);
                    cx.notify();
                });
            }
        })
        .detach();
    }

    /// The workspaces to open at start and the one to show: those open
    /// last time, plus the folder named on the command line, which comes to
    /// the front. Settings from before several workspaces reopen the last
    /// folder (the first recent one) as they did.
    fn start_workspaces(&self, initial: Option<PathBuf>, cx: &App) -> (Vec<PathBuf>, Option<PathBuf>) {
        let s = self.state.read(cx);
        let mut paths: Vec<PathBuf> = vec![];
        let mut active = None;
        if s.prefs.open_last {
            match &s.prefs.open_workspaces {
                Some(list) => paths = list.iter().filter(|p| p.is_dir()).cloned().collect(),
                None if initial.is_none() => paths.extend(s.config.recent.first().filter(|p| p.is_dir()).cloned()),
                None => {}
            }
            active = s.prefs.active_workspace.clone().filter(|a| paths.iter().any(|p| same_path(p, a)));
        }
        if let Some(i) = initial {
            if !paths.iter().any(|p| same_path(p, &i)) {
                paths.push(i.clone());
            }
            active = Some(i);
        }
        (paths, active)
    }

    /// The session view, once shown (headless UI tests).
    #[cfg(test)]
    pub fn agents_view(&self) -> Option<Entity<AgentsView>> {
        self.agents.clone()
    }

    /// The shared state (headless UI tests read and drive it).
    #[cfg(test)]
    pub fn state(&self) -> Entity<AppState> {
        self.state.clone()
    }

    /// Developer aid for screenshots: `COSMO_START_PAGE=plan|diagrams|git|…`,
    /// `COSMO_START_OVERLAY=palette|newtask|settings|inbox|crew|worktree|board|resources`
    /// (`COSMO_DEMO_PROMPT` prefills New task). Agents start only with
    /// `COSMO_START_RUN` (see [`CosmoApp::dev_start_runs`]).
    fn dev_start(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Ok(name) = std::env::var("COSMO_START_PAGE") {
            let place = match name.to_ascii_lowercase().as_str() {
                "agents" | "sessions" => Some(Place::Hub(HubTab::Sessions)),
                "tasks" => Some(Place::Hub(HubTab::Tasks)),
                "activity" => Some(Place::Hub(HubTab::Activity)),
                "crews" => Some(Place::Hub(HubTab::Crews)),
                "catalog" => Some(Place::Hub(HubTab::Catalog)),
                "session-history" | "sessions-history" => Some(Place::Hub(HubTab::History)),
                "usage" => Some(Place::Hub(HubTab::Usage)),
                "automations" => Some(Place::Hub(HubTab::Automations)),
                "plan" | "project" => Some(Place::Project(ProjectView::Plan)),
                "diagrams" => Some(Place::Project(ProjectView::Diagrams)),
                "screens" => Some(Place::Project(ProjectView::Screens)),
                "code" => Some(Place::Project(ProjectView::Code)),
                "manifest" => Some(Place::Project(ProjectView::Manifest)),
                "memory" => Some(Place::Project(ProjectView::Memory)),
                "skills" => Some(Place::Project(ProjectView::Skills)),
                "git" | "changes" => Some(Place::Git(GitView::Changes)),
                "history" => Some(Place::Git(GitView::History)),
                "pulls" => Some(Place::Git(GitView::Pulls)),
                "issues" => Some(Place::Git(GitView::Issues)),
                "ci" => Some(Place::Git(GitView::Ci)),
                "tabs" => Some(Place::Tabs),
                _ => None,
            };
            if let Some(place) = place {
                self.state.update(cx, |s, _| s.place = place);
            }
            // `terminal`: the first saved terminal (and its split panes).
            if name.eq_ignore_ascii_case("terminal") {
                self.state.update(cx, |s, _| {
                    s.selected_shell = s.shells.as_ref().and_then(|x| x.list().first()).map(|x| x.id().to_string());
                    if s.selected_shell.is_some() {
                        s.place = Place::Terminal;
                    }
                });
            }
        }
        if let Ok(name) = std::env::var("COSMO_START_OVERLAY") {
            let req = match name.to_ascii_lowercase().as_str() {
                "newtask" => Some(UiRequest::NewTask(std::env::var("COSMO_DEMO_PROMPT").unwrap_or_default())),
                "newsession" => Some(UiRequest::Launch(LaunchOpts { session: true, ..Default::default() })),
                "settings" => Some(UiRequest::Settings),
                "inbox" => Some(UiRequest::Inbox),
                "crew" => Some(UiRequest::Crew(None)),
                "worktree" => Some(UiRequest::NewWorktree),
                _ => None,
            };
            match req {
                Some(r) => self.handle(r, window, cx),
                None if name == "palette" => self.toggle_palette(&TogglePalette, window, cx),
                None if name == "board" => self.toggle_board(&crate::overlays::board::ToggleWorkspaceBoard, window, cx),
                None if name == "resources" => self.show_resources(&crate::overlays::resources::ShowResources, window, cx),
                None => {}
            }
        }
        self.dev_start_runs(cx);
    }

    /// Developer aid for end-to-end runs: `COSMO_START_RUN="task||task…"`
    /// starts one session per task with the default agent (or
    /// `COSMO_START_RUN_AGENT=<agent id>`, or the leader of
    /// `COSMO_START_RUN_CREW=<crew id>`), on the current branch unless
    /// `COSMO_START_RUN_PLACE=worktree`. It runs whatever Settings name as
    /// the agent's command.
    fn dev_start_runs(&mut self, cx: &mut Context<Self>) {
        let Ok(tasks) = std::env::var("COSMO_START_RUN") else { return };
        let agent = std::env::var("COSMO_START_RUN_AGENT").ok().and_then(|a| cosmo_core::orchestrator::agent_by_name(&a));
        let crew_id = std::env::var("COSMO_START_RUN_CREW").ok().filter(|c| !c.is_empty());
        let placement = if std::env::var("COSMO_START_RUN_PLACE").is_ok_and(|p| p == "worktree") {
            cosmo_core::tasks::Placement::Worktree
        } else {
            cosmo_core::tasks::Placement::Main
        };
        self.state.update(cx, |s, cx| {
            let crew = crew_id.as_ref().and_then(|id| s.ws.as_ref().and_then(|w| cosmo_core::crew::load(&w.store).into_iter().find(|c| &c.id == id)));
            for task in tasks.split("||").map(str::trim).filter(|t| !t.is_empty()) {
                let seat = match (&crew, agent) {
                    (Some(c), _) => c.leader.clone(),
                    (None, Some(a)) => cosmo_core::crew::Seat { agent: a, ..s.config.default_seat("agent") },
                    (None, None) => s.config.default_seat("agent"),
                };
                let title: String = task.lines().next().unwrap_or(task).chars().take(80).collect();
                s.start_run(cosmo_core::orchestrator::RunSpec {
                    title,
                    prompt: task.to_string(),
                    seat,
                    crew_id: crew.as_ref().map(|c| c.id.clone()),
                    task_id: None,
                    placement,
                    cwd: None,
                    parent: None,
                    is_leader: true,
                    plain: false,
                });
            }
            cx.notify();
        });
    }

    fn tick(&mut self, cx: &mut Context<Self>) {
        let detected = cosmo_core::providers::detect::generation();
        let fresh_detection = detected != self.detect_gen;
        self.detect_gen = detected;
        self.state.update(cx, |s, cx| {
            // Every open workspace: agents, terminals, watchers.
            let changed = s.tick();
            if changed || fresh_detection {
                s.changed();
                cx.notify();
            }
            crate::plugin_host::observe(s, cx);
        });
        self.collect_needs(cx);
        if let Some(since) = self.toast_since
            && since.elapsed() > Duration::from_secs(4)
        {
            self.toast_since = None;
            self.state.update(cx, |s, cx| {
                s.toast = None;
                cx.notify();
            });
        }
        self.collect_notices(cx);
        self.keep_awake(cx);
        self.mark_visited(cx);
        let before = self.needs.len();
        self.needs.retain(|n| n.at.elapsed() < n.ttl());
        if self.needs.len() != before {
            cx.notify();
        }
    }

    /// New open Inbox items of every open workspace become "needs you"
    /// toasts (when enabled).
    fn collect_needs(&mut self, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let list = s.open_list();
        let notify = s.prefs.notify;
        let categories = s.prefs.notices.clone();
        let mut to_history = vec![];
        let drawer_open = self.inbox;
        let several = list.len() > 1;
        let mut fresh = Vec::new();
        // Only what waits for the user: a question, an approval or a failure
        // (a report is news, not "needs you"; it stays in the Inbox).
        let needs = |k: InboxKind| matches!(k, InboxKind::Question | InboxKind::Approval | InboxKind::Error);
        // Not for the session on screen: its chat shows it (toasts are
        // only for panes outside the active tab).
        let on_screen = if s.place == Place::Agents { s.selected_run.clone() } else { None };
        let mut open: HashSet<String> = HashSet::new();
        let mut new_roots = vec![];
        for w in &list {
            open.extend(w.inbox.iter().filter(|i| i.state == InboxState::Open).map(|i| i.id.clone()));
            // Items already there when the workspace opened do not toast.
            if !self.seen_roots.iter().any(|r| same_path(r, w.root())) {
                new_roots.push(w.root().to_path_buf());
                self.seen_items.extend(w.inbox.iter().map(|i| i.id.clone()));
                continue;
            }
            for item in w.inbox.iter().filter(|i| i.state == InboxState::Open) {
                let shown = w.active && on_screen.is_some() && item.run_id == on_screen;
                // Per-category switches: failures, and what needs you.
                let wanted = if item.kind == InboxKind::Error { categories.errors } else { categories.needs_you };
                if self.seen_items.insert(item.id.clone()) && wanted && needs(item.kind) {
                    let run = item.run_id.as_deref().and_then(|id| w.run(id));
                    if run.is_some_and(|r| cosmo_core::worktree_meta::muted_at(&w.ws.store, &r.cwd)) {
                        continue;
                    }
                    {
                        let who = run.map(|r| r.agent.label().to_string()).unwrap_or_else(|| item.from.clone());
                        let kind = if item.kind == InboxKind::Error { crate::notices::NoticeKind::Failed } else { crate::notices::NoticeKind::NeedsYou };
                        let title = if item.kind == InboxKind::Error { item.title.clone() } else { tf("toast.needs_you", &[("agent", &who)]) };
                        to_history.push((kind, title, run.map(|r| r.title.clone()).unwrap_or_else(|| item.title.clone()), w.root().to_path_buf(), item.run_id.clone()));
                    }
                    if !notify || drawer_open || shown {
                        continue;
                    }
                    let who = run.map(|r| r.agent.label().to_string()).unwrap_or_else(|| item.from.clone());
                    // With several workspaces open the toast says which one.
                    let ws = if several { w.ws.name() } else { String::new() };
                    let sub = match run {
                        Some(r) => [ws, r.branch.clone().unwrap_or_default(), r.title.clone()],
                        None => [ws, String::new(), item.title.clone()],
                    };
                    let sub = sub.into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" \u{b7} ");
                    fresh.push(NeedToast { root: w.root().to_path_buf(), kind: ToastKind::Item, item_id: item.id.clone(), run_id: item.run_id.clone(), title: tf("toast.needs_you", &[("agent", &who)]), sub, at: Instant::now() });
                }
            }
        }
        // Closed workspaces open fresh next time.
        self.seen_roots.retain(|r| list.iter().any(|w| same_path(r, w.root())));
        self.seen_roots.extend(new_roots);
        if !to_history.is_empty() {
            self.history.update(cx, |h, cx| {
                for (kind, title, sub, root, run) in to_history {
                    h.push(kind, title, sub, Some(root), run);
                }
                cx.notify();
            });
        }
        // Answered items (and closed workspaces) drop their toast.
        let before = self.needs.len();
        self.needs.retain(|n| n.kind != ToastKind::Item || open.contains(&n.item_id));
        // The item's toast stands in for the session's own needs-you toast.
        self.needs.retain(|n| n.kind != ToastKind::NeedsYou || !fresh.iter().any(|f| f.run_id.is_some() && f.run_id == n.run_id));
        if !fresh.is_empty() || before != self.needs.len() {
            self.needs.extend(fresh);
            let n = self.needs.len();
            if n > 3 {
                self.needs.drain(..n - 3);
            }
            cx.notify();
        }
    }

    /// Sessions that started needing the user or finished a turn
    /// (`cosmo_core::attention::Notice`): a toast unless
    /// the session is on screen (when toasts are on), and its sound (when
    /// sounds are on). A toast goes when its session moved on: answered,
    /// opened or working again.
    fn collect_notices(&mut self, cx: &mut Context<Self>) {
        let incoming = self.state.update(cx, |s, _| std::mem::take(&mut s.notices));
        let now = Instant::now();
        self.held.extend(incoming.into_iter().map(|(root, n)| (root, n, now)));
        let s = self.state.read(cx);
        let (notify, sounds) = (s.prefs.notify, s.prefs.sound);
        let prefs = s.prefs.notices.clone();
        // Toast delay: a notice waits, then counts only if the
        // session is still in that state (no flicker toasts).
        let delay = Duration::from_millis(prefs.delay_ms);
        let (notices, wait): (Vec<_>, Vec<_>) = std::mem::take(&mut self.held).into_iter().partition(|(_, _, at)| at.elapsed() >= delay);
        self.held = wait;
        let list = s.open_list();
        let several = list.len() > 1;
        let mut fresh: Vec<NeedToast> = vec![];
        let mut ring = None;
        let mut to_history = vec![];
        for (root, n, _) in notices {
            let Some(w) = list.iter().find(|w| same_path(w.root(), &root)) else { continue };
            let Some(r) = w.run(&n.run_id) else { continue };
            let still = if n.kind == NoticeKind::NeedsYou { r.needs_you() } else { r.unseen || !n.toast() };
            if !delay.is_zero() && !still {
                continue;
            }
            // Per-category switches.
            if !(if n.kind == NoticeKind::NeedsYou { prefs.needs_you } else { prefs.finished }) {
                continue;
            }
            // A muted worktree: no toast, no sound (per-workspace mute).
            if cosmo_core::worktree_meta::muted_at(&w.ws.store, &r.cwd) {
                continue;
            }
            let needs = n.kind == NoticeKind::NeedsYou;
            // Per-agent sounds.
            if sounds && n.sound() && prefs.agent_plays(r.agent) {
                // One sound per tick; needing the user outranks finishing.
                ring = Some(if needs || ring == Some(Sound::Request) { Sound::Request } else { Sound::Done });
            }
            // An Inbox item's toast already says this session needs the user.
            let item_says_it = needs && self.needs.iter().chain(&fresh).any(|t| t.run_id.as_deref() == Some(r.id.as_str()));
            if n.toast() && !item_says_it {
                let (kind, key) = if needs { (crate::notices::NoticeKind::NeedsYou, "toast.needs_you") } else { (crate::notices::NoticeKind::Finished, "toast.finished") };
                to_history.push((kind, tf(key, &[("agent", r.agent.label())]), r.title.clone(), root.clone(), r.id.clone()));
            }
            if !notify || !n.toast() || item_says_it {
                continue;
            }
            // A newer notice of a session replaces its older toast.
            self.needs.retain(|t| t.kind == ToastKind::Item || t.run_id.as_deref() != Some(r.id.as_str()));
            fresh.retain(|t| t.run_id.as_deref() != Some(r.id.as_str()));
            let ws = if several { w.ws.name() } else { String::new() };
            let sub = [ws, r.branch.clone().unwrap_or_default(), r.title.clone()].into_iter().filter(|x| !x.is_empty()).collect::<Vec<_>>().join(" \u{b7} ");
            let (kind, key) = if needs { (ToastKind::NeedsYou, "toast.needs_you") } else { (ToastKind::Finished, "toast.finished") };
            fresh.push(NeedToast { root, kind, item_id: String::new(), run_id: Some(r.id.clone()), title: tf(key, &[("agent", r.agent.label())]), sub, at: Instant::now() });
        }
        if let Some(sound) = ring {
            crate::sound::play(sound, prefs.sound_file(sound == Sound::Request), prefs.volume);
        }
        let before = self.needs.len();
        self.needs.retain(|t| {
            let run = || list.iter().find(|w| same_path(w.root(), &t.root)).and_then(|w| w.run(t.run_id.as_deref()?));
            match t.kind {
                ToastKind::Item => true,
                ToastKind::NeedsYou => run().is_some_and(|r| r.needs_you()),
                ToastKind::Finished => run().is_some_and(|r| r.unseen),
            }
        });
        if !fresh.is_empty() || before != self.needs.len() {
            self.needs.extend(fresh);
            let n = self.needs.len();
            if n > 3 {
                self.needs.drain(..n - 3);
            }
            cx.notify();
        }
        if !to_history.is_empty() {
            self.history.update(cx, |h, cx| {
                for (kind, title, sub, root, run) in to_history {
                    h.push(kind, title, sub, Some(root), Some(run));
                }
                cx.notify();
            });
        }
    }

    /// Bring a toast's session to the front (a click on a toast
    /// focuses its pane).
    fn open_toast(&mut self, root: PathBuf, run: Option<String>, item: String, cx: &mut Context<Self>) {
        self.needs.retain(|n| !(n.root == root && ((!item.is_empty() && n.item_id == item) || (run.is_some() && n.run_id == run))));
        if let Some(id) = run.as_deref() {
            self.history.update(cx, |h, cx| {
                if h.visited(&root, id) {
                    cx.notify();
                }
            });
        }
        self.state.update(cx, |s, cx| {
            s.activate(&root);
            // An agent started by hand lives in its terminal.
            if let Some(r) = run.as_deref().filter(|r| s.shells.as_ref().is_some_and(|x| x.get(r).is_some())) {
                s.selected_shell = Some(r.to_string());
                s.place = Place::Terminal;
                cx.notify();
                return;
            }
            if let Some(r) = run {
                s.selected_run = Some(r);
            }
            s.place = Place::Agents;
            cx.notify();
        });
    }

    fn handle(&mut self, req: UiRequest, window: &mut Window, cx: &mut Context<Self>) {
        match req {
            UiRequest::NewTask(prefill) => self.open_launcher(LaunchOpts { prefill, ..Default::default() }, window, cx),
            UiRequest::Launch(opts) => self.open_launcher(opts, window, cx),
            UiRequest::Crew(id) => self.open_crew(id, window, cx),
            UiRequest::Settings => self.open_settings(&OpenSettings, window, cx),
            UiRequest::Inbox => {
                if !self.inbox {
                    self.toggle_inbox(&ToggleInbox, window, cx);
                }
            }
            UiRequest::NewWorktree => self.new_worktree(&NewWorktreeAction, window, cx),
            UiRequest::OpenPath(p) => self.request_open(p, cx),
            UiRequest::CloseWorkspace(root) => self.ask_close(root, cx),
            UiRequest::RemoveRun(root, id) => {
                self.remove_ask = Some((root, id));
                cx.notify();
            }
        }
    }

    // ---- workspace -------------------------------------------------------

    fn open_folder(&mut self, _: &OpenFolder, _window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: false, directories: true, multiple: false, prompt: Some(t("welcome.open").into()) });
        cx.spawn(async move |this, cx| {
            if let Ok(Ok(Some(paths))) = rx.await
                && let Some(path) = paths.into_iter().next()
            {
                let _ = this.update(cx, |this, cx| this.request_open(path, cx));
            }
        })
        .detach();
    }

    /// Open a folder as another workspace and bring it to the front (an
    /// open one just comes to the front).
    fn request_open(&mut self, path: PathBuf, cx: &mut Context<Self>) {
        let open = self.state.read(cx).order.iter().find(|r| same_path(r, &path) || std::fs::canonicalize(&path).is_ok_and(|c| same_path(r, &c))).cloned();
        if let Some(root) = open {
            self.state.update(cx, |s, cx| {
                s.activate(&root);
                cx.notify();
            });
            return;
        }
        match Workspace::open(&path) {
            Ok(ws) => match ws.lock() {
                Ok(lock) => {
                    let root = ws.root.clone();
                    self.state.update(cx, |s, cx| {
                        s.open_workspace(ws, lock);
                        cx.notify();
                    });
                    self.ask_trust(root, cx);
                }
                // One Cosmo per workspace: the other one keeps it.
                Err(pid) => self.state.update(cx, |s, cx| {
                    s.toast(tf("ws.locked", &[("name", &ws.name()), ("pid", &pid.to_string())]), true);
                    cx.notify();
                }),
            },
            Err(e) => self.state.update(cx, |s, cx| {
                s.toast(format!("{e}"), true);
                cx.notify();
            }),
        }
    }

    /// Ask "Trust …?" about a workspace just opened, once per start, unless
    /// it is trusted already. Asked when it brings commands of its own
    /// (`.cosmo/worktree.json` scripts, plugin hooks) or when agents' folder
    /// trust would be pre-answered there (Settings).
    fn ask_trust(&mut self, root: PathBuf, cx: &mut Context<Self>) {
        if self.trust_asked.iter().any(|r| same_path(r, &root)) || workspace_trust::is_trusted(&root) {
            return;
        }
        let s = self.state.read(cx);
        let code = s.open_list().iter().find(|w| same_path(w.root(), &root)).map(|w| w.ws.repo_code()).unwrap_or_default();
        if code.is_empty() && !s.config.trust_workspaces {
            return;
        }
        self.trust_asked.push(root.clone());
        // Sessions this Cosmo left running there come back once trusted.
        let to_resume = cosmo_core::config::live_runs::get(&root).len();
        self.trust_queue.push((root, code, to_resume));
        cx.notify();
    }

    /// The answer to "Trust …?" (the next one, if any, shows next).
    fn answer_trust(&mut self, root: &std::path::Path, trust: bool, cx: &mut Context<Self>) {
        self.trust_queue.retain(|(r, _, _)| !same_path(r, root));
        if trust {
            match workspace_trust::set_trusted(root, true) {
                Ok(()) => self.state.update(cx, |s, cx| {
                    s.resume_trusted(root);
                    cx.notify();
                }),
                Err(e) => self.state.update(cx, |s, _| s.toast(format!("{e:#}"), true)),
            }
        }
        cx.notify();
    }

    /// The "Trust …?" dialog: what the repository would run, and what
    /// trusting changes for agents (`cosmo.yaml` approval and agent
    /// folder trust).
    fn trust_dialog(&self, root: PathBuf, code: cosmo_core::workspace::RepoCode, to_resume: usize, window: &Window, cx: &Context<Self>) -> Option<AnyElement> {
        let s = self.state.read(cx);
        let list = s.open_list();
        let name = list.iter().find(|w| same_path(w.root(), &root))?.ws.name();
        // Commands as written (long ones cut, marked with …).
        let short = |c: &str| {
            let c = c.trim();
            if c.chars().count() > 300 { format!("{}…", c.chars().take(300).collect::<String>()) } else { c.to_string() }
        };
        let mut lines: Vec<String> = vec![];
        lines.extend(code.setup.iter().map(|c| tf("trust.setup", &[("cmd", &short(c))])));
        lines.extend(code.archive.iter().map(|c| tf("trust.archive", &[("cmd", &short(c))])));
        lines.extend(code.hooks.iter().map(|(id, ev, c)| tf("trust.hook", &[("plugin", id), ("event", ev), ("cmd", &short(c))])));
        const SHOWN: usize = 6;
        let more = lines.len().saturating_sub(SHOWN);
        lines.truncate(SHOWN);
        if more > 0 {
            lines.push(tf("trust.more", &[("n", &more.to_string())]));
        }
        let mut body = vec![];
        if !lines.is_empty() {
            body.push(tf("trust.body_scripts", &[("name", &name)]));
            body.push(lines.iter().map(|l| format!("  {l}")).collect::<Vec<_>>().join("\n"));
        }
        if s.config.trust_workspaces {
            body.push(t("trust.body_agents"));
        }
        if to_resume > 0 {
            body.push(tf("trust.body_resume", &[("n", &to_resume.to_string())]));
        }
        body.push(t("trust.body_only"));
        let (r1, r2) = (root.clone(), root);
        Some(
            confirm_dialog(
                Confirm { title: tf("trust.title", &[("name", &name)]), body: body.join("\n"), action: t("trust.action"), danger: false },
                cx.listener(move |this, _, _, cx| this.answer_trust(&r1, false, cx)),
                cx.listener(move |this, _, _, cx| this.answer_trust(&r2, true, cx)),
                window,
                cx,
            )
            .into_any_element(),
        )
    }

    /// The window is closing (`quit`: the app is quitting). While agents or
    /// terminals run, ask first and say no for now; otherwise stop
    /// everything and say yes.
    fn may_close(&mut self, quit: bool, cx: &mut Context<Self>) -> bool {
        if self.close_confirmed {
            return true;
        }
        // The background core keeps every running agent and terminal:
        // closing the window only detaches, nothing to ask.
        let kept = cosmo_core::term::background_attached() && cosmo_core::term::local_live_count() == 0;
        if self.state.read(cx).busy_all().any() && !kept {
            self.quit_ask = Some(quit);
            cx.notify();
            return false;
        }
        self.state.update(cx, |s, _| s.shutdown());
        true
    }

    fn quit(&mut self, _: &Quit, _window: &mut Window, cx: &mut Context<Self>) {
        if self.may_close(true, cx) {
            cx.quit();
        }
    }

    fn close_window(&mut self, _: &CloseWindow, window: &mut Window, cx: &mut Context<Self>) {
        if self.may_close(false, cx) {
            window.remove_window();
        }
    }

    /// The confirmed "Stop and quit": everything stops (running sessions
    /// come back when Cosmo opens again), then the app quits or the window
    /// closes.
    fn confirm_quit(&mut self, quit: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.quit_ask = None;
        self.close_confirmed = true;
        self.state.update(cx, |s, _| s.shutdown());
        if quit {
            cx.quit();
        } else {
            window.remove_window();
        }
    }

    /// "Quit Completely": asks first when anything runs.
    fn quit_completely(&mut self, _: &QuitCompletely, window: &mut Window, cx: &mut Context<Self>) {
        let running = self.state.read(cx).busy_all().any() || !cosmo_core::term::kept_sessions().iter().all(|s| s.exited.is_some());
        if running {
            self.quit_all_ask = true;
            cx.notify();
        } else {
            self.confirm_quit_completely(window, cx);
        }
    }

    /// Every agent and terminal stops, the background core too; then the
    /// app quits.
    fn confirm_quit_completely(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        self.quit_all_ask = false;
        self.close_confirmed = true;
        self.state.update(cx, |s, _| s.shutdown_completely());
        cx.quit();
    }

    fn quit_all_dialog(&self, window: &Window, cx: &Context<Self>) -> AnyElement {
        confirm_dialog(
            Confirm { title: t("quit.completely_title"), body: t("quit.completely_body"), action: t("quit.completely_action"), danger: true },
            cx.listener(|this, _, _, cx| {
                this.quit_all_ask = false;
                cx.notify();
            }),
            cx.listener(|this, _, window, cx| this.confirm_quit_completely(window, cx)),
            window,
            cx,
        )
        .into_any_element()
    }

    /// "Quit Cosmo?": what stops.
    fn quit_dialog(&self, quit: bool, window: &Window, cx: &Context<Self>) -> AnyElement {
        let busy = self.state.read(cx).busy_all();
        let (a, n) = (busy.agents.to_string(), busy.terminals.to_string());
        let body = match (busy.agents, busy.terminals) {
            (0, _) => tf("quit.body_terms", &[("terminals", &n)]),
            (_, 0) => tf("quit.body_agents", &[("agents", &a)]),
            _ => tf("quit.body_both", &[("agents", &a), ("terminals", &n)]),
        };
        confirm_dialog(
            Confirm { title: t("quit.title"), body, action: t("quit.action"), danger: true },
            cx.listener(|this, _, _, cx| {
                this.quit_ask = None;
                cx.notify();
            }),
            cx.listener(move |this, _, window, cx| this.confirm_quit(quit, window, cx)),
            window,
            cx,
        )
        .into_any_element()
    }

    /// The active workspace changed: the page views (made for the old one)
    /// go and are made again on demand; dialogs about it close.
    fn sync_views(&mut self, cx: &mut Context<Self>) {
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        if root == self.shown_root {
            return;
        }
        self.shown_root = root;
        self.agents = None;
        self.hub = None;
        self.project = None;
        self.git = None;
        self.terminal = None;
        self.tabs = None;
        self.overlay = None;
        self.repo_offer = None;
        if self.shown_root.is_none() {
            self.inbox = false;
        }
    }

    /// Close a workspace (`None`: the active one). When agents or terminals
    /// run there, ask first: closing stops them.
    fn ask_close(&mut self, root: Option<PathBuf>, cx: &mut Context<Self>) {
        let Some(root) = root.or_else(|| self.state.read(cx).ws.as_ref().map(|w| w.root.clone())) else { return };
        if self.state.read(cx).busy(&root).any() {
            self.close_ask = Some(root);
            cx.notify();
            return;
        }
        self.close_workspace(&root, cx);
    }

    /// The confirmed "Remove agent": stop it if it runs and drop it (and
    /// its crew members) from the list.
    fn remove_run(&mut self, root: &std::path::Path, id: &str, cx: &mut Context<Self>) {
        self.remove_ask = None;
        self.state.update(cx, |s, cx| {
            if s.remove_run(root, id) > 0 {
                s.toast(t("remove.done"), false);
            }
            cx.notify();
        });
    }

    /// The "Remove {agent}?" dialog: what stops, what is deleted, what stays.
    fn remove_dialog(&self, root: PathBuf, id: String, window: &Window, cx: &Context<Self>) -> Option<AnyElement> {
        let s = self.state.read(cx);
        let list = s.open_list();
        let runs = list.iter().find(|w| same_path(w.root(), &root))?.runs;
        let r = runs.iter().find(|r| r.id == id)?;
        let members = runs.iter().filter(|m| m.parent.as_deref() == Some(id.as_str())).count();
        let live = r.state.is_live() || runs.iter().any(|m| m.parent.as_deref() == Some(id.as_str()) && m.state.is_live());
        let mut body = vec![t(if live { "remove.body_live" } else { "remove.body" })];
        if members > 0 {
            body.push(tf("remove.body_crew", &[("n", &members.to_string())]));
        }
        body.push(t(if r.branch.is_some() { "remove.body_keep_branch" } else { "remove.body_keep" }));
        let c = Confirm { title: tf("remove.title", &[("name", &r.title)]), body: body.join(" "), action: t("remove.action"), danger: true };
        Some(
            confirm_dialog(
                c,
                cx.listener(|this, _, _, cx| {
                    this.remove_ask = None;
                    cx.notify();
                }),
                cx.listener(move |this, _, _, cx| this.remove_run(&root, &id, cx)),
                window,
                cx,
            )
            .into_any_element(),
        )
    }

    fn close_workspace(&mut self, root: &std::path::Path, cx: &mut Context<Self>) {
        self.close_ask = None;
        self.trust_queue.retain(|(r, _, _)| !same_path(r, root));
        self.state.update(cx, |s, cx| {
            s.close_workspace_at(root);
            cx.notify();
        });
        self.sync_views(cx);
    }

    // ---- overlays & commands ---------------------------------------------

    fn has_ws(&self, cx: &App) -> bool {
        self.state.read(cx).ws.is_some()
    }

    fn close_overlay(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.overlay = None;
        window.focus(&self.focus_handle, cx);
        cx.notify();
    }

    fn open_launcher(&mut self, opts: LaunchOpts, window: &mut Window, cx: &mut Context<Self>) {
        if !self.has_ws(cx) {
            return;
        }
        let l = cx.new(|cx| Launcher::new(self.state.clone(), opts, window, cx));
        self._subs.push(cx.subscribe_in(&l, window, |this, _, _: &LauncherEvent, window, cx| this.close_overlay(window, cx)));
        let h = l.read(cx).focus_target(cx);
        window.focus(&h, cx);
        self.overlay = Some(Overlay::Launcher(l));
        cx.notify();
    }

    fn new_task(&mut self, _: &NewTask, window: &mut Window, cx: &mut Context<Self>) {
        self.open_launcher(LaunchOpts::default(), window, cx);
    }

    fn new_session(&mut self, _: &NewSession, window: &mut Window, cx: &mut Context<Self>) {
        self.open_launcher(LaunchOpts { session: true, ..Default::default() }, window, cx);
    }

    fn new_terminal(&mut self, _: &NewTerminal, _window: &mut Window, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.open_shell(None);
            cx.notify();
        });
    }

    fn new_worktree(&mut self, _: &NewWorktreeAction, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ws) = self.state.read(cx).ws.clone() else { return };
        // A multi-repo project folder makes task folders.
        if !ws.is_git() && !cosmo_core::task_folders::is_multi_repo(&ws.root) {
            // Not the root of a repository (the sidebar's + used to do
            // nothing here): offer the repository the folder is in, or say
            // that worktrees need Git.
            match repo_above(&ws.root) {
                Some(repo) => self.repo_offer = Some(repo),
                None => self.state.update(cx, |s, cx| {
                    s.toast(t("wt.not_git"), true);
                    cx.notify();
                }),
            }
            cx.notify();
            return;
        }
        let v = cx.new(|cx| NewWorktree::new(self.state.clone(), window, cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &WorktreeEvent, window, cx| this.close_overlay(window, cx)));
        let h = v.read(cx).focus_target(cx);
        window.focus(&h, cx);
        self.overlay = Some(Overlay::Worktree(v));
        cx.notify();
    }

    fn open_crew(&mut self, id: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        if !self.has_ws(cx) {
            return;
        }
        let v = cx.new(|cx| CrewEditor::new(self.state.clone(), id, window, cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &CrewEvent, window, cx| this.close_overlay(window, cx)));
        let h = v.read(cx).focus_target(cx);
        window.focus(&h, cx);
        self.overlay = Some(Overlay::Crew(v));
        cx.notify();
    }

    fn open_settings(&mut self, _: &OpenSettings, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.overlay, Some(Overlay::Settings(_))) {
            self.close_overlay(window, cx);
            return;
        }
        let v = cx.new(|cx| SettingsModal::new(self.state.clone(), window, cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &SettingsEvent, window, cx| this.close_overlay(window, cx)));
        self.overlay = Some(Overlay::Settings(v));
        window.focus(&self.focus_handle, cx);
        cx.notify();
    }

    /// Keybinds help: every shortcut in an overlay (again: closes).
    fn show_keymap(&mut self, _: &ShowKeymap, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.overlay, Some(Overlay::Keymap(_))) {
            self.close_overlay(window, cx);
            return;
        }
        let v = cx.new(KeymapHelp::new);
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &KeymapEvent, window, cx| this.close_overlay(window, cx)));
        let h = v.read(cx).focus_target();
        window.focus(&h, cx);
        self.overlay = Some(Overlay::Keymap(v));
        cx.notify();
    }

    /// Open a session of an open workspace (it comes to the front).
    fn open_session(&mut self, root: &std::path::Path, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.activate(root);
            s.selected_run = Some(id);
            s.place = Place::Agents;
            cx.notify();
        });
    }

    /// Next / previous agent over every open workspace, most urgent
    /// first (needs you, failed, done unseen, working…): pressed again, it
    /// walks on from the session on screen.
    fn cycle_agent(&mut self, forward: bool, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let list: Vec<((PathBuf, String), cosmo_core::attention::Level)> = s
            .open_list()
            .iter()
            .flat_map(|w| w.runs.iter().map(|r| ((w.root().to_path_buf(), r.id.clone()), cosmo_core::attention::Level::of(r))))
            .collect();
        let current = s.ws.as_ref().zip(s.selected_run.as_ref()).filter(|_| s.place == Place::Agents).map(|(w, id)| (w.root.clone(), id.clone()));
        if let Some((root, id)) = cosmo_core::attention::cycle(&list, current.as_ref(), forward) {
            self.open_session(&root, id, cx);
        }
    }

    fn next_agent(&mut self, _: &NextAgent, _window: &mut Window, cx: &mut Context<Self>) {
        self.cycle_agent(true, cx);
    }

    fn previous_agent(&mut self, _: &PreviousAgent, _window: &mut Window, cx: &mut Context<Self>) {
        self.cycle_agent(false, cx);
    }

    /// Mod+1..9: the n-th open workspace of the sidebar comes to the front.
    fn select_workspace(&mut self, a: &SelectWorkspace, _window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = self.state.read(cx).order.get(a.0).cloned() else { return };
        self.state.update(cx, |s, cx| {
            s.activate(&root);
            cx.notify();
        });
    }

    /// Tab digits: the n-th session of the workspace on screen, in
    /// the order the sidebar shows them (its list order when the sidebar is
    /// hidden).
    fn select_session(&mut self, a: &SelectSession, _window: &mut Window, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let Some(root) = s.ws.as_ref().map(|w| w.root.clone()) else { return };
        let shown: Vec<String> = self.sidebar.read(cx).shown_sessions().into_iter().filter(|(r, _)| same_path(r, &root)).map(|(_, id)| id).collect();
        let ids = if shown.is_empty() || self.sidebar_hidden { s.runs.iter().map(|r| r.id.clone()).collect() } else { shown };
        if let Some(id) = ids.get(a.0).cloned() {
            self.open_session(&root, id, cx);
        }
    }

    fn toggle_inbox(&mut self, _: &ToggleInbox, window: &mut Window, cx: &mut Context<Self>) {
        if !self.has_ws(cx) {
            return;
        }
        self.inbox = !self.inbox;
        if self.inbox {
            self.needs.clear();
        } else {
            window.focus(&self.focus_handle, cx);
        }
        cx.notify();
    }

    fn toggle_changes(&mut self, _: &ToggleChanges, _window: &mut Window, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.prefs.changes_open = !s.prefs.changes_open;
            s.save_prefs();
            cx.notify();
        });
    }

    fn toggle_theme(&mut self, _: &ToggleTheme, window: &mut Window, cx: &mut Context<Self>) {
        let next = if pal(cx).dark { ThemePref::Light } else { ThemePref::Dark };
        self.state.update(cx, |s, _| {
            s.config.theme = next;
            s.save_config();
        });
        theme::apply(next, Some(window), cx);
        cx.notify();
    }

    /// Worktree Jump Palette (Ctrl+Shift+J / Cmd+J).
    fn toggle_jump(&mut self, _: &crate::shell::ToggleJump, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.overlay, Some(Overlay::Palette(_))) {
            self.close_overlay(window, cx);
            return;
        }
        let data = self.sidebar.read(cx).jump_data(cx);
        let palette = cx.new(|cx| Palette::jump(self.state.clone(), data, window, cx));
        self._subs.push(cx.subscribe_in(&palette, window, |this, _, ev: &PaletteEvent, window, cx| {
            this.close_overlay(window, cx);
            if let PaletteEvent::Pick(cmd) = ev {
                this.run_command(cmd.clone(), window, cx);
            }
        }));
        let handle = palette.read(cx).input_focus(cx);
        window.focus(&handle, cx);
        self.overlay = Some(Overlay::Palette(palette));
        cx.notify();
    }

    fn toggle_palette(&mut self, _: &TogglePalette, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.overlay, Some(Overlay::Palette(_))) {
            self.close_overlay(window, cx);
            return;
        }
        let palette = cx.new(|cx| Palette::new(self.state.clone(), window, cx));
        self._subs.push(cx.subscribe_in(&palette, window, |this, _, ev: &PaletteEvent, window, cx| {
            this.close_overlay(window, cx);
            if let PaletteEvent::Pick(cmd) = ev {
                this.run_command(cmd.clone(), window, cx);
            }
        }));
        let handle = palette.read(cx).input_focus(cx);
        window.focus(&handle, cx);
        self.overlay = Some(Overlay::Palette(palette));
        cx.notify();
    }

    fn run_command(&mut self, cmd: Command, window: &mut Window, cx: &mut Context<Self>) {
        match cmd {
            Command::NewTask => self.open_launcher(LaunchOpts::default(), window, cx),
            Command::NewSession => self.open_launcher(LaunchOpts { session: true, ..Default::default() }, window, cx),
            Command::NewWorktree => self.new_worktree(&NewWorktreeAction, window, cx),
            Command::NewTerminal => self.new_terminal(&NewTerminal, window, cx),
            Command::Shell(id) => self.state.update(cx, |s, cx| {
                s.selected_shell = Some(id);
                s.place = Place::Terminal;
                cx.notify();
            }),
            Command::NewCrew => self.open_crew(None, window, cx),
            Command::NewDiagram => {
                let project = self.project_view(cx);
                project.update(cx, |p, cx| p.new_diagram(window, cx));
            }
            Command::Run(id) => self.state.update(cx, |s, cx| {
                s.selected_run = Some(id);
                s.place = Place::Agents;
                cx.notify();
            }),
            Command::Go(place) => self.state.update(cx, |s, cx| {
                s.place = place;
                cx.notify();
            }),
            Command::Inbox => self.toggle_inbox(&ToggleInbox, window, cx),
            Command::Settings => self.open_settings(&OpenSettings, window, cx),
            Command::Keymap => self.show_keymap(&ShowKeymap, window, cx),
            Command::ToggleTheme => self.toggle_theme(&ToggleTheme, window, cx),
            Command::OpenFolder => self.open_folder(&OpenFolder, window, cx),
            Command::OpenRecent(path) | Command::Switch(path) => self.request_open(path, cx),
            Command::CloseWorkspace => self.ask_close(None, cx),
            Command::Jump(j) => {
                if crate::palette::run_jump(j, &self.state, cx) {
                    self.new_worktree(&NewWorktreeAction, window, cx);
                }
            }
            Command::Action(id) => {
                if let Some(e) = crate::keymap::entries().into_iter().find(|e| e.id == id) {
                    window.dispatch_action((e.action)(), cx);
                }
            }
            Command::RemoveRun(id) => {
                if let Some(root) = self.state.read(cx).ws.as_ref().map(|w| w.root.clone()) {
                    self.remove_ask = Some((root, id));
                    cx.notify();
                }
            }
            Command::PluginAction(id) => crate::plugin_host::invoke(&self.state, &id, "palette", None, cx),
            Command::PluginPane(plugin, entrypoint) => {
                if let Err(e) = crate::plugin_host::open_pane(&self.state, &plugin, &entrypoint, None, cx) {
                    self.state.update(cx, |s, cx| {
                        s.toast(format!("{e:#}"), true);
                        cx.notify();
                    });
                }
            }
        }
    }

    // ---- updates, What's new, onboarding -------------------------------------

    /// Onboarding, again from Settings or the palette.
    fn show_onboarding(&mut self, _: &crate::ShowOnboarding, window: &mut Window, cx: &mut Context<Self>) {
        if self.onboarding.is_some() {
            return;
        }
        self.overlay = None;
        let v = cx.new(|cx| crate::overlays::onboarding::OnboardingFlow::new(self.state.clone(), window, cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, ev: &crate::overlays::onboarding::OnboardingEvent, window, cx| {
            let crate::overlays::onboarding::OnboardingEvent::Done { open_folder } = ev;
            this.onboarding = None;
            window.focus(&this.focus_handle, cx);
            if *open_folder {
                this.open_folder(&OpenFolder, window, cx);
            }
            cx.notify();
        }));
        let h = v.read(cx).focus_target();
        window.focus(&h, cx);
        self.onboarding = Some(v);
        cx.notify();
    }

    fn open_whats_new(&mut self, version: String, notes: &str, window: &mut Window, cx: &mut Context<Self>) {
        let v = cx.new(|cx| crate::updater::WhatsNew::new(version, notes, cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &crate::updater::WhatsNewEvent, window, cx| {
            cosmo_core::update::notes_seen(&cosmo_core::config::AppConfig::dir());
            this.whats_new = None;
            window.focus(&this.focus_handle, cx);
            cx.notify();
        }));
        let h = v.read(cx).focus_target();
        window.focus(&h, cx);
        self.whats_new = Some(v);
        cx.notify();
    }

    /// "What's new": this version's notes (or the offered
    /// one's), else its release page.
    fn show_whats_new(&mut self, _: &crate::ShowWhatsNew, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(n) = crate::updater::current_notes() {
            self.open_whats_new(n.version, &n.notes, window, cx);
            return;
        }
        let offer = crate::updater::get(cx).and_then(|u| u.read(cx).offer.clone());
        match offer {
            Some(o) if !o.notes.trim().is_empty() => self.open_whats_new(o.version, &o.notes, window, cx),
            _ => cx.open_url(&format!("{}/tag/v{}", cosmo_core::update::releases_url(), cosmo_core::update::CURRENT)),
        }
    }

    fn check_for_updates(&mut self, _: &crate::CheckForUpdates, _window: &mut Window, cx: &mut Context<Self>) {
        if let Some(u) = crate::updater::get(cx) {
            u.update(cx, |u, cx| u.check(true, cx));
        }
    }

    /// "Restart to update": quit (asking first while agents run);
    /// the update goes in place and Cosmo opens again.
    fn restart_to_update(&mut self, _: &crate::RestartToUpdate, window: &mut Window, cx: &mut Context<Self>) {
        if !crate::updater::want_restart(cx) {
            self.state.update(cx, |s, cx| {
                s.toast(t("update.nothing_ready"), false);
                cx.notify();
            });
            return;
        }
        self.quit(&Quit, window, cx);
    }

    // ---- notifications, status, CLI requests ---------------------------------

    /// Bell: the notification history panel (again: closes).
    fn toggle_notifications(&mut self, _: &ToggleNotifications, window: &mut Window, cx: &mut Context<Self>) {
        if self.bell.take().is_some() {
            window.focus(&self.focus_handle, cx);
            cx.notify();
            return;
        }
        let v = cx.new(|cx| NoticePanel::new(self.history.clone(), cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, ev: &PanelEvent, window, cx| {
            if let PanelEvent::Jump(root, run) = ev {
                let (root, run) = (root.clone(), run.clone());
                if this.state.read(cx).is_open(&root) {
                    this.open_toast(root, run, String::new(), cx);
                }
            }
            this.bell = None;
            window.focus(&this.focus_handle, cx);
            cx.notify();
        }));
        let h = v.read(cx).focus_target();
        window.focus(&h, cx);
        self.bell = Some(v);
        cx.notify();
    }

    /// `open_notification_target`: the session behind the newest
    /// toast (else the newest unread notice) comes to the front.
    fn open_notification_target(&mut self, _: &OpenNotificationTarget, _window: &mut Window, cx: &mut Context<Self>) {
        if let Some(t) = self.needs.last() {
            let (root, run, item) = (t.root.clone(), t.run_id.clone(), t.item_id.clone());
            self.open_toast(root, run, item, cx);
            return;
        }
        let target = self.history.read(cx).latest_target().map(|e| (e.id.clone(), e.root.clone(), e.run_id.clone()));
        if let Some((id, Some(root), run)) = target
            && self.state.read(cx).is_open(&root)
        {
            self.history.update(cx, |h, _| h.set_unread(&id, false));
            self.open_toast(root, run, String::new(), cx);
        }
    }

    /// Reload-config: settings, shortcuts and look read again
    /// without touching agents or terminals. Returns the problems found.
    fn reload(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Vec<String> {
        let config = cosmo_core::config::AppConfig::load();
        let prefs = crate::prefs::UiPrefs::load();
        let mut warnings = cosmo_core::config::take_warnings();
        crate::bind_keys(cx);
        warnings.extend(crate::keymap::overrides().diagnostics.into_iter().filter(|d| d.severity == cosmo_core::keybindings::Severity::Error).map(|d| d.message));
        crate::theme::set_look(&prefs.look);
        let theme = config.theme;
        crate::i18n::apply(&config.locale);
        self.state.update(cx, |s, cx| {
            // What the app keeps while it runs (open workspaces, the sidebar) stays.
            let keep = (s.prefs.open_workspaces.clone(), s.prefs.active_workspace.clone(), s.prefs.sidebar.clone());
            s.prefs = prefs;
            (s.prefs.open_workspaces, s.prefs.active_workspace, s.prefs.sidebar) = keep;
            let recent = std::mem::take(&mut s.config.recent);
            s.config = config;
            if s.config.recent.is_empty() {
                s.config.recent = recent;
            }
            s.save_config();
            cx.notify();
        });
        crate::theme::apply(theme, Some(window), cx);
        crate::ui::motion::apply_reduce_motion(self.state.read(cx).prefs.reduce_motion, cx);
        cx.refresh_windows();
        warnings
    }

    fn reload_config(&mut self, _: &ReloadConfig, window: &mut Window, cx: &mut Context<Self>) {
        let warnings = self.reload(window, cx);
        self.state.update(cx, |s, cx| {
            if warnings.is_empty() {
                s.toast(t("config.reloaded"), false);
            } else {
                s.toast(tf("config.warnings", &[("list", &warnings.join("; "))]), true);
            }
            cx.notify();
        });
    }

    /// Workspace Board ("Toggle Workspace Board").
    fn toggle_board(&mut self, _: &crate::overlays::board::ToggleWorkspaceBoard, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.overlay, Some(Overlay::Board(_))) {
            self.close_overlay(window, cx);
            return;
        }
        let data = self.sidebar.read(cx).jump_data(cx);
        let v = cx.new(|cx| crate::overlays::board::WorkspaceBoard::new(self.state.clone(), data, window, cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &crate::overlays::board::BoardEvent, window, cx| this.close_overlay(window, cx)));
        let h = v.read(cx).focus_target();
        window.focus(&h, cx);
        self.overlay = Some(Overlay::Board(v));
        cx.notify();
    }

    /// Resource Manager.
    fn show_resources(&mut self, _: &crate::overlays::resources::ShowResources, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.overlay, Some(Overlay::Resources(_))) {
            self.close_overlay(window, cx);
            return;
        }
        let v = cx.new(|cx| crate::overlays::resources::ResourceManager::new(self.state.clone(), window, cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &crate::overlays::resources::ResourcesEvent, window, cx| this.close_overlay(window, cx)));
        let h = v.read(cx).focus_target();
        window.focus(&h, cx);
        self.overlay = Some(Overlay::Resources(v));
        cx.notify();
    }

    /// Mobile emulator pane.
    fn show_emulator(&mut self, _: &crate::overlays::emulator::ShowEmulator, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.overlay, Some(Overlay::Emulator(_))) {
            self.close_overlay(window, cx);
            return;
        }
        let v = cx.new(|cx| crate::overlays::emulator::EmulatorPane::new(self.state.clone(), cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &crate::overlays::emulator::EmulatorEvent, window, cx| this.close_overlay(window, cx)));
        let h = v.read(cx).focus_target();
        window.focus(&h, cx);
        self.overlay = Some(Overlay::Emulator(v));
        cx.notify();
    }

    /// Ports panel.
    fn show_ports(&mut self, _: &ShowPorts, window: &mut Window, cx: &mut Context<Self>) {
        if matches!(self.overlay, Some(Overlay::Ports(_))) {
            self.close_overlay(window, cx);
            return;
        }
        if !self.has_ws(cx) {
            return;
        }
        let v = cx.new(|cx| PortsPanel::new(self.status.clone(), self.state.clone(), cx));
        self._subs.push(cx.subscribe_in(&v, window, |this, _, _: &PortsEvent, window, cx| this.close_overlay(window, cx)));
        let h = v.read(cx).focus_target();
        window.focus(&h, cx);
        self.overlay = Some(Overlay::Ports(v));
        cx.notify();
    }

    /// Coffee toggle: keep the computer awake, or not.
    fn toggle_keep_awake(&mut self, _: &ToggleKeepAwake, _window: &mut Window, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.prefs.keep_awake = if s.prefs.keep_awake == cosmo_core::awake::KeepAwake::Off { cosmo_core::awake::KeepAwake::On } else { cosmo_core::awake::KeepAwake::Off };
            s.save_prefs();
            cx.notify();
        });
    }

    /// Hold the computer awake as Settings say (On, while an agent works, Off).
    fn keep_awake(&mut self, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let working = s.open_list().iter().any(|w| w.runs.iter().any(|r| r.state == cosmo_core::orchestrator::RunState::Working));
        let want = s.prefs.keep_awake.wanted(working);
        if want != cosmo_core::awake::held() {
            cosmo_core::awake::hold(want);
            self.status.update(cx, |_, cx| cx.notify());
        }
    }

    /// The session on screen in a focused window: its notices are read
    /// (cleared when the worktree is visited).
    fn mark_visited(&mut self, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        if !s.window_active || s.place != Place::Agents {
            return;
        }
        let Some((root, id)) = s.ws.as_ref().map(|w| w.root.clone()).zip(s.selected_run.clone()) else { return };
        if self.history.read(cx).entries.iter().any(|e| e.unread && e.run_id.as_deref() == Some(id.as_str())) {
            self.history.update(cx, |h, cx| {
                if h.visited(&root, &id) {
                    cx.notify();
                }
            });
        }
    }

    /// Custom command keybinding: `pane` commands run in a new
    /// terminal of the workspace, `shell` ones detached in its folder.
    fn run_custom_command(&mut self, a: &RunCustomCommand, _window: &mut Window, cx: &mut Context<Self>) {
        let Some(cmd) = crate::keymap::overrides().commands.get(a.0).cloned() else { return };
        // `type = "plugin_action"` keybinding.
        if cmd.plugin_action {
            crate::plugin_host::invoke(&self.state, &cmd.command, "keybinding", None, cx);
            return;
        }
        let Some(root) = self.state.read(cx).ws.as_ref().map(|w| w.root.clone()) else { return };
        if cmd.in_terminal {
            self.state.update(cx, |s, cx| {
                if let Some(id) = s.open_shell(None)
                    && let Some(t) = s.shells.as_ref().and_then(|x| x.get(&id)).and_then(|x| x.session.clone())
                {
                    t.paste(&cmd.command);
                    t.input(b"\r");
                }
                cx.notify();
            });
        } else {
            let res = cosmo_core::plugins::shell_command(&cmd.command).current_dir(&root).envs(cosmo_core::project_env::get(&root).vars).spawn();
            if let Err(e) = res {
                self.state.update(cx, |s, cx| {
                    s.toast(format!("{}: {e}", cmd.description), true);
                    cx.notify();
                });
            }
        }
    }

    /// Answer the CLI's requests and keep the window title current.
    fn poll(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.update_title(window, cx);
        let Some(server) = self.control.as_mut() else { return };
        let (order, active) = {
            let s = self.state.read(cx);
            (s.order.clone(), s.ws.as_ref().map(|w| w.root.clone()))
        };
        server.announce(&order, active.as_deref());
        let requests = server.take();
        for req in requests {
            // `cosmo computer …` / `cosmo emulator …` run on their own
            // threads; answers go out below once ready.
            if crate::computer_host::handles(&req.method) {
                if let (Some(resp), Some(server)) = (crate::computer_host::start(&req), &self.control) {
                    server.respond(&resp);
                }
                continue;
            }
            // `cosmo plugin …` requests need the window (plugin panes).
            if req.method.starts_with("plugin.") {
                let resp = match crate::plugin_host::answer(&self.state, &req, cx) {
                    Ok(v) => cosmo_core::control::Response::ok(&req.id, v),
                    Err(e) => cosmo_core::control::Response { id: req.id.clone(), result: None, error: Some(e) },
                };
                if let Some(server) = &self.control {
                    server.respond(&resp);
                }
                continue;
            }
            let reply = self.state.update(cx, |s, cx| {
                let r = crate::control_api::answer(s, &req);
                cx.notify();
                r
            });
            let resp = match reply {
                Ok(crate::control_api::Reply::Value(v)) => cosmo_core::control::Response::ok(&req.id, v),
                Ok(crate::control_api::Reply::App(action)) => match self.app_action(&req.id, action, window, cx) {
                    Some(r) => r,
                    None => continue,
                },
                Ok(crate::control_api::Reply::Later) => continue,
                Err(e) => cosmo_core::control::Response { id: req.id.clone(), result: None, error: Some(e) },
            };
            if let Some(server) = &self.control {
                server.respond(&resp);
            }
        }
        if let Some(server) = &self.control {
            for r in crate::computer_host::finished() {
                server.respond(&r);
            }
        }
        // Waits that finished, and events for `events.subscribe`.
        let want_events = self.control.as_ref().is_some_and(|c| c.has_subscribers());
        let (done, events) = self.state.update(cx, |s, _| crate::control_panes::tick(s, want_events));
        if let Some(server) = &self.control {
            for r in &done {
                server.respond(r);
            }
            for e in &events {
                server.emit(e);
            }
        }
    }

    /// A CLI request the window answers. `None`: answered later (a slow job).
    fn app_action(&mut self, id: &str, action: crate::control_api::AppAction, window: &mut Window, cx: &mut Context<Self>) -> Option<cosmo_core::control::Response> {
        use crate::control_api::AppAction;
        use cosmo_core::control::Response;
        Some(match action {
            AppAction::Notify { title, body, sound } => {
                // `notification show`: an in-app toast (and history).
                let text = match &body {
                    Some(b) => format!("{title}: {b}"),
                    None => title.clone(),
                };
                self.state.update(cx, |s, cx| {
                    s.toast(text, false);
                    cx.notify();
                });
                self.history.update(cx, |h, cx| {
                    h.push(crate::notices::NoticeKind::Info, title, body.unwrap_or_default(), None, None);
                    cx.notify();
                });
                let prefs = self.state.read(cx).prefs.notices.clone();
                match sound.as_str() {
                    "done" => crate::sound::play(Sound::Done, prefs.sound_file(false), prefs.volume),
                    "request" => crate::sound::play(Sound::Request, prefs.sound_file(true), prefs.volume),
                    _ => {}
                }
                Response::ok(id, serde_json::json!({}))
            }
            AppAction::Reload => {
                let warnings = self.reload(window, cx);
                Response::ok(id, serde_json::json!({ "warnings": warnings }))
            }
            AppAction::Title(title) => {
                self.title_override = title;
                self.update_title(window, cx);
                Response::ok(id, serde_json::json!({}))
            }
            AppAction::OpenFile { path, line, focus } => {
                if let Some(root) = self.state.read(cx).order.iter().find(|r| cosmo_core::git::inside(&path, r)).cloned() {
                    self.state.update(cx, |s, _| {
                        s.activate(&root);
                    });
                }
                // Called while this view is being updated: open directly (the
                // global FileOpener would update `CosmoApp` again and panic).
                self.open_file(&path, line, window, cx);
                if focus {
                    window.activate_window();
                }
                Response::ok(id, serde_json::json!({}))
            }
            AppAction::Ports { root, all } => {
                let id = id.to_string();
                let job = crate::ui::blocking(cx, move || {
                    let list = cosmo_core::ports::listeners();
                    if all { serde_json::to_value(list) } else { serde_json::to_value(cosmo_core::ports::attribute(list, &crate::status_bar::workspace_folders(&root))) }
                });
                cx.spawn(async move |this, cx| {
                    let v = job.await.and_then(Result::ok).unwrap_or_default();
                    let _ = this.update(cx, |this, _| {
                        if let Some(server) = &this.control {
                            server.respond(&Response::ok(&id, v));
                        }
                    });
                })
                .detach();
                return None;
            }
        })
    }

    /// Window title template (Settings › General), or the CLI's override.
    fn update_title(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let title = match &self.title_override {
            Some(t) => t.clone(),
            None => {
                let ws = s.ws.as_ref().map(|w| w.name()).unwrap_or_default();
                let run = s.current_run();
                let branch = run.and_then(|r| r.branch.clone()).unwrap_or_else(|| s.base.clone());
                let agent = run.map(|r| r.title.clone()).unwrap_or_default();
                let needs = s.open_list().iter().map(|w| w.runs.iter().filter(|r| r.needs_you()).count()).sum();
                crate::control_api::window_title(&s.prefs.window_title, &ws, &branch, &agent, needs)
            }
        };
        if title != self.last_title {
            window.set_window_title(&title);
            self.last_title = title;
        }
    }

    /// Crash report dialog: the last run crashed; copy the local
    /// report for a GitHub issue, or open its folder. Nothing is uploaded.
    fn crash_dialog(&self, path: PathBuf, text: String, cx: &Context<Self>) -> AnyElement {
        let p = pal(cx);
        let first = text.lines().find(|l| l.starts_with("panic:")).unwrap_or_default().to_string();
        overlay(cx)
            .child(div().id("crash-scrim").absolute().inset_0())
            .child(
                div().pt(px(140.)).child(
                    modal(cx)
                        .id("crash")
                        .w(px(520.))
                        .child(modal_header(
                            t("crash.title"),
                            Some(ico(IconName::TriangleAlert, 16., p.st_err).into_any_element()),
                            None,
                            icon_button_sized("crash-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                                crate::crash::dismiss();
                                this.crash = None;
                                cx.notify();
                            })),
                            cx,
                        ))
                        .child(col().px(px(20.)).py(px(14.)).gap(px(10.)).child(div().text_size(px(13.)).text_color(p.fg2).child(t("crash.body"))).child(code(first, cx)))
                        .child(modal_footer(
                            btn("crash-folder", t("crash.show_file"), Btn::Ghost, false, cx).on_click(move |_, _, cx| crate::ui::system::reveal(&path, cx)),
                            row()
                                .gap(px(8.))
                                .child(btn("crash-dismiss", t("crash.dismiss"), Btn::Secondary, false, cx).on_click(cx.listener(|this, _, _, cx| {
                                    crate::crash::dismiss();
                                    this.crash = None;
                                    cx.notify();
                                })))
                                .child(btn("crash-copy", t("crash.copy"), Btn::Primary, false, cx).on_click(cx.listener(move |this, _, _, cx| {
                                    cx.write_to_clipboard(ClipboardItem::new_string(text.clone()));
                                    this.state.update(cx, |s, cx| {
                                        s.toast(t("crash.copied"), false);
                                        cx.notify();
                                    });
                                }))),
                            cx,
                        )),
                ),
            )
            .into_any_element()
    }

    // ---- places ------------------------------------------------------------

    /// A file a terminal link named: in the code viewer at its line when it
    /// is in the workspace on screen, else in the system's app.
    fn open_file(&mut self, path: &std::path::Path, line: Option<u32>, window: &mut Window, cx: &mut Context<Self>) {
        let root = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let full = path.canonicalize().map(|p| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\"))).unwrap_or_else(|_| path.to_path_buf());
        let rel = root.and_then(|r| full.strip_prefix(&r).ok().map(|p| p.to_string_lossy().replace('\\', "/")));
        match rel.filter(|r| !r.is_empty() && full.is_file()) {
            Some(rel) => {
                let project = self.project_view(cx);
                project.update(cx, |p, cx| p.open_code(rel, line, window, cx));
                self.state.update(cx, |s, cx| {
                    s.place = Place::Project(ProjectView::Code);
                    cx.notify();
                });
            }
            None => crate::ui::system::open(path, cx),
        }
    }

    fn project_view(&mut self, cx: &mut Context<Self>) -> Entity<ProjectPlace> {
        if let Some(p) = &self.project {
            return p.clone();
        }
        let p = cx.new(|cx| ProjectPlace::new(self.state.clone(), cx));
        self.project = Some(p.clone());
        p
    }

    fn place_view(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyView {
        self.sync_views(cx);
        match self.state.read(cx).place {
            Place::Agents => {
                let s = self.state.clone();
                self.agents.get_or_insert_with(|| cx.new(|cx| AgentsView::new(s, window, cx))).clone().into()
            }
            Place::Hub(_) => {
                let s = self.state.clone();
                self.hub.get_or_insert_with(|| cx.new(|cx| AgentsPlace::new(s, cx))).clone().into()
            }
            Place::Project(_) => self.project_view(cx).into(),
            Place::Git(_) => {
                let s = self.state.clone();
                self.git.get_or_insert_with(|| cx.new(|cx| GitPlace::new(s, window, cx))).clone().into()
            }
            Place::Terminal => {
                let s = self.state.clone();
                self.terminal.get_or_insert_with(|| cx.new(|cx| TerminalPlace::new(s, cx))).clone().into()
            }
            Place::Tabs => {
                let s = self.state.clone();
                let root = s.read(cx).ws.as_ref().map(|w| w.root.clone()).unwrap_or_default();
                self.tabs.get_or_insert_with(|| cx.new(|cx| crate::places::tabs::TabsPlace::new(s, root.clone(), root, false, cx))).clone().into()
            }
        }
    }

    fn crumbs(&self, cx: &App) -> Vec<String> {
        let s = self.state.read(cx);
        let ws = s.ws.as_ref().map(|w| w.name()).unwrap_or_default();
        match s.place {
            Place::Agents => match s.current_run() {
                Some(r) => vec![ws, r.branch.clone().unwrap_or_else(|| s.base.clone()).trim().to_string()].into_iter().filter(|x| !x.is_empty()).collect(),
                None => vec![ws],
            },
            Place::Hub(_) => vec![ws, t("nav.agents")],
            Place::Project(v) => vec![ws, t(v.key())],
            Place::Terminal => {
                let name = s.selected_shell.as_deref().and_then(|id| s.shells.as_ref()?.get(id)).map(|x| crate::places::terminal::shell_name(&x.entry));
                vec![ws].into_iter().chain(name).collect()
            }
            Place::Tabs => vec![ws, t("tabs.title")],
            Place::Git(v) => vec![
                ws,
                t(match v {
                    GitView::Changes => "changes.title",
                    GitView::History => "git.history",
                    GitView::Pulls => "git.pulls",
                    GitView::Issues => "git.issues",
                    GitView::Ci => "git.ci",
                }),
            ],
        }
    }

    // ---- rendering ---------------------------------------------------------

    fn welcome(&self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let recent = self.state.read(cx).config.recent.clone();
        col()
            .size_full()
            .bg(p.backdrop)
            .child(row().id("welcome-strip").h(px(40.)).flex_none().child(div().flex_1().h_full().window_control_area(WindowControlArea::Drag)).child(div().pr(px(8.)).child(window_controls(window, cx))))
            .child(
                col()
                    .flex_1()
                    .items_center()
                    .justify_center()
                    .gap(px(24.))
                    .pb(px(40.))
                    .child(logo(48., cx))
                    .child(btn("open-folder", t("welcome.open"), Btn::Primary, false, cx).child(div().text_size(px(11.)).opacity(0.75).child("Ctrl O")).on_click(cx.listener(|this, _, window, cx| this.open_folder(&OpenFolder, window, cx))))
                    .when(!recent.is_empty(), |d| {
                        d.child(
                            col()
                                .w(px(440.))
                                .gap(px(1.))
                                .child(div().px(px(10.)).pb(px(4.)).child(section_label(t("welcome.recent"), cx)))
                                .children(recent.into_iter().enumerate().map(|(i, path)| {
                                    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                                    let full = path.display().to_string();
                                    clickable(("recent", i), false, cx)
                                        .h(px(36.))
                                        .px(px(10.))
                                        .flex()
                                        .flex_row()
                                        .items_center()
                                        .gap(px(10.))
                                        .child(ico(IconName::Folder, 14., p.fg3))
                                        .child(div().text_size(px(13.)).text_color(p.fg).child(name))
                                        .child(div().flex_1().text_size(px(12.)).text_color(p.fg3).truncate().child(full))
                                        .on_click(cx.listener(move |this, _, _, cx| this.request_open(path.clone(), cx)))
                                })),
                        )
                    }),
            )
            .into_any_element()
    }

    /// Hide or show the sidebar (remembered). It slides: its
    /// column narrows to nothing or widens back while the page beside it
    /// follows.
    fn set_sidebar_hidden(&mut self, hidden: bool, cx: &mut Context<Self>) {
        if self.sidebar_hidden == hidden {
            return;
        }
        self.sidebar_hidden = hidden;
        self.side_toggles += 1;
        self.side_closing = hidden.then_some(self.side_toggles);
        if hidden {
            let key = self.side_toggles;
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(std::time::Duration::from_millis(motion::SLOW + 40)).await;
                let _ = this.update(cx, |this, cx| {
                    if this.side_closing == Some(key) {
                        this.side_closing = None;
                        cx.notify();
                    }
                });
            })
            .detach();
        }
        self.state.update(cx, |s, _| {
            s.prefs.sidebar.hidden = hidden;
            s.save_prefs();
        });
        cx.notify();
    }

    /// The sidebar's column: its width runs from 0 to the sidebar's width
    /// (shown) or back (hidden), with the sidebar clipped at its own width
    /// so its rows do not reflow; none once hidden, and still at start.
    fn sidebar_element(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.sidebar_hidden && self.side_closing.is_none() {
            return None;
        }
        let column = div().h_full().flex_none().overflow_hidden().child(self.sidebar.clone());
        if self.side_toggles == 0 {
            return Some(column.into_any_element());
        }
        // Narrowed all the way, the column is the 8 px gap the page keeps
        // at its left while the sidebar is hidden, so nothing jumps.
        let width = self.sidebar.read(cx).width(cx);
        let opening = !self.sidebar_hidden;
        Some(
            column
                .with_animation(("side-slide", self.side_toggles as usize), motion::animation(motion::SLOW), move |el, v| {
                    let shown = if opening { v } else { 1.0 - v };
                    el.w(px(8. + (width - 8.).max(0.) * shown)).opacity(shown.clamp(0.0, 1.0))
                })
                .into_any_element(),
        )
    }

    fn strip(&self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        // Open items of every workspace, not only the one on screen.
        let count = self.state.read(cx).inbox_total();
        row()
            .id("strip")
            .h(px(40.))
            .flex_none()
            .gap(px(8.))
            // Only the empty part drags the window (like the title bar): on Windows a drag area
            // is the OS caption, which takes the click before any button inside it sees it.
            .when(self.sidebar_hidden, |d| {
                // Fades in where the sidebar was.
                d.child(motion::enter(
                    row()
                        .flex_none()
                        .gap(px(8.))
                        .child(div().pl(px(8.)).child(logo(24., cx)))
                        .child(icon_button_sized("show-side", IconName::PanelLeft, t("sidebar.show"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.set_sidebar_hidden(false, cx)))),
                    "strip-side-in",
                    -8.,
                    0.,
                    motion::BASE,
                ))
            })
            .child(div().id("strip-drag").flex_1().min_w_0().h_full().flex().items_center().window_control_area(WindowControlArea::Drag).child(breadcrumb(self.crumbs(cx), cx)))
            .child(crate::notices::bell(self.history.read(cx).unread(), self.bell.is_some(), cx).on_click(cx.listener(|this, _, window, cx| this.toggle_notifications(&ToggleNotifications, window, cx))))
            .child(inbox_button(count, self.inbox, cx).on_click(cx.listener(|this, _, window, cx| this.toggle_inbox(&ToggleInbox, window, cx))))
            .child(window_controls(window, cx))
            .into_any_element()
    }

    /// The toasts over the page (`ui/surfaces/toasts.js`): sessions that
    /// need the user or finished out of sight, and the one plain notice.
    fn toasts(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        // Always placed (it draws nothing without toasts), so its script
        // view is made once rather than for every toast.
        let simple = self.state.read(cx).toast.clone();
        let position = match self.state.read(cx).prefs.notices.position {
            crate::prefs::ToastPosition::TopLeft => "top_left",
            crate::prefs::ToastPosition::TopRight => "top_right",
            crate::prefs::ToastPosition::BottomLeft => "bottom_left",
            crate::prefs::ToastPosition::BottomRight => "bottom_right",
        };
        let needs: Vec<serde_json::Value> = self
            .needs
            .iter()
            .map(|n| {
                serde_json::json!({
                    "key": format!("{}-{}", n.item_id, n.run_id.as_deref().unwrap_or_default()),
                    "title": n.title,
                    "sub": n.sub,
                    "status": if n.kind == ToastKind::Finished { "unseen" } else { "waiting" },
                })
            })
            .collect();
        let simple = simple.map(|(text, error)| serde_json::json!({ "key": format!("{error}-{text}"), "text": text.to_string(), "error": error }));
        let targets: Vec<(PathBuf, Option<String>, String)> = self.needs.iter().map(|n| (n.root.clone(), n.run_id.clone(), n.item_id.clone())).collect();
        let me = cx.entity().downgrade();
        Some(
            crate::jsui::surface("toasts", "toasts")
                .props(serde_json::json!({ "position": position, "needs": needs, "simple": simple }))
                .on("open", move |p, _, cx| {
                    let Some((root, run, item)) = p.get("index").and_then(|i| i.as_u64()).and_then(|i| targets.get(i as usize)).cloned() else { return };
                    let _ = me.update(cx, |this, cx| this.open_toast(root, run, item, cx));
                })
                .into_any_element(),
        )
    }
}

impl Focusable for CosmoApp {
    fn focus_handle(&self, _: &App) -> FocusHandle {
        self.focus_handle.clone()
    }
}

impl Render for CosmoApp {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // A theme change fades: every frame until it ends, then once more
        // so the component theme lands on the new colours exactly.
        let fading = theme::fading();
        if fading || self.theme_fading {
            theme::sync_component_theme(cx);
        }
        if fading {
            window.request_animation_frame();
        }
        self.theme_fading = fading;
        // Native web views (the screens canvas) are drawn above everything:
        // they show only while their page is on screen with nothing over it.
        let web_ok = matches!(self.state.read(cx).place, Place::Project(ProjectView::Screens))
            && self.overlay.is_none()
            && !self.inbox
            && self.bell.is_none()
            && self.repo_offer.is_none()
            && self.crash.is_none()
            && self.onboarding.is_none()
            && !self.quit_all_ask;
        crate::ui::webview::begin_frame(web_ok, cx);
        let p = pal(cx);
        let has_ws = self.has_ws(cx);
        let body: AnyElement = if has_ws {
            let view = self.place_view(window, cx);
            // A page switch fades the new page in, rising 6 px (not the
            // session page, which animates its chat itself, nor a terminal).
            let view: AnyElement = match place_motion_key(self.state.read(cx).place) {
                Some(key) => motion::enter(div().size_full().child(view), key, 0., 6., motion::BASE).into_any_element(),
                None => view.into_any_element(),
            };
            let strip = self.strip(window, cx);
            let toasts = self.toasts(cx);
            let sheet = div()
                .id("sheet")
                .flex_1()
                .min_h_0()
                .relative()
                .bg(p.sheet)
                .rounded(px(12.))
                .shadow(p.sheet_shadow())
                .overflow_hidden()
                .child(view)
                .children(toasts);
            // The Inbox slides in from the right edge.
            let show_status = self.state.read(cx).prefs.status_bar;
            let bell_panel = self.bell.clone().map(|b| div().absolute().top(px(44.)).right(px(56.)).child(motion::enter(div().child(b), "bell-in", 0., -6., motion::BASE)));
            let me = cx.entity().downgrade();
            let drawer = self.inbox.then(|| {
                div().absolute().top(px(40.)).right(px(8.)).bottom(px(8.)).child(crate::jsui::surface("inbox", "inbox").on("close", move |_, window, cx| {
                    let _ = me.update(cx, |this, cx| {
                        this.inbox = false;
                        // The drawer (and its focused reply field) is gone: give
                        // the app the focus back, or no shortcut works until a click.
                        window.focus(&this.focus_handle, cx);
                        cx.notify();
                    });
                }))
            });
            let sidebar = self.sidebar_element(cx);
            row()
                .size_full()
                .children(sidebar)
                .child(col().flex_1().min_w_0().h_full().pr(px(8.)).pb(px(8.)).when(self.sidebar_hidden && self.side_closing.is_none(), |d| d.pl(px(8.))).child(strip).child(sheet).when(show_status, |d| d.child(self.status.clone())))
                .children(drawer)
                .children(bell_panel)
                .into_any_element()
        } else {
            self.welcome(window, cx)
        };
        let viewport_h = f32::from(window.viewport_size().height);
        let overlay = self.overlay.as_ref().map(|o| {
            let (view, top, kind): (AnyView, f32, &'static str) = match o {
                Overlay::Palette(v) => (v.clone().into(), 96., "palette"),
                Overlay::Launcher(v) => (v.clone().into(), 112., "launcher"),
                Overlay::Settings(v) => (v.clone().into(), 120., "settings"),
                Overlay::Crew(v) => (v.clone().into(), 120., "crew"),
                Overlay::Worktree(v) => (v.clone().into(), 140., "worktree"),
                Overlay::Keymap(v) => (v.clone().into(), 120., "keymap"),
                Overlay::Ports(v) => (v.clone().into(), 120., "ports"),
                Overlay::Board(v) => (v.clone().into(), 72., "board"),
                Overlay::Resources(v) => (v.clone().into(), 96., "resources"),
                Overlay::Emulator(v) => (v.clone().into(), 72., "emulator"),
            };
            // The scrim fades in; the dialog fades in, settling 8 px down.
            let layer = overlay(cx)
                // A click outside closes a dialog, except Settings: it stays
                // until its close button or Escape (a missed resize drag or
                // a stray click must not throw away what is being set).
                .child(div().id("scrim").debug_selector(|| "scrim".into()).absolute().inset_0().when(kind != "settings", |d| d.on_click(cx.listener(|this, _, window, cx| this.close_overlay(window, cx)))))
                // A short window: the dialog moves up and shrinks to fit
                // (its own list scrolls) instead of running off the bottom.
                .child(motion::enter(
                    div().flex().flex_col().pt(px(top.min(((viewport_h - 560.) / 2.).max(24.)))).pb(px(16.)).max_h(px(viewport_h)).child(view),
                    SharedString::from(format!("overlay-in-{kind}")),
                    0.,
                    8.,
                    motion::SLOW,
                ));
            motion::fade_in(layer, SharedString::from(format!("scrim-in-{kind}")), motion::QUICK)
        });
        // Floating terminal (Ctrl+Alt+A), under the dialogs.
        let floating = crate::ui::floating_terminal::render(window, cx);
        // An agent's sign-in, above every dialog (Settings opens it).
        let login = crate::overlays::agent_login::render(window, cx);
        let repo_offer = self.repo_offer.clone().map(|repo| {
            let name = repo.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| repo.display().to_string());
            let folder = self.state.read(cx).ws.as_ref().map(|w| w.name()).unwrap_or_default();
            confirm_dialog(
                Confirm {
                    title: t("wt.in_repo_title"),
                    body: tf("wt.in_repo_body", &[("folder", &folder), ("repo", &name)]),
                    action: tf("wt.open_repo", &[("repo", &name)]),
                    danger: false,
                },
                cx.listener(|this, _, _, cx| {
                    this.repo_offer = None;
                    cx.notify();
                }),
                cx.listener(move |this, _, _, cx| {
                    this.repo_offer = None;
                    this.request_open(repo.clone(), cx);
                }),
                window,
                cx,
            )
        });
        let close_ask = self.close_ask.clone().map(|root| {
            let s = self.state.read(cx);
            let busy = s.busy(&root);
            let name = root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| root.display().to_string());
            let body = match (busy.agents, busy.terminals) {
                (0, t) => tf("ws.close_body_terms", &[("name", &name), ("terminals", &t.to_string())]),
                (a, 0) => tf("ws.close_body_agents", &[("name", &name), ("agents", &a.to_string())]),
                (a, t) => tf("ws.close_body_both", &[("name", &name), ("agents", &a.to_string()), ("terminals", &t.to_string())]),
            };
            confirm_dialog(
                Confirm { title: tf("ws.close_title", &[("name", &name)]), body, action: t("ws.close_stop"), danger: true },
                cx.listener(|this, _, _, cx| {
                    this.close_ask = None;
                    cx.notify();
                }),
                cx.listener(move |this, _, _, cx| this.close_workspace(&root, cx)),
                window,
                cx,
            )
        });
        let remove_ask = self.remove_ask.clone().and_then(|(root, id)| self.remove_dialog(root, id, window, cx));
        let trust_ask = self.trust_queue.first().cloned().and_then(|(root, code, n)| self.trust_dialog(root, code, n, window, cx));
        let quit_ask = self.quit_ask.map(|quit| self.quit_dialog(quit, window, cx));
        let quit_all_ask = self.quit_all_ask.then(|| self.quit_all_dialog(window, cx));
        let crash_ask = self.crash.clone().map(|(path, text)| self.crash_dialog(path, text, cx));
        div()
            .id("cosmo-root")
            .track_focus(&self.focus_handle)
            .key_context("Cosmo")
            // Escape closes Settings wherever the focus is (a click outside
            // no longer closes it, and leaves the focus outside it).
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                if ev.keystroke.key == "escape" && matches!(this.overlay, Some(Overlay::Settings(_))) && !crate::overlays::agent_login::shown(cx) {
                    this.close_overlay(window, cx);
                }
            }))
            .on_action(cx.listener(Self::toggle_palette))
            .on_action(cx.listener(Self::toggle_jump))
            .on_action(cx.listener(|this, _: &crate::shell::DeleteHoveredWorktree, _, cx| this.sidebar.update(cx, |s, cx| s.delete_hovered(cx))))
            .on_action(cx.listener(Self::toggle_theme))
            .on_action(cx.listener(Self::open_folder))
            .on_action(cx.listener(Self::new_task))
            .on_action(cx.listener(Self::new_session))
            .on_action(cx.listener(Self::new_worktree))
            .on_action(cx.listener(Self::new_terminal))
            .on_action(cx.listener(Self::open_settings))
            .on_action(cx.listener(Self::toggle_inbox))
            .on_action(cx.listener(Self::toggle_changes))
            .on_action(cx.listener(Self::quit))
            .on_action(cx.listener(Self::close_window))
            .on_action(cx.listener(Self::show_keymap))
            .on_action(cx.listener(Self::next_agent))
            .on_action(cx.listener(Self::previous_agent))
            .on_action(cx.listener(Self::select_workspace))
            .on_action(cx.listener(Self::select_session))
            .on_action(cx.listener(Self::toggle_notifications))
            .on_action(cx.listener(Self::open_notification_target))
            .on_action(cx.listener(Self::reload_config))
            .on_action(cx.listener(Self::show_ports))
            .on_action(cx.listener(Self::toggle_board))
            .on_action(cx.listener(Self::show_resources))
            .on_action(cx.listener(Self::show_emulator))
            .on_action(cx.listener(Self::toggle_keep_awake))
            .on_action(cx.listener(Self::quit_completely))
            .on_action(cx.listener(Self::run_custom_command))
            .on_action(cx.listener(Self::show_onboarding))
            .on_action(cx.listener(Self::show_whats_new))
            .on_action(cx.listener(Self::check_for_updates))
            .on_action(cx.listener(Self::restart_to_update))
            .on_action(cx.listener(|_, _: &crate::MinimizeWindow, window, _| window.minimize_window()))
            // Quick Open (Ctrl+P) and Search in files (Ctrl+Shift+F)
            // open the Code place when focus is elsewhere.
            .on_action(cx.listener(|this, _: &crate::editor::QuickOpen, window, cx| {
                let p = this.project_view(cx);
                p.update(cx, |p, cx| p.quick_open(window, cx));
            }))
            .on_action(cx.listener(|this, _: &crate::editor::FindInFiles, window, cx| {
                let p = this.project_view(cx);
                p.update(cx, |p, cx| p.find_in_files(window, cx));
            }))
            .relative()
            .size_full()
            .bg(p.backdrop)
            .text_color(p.fg)
            .font_family(crate::fonts::UI)
            .text_size(px(13.))
            .line_height(px(20.))
            .child(body)
            .children(floating)
            .children(overlay)
            .children(repo_offer)
            .children(close_ask)
            .children(remove_ask)
            .children(trust_ask)
            .children(quit_ask)
            .children(quit_all_ask)
            .children(crash_ask)
            .children(login)
            .children(self.whats_new.clone().map(|v| crate::ui::overlay(cx).child(div().id("whats-new-scrim").absolute().inset_0()).child(div().pt(px(110.)).child(v))))
            .children(self.onboarding.clone())
            // Feature tips, one at a time, when nothing else is in the way.
            .children(crate::tips::card(&self.state, has_ws && self.overlay.is_none() && self.onboarding.is_none() && self.whats_new.is_none(), cx))
            // Pet companion (Settings › Appearance › Pet).
            .children(crate::pet::overlay(&self.state, has_ws && self.overlay.is_none(), cx))
            // Last: web views hide if anything above was drawn over the window.
            .child(canvas(|_, _, cx| crate::ui::webview::end_frame(cx), |_, _, _, _| {}).absolute().size_0())
    }
}

/// The page-switch animation's key per place (`None`: no fade).
fn place_motion_key(place: Place) -> Option<&'static str> {
    match place {
        Place::Hub(_) => Some("place-hub"),
        Place::Project(_) => Some("place-project"),
        Place::Git(_) => Some("place-git"),
        Place::Agents | Place::Terminal | Place::Tabs => None,
    }
}

/// The repository a folder lies in, when the folder is not its root.
pub fn repo_above(dir: &std::path::Path) -> Option<PathBuf> {
    dir.ancestors().skip(1).find(|d| d.join(".git").exists()).map(|d| d.to_path_buf())
}
