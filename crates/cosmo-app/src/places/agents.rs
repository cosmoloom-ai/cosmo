//! Agents: every session (running first, then recent), the tasks, the
//! activity log, the crews and the agent catalogue, with New session. A
//! session row opens the session; a crew row opens the crew editor, its
//! Start the launcher with the crew; an installed agent's Start opens New
//! session with that agent. Below the sessions, one message goes to every
//! running session (or a crew's): each gets it as the user's message.

//!
//! Drawn by the UI script `ui/surfaces/agents.js`; this entity is its
//! controller. The tabs with views of their own (Tasks, Activity, History,
//! Usage, Automations) are placed in it as Rust views (`hub-<tab>`).

#[path = "agents_history.rs"]
mod history;

use super::activity::ActivityView;
use super::natives::{self, on};
use super::tasks::TasksView;
use crate::agents::{access_label, agent_line, state_label};
use crate::jsui;
use crate::state::{AppState, HubTab, LaunchOpts, Place, UiRequest};
use crate::ui::*;
use cosmo_core::crew::{self, Crew, Workplace};
use cosmo_core::events::Domain;
use cosmo_core::model::{ago, now};
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::providers::{AgentKind, Level, detect};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub struct AgentsPlace {
    state: Entity<AppState>,
    crews: Vec<Crew>,
    crews_rev: u64,
    tasks: Option<Entity<TasksView>>,
    activity: Option<Entity<ActivityView>>,
    history: Option<Entity<history::HistoryView>>,
    usage: Option<Entity<history::UsageView>>,
    automations: Option<Entity<super::automations::AutomationsView>>,
    /// The message box's round: a sent message starts a new (empty) field.
    bc_n: u64,
    /// Only this crew's running sessions get it.
    bc_crew: Option<String>,
    /// Always this tab (the board in a pop-out window).
    fixed: Option<HubTab>,
    _subs: Vec<Subscription>,
}

#[derive(Serialize)]
struct SessionRow {
    id: String,
    status: &'static str,
    agent: String,
    crew: Option<String>,
    title: String,
    sub: String,
    branch: Option<String>,
    task: bool,
    elapsed: String,
}

#[derive(Serialize, Default)]
struct Sessions {
    live: Vec<SessionRow>,
    recent: Vec<SessionRow>,
}

#[derive(Serialize)]
struct CrewTarget {
    id: String,
    name: String,
    n: usize,
}

#[derive(Serialize, Default)]
struct Broadcast {
    n: u64,
    crew: Option<String>,
    target: String,
    crews: Vec<CrewTarget>,
    n_targets: usize,
    all_n: usize,
}

#[derive(Serialize)]
struct CrewRow {
    id: String,
    name: String,
    meta: String,
    agents: Vec<String>,
}

#[derive(Serialize)]
struct AgentRow {
    id: String,
    label: String,
    meta: String,
    disabled: bool,
    install_tip: String,
}

#[derive(Serialize, Default)]
struct Catalog {
    installed: Vec<AgentRow>,
    others: Vec<AgentRow>,
}

#[derive(Serialize)]
struct Props {
    tab: &'static str,
    fixed: bool,
    n_runs: usize,
    /// Sessions running now (the header's Stop all shows with any).
    n_live: usize,
    sessions: Sessions,
    broadcast: Broadcast,
    crews: Vec<CrewRow>,
    catalog: Catalog,
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

#[derive(Deserialize)]
struct Text {
    text: String,
}

#[derive(Deserialize)]
struct Target {
    crew: Option<String>,
}

#[derive(Deserialize)]
struct Agent {
    agent: Option<String>,
}

fn tab_key(t: HubTab) -> &'static str {
    match t {
        HubTab::Sessions => "sessions",
        HubTab::Tasks => "tasks",
        HubTab::Activity => "activity",
        HubTab::Crews => "crews",
        HubTab::Catalog => "catalog",
        HubTab::History => "history",
        HubTab::Usage => "usage",
        HubTab::Automations => "automations",
    }
}

fn tab_of(key: &str) -> Option<HubTab> {
    Some(match key {
        "sessions" => HubTab::Sessions,
        "tasks" => HubTab::Tasks,
        "activity" => HubTab::Activity,
        "crews" => HubTab::Crews,
        "catalog" => HubTab::Catalog,
        "history" => HubTab::History,
        "usage" => HubTab::Usage,
        "automations" => HubTab::Automations,
        _ => return None,
    })
}

/// "45s", "12m", "2h 5m".
fn duration(secs: i64) -> String {
    let s = secs.max(0);
    match s {
        0..=59 => format!("{s}s"),
        60..=3599 => format!("{}m", s / 60),
        _ => format!("{}h {}m", s / 3600, (s % 3600) / 60),
    }
}

impl AgentsPlace {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        // Drawn again only while it is on screen (a page of the main window,
        // or the board's own window): elsewhere nothing reads it.
        let sub = cx.observe(&state, |this, state, cx| {
            if this.fixed.is_none() && !matches!(state.read(cx).place, Place::Hub(_)) {
                return;
            }
            this.reload_crews(cx);
            cx.notify();
        });
        natives::ensure(cx);
        let mut this = Self { state, crews: vec![], crews_rev: u64::MAX, tasks: None, activity: None, history: None, usage: None, automations: None, bc_n: 0, bc_crew: None, fixed: None, _subs: vec![sub] };
        this.reload_crews(cx);
        this
    }

    fn reload_crews(&mut self, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let rev = s.domain(Domain::Crews).wrapping_add(s.revision);
        if rev == self.crews_rev {
            return;
        }
        self.crews_rev = rev;
        self.crews = s.ws.as_ref().map(|w| crew::load(&w.store)).unwrap_or_default();
        crate::ui::note_crews(&self.crews);
    }

    /// The board (Agents › Sessions) for a window of its own
    /// (dashboard pop-out): it stays on Sessions whatever the main window shows.
    pub fn board(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let mut this = Self::new(state, cx);
        this.fixed = Some(HubTab::Sessions);
        this
    }

    fn tab(&self, cx: &App) -> HubTab {
        if let Some(t) = self.fixed {
            return t;
        }
        match self.state.read(cx).place {
            Place::Hub(t) => t,
            _ => HubTab::Sessions,
        }
    }

    fn request(&mut self, r: UiRequest, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.request(r);
            cx.notify();
        });
    }

    fn open_run(&mut self, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.selected_run = Some(id);
            s.place = Place::Agents;
            cx.notify();
        });
    }

    // ---- message to every running session -------------------------------

    /// The sessions a broadcast reaches now.
    fn bc_targets(&self, cx: &App) -> Vec<String> {
        self.state.read(cx).orch.as_ref().map(|o| o.broadcast_targets(self.bc_crew.as_deref())).unwrap_or_default()
    }

    fn send_broadcast(&mut self, text: String, cx: &mut Context<Self>) {
        let text = text.trim().to_string();
        if text.is_empty() {
            return;
        }
        let crew = self.bc_crew.clone();
        let mut sent = false;
        self.state.update(cx, |s, cx| {
            match s.broadcast(&text, crew.as_deref()) {
                Ok(n) => {
                    s.toast(tf("code.sent_crew", &[("n", &n.to_string())]), false);
                    sent = true;
                }
                Err(e) => s.toast(e.to_string(), true),
            }
            cx.notify();
        });
        if sent {
            self.bc_n += 1;
            cx.notify();
        }
    }

    fn crew_name(&self, id: &str) -> String {
        self.crews.iter().find(|c| c.id == id).map(|c| c.name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| t("crew.new_name"))
    }

    fn session_row(r: &RunInfo) -> SessionRow {
        let crew = r.crew_id.clone().filter(|_| r.parent.is_none());
        let elapsed = if r.state.is_live() { duration(now() - r.started) } else { r.ended.map(ago).unwrap_or_default() };
        let who = if r.parent.is_some() { format!("{} \u{b7} {}", r.role, agent_line(r)) } else { agent_line(r) };
        SessionRow {
            id: r.id.clone(),
            status: natives::status_key(Status::of_run(r)),
            agent: r.agent.id().to_string(),
            crew,
            title: r.title.clone(),
            sub: format!("{} \u{b7} {who}", state_label(r)),
            branch: r.branch.clone(),
            task: r.task_id.is_some(),
            elapsed,
        }
    }

    fn broadcast_props(&mut self, cx: &App) -> Broadcast {
        // Running sessions per crew (for the target menu).
        let mut crews: Vec<(String, usize)> = Vec::new();
        for r in self.state.read(cx).runs.iter().filter(|r| r.state.is_live()) {
            if let Some(c) = &r.crew_id {
                match crews.iter_mut().find(|(id, _)| id == c) {
                    Some(slot) => slot.1 += 1,
                    None => crews.push((c.clone(), 1)),
                }
            }
        }
        if self.bc_crew.as_ref().is_some_and(|c| !crews.iter().any(|(id, _)| id == c)) {
            self.bc_crew = None;
        }
        Broadcast {
            n: self.bc_n,
            crew: self.bc_crew.clone(),
            target: match &self.bc_crew {
                Some(c) => self.crew_name(c),
                None => t("hub.all_running"),
            },
            crews: crews.into_iter().map(|(id, n)| CrewTarget { name: self.crew_name(&id), id, n }).collect(),
            n_targets: self.bc_targets(cx).len(),
            all_n: self.state.read(cx).runs.iter().filter(|r| r.state.is_live()).count(),
        }
    }

    /// Turn an installed agent off in launch menus, or on again (the
    /// "Installed agents" switch).
    fn toggle_agent(&mut self, k: AgentKind, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            let p = s.config.provider_mut(k);
            p.disabled = !p.disabled;
            s.save_config();
            cx.notify();
        });
    }

    /// Install: the agent's install command runs in a terminal in the
    /// workspace; Check again looks for it on PATH once it is done.
    fn install(&mut self, k: AgentKind, cx: &mut Context<Self>) {
        let Some(cmd) = k.spec().install_hint() else {
            cx.open_url(k.spec().homepage);
            return;
        };
        self.state.update(cx, |s, cx| {
            let Some(root) = s.ws.as_ref().map(|w| w.root.clone()) else { return };
            if let Some(id) = s.open_shell_in(&root, &root, Some(cmd)) {
                s.selected_shell = Some(id);
                s.place = Place::Terminal;
                s.toast(tf("agents.installing", &[("agent", k.label())]), false);
            }
            cx.notify();
        });
    }

    fn agent_row(&self, k: AgentKind, cx: &App) -> AgentRow {
        let prov = self.state.read(cx).config.provider(k);
        let model = if prov.default_model == "default" || prov.default_model.is_empty() { t("picker.default") } else { prov.model_label(&prov.default_model) };
        let level = t(if k.level() == Level::Deep { "agents.level_deep" } else { "agents.level_terminal" });
        AgentRow {
            id: k.id().to_string(),
            label: k.label().to_string(),
            meta: format!("{level} \u{b7} {model} \u{b7} {}", access_label(prov.default_permission)),
            disabled: prov.disabled,
            install_tip: crate::ui::agent_picker::install_tip(k),
        }
    }

    fn catalog(&self, cx: &App) -> Catalog {
        let mut c = Catalog::default();
        for k in detect::listed() {
            if detect::installed(k) == Some(true) {
                c.installed.push(self.agent_row(k, cx));
            } else if k.spec().available_here() {
                c.others.push(self.agent_row(k, cx));
            }
        }
        c
    }

    fn crew_rows(&self) -> Vec<CrewRow> {
        self.crews
            .iter()
            .map(|c| {
                let place = if c.workplace == Workplace::Worktree { t("crew.own_worktree") } else { t("crew.workspace") };
                CrewRow {
                    id: c.id.clone(),
                    name: if c.name.is_empty() { t("crew.new_name") } else { c.name.clone() },
                    meta: format!("{} \u{b7} {} \u{b7} {place}", c.leader.agent.label(), tf("crew.parallel", &[("n", &c.limits.max_parallel.to_string())])),
                    agents: std::iter::once(&c.leader).chain(c.members.iter()).take(5).map(|s| s.agent.id().to_string()).collect(),
                }
            })
            .collect()
    }

    fn sleep(&mut self, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            let root = s.ws.as_ref().map(|w| w.root.clone());
            if let (Some(o), Some(root)) = (s.orch.as_mut(), root) {
                let n = o.sleep_in(&root);
                s.toast(tf("hub.slept", &[("n", &n.to_string())]), false);
            }
            s.changed();
            cx.notify();
        });
    }

    fn automations_view(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Entity<super::automations::AutomationsView> {
        let s = self.state.clone();
        self.automations.get_or_insert_with(|| cx.new(|cx| super::automations::AutomationsView::new(s, window, cx))).clone()
    }

    /// The tab's own view (registered for the script to place).
    fn tab_view(&mut self, tab: HubTab, window: &mut Window, cx: &mut Context<Self>) {
        let s = self.state.clone();
        let view: AnyView = match tab {
            HubTab::Tasks => self.tasks.get_or_insert_with(|| cx.new(|cx| TasksView::new(s, cx))).clone().into(),
            HubTab::Activity => self.activity.get_or_insert_with(|| cx.new(|cx| ActivityView::new(s, cx))).clone().into(),
            HubTab::History => self.history.get_or_insert_with(|| cx.new(|cx| history::HistoryView::new(s, window, cx))).clone().into(),
            HubTab::Usage => self.usage.get_or_insert_with(|| cx.new(history::UsageView::new)).clone().into(),
            HubTab::Automations => self.automations_view(window, cx).into(),
            HubTab::Sessions | HubTab::Crews | HubTab::Catalog => return,
        };
        natives::put_view(format!("hub-{}", tab_key(tab)), view);
    }
}

impl Render for AgentsPlace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let tab = self.tab(cx);
        self.tab_view(tab, window, cx);
        // Read in place, not copied: every session's info, on every draw.
        let runs = &self.state.read(cx).runs;
        let mut sessions = Sessions::default();
        if tab == HubTab::Sessions {
            for r in runs {
                if r.state.is_live() {
                    sessions.live.push(Self::session_row(r));
                } else {
                    sessions.recent.push(Self::session_row(r));
                }
            }
        }
        let (n_runs, n_live) = (runs.len(), runs.iter().filter(|r| r.state.is_live()).count());
        let props = Props {
            tab: tab_key(tab),
            fixed: self.fixed.is_some(),
            n_runs,
            n_live,
            broadcast: if sessions.live.is_empty() { Broadcast::default() } else { self.broadcast_props(cx) },
            sessions,
            crews: self.crew_rows(),
            catalog: if tab == HubTab::Catalog { self.catalog(cx) } else { Catalog::default() },
        };
        let me = cx.entity().downgrade();
        jsui::surface("agents", "agents-place")
            .props(props)
            .on("tab", on(&me, |this, p: Value, _, cx| {
                if let Some(which) = p.get("tab").and_then(|t| t.as_str()).and_then(tab_of) {
                    this.state.update(cx, |s, cx| {
                        s.place = Place::Hub(which);
                        cx.notify();
                    });
                }
            }))
            .on("open", on(&me, |this, p: Id, _, cx| this.open_run(p.id, cx)))
            .on("sleep", on(&me, |this, _: Value, _, cx| this.sleep(cx)))
            .on("broadcast", on(&me, |this, p: Text, _, cx| this.send_broadcast(p.text, cx)))
            .on("target", on(&me, |this, p: Target, _, cx| {
                this.bc_crew = p.crew;
                cx.notify();
            }))
            .on("new_crew", on(&me, |this, _: Value, _, cx| this.request(UiRequest::Crew(None), cx)))
            .on("crew", on(&me, |this, p: Id, _, cx| this.request(UiRequest::Crew(Some(p.id)), cx)))
            .on("start_crew", on(&me, |this, p: Id, _, cx| this.request(UiRequest::Launch(LaunchOpts { crew: Some(p.id), ..Default::default() }), cx)))
            .on("toggle_agent", on(&me, |this, p: Id, _, cx| {
                if let Some(k) = AgentKind::from_id(&p.id) {
                    this.toggle_agent(k, cx);
                }
            }))
            .on("new_session", on(&me, |this, p: Agent, _, cx| {
                let agent = p.agent.as_deref().and_then(AgentKind::from_id);
                this.request(UiRequest::Launch(LaunchOpts { session: true, agent, ..Default::default() }), cx);
            }))
            // The same as settings' "Stop all agents": asks first.
            .on("stop_all", on(&me, |_, _: Value, window, cx| window.dispatch_action(Box::new(crate::StopAllAgents), cx)))
            .on("install", on(&me, |this, p: Id, _, cx| {
                if let Some(k) = AgentKind::from_id(&p.id) {
                    this.install(k, cx);
                }
            }))
            .on("recheck", on(&me, |this, _: Value, _, cx| {
                this.state.update(cx, |s, cx| {
                    detect::refresh(&s.config);
                    cx.notify();
                });
            }))
            .on("new_task", on(&me, |this, _: Value, _, cx| this.request(UiRequest::NewTask(String::new()), cx)))
            .on("new_automation", on(&me, |this, _: Value, window, cx| {
                let view = this.automations_view(window, cx);
                view.update(cx, |v, cx| v.new_automation(window, cx));
            }))
    }
}
