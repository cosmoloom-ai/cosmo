//! New task (Ctrl+N): type the task, pick an agent (model, effort) or a
//! crew, the access mode and where it runs (new worktree or the current
//! branch), Ctrl+Enter starts it. Everything is in this one launcher.
//! As New session it starts a plain session: no task brief, the text is
//! optional (the agent's first message), like opening the agent in a
//! terminal. Started from a worktree row it runs in that worktree.

use crate::i18n::{t, tf};
use crate::state::{AppState, LaunchOpts};
use crate::ui::blocking;
use cosmo_core::crew::{self, Crew, Seat};
use cosmo_core::orchestrator::RunSpec;
use cosmo_core::providers::models::ModelEntry;
use cosmo_core::providers::{AgentKind, Effort, Permission, detect};
use cosmo_core::tasks::Placement;
use gpui_kit::*;
use serde::Serialize;

pub enum LauncherEvent {
    Done,
}

impl EventEmitter<LauncherEvent> for Launcher {}

#[derive(Clone, PartialEq)]
enum Pick {
    Agent(AgentKind),
    Crew(String),
}

pub struct Launcher {
    state: Entity<AppState>,
    /// The text typed so far (the script's field reports it), the counter
    /// that makes the field take `text` again (an attachment added), the
    /// one that gives it the keyboard again.
    text: String,
    text_rev: u64,
    refocus: u64,
    /// What the app focuses when the launcher opens (the field takes over
    /// once drawn).
    focus: FocusHandle,
    crews: Vec<Crew>,
    pick: Pick,
    model: String,
    effort: Effort,
    access: Permission,
    worktree: bool,
    /// Local branches (read once, off the UI thread): the worktree preview
    /// names the branch the run will really get.
    branches: Vec<String>,
    /// A plain session (see the module docs).
    session: bool,
    /// Stay on the page that opened the launcher ([`LaunchOpts::stay`]).
    stay: bool,
    /// Run in this folder; its branch once read.
    cwd: Option<std::path::PathBuf>,
    cwd_branch: Option<String>,
}

impl Launcher {
    pub fn new(state: Entity<AppState>, opts: LaunchOpts, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        let s = state.read(cx);
        let crews = s.ws.as_ref().map(|w| crew::load(&w.store)).unwrap_or_default();
        crate::ui::note_crews(&crews);
        let agent = opts.agent.unwrap_or(s.config.default_agent);
        let prov = s.config.provider(agent);
        let pick = match &opts.crew {
            Some(id) if crews.iter().any(|c| &c.id == id) => Pick::Crew(id.clone()),
            _ => Pick::Agent(agent),
        };
        let (access, worktree) = (s.prefs.access, s.prefs.new_worktree && s.ws.as_ref().is_some_and(|w| w.is_git()));
        if let Some(root) = s.ws.as_ref().filter(|w| w.is_git()).map(|w| w.root.clone()) {
            let job = blocking(cx, move || cosmo_core::git::branches(&root));
            cx.spawn(async move |this, cx| {
                if let Some(branches) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        this.branches = branches;
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        if let Some(dir) = opts.cwd.clone() {
            let job = blocking(cx, move || cosmo_core::git::current_branch(&dir));
            cx.spawn(async move |this, cx| {
                if let Some(b) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        this.cwd_branch = b;
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        // Model lists older than a day are asked from the CLIs again.
        state.update(cx, |s, cx| s.refresh_models(None, false, cx));
        Self {
            state,
            text: opts.prefill.clone(),
            text_rev: 0,
            refocus: 0,
            focus: cx.focus_handle(),
            crews,
            pick,
            model: prov.default_model,
            effort: prov.default_effort,
            access,
            worktree,
            branches: vec![],
            session: opts.session,
            stay: opts.stay,
            cwd: opts.cwd,
            cwd_branch: None,
        }
    }

    /// The title a run gets from the typed text (its first line).
    fn title_of(text: &str) -> String {
        text.trim().lines().next().unwrap_or_default().chars().take(80).collect()
    }

    pub fn focus_target(&self, cx: &App) -> FocusHandle {
        let _ = cx;
        self.focus.clone()
    }

    /// The agents this menu offers: installed ones not switched off in
    /// Settings (`agent_picker::enabled_agents`), and the one picked now.
    fn installed(&self, cx: &App) -> Vec<AgentKind> {
        let mut v = crate::ui::agent_picker::enabled_agents(&self.state.read(cx).config);
        if let Pick::Agent(k) = &self.pick
            && !v.contains(k)
            && detect::installed(*k) == Some(true)
        {
            v.insert(0, *k);
        }
        v
    }

    fn missing() -> Vec<AgentKind> {
        AgentKind::all().filter(|k| detect::installed(*k) == Some(false) && k.spec().available_here()).take(4).collect()
    }

    fn pick_agent(&mut self, k: AgentKind, cx: &mut Context<Self>) {
        if self.pick != Pick::Agent(k) {
            let prov = self.state.read(cx).config.provider(k);
            self.model = prov.default_model;
            self.effort = prov.default_effort;
        }
        self.pick = Pick::Agent(k);
        cx.notify();
    }

    fn start(&mut self, cx: &mut Context<Self>) {
        let text = self.text.trim().to_string();
        if text.is_empty() && !self.session {
            return;
        }
        let title = match &self.pick {
            _ if !text.is_empty() => Self::title_of(&text),
            Pick::Agent(k) => tf("session.title", &[("agent", k.label())]),
            Pick::Crew(id) => self.crews.iter().find(|c| &c.id == id).map(|c| c.name.clone()).unwrap_or_default(),
        };
        let placement = if self.worktree { Placement::Worktree } else { Placement::Main };
        let (seat, crew_id) = match &self.pick {
            Pick::Agent(k) => (Seat { role: "agent".into(), agent: *k, model: self.model.clone(), effort: self.effort, permission: self.access, instructions: String::new() }, None),
            Pick::Crew(id) => match self.crews.iter().find(|c| &c.id == id) {
                Some(c) => {
                    let mut lead = c.leader.clone();
                    if lead.permission == Permission::Inherit || lead.permission == Permission::Cli {
                        lead.permission = self.access;
                    }
                    (lead, Some(c.id.clone()))
                }
                None => return,
            },
        };
        let (agent, model, effort, worktree) = (seat.agent, self.model.clone(), self.effort, self.worktree);
        let is_agent = matches!(self.pick, Pick::Agent(_));
        // A crew's leader needs the brief (its members, the protocol).
        let plain = self.session && is_agent;
        let (cwd, stay) = (self.cwd.clone(), self.stay);
        self.state.update(cx, |s, cx| {
            // Remember the choices for next time.
            if is_agent {
                s.config.default_agent = agent;
                s.config.default_agent_chosen = true;
                let p = s.config.provider_mut(agent);
                p.default_model = model;
                p.default_effort = effort;
                s.save_config();
            }
            s.prefs.access = self.access;
            s.prefs.new_worktree = worktree;
            s.save_prefs();
            let place = s.place;
            s.start_run(RunSpec { title, prompt: text, seat, crew_id, task_id: None, placement, cwd, parent: None, is_leader: true, plain });
            if stay {
                s.place = place;
            }
            cx.notify();
        });
        cx.emit(LauncherEvent::Done);
    }

    /// Up / Down: the next or previous agent or crew in the list.
    fn step(&mut self, down: bool, cx: &mut Context<Self>) {
        let rows: Vec<Pick> = self.installed(cx).into_iter().map(Pick::Agent).chain(self.crews.iter().map(|c| Pick::Crew(c.id.clone()))).collect();
        if rows.is_empty() {
            return;
        }
        let cur = rows.iter().position(|r| *r == self.pick).unwrap_or(0);
        let next = if down { (cur + 1) % rows.len() } else { (cur + rows.len() - 1) % rows.len() };
        match rows[next].clone() {
            Pick::Agent(k) => self.pick_agent(k, cx),
            p => {
                self.pick = p;
                cx.notify();
            }
        }
    }

    /// Add files as `@path` mentions (the paperclip).
    fn attach(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: None });
        cx.spawn_in(window, async move |this, cx| {
            if let Ok(Ok(Some(paths))) = rx.await {
                let _ = this.update(cx, |this, cx| {
                    for p in paths {
                        this.text.push_str(&format!(" @{}", p.to_string_lossy()));
                    }
                    this.text_rev += 1;
                    this.refocus += 1;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    /// What the script asks for.
    fn handle(&mut self, msg: Msg, window: &mut Window, cx: &mut Context<Self>) {
        match msg {
            Msg::Agent { id } => {
                if let Some(k) = AgentKind::from_id(&id) {
                    self.pick_agent(k, cx);
                }
            }
            Msg::Crew { id } => {
                self.pick = Pick::Crew(id);
                cx.notify();
            }
            Msg::Model { id } => {
                self.model = id;
                cx.notify();
            }
            Msg::Effort { ix } => {
                if let Some(e) = Effort::ALL.get(ix) {
                    self.effort = *e;
                    cx.notify();
                }
            }
            Msg::Access { ix } => {
                if let Some((perm, _, _)) = ACCESS.get(ix) {
                    self.access = *perm;
                    cx.notify();
                }
            }
            Msg::Place { worktree } => {
                let is_git = self.state.read(cx).ws.as_ref().is_some_and(|w| w.is_git());
                if !worktree || is_git {
                    self.worktree = worktree;
                    cx.notify();
                }
            }
            Msg::Move { down } => self.step(down, cx),
            Msg::Install { url } => cx.open_url(&url),
            Msg::Start => self.start(cx),
            Msg::Attach => self.attach(window, cx),
            Msg::Close => cx.emit(LauncherEvent::Done),
            Msg::Text { text } => {
                self.text = text;
                cx.notify();
            }
        }
    }

    fn props(&self, cx: &mut Context<Self>) -> Props {
        let text = self.text.clone();
        // The branch the run gets (`cosmo/<slug of the title>`, unique).
        let branch = match (&self.cwd, &self.pick) {
            (Some(_), _) => self.cwd_branch.clone().unwrap_or_default(),
            (None, _) if !text.trim().is_empty() => cosmo_core::worktrees::task_branch_name(&Self::title_of(&text), &self.branches),
            (None, Pick::Agent(k)) if self.session => cosmo_core::worktrees::task_branch_name(&tf("session.title", &[("agent", k.label())]), &self.branches),
            _ => String::new(),
        };
        let in_folder = self.cwd.is_some();
        let is_git = self.state.read(cx).ws.as_ref().is_some_and(|w| w.is_git());
        let cfg = self.state.read(cx).config.clone();
        let agents = self
            .installed(cx)
            .into_iter()
            .map(|k| {
                let prov = cfg.provider(k);
                let selected = self.pick == Pick::Agent(k);
                let meta = {
                    let model = if prov.default_model == "default" { String::new() } else { prov.model_label(&prov.default_model) };
                    let effort = if prov.default_effort == Effort::Default { String::new() } else { t(prov.default_effort.key()) };
                    [model, effort].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" \u{b7} ")
                };
                let (mut models, mut efforts, mut model_label, mut effort_label) = (vec![], vec![], None, None);
                if selected && k.spec().model_flag.is_some() {
                    let mut list = vec![ModelEntry::new("default", t("picker.default"))];
                    list.extend(prov.model_choices());
                    if !self.model.is_empty() && !list.iter().any(|m| m.id == self.model) {
                        list.push(ModelEntry::new(self.model.clone(), prov.model_label(&self.model)));
                    }
                    models = list.into_iter().map(|m| Opt { key: format!("lm-{}", m.id), selected: self.model == m.id, id: m.id, label: m.label }).collect();
                    model_label = Some(if self.model == "default" || self.model.is_empty() { t("picker.default") } else { prov.model_label(&self.model) });
                }
                if selected && k.spec().effort.is_some() {
                    efforts = Effort::ALL
                        .iter()
                        .enumerate()
                        .map(|(i, e)| Opt { key: format!("le-{e:?}"), id: i.to_string(), label: if *e == Effort::Default { t("picker.default") } else { t(e.key()) }, selected: self.effort == *e })
                        .collect();
                    effort_label = Some(if self.effort == Effort::Default { t("picker.default") } else { t(self.effort.key()) });
                }
                AgentRow { id: k.id().to_string(), label: k.label().to_string(), selected, meta, model_label, effort_label, models, efforts }
            })
            .collect();
        let crews = self
            .crews
            .iter()
            .map(|c| CrewRow {
                id: c.id.clone(),
                name: c.name.clone(),
                selected: self.pick == Pick::Crew(c.id.clone()),
                agents: std::iter::once(&c.leader).chain(c.members.iter()).take(3).map(|s| s.agent.id().to_string()).collect(),
            })
            .collect();
        let missing = Self::missing().into_iter().map(|k| Missing { id: k.id().to_string(), label: k.label().to_string(), tip: crate::ui::agent_picker::install_tip(k), url: k.spec().homepage.to_string() }).collect();
        Props {
            session: self.session,
            can_start: self.session || !text.trim().is_empty(),
            show_branch: is_git && (self.worktree || in_folder) && !branch.is_empty(),
            branch,
            is_git,
            in_folder,
            worktree: self.worktree,
            access: ACCESS.iter().position(|(p, _, _)| *p == self.access).unwrap_or(0),
            agents,
            crews,
            missing,
            modifier: crate::keymap::modifier(),
            text: self.text.clone(),
            text_rev: self.text_rev,
            refocus: self.refocus,
            placeholder: t(if self.session { "session.placeholder" } else { "task.placeholder" }),
        }
    }
}

/// The access modes New task offers: (mode, label key, icon).
const ACCESS: [(Permission, &str, &str); 3] = [(Permission::Cli, "access.default", ""), (Permission::Auto, "access.accept_edits", "shield"), (Permission::Full, "access.full", "")];

/// What the launcher's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Agent { id: String },
    Crew { id: String },
    Model { id: String },
    Effort { ix: usize },
    Access { ix: usize },
    Place { worktree: bool },
    Move { down: bool },
    Start,
    Attach,
    Install { url: String },
    Close,
    Text { text: String },
}

#[derive(Serialize)]
struct Opt {
    /// The row's selector (`lm-<model>`, `le-<effort>`).
    key: String,
    id: String,
    label: String,
    selected: bool,
}

#[derive(Serialize)]
struct AgentRow {
    id: String,
    label: String,
    selected: bool,
    /// Its default model and effort (rows not picked).
    meta: String,
    /// The picked agent's model and effort (when its CLI takes them).
    model_label: Option<String>,
    effort_label: Option<String>,
    models: Vec<Opt>,
    efforts: Vec<Opt>,
}

#[derive(Serialize)]
struct CrewRow {
    id: String,
    name: String,
    selected: bool,
    /// The first seats' agents.
    agents: Vec<String>,
}

#[derive(Serialize)]
struct Missing {
    id: String,
    label: String,
    tip: String,
    url: String,
}

#[derive(Serialize)]
struct Props {
    session: bool,
    can_start: bool,
    branch: String,
    show_branch: bool,
    is_git: bool,
    in_folder: bool,
    worktree: bool,
    /// Index into [`ACCESS`].
    access: usize,
    agents: Vec<AgentRow>,
    crews: Vec<CrewRow>,
    missing: Vec<Missing>,
    /// "Ctrl" / "Cmd" for the Start hint.
    modifier: &'static str,
    /// The field: its text (taken again when `text_rev` moves), placeholder
    /// and a counter that gives it the keyboard again.
    text: String,
    text_rev: u64,
    refocus: u64,
    placeholder: String,
}

impl Render for Launcher {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put_focus("launcher", &self.focus);
        let me = cx.entity().downgrade();
        crate::jsui::surface("launcher", "launcher-surface").props(self.props(cx)).on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("launcher: {e}")),
        })
    }
}

