//! Project › Plan: Manifest → Intent → Requirements → Tasks, each on its own
//! page, plus the optional design steps the user adds (architecture &
//! diagrams, database, API contracts, UI design, documents), also pages of
//! their own. The pages are listed under Plan in the Project column and in
//! the stepper at the top.
//!
//! The Manifest comes first: it picks the platform (web, mobile, desktop)
//! and the rules every later step is made for (`pages::standards`, placed
//! here as `plan-manifest`). The intent can come from a short interview
//! (questions answered inline); requirements are edited in place and keep
//! their ids; tasks are generated without duplicates. Traceability crosses
//! the pages: a requirement links to its tasks (the Tasks page marks them),
//! a task to its requirements. A folder with code and no plan offers
//! "Analyse this project" on the Intent page (a card, never a popup that
//! opens by itself); asking for it opens a dialog that picks the diagrams
//! of each project and the screens and UX flows to make from the code.
//!
//! A workspace with several projects (the Manifest's, else those found in
//! its folders) draws architecture diagrams per project: the Architecture
//! page picks the project, its type and its diagrams.
//!
//! Drawn by the UI script `ui/surfaces/plan.js`; this entity is its
//! controller. The text fields (intent, answers, a requirement's text and
//! acceptance, a new requirement) are the script's: what is typed comes back
//! with `text`/`answer`, and is saved when the field is left, as before.

use super::natives::{self, on};
use crate::jsui;
use crate::pages::standards::ManifestPage;
use crate::state::{AppState, Place};
use crate::ui::*;
use cosmo_core::diagrams::Kind;
use cosmo_core::model::ago;
use cosmo_core::pipeline::{self, Fresh, Interview, Job, Need, PipelineState, Priority, ProjectScope, ProjectType, ReqKind, Requirement, Step};
use cosmo_core::tasks::{self, Task, TaskStatus};
use cosmo_core::manifest::{self, Platform};
use cosmo_core::providers::{self, AgentKind, detect};
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Requests the Project place handles (it owns the diagrams page).
pub enum PlanEvent {
    OpenDiagram(String),
}

/// The Plan's pages, in the order of the flow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Manifest,
    Intent,
    Requirements,
    Step(Step),
    Tasks,
}

impl Page {
    /// The name the scripts and the Project column use.
    pub fn key(self) -> String {
        match self {
            Page::Step(s) => format!("{s:?}"),
            p => format!("{p:?}"),
        }
    }

    pub fn from_key(key: &str) -> Option<Page> {
        [Page::Manifest, Page::Intent, Page::Requirements, Page::Tasks].into_iter().find(|p| p.key() == key).or_else(|| step_of(key).map(Page::Step))
    }
}

/// A Plan page as the Project column lists it.
#[derive(Serialize)]
pub struct PageItem {
    pub page: String,
    pub label: String,
    pub icon: &'static str,
    pub count: usize,
    /// Made (a manifest, an intent, requirements, tasks, a step that ran).
    pub done: bool,
    /// Its sources changed since it was made.
    pub stale: bool,
}

pub struct PlanView {
    state: Entity<AppState>,
    page: Page,
    /// The Manifest page, made when it is first shown.
    manifest: Option<Entity<ManifestPage>>,
    manifest_in_use: bool,
    platforms: Vec<Platform>,
    /// The intent field's text, its `rev` (bumped when Rust sets it) and
    /// whether it has the keyboard (a change on disk waits until it is left).
    intent: String,
    intent_rev: u64,
    intent_focused: bool,
    /// Text to put into the intent editor at the next render.
    pending_intent: Option<String>,
    reqs: Vec<Requirement>,
    tasks: Vec<Task>,
    pstate: PipelineState,
    ptype: ProjectType,
    interview: Interview,
    /// Bumped when another interview arrives (its answer fields start over).
    interview_n: u64,
    selected_req: Option<String>,
    selected_task: Option<String>,
    /// The open requirement's text and acceptance as edited (the script's
    /// fields; `req_n` starts them again for another requirement).
    req_text: String,
    req_acc: String,
    req_n: u64,
    adding: bool,
    adding_n: u64,
    busy: Option<SharedString>,
    /// Asking whether to remove a step that has work in it.
    removing: Option<Step>,
    offer: bool,
    /// Projects found in the folders (the Manifest names none), looked for once.
    detected: Vec<manifest::scan::Suggestion>,
    /// The workspace's projects (none: the workspace is one project), and
    /// the one the Architecture page draws for (`None`: the workspace).
    scopes: Vec<ProjectScope>,
    arch_scope: Option<String>,
    /// The analysis dialog's choices while it is open; `analysis_n` counts the openings.
    analysis: Option<AnalysisDraft>,
    analysis_n: u64,
    /// Ready tasks ticked on the Tasks page (to give to an agent or crew and run).
    checked: Vec<String>,
    /// More than five ticked tasks about to run: asking first.
    many: Option<Vec<String>>,
    /// A one-shot job waiting for the user to pick the agent (no default
    /// agent chosen, or one that only runs interactively).
    asking_agent: Option<Pending>,
    crews: Vec<cosmo_core::crew::Crew>,
    /// Whether the requirements, the tasks and each step are up to date
    /// with their sources (`pipeline::*_fresh`, which read and hash files):
    /// worked out when the files are read again (`reload`), not at each
    /// frame (the Project column and the stepper show them).
    reqs_fresh: Fresh,
    tasks_fresh: Fresh,
    steps_fresh: BTreeMap<Step, Fresh>,
    rev: u64,
    _subs: Vec<Subscription>,
}

impl EventEmitter<PlanEvent> for PlanView {}

/// More ticked tasks than this ask before they all start.
const MANY_TASKS: usize = 5;

/// A one-shot job of the flow, held while the user picks the agent for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Pending {
    Ask,
    WriteIntent,
    Derive,
    Generate,
    Analyse,
    Step(Step),
}

/// What the analysis dialog will make besides the intent and requirements.
#[derive(Default)]
struct AnalysisDraft {
    /// Diagram kinds per project (`None`: the workspace).
    diagrams: BTreeMap<Option<String>, Vec<String>>,
    /// UI design items (screens, UX flows).
    ui: Vec<String>,
    /// Projects listing every diagram kind, not only the useful ones.
    all: BTreeSet<Option<String>>,
}

fn toggle(list: &mut Vec<String>, id: &str) {
    if let Some(i) = list.iter().position(|p| p == id) {
        list.remove(i);
    } else {
        list.push(id.to_string());
    }
}

fn priority_level(p: Priority) -> u8 {
    match p {
        Priority::Must => 0,
        Priority::Should => 1,
        Priority::Could | Priority::Wont => 2,
    }
}

fn step_icon(s: Step) -> &'static str {
    match s {
        Step::Architecture => "shapes",
        Step::Database => "database",
        Step::Api => "plug",
        Step::UiDesign => "monitor",
        Step::Documents => "file-text",
    }
}

fn step_of(key: &str) -> Option<Step> {
    Step::ALL.into_iter().find(|s| format!("{s:?}") == key)
}

fn page_from_env(name: &str) -> Option<Page> {
    Some(match name.to_ascii_lowercase().as_str() {
        "manifest" => Page::Manifest,
        "intent" => Page::Intent,
        "requirements" | "reqs" => Page::Requirements,
        "tasks" => Page::Tasks,
        "architecture" | "diagrams" => Page::Step(Step::Architecture),
        "database" | "erd" => Page::Step(Step::Database),
        "api" => Page::Step(Step::Api),
        "ui" => Page::Step(Step::UiDesign),
        "docs" | "documents" => Page::Step(Step::Documents),
        _ => return None,
    })
}

impl PlanView {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        let intent = state.read(cx).ws.as_ref().map(|w| pipeline::intent(&w.store)).unwrap_or_default();
        let subs = vec![cx.observe(&state, |this, state, cx| {
            if state.read(cx).revision != this.rev {
                this.reload(cx);
            }
        })];
        // Developer aid for screenshots: open a page directly.
        let forced = std::env::var("COSMO_PLAN_VIEW").ok().and_then(|v| page_from_env(&v));
        let mut this = Self {
            state,
            page: forced.unwrap_or(Page::Intent),
            manifest: None,
            manifest_in_use: false,
            platforms: vec![],
            intent,
            intent_rev: 0,
            intent_focused: false,
            pending_intent: None,
            reqs: vec![],
            tasks: vec![],
            pstate: PipelineState::default(),
            ptype: ProjectType::default(),
            interview: Interview::default(),
            interview_n: 0,
            selected_req: None,
            selected_task: None,
            req_text: String::new(),
            req_acc: String::new(),
            req_n: 0,
            adding: false,
            adding_n: 0,
            busy: None,
            removing: None,
            offer: false,
            detected: vec![],
            scopes: vec![],
            arch_scope: None,
            analysis: None,
            checked: vec![],
            many: None,
            asking_agent: None,
            crews: vec![],
            analysis_n: 0,
            reqs_fresh: Fresh::New,
            tasks_fresh: Fresh::New,
            steps_fresh: BTreeMap::new(),
            rev: 0,
            _subs: subs,
        };
        this.reload(cx);
        if forced.is_none() {
            this.page = this.first_open_page();
        }
        this.check_offer(cx);
        this
    }

    /// Where the Plan opens: the first part of the flow not made yet
    /// (a new project starts at the Manifest, to pick its platform).
    fn first_open_page(&self) -> Page {
        let has_intent = !self.intent.trim().is_empty();
        if !self.manifest_in_use && !has_intent && self.reqs.is_empty() {
            Page::Manifest
        } else if !has_intent {
            Page::Intent
        } else if self.reqs.is_empty() {
            Page::Requirements
        } else {
            Page::Tasks
        }
    }

    pub fn page(&self) -> Page {
        self.page
    }

    /// Show a page (the Project column, a link between pages).
    pub fn show(&mut self, page: Page, cx: &mut Context<Self>) {
        if page != self.page {
            self.save_intent(cx);
            self.save_req_edits(cx);
            self.page = page;
        }
        cx.notify();
    }

    /// The pages in flow order: Manifest, Intent, Requirements, the optional
    /// steps the user added, Tasks.
    pub fn pages(&self) -> Vec<Page> {
        let mut v = vec![Page::Manifest, Page::Intent, Page::Requirements];
        v.extend(self.pstate.enabled().into_iter().map(Page::Step));
        v.push(Page::Tasks);
        v
    }

    /// The pages for the Project column.
    pub fn page_items(&self) -> Vec<PageItem> {
        self.pages()
            .into_iter()
            .map(|p| {
                let (label, icon, count, done, stale) = match p {
                    Page::Manifest => (t("project.manifest"), "file-text", 0, self.manifest_in_use, false),
                    Page::Intent => (t("flow.step_intent"), "lightbulb", 0, !self.intent.trim().is_empty(), false),
                    Page::Requirements => (t("flow.step_reqs"), "list-todo", self.reqs.len(), !self.reqs.is_empty(), self.reqs_fresh == Fresh::Update),
                    Page::Tasks => (t("flow.step_tasks"), "list-checks", self.tasks.len(), !self.tasks.is_empty(), self.tasks_fresh == Fresh::Update),
                    Page::Step(s) => (t(s.key()), step_icon(s), 0, self.pstate.step(s).ran_at > 0, self.step_fresh(s) == Fresh::Update),
                };
                PageItem { page: p.key(), label, icon, count, done, stale }
            })
            .collect()
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.rev = self.state.read(cx).revision;
        if let Some(w) = self.state.read(cx).ws.clone() {
            self.reqs = pipeline::requirements(&w.store);
            self.tasks = tasks::load(&w.store);
            self.crews = cosmo_core::crew::load(&w.store);
            let tasks = &self.tasks;
            self.checked.retain(|id| tasks.iter().any(|t| &t.id == id && t.status == TaskStatus::Todo));
            let m = manifest::load(&w.store);
            self.manifest_in_use = m.in_use();
            self.platforms = m.platforms();
            self.pstate = pipeline::state(&w.store);
            self.ptype = self.pstate.project_type.unwrap_or(self.ptype);
            self.scopes = pipeline::scopes_from(&m, &self.pstate, &self.detected);
            if self.arch_scope.as_ref().is_some_and(|id| !self.scopes.iter().any(|p| &p.id == id)) {
                self.arch_scope = None;
            }
            let interview = pipeline::interview(&w.store);
            if interview != self.interview {
                self.interview = interview;
                self.interview_n += 1;
            }
            // The intent changed on disk (an agent, the analysis): show it.
            let disk = pipeline::intent(&w.store);
            if disk != self.intent && self.pending_intent.is_none() {
                self.pending_intent = Some(disk);
            }
            if self.selected_req.as_ref().is_some_and(|id| !self.reqs.iter().any(|r| &r.id == id)) {
                self.selected_req = None;
            }
            self.reqs_fresh = pipeline::requirements_fresh(&w.store, &self.pstate);
            self.tasks_fresh = pipeline::tasks_fresh(&w.store, &self.pstate);
            self.steps_fresh = Step::ALL.into_iter().map(|s| (s, pipeline::step_fresh(&w.store, &self.pstate, s))).collect();
        }
        cx.notify();
    }

    /// A step's freshness as last worked out (`reload`).
    fn step_fresh(&self, s: Step) -> Fresh {
        self.steps_fresh.get(&s).copied().unwrap_or(Fresh::New)
    }

    /// Work out in the background whether to offer an analysis, and the project type.
    fn check_offer(&mut self, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        let job = blocking(cx, move || {
            // The projects in the folders, when the Manifest names none.
            let detected = if manifest::load(&w.store).projects.is_empty() { manifest::scan::detect(&w.root, |_| false).projects } else { vec![] };
            (pipeline::offer_analysis(&w.store, &w.root), pipeline::project_type(&w.store, &w.root), detected)
        });
        cx.spawn(async move |this, cx| {
            if let Some((offer, ptype, detected)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.offer = offer;
                    if this.pstate.project_type.is_none() {
                        this.ptype = ptype;
                    }
                    this.detected = detected;
                    this.reload(cx);
                });
            }
        })
        .detach();
    }

    fn save_intent(&mut self, cx: &mut Context<Self>) {
        let text = self.intent.clone();
        if let Some(w) = self.state.read(cx).ws.clone()
            && pipeline::intent(&w.store) != text
        {
            let _ = pipeline::save_intent(&w.store, &text);
            cx.notify();
        }
    }

    /// Change the requirements as they are on disk now (an agent may have
    /// written them since the Plan read them), under their lock, and show the result.
    fn change_reqs(&mut self, f: impl FnOnce(&mut Vec<Requirement>), cx: &mut Context<Self>) {
        if let Some(w) = self.state.read(cx).ws.clone() {
            match pipeline::update_requirements(&w.store, |all| {
                f(all);
                all.clone()
            }) {
                Ok(all) => self.reqs = all,
                Err(e) => self.toast(Err(e), cx),
            }
        }
        cx.notify();
    }

    fn save_req_edits(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.selected_req.clone() else { return };
        let text = self.req_text.trim().to_string();
        let acc = self.req_acc.trim().to_string();
        if self.reqs.iter().any(|r| r.id == id && (r.text != text || r.acceptance != acc)) && !text.is_empty() {
            self.change_reqs(
                |all| {
                    if let Some(r) = all.iter_mut().find(|r| r.id == id) {
                        r.text = text;
                        r.acceptance = acc;
                    }
                },
                cx,
            );
        }
    }

    fn edit_req(&mut self, id: &str, f: impl FnOnce(&mut Requirement), cx: &mut Context<Self>) {
        self.change_reqs(
            |all| {
                if let Some(r) = all.iter_mut().find(|r| r.id == id) {
                    f(r);
                }
            },
            cx,
        );
    }

    fn select_req(&mut self, id: Option<String>, cx: &mut Context<Self>) {
        self.save_req_edits(cx);
        self.selected_task = None;
        let r = id.as_ref().and_then(|id| self.reqs.iter().find(|r| &r.id == id)).cloned().unwrap_or_default();
        (self.req_text, self.req_acc) = (r.text, r.acceptance);
        self.req_n += 1;
        self.selected_req = id;
        cx.notify();
    }

    fn delete_req(&mut self, id: String, cx: &mut Context<Self>) {
        self.selected_req = None;
        self.change_reqs(|all| all.retain(|r| r.id != id), cx);
    }

    fn add_req(&mut self, text: String, cx: &mut Context<Self>) {
        let text = text.trim().to_string();
        if text.is_empty() {
            return;
        }
        // The id is picked under the lock, from the requirements on disk.
        self.change_reqs(
            |all| {
                let id = pipeline::next_req_id(all);
                all.push(Requirement { id, text, ..Default::default() });
            },
            cx,
        );
    }

    fn toast(&self, res: anyhow::Result<String>, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            match res {
                Ok(m) => s.toast(m, false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            s.changed();
            cx.notify();
        });
    }

    /// Run a one-shot job off the UI thread with a busy label, then report.
    fn job<T: Send + 'static>(
        &mut self,
        label: String,
        work: impl FnOnce(cosmo_core::workspace::Workspace, cosmo_core::config::ProviderSettings) -> anyhow::Result<T> + Send + 'static,
        done: impl FnOnce(&mut Self, anyhow::Result<T>, &mut Context<Self>) + 'static,
        cx: &mut Context<Self>,
    ) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        if self.busy.is_some() {
            return;
        }
        let settings = self.state.read(cx).config.oneshot_provider();
        self.busy = Some(label.into());
        cx.notify();
        let task = blocking(cx, move || work(w, settings));
        cx.spawn(async move |this, cx| {
            let res = task.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                done(this, res, cx);
                this.reload(cx);
            });
        })
        .detach();
    }

    fn agent_label(&self, cx: &App) -> String {
        self.state.read(cx).config.oneshot_provider().kind.label().to_string()
    }

    /// Whether the default agent can take a one-shot job; if not (never
    /// picked, or it only runs interactively) the job waits for the user
    /// to pick the agent, and this is false. Never another agent in its place.
    fn agent_ready(&mut self, job: Pending, cx: &mut Context<Self>) -> bool {
        if self.state.read(cx).config.oneshot().is_ok() {
            return true;
        }
        self.asking_agent = Some(job);
        cx.notify();
        false
    }

    /// The agent picked for the waiting job: it becomes the default agent,
    /// then the job runs.
    fn pick_agent(&mut self, kind: AgentKind, cx: &mut Context<Self>) {
        let Some(job) = self.asking_agent.take() else { return };
        self.state.update(cx, |s, cx| {
            s.config.default_agent = kind;
            s.config.default_agent_chosen = true;
            s.save_config();
            cx.notify();
        });
        if self.state.read(cx).config.oneshot().is_err() {
            return;
        }
        match job {
            Pending::Ask => self.ask_questions(cx),
            Pending::WriteIntent => self.write_intent(cx),
            Pending::Derive => self.derive(cx),
            Pending::Generate => self.generate(cx),
            Pending::Analyse => self.analyse(cx),
            Pending::Step(s) => self.run_step(s, false, cx),
        }
    }

    /// The question when a job waits for its agent: every agent that is
    /// installed (or has an API key). One with no headless mode answers in
    /// a session ([`cosmo_core::oneshot`]).
    fn agent_ask_snap(&self, cx: &App) -> Option<AgentAskSnap> {
        self.asking_agent?;
        let config = &self.state.read(cx).config;
        let body = t("plan.agent_not_chosen");
        let options: Vec<AgentOption> = AgentKind::all()
            .filter(|&k| !config.provider(k).disabled)
            .filter(|&k| detect::installed(k) == Some(true) || config.answers_by_key(k))
            .map(|k| AgentOption { id: k.id().to_string(), label: k.label().to_string() })
            .collect();
        Some(AgentAskSnap { n: self.analysis_n, body, none: options.is_empty(), options })
    }

    // ---- tasks in progress ----------------------------------------------------

    /// Show a task's session (Agents).
    fn open_run(&mut self, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if s.run(&id).is_some() {
                s.selected_run = Some(id);
                s.place = Place::Agents;
            }
            cx.notify();
        });
    }

    /// Start a task in progress or in review again (its agent was stopped,
    /// or it failed): its latest session resumes its conversation, or
    /// starts afresh where it cannot; a task with no session left starts a
    /// new one. Then its session shows.
    fn restart_task(&mut self, task_id: &str, cx: &mut Context<Self>) {
        let run = self.state.read(cx).runs.iter().filter(|r| r.task_id.as_deref() == Some(task_id)).max_by_key(|r| r.started).map(|r| r.id.clone());
        let started = self.state.update(cx, |s, cx| {
            let res = match (s.orch.as_mut(), &run) {
                (Some(o), Some(id)) => o.restart(id).map(|_| id.clone()),
                (Some(o), None) => cosmo_core::git::user_asked(|| o.start_task(task_id)),
                (None, _) => Err(anyhow::anyhow!("no workspace")),
            };
            s.changed();
            cx.notify();
            res.map_err(|e| s.toast(format!("{e}"), true)).ok()
        });
        if let Some(id) = started {
            self.open_run(id, cx);
        }
    }

    // ---- ticked tasks --------------------------------------------------------

    fn check_task(&mut self, id: String, cx: &mut Context<Self>) {
        if let Some(ix) = self.checked.iter().position(|c| *c == id) {
            self.checked.remove(ix);
        } else if self.ready(cx).contains(&id) {
            self.checked.push(id);
        }
        cx.notify();
    }

    /// Give the ticked tasks to the default agent (`default`), an agent
    /// (`agent:<id>`) or a crew (`crew:<id>`).
    fn assign(&mut self, key: &str, cx: &mut Context<Self>) {
        let ids = self.checked.clone();
        self.assign_ids(&ids, key, cx);
    }

    /// Give tasks `ids` to `key`'s agent or crew (`default`: the default agent).
    fn assign_ids(&mut self, ids: &[String], key: &str, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        if let Err(e) = assign_tasks(&w.store, ids, key, &self.state.read(cx).config) {
            self.toast(Err(e), cx);
        }
        self.reload(cx);
    }

    /// Run the ticked tasks; more than [`MANY_TASKS`] ask first.
    fn run_checked(&mut self, cx: &mut Context<Self>) {
        let ready = self.ready(cx);
        let ids: Vec<String> = self.checked.iter().filter(|id| ready.contains(id)).cloned().collect();
        if ids.len() > MANY_TASKS {
            self.many = Some(ids);
            cx.notify();
            return;
        }
        self.checked.clear();
        self.run_tasks(ids, cx);
    }

    /// The picker's entries: the default agent, the installed agents, the crews.
    fn assign_snap(&self, cx: &App) -> AssignSnap {
        let (agents, crews) = assign_items(&self.state.read(cx).config, &self.crews);
        AssignSnap { n: self.checked.len(), agents, crews }
    }

    // ---- intent ----------------------------------------------------------

    /// Start the interview: the model asks a few clarifying questions.
    fn ask_questions(&mut self, cx: &mut Context<Self>) {
        self.save_intent(cx);
        let idea = self.intent.trim().to_string();
        if idea.is_empty() {
            self.toast(Err(anyhow::anyhow!(t("flow.intent_empty"))), cx);
            return;
        }
        if !self.agent_ready(Pending::Ask, cx) {
            return;
        }
        let label = tf("plan.asking", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let reply = providers::complete(&s, "default", &pipeline::interview_prompt(&idea, &pipeline::platform_section(&w.store)), &w.root)?;
                let questions = pipeline::parse_questions(&reply)?;
                pipeline::save_interview(&w.store, &Interview { idea, questions })?;
                Ok(())
            },
            |this, res, cx| {
                if let Err(e) = res {
                    this.toast(Err(e), cx);
                }
            },
            cx,
        );
    }

    fn collect_answers(&mut self, cx: &mut Context<Self>) {
        for q in self.interview.questions.iter_mut() {
            q.answer = q.answer.trim().to_string();
        }
        if let Some(w) = self.state.read(cx).ws.clone() {
            let _ = pipeline::save_interview(&w.store, &self.interview);
        }
    }

    /// Write the intent from the description and the answers.
    fn write_intent(&mut self, cx: &mut Context<Self>) {
        self.collect_answers(cx);
        if !self.agent_ready(Pending::WriteIntent, cx) {
            return;
        }
        let interview = self.interview.clone();
        let label = tf("plan.writing_intent", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let reply = providers::complete(&s, "default", &pipeline::intent_prompt(&interview, &pipeline::platform_section(&w.store)), &w.root)?;
                let text = pipeline::clean_text(&reply);
                pipeline::save_intent(&w.store, text.trim())?;
                pipeline::clear_interview(&w.store)?;
                Ok(text)
            },
            |this, res, cx| match res {
                Ok(text) => {
                    this.pending_intent = Some(text.trim().to_string());
                    this.interview = Interview::default();
                    this.interview_n += 1;
                }
                Err(e) => this.toast(Err(e), cx),
            },
            cx,
        );
    }

    fn skip_interview(&mut self, cx: &mut Context<Self>) {
        if let Some(w) = self.state.read(cx).ws.clone() {
            let _ = pipeline::clear_interview(&w.store);
        }
        self.interview = Interview::default();
        self.interview_n += 1;
        cx.notify();
    }

    // ---- requirements and tasks --------------------------------------------

    /// Requirements from the intent (new or updated; ids are kept).
    fn derive(&mut self, cx: &mut Context<Self>) {
        self.save_intent(cx);
        let text = self.intent.clone();
        if text.trim().is_empty() {
            self.toast(Err(anyhow::anyhow!(t("flow.intent_empty"))), cx);
            return;
        }
        if !self.agent_ready(Pending::Derive, cx) {
            return;
        }
        let label = tf("plan.writing_reqs", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let m = manifest::load(&w.store);
                let rules = if m.in_use() { m.to_markdown() } else { String::new() };
                let prompt = pipeline::requirements_prompt(&text, &pipeline::platform_section(&w.store), &rules, &pipeline::requirements(&w.store));
                let reply = providers::complete(&s, "default", &prompt, &w.root)?;
                pipeline::apply_requirements(&w.store, &reply)
            },
            |this, res, cx| this.toast(res.map(|n| tf("flow.reqs_done", &[("n", &n.to_string())])), cx),
            cx,
        );
    }

    /// Tasks from the requirements, merged into the existing ones.
    fn generate(&mut self, cx: &mut Context<Self>) {
        if self.reqs.is_empty() {
            return;
        }
        self.save_req_edits(cx);
        if !self.agent_ready(Pending::Generate, cx) {
            return;
        }
        let worktree = self.state.read(cx).prefs.new_worktree;
        let label = tf("plan.writing_tasks", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let design = design_summary(&w.store);
                let prompt = pipeline::tasks_prompt(&pipeline::intent(&w.store), &pipeline::platform_section(&w.store), &pipeline::requirements(&w.store), &tasks::load(&w.store), &design);
                let reply = providers::complete(&s, "default", &prompt, &w.root)?;
                pipeline::apply_tasks(&w.store, &reply, worktree)
            },
            |this, res, cx| {
                this.toast(
                    res.map(|m| {
                        if m.merged > 0 {
                            tf("flow.tasks_merged", &[("n", &m.added.to_string()), ("m", &m.merged.to_string())])
                        } else {
                            tf("flow.tasks_done", &[("n", &m.added.to_string())])
                        }
                    }),
                    cx,
                )
            },
            cx,
        );
    }

    fn run_tasks(&mut self, ids: Vec<String>, cx: &mut Context<Self>) {
        let mut started = 0;
        let mut last = None;
        let mut error = None;
        self.state.update(cx, |s, cx| {
            for id in &ids {
                match cosmo_core::git::user_asked(|| s.orch.as_mut().map(|o| o.start_task(id))) {
                    Some(Ok(run)) => {
                        started += 1;
                        last = Some(run);
                    }
                    Some(Err(e)) => error = Some(e.to_string()),
                    None => {}
                }
            }
            if let Some(run) = last.clone() {
                s.selected_run = Some(run);
            }
            match error {
                Some(e) => s.toast(e, true),
                None if started > 0 => s.toast(tf("plan.started", &[("n", &started.to_string())]), false),
                None => {}
            }
            s.changed();
            if started == 1 {
                s.place = Place::Agents;
            }
            cx.notify();
        });
    }

    fn running(&self, task: &Task, cx: &App) -> Option<Status> {
        self.state.read(cx).runs.iter().filter(|r| r.task_id.as_deref() == Some(&task.id)).map(Status::of_run).max_by_key(|s| s.urgency())
    }

    // ---- optional steps ----------------------------------------------------

    fn set_step_enabled(&mut self, step: Step, on: bool, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        let _ = pipeline::update_state(&w.store, |s| s.steps.entry(step).or_default().enabled = on);
        self.page = if on {
            Page::Step(step)
        } else if self.page == Page::Step(step) {
            Page::Requirements
        } else {
            self.page
        };
        self.reload(cx);
    }

    /// Whether a step holds work: picks made by hand, a run, or files made.
    fn step_has_work(&self, step: Step, cx: &App) -> bool {
        let st = self.pstate.step(step);
        if st.ran_at > 0 || st.picks.is_some() {
            return true;
        }
        let Some(w) = self.state.read(cx).ws.clone() else { return false };
        pipeline::step_options(step, self.ptype).iter().any(|o| pipeline::option_output(&w.store, o.id).is_some())
    }

    /// The step's ×: remove it, asking first when it holds work.
    fn remove_step(&mut self, step: Step, cx: &mut Context<Self>) {
        if self.step_has_work(step, cx) {
            self.removing = Some(step);
            cx.notify();
        } else {
            self.set_step_enabled(step, false, cx);
        }
    }

    /// The project the Architecture page draws for (`None`: the workspace).
    fn scope(&self) -> Option<&ProjectScope> {
        self.arch_scope.as_ref().and_then(|id| self.scopes.iter().find(|p| &p.id == id))
    }

    /// The architecture diagrams picked for a project or the workspace.
    fn arch_picks(&self, scope: Option<&ProjectScope>) -> Vec<String> {
        match scope {
            Some(p) => self.pstate.project_picks(p),
            None => self.pstate.workspace_picks(self.ptype, &self.scopes),
        }
    }

    /// The Architecture options for a project, or for the workspace (with
    /// several projects: the views of the whole system, whatever its type).
    fn arch_options(&self, scope: Option<&ProjectScope>) -> Vec<pipeline::StepOption> {
        match scope {
            Some(p) => pipeline::step_options(Step::Architecture, p.ptype),
            None if !self.scopes.is_empty() => pipeline::workspace_options(self.ptype),
            None => pipeline::step_options(Step::Architecture, self.ptype),
        }
    }

    /// The picks a step shows: the Architecture page's are its project's.
    fn step_picks(&self, step: Step) -> Vec<String> {
        if step == Step::Architecture { self.arch_picks(self.scope()) } else { self.pstate.picks(step, self.ptype) }
    }

    fn toggle_pick(&mut self, step: Step, id: &str, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        let mut picks = self.step_picks(step);
        toggle(&mut picks, id);
        let project = if step == Step::Architecture { self.arch_scope.clone() } else { None };
        let _ = pipeline::update_state(&w.store, |s| match project {
            Some(id) => s.projects.entry(id).or_default().picks = Some(picks),
            None => s.steps.entry(step).or_default().picks = Some(picks),
        });
        self.reload(cx);
    }

    fn set_project_type(&mut self, t: ProjectType, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        if let Some(id) = self.arch_scope.clone() {
            // A project's type, and its recommended picks with it.
            let _ = pipeline::update_state(&w.store, |s| *s.projects.entry(id).or_default() = pipeline::ProjectPlan { project_type: Some(t), picks: None });
            self.reload(cx);
            return;
        }
        self.ptype = t;
        // Recommended picks follow the type until the user picks by hand.
        let _ = pipeline::update_state(&w.store, |s| {
            s.project_type = Some(t);
            if let Some(st) = s.steps.get_mut(&Step::Architecture) {
                st.picks = None;
            }
        });
        self.reload(cx);
    }

    fn run_step(&mut self, step: Step, from_code: bool, cx: &mut Context<Self>) {
        let picks = self.step_picks(step);
        let jobs = match self.scope() {
            Some(p) if step == Step::Architecture => pipeline::project_jobs(p, &picks, from_code),
            _ => pipeline::step_jobs(step, &picks, from_code),
        };
        if jobs.is_empty() {
            self.toast(Err(anyhow::anyhow!(t("plan.nothing_picked"))), cx);
            return;
        }
        if !self.agent_ready(Pending::Step(step), cx) {
            return;
        }
        self.run_jobs(jobs, vec![step], cx);
    }

    /// Run design jobs one after another (each may add follow-ups), then
    /// record the steps as made from the current sources.
    fn run_jobs(&mut self, jobs: Vec<Job>, steps: Vec<Step>, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        if self.busy.is_some() {
            return;
        }
        let settings = self.state.read(cx).config.oneshot_provider();
        cx.spawn(async move |this, cx| {
            let mut queue: VecDeque<Job> = jobs.into();
            let (mut made, mut errors, mut warnings) = (0usize, Vec::<String>::new(), Vec::<String>::new());
            while let Some(job) = queue.pop_front() {
                let label = tf("plan.making", &[("what", &job.title)]);
                let (w2, s2, j2) = (w.clone(), settings.clone(), job.clone());
                let Ok(task) = this.update(cx, |this, cx| {
                    this.busy = Some(label.into());
                    cx.notify();
                    blocking(cx, move || pipeline::run_job(&w2.store, &w2.root, &s2, &j2))
                }) else {
                    return;
                };
                match task.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted"))) {
                    Ok(ran) => {
                        made += 1;
                        queue.extend(ran.more);
                        warnings.extend(ran.warnings);
                    }
                    Err(e) => errors.push(format!("{}: {e}", job.title)),
                }
            }
            if made > 0 {
                for s in &steps {
                    let _ = pipeline::mark_ran(&w.store, *s);
                }
            }
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                let res = match errors.first() {
                    Some(e) if made == 0 => Err(anyhow::anyhow!(e.clone())),
                    Some(e) => Ok(tf("plan.made_some", &[("n", &made.to_string()), ("error", e.as_str())])),
                    None => Ok(tf("plan.made", &[("n", &made.to_string())])),
                };
                this.toast(res, cx);
                // What strayed from the Manifest's platform stays on screen last.
                if !warnings.is_empty() {
                    this.toast(Err(anyhow::anyhow!(warnings.join(" "))), cx);
                }
                this.reload(cx);
            });
        })
        .detach();
    }

    // ---- analysis ----------------------------------------------------------

    /// "Analyse this project": the dialog, ticked with what each project's type recommends.
    fn open_analysis(&mut self, cx: &mut Context<Self>) {
        let mut d = AnalysisDraft::default();
        d.diagrams.insert(None, self.arch_picks(None));
        for p in &self.scopes {
            d.diagrams.insert(Some(p.id.clone()), self.pstate.project_picks(p));
        }
        // Screens only where something has a user interface (or the step is on already).
        let ui = self.pstate.step(Step::UiDesign).enabled || pipeline::has_ui(self.ptype) || self.scopes.iter().any(|p| pipeline::has_ui(p.ptype));
        d.ui = if ui { self.pstate.picks(Step::UiDesign, self.ptype) } else { vec![] };
        self.analysis = Some(d);
        self.analysis_n += 1;
        cx.notify();
    }

    /// Read the code into the intent and requirements, then make what the dialog picked.
    fn analyse(&mut self, cx: &mut Context<Self>) {
        if self.busy.is_some() || self.analysis.is_none() {
            return;
        }
        if !self.agent_ready(Pending::Analyse, cx) {
            return;
        }
        let Some(d) = self.analysis.take() else { return };
        let workspace = d.diagrams.get(&None).cloned().unwrap_or_default();
        let projects: Vec<(ProjectScope, Vec<String>)> = self.scopes.iter().map(|p| (p.clone(), d.diagrams.get(&Some(p.id.clone())).cloned().unwrap_or_default())).collect();
        let ui = d.ui;
        let diagrams = !workspace.is_empty() || projects.iter().any(|(_, v)| !v.is_empty());
        let mut jobs = pipeline::step_jobs(Step::Architecture, &workspace, true);
        for (p, picks) in &projects {
            jobs.extend(pipeline::project_jobs(p, picks, true));
        }
        jobs.extend(pipeline::step_jobs(Step::UiDesign, &ui, true));
        let steps: Vec<Step> = [(diagrams, Step::Architecture), (!ui.is_empty(), Step::UiDesign)].into_iter().filter(|(on, _)| *on).map(|(_, s)| s).collect();
        let ptype = self.ptype;
        let label = tf("plan.analysing", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let reply = providers::complete(&s, "default", &pipeline::analysis_prompt(), &w.root)?;
                let n = pipeline::apply_analysis(&w.store, &reply)?;
                // What was picked is the steps' picks from now on.
                pipeline::update_state(&w.store, |st| {
                    if diagrams {
                        let a = st.steps.entry(Step::Architecture).or_default();
                        a.enabled = true;
                        a.picks = Some(workspace);
                        for (p, picks) in projects {
                            st.projects.entry(p.id).or_default().picks = Some(picks);
                        }
                        st.project_type.get_or_insert(ptype);
                    }
                    if !ui.is_empty() {
                        let u = st.steps.entry(Step::UiDesign).or_default();
                        u.enabled = true;
                        u.picks = Some(ui);
                    }
                })?;
                Ok(n)
            },
            move |this, res, cx| match res {
                Ok(n) => {
                    this.offer = false;
                    this.toast(Ok(tf("plan.analysed", &[("n", &n.to_string())])), cx);
                    if !jobs.is_empty() {
                        this.run_jobs(jobs, steps, cx);
                    }
                }
                Err(e) => this.toast(Err(e), cx),
            },
            cx,
        );
    }

    fn analysis_snap(&self) -> Option<AnalysisSnap> {
        let d = self.analysis.as_ref()?;
        let scope = |p: Option<&ProjectScope>| {
            let key = p.map(|p| p.id.clone());
            let ptype = p.map(|p| p.ptype).unwrap_or(self.ptype);
            let picks = d.diagrams.get(&key).cloned().unwrap_or_default();
            let all = d.all.contains(&key);
            let options = self.arch_options(p);
            let shown: Vec<AnOpt> = options
                .iter()
                .filter(|o| all || o.need != Need::Unusual || picks.iter().any(|x| x == o.id))
                .map(|o| AnOpt { id: o.id, label: pipeline::option_label(o.id), on: picks.iter().any(|x| x == o.id), rec: o.need == Need::Recommended })
                .collect();
            AnScope {
                key: key.unwrap_or_default(),
                label: match p {
                    Some(p) => p.name.clone(),
                    None if self.scopes.is_empty() => t("plan.an_this_project"),
                    None => t("plan.scope_workspace"),
                },
                // The workspace of several projects has no type of its own.
                type_label: if p.is_none() && !self.scopes.is_empty() { String::new() } else { t(ptype.key()) },
                hidden: options.len() - shown.len(),
                all,
                n: picks.len(),
                options: shown,
            }
        };
        let mut scopes = vec![scope(None)];
        scopes.extend(self.scopes.iter().map(|p| scope(Some(p))));
        let ui = pipeline::step_options(Step::UiDesign, self.ptype)
            .iter()
            .map(|o| AnOpt { id: o.id, label: pipeline::option_label(o.id), on: d.ui.iter().any(|x| x == o.id), rec: o.need == Need::Recommended })
            .collect();
        let n = d.diagrams.values().map(Vec::len).sum::<usize>() + d.ui.len();
        Some(AnalysisSnap { n: self.analysis_n, scopes, ui, summary: if n == 0 { t("plan.an_only_text") } else { tf("plan.an_summary", &[("n", &n.to_string())]) }, idle: self.busy.is_none() })
    }

    fn dismiss_offer(&mut self, cx: &mut Context<Self>) {
        if let Some(w) = self.state.read(cx).ws.clone() {
            let _ = pipeline::update_state(&w.store, |s| s.analysis_dismissed = true);
        }
        self.offer = false;
        cx.notify();
    }

    // ---- what the script draws ---------------------------------------------

    /// The stepper: every page of the flow, the current one active.
    fn stepper(&self) -> Vec<StepSnap> {
        let mut n = 0;
        self.page_items()
            .into_iter()
            .map(|it| {
                let page = Page::from_key(&it.page).unwrap_or(Page::Intent);
                let step = matches!(page, Page::Step(_));
                if !step {
                    n += 1;
                }
                StepSnap {
                    label: it.label,
                    icon: step.then_some(it.icon),
                    done: it.done,
                    num: if step { String::new() } else { n.to_string() },
                    active: page == self.page,
                    removable: step.then(|| it.page.clone()),
                    is_tasks: page == Page::Tasks,
                    stale: it.stale,
                    view: it.page,
                }
            })
            .collect()
    }

    /// The page's way on: make the next part when it is missing, else go to it.
    fn next(&self) -> Option<NextSnap> {
        let go = |page: Page, label: String| Some(NextSnap { label, icon: "arrow-right", primary: false, page: page.key() });
        match self.page {
            Page::Manifest => go(Page::Intent, t("flow.step_intent")),
            Page::Intent if self.reqs.is_empty() => Some(NextSnap { label: t("plan.derive"), icon: "sparkles", primary: true, page: Page::Requirements.key() }),
            Page::Intent => go(Page::Requirements, t("flow.step_reqs")),
            Page::Requirements if self.tasks.is_empty() && !self.reqs.is_empty() => {
                Some(NextSnap { label: t("flow.generate_tasks"), icon: "list-checks", primary: true, page: Page::Tasks.key() })
            }
            Page::Requirements | Page::Step(_) => {
                let pages = self.pages();
                let at = pages.iter().position(|p| *p == self.page)?;
                let to = *pages.get(at + 1)?;
                go(to, self.page_label(to))
            }
            Page::Tasks => None,
        }
    }

    fn page_label(&self, p: Page) -> String {
        match p {
            Page::Manifest => t("project.manifest"),
            Page::Intent => t("flow.step_intent"),
            Page::Requirements => t("flow.step_reqs"),
            Page::Tasks => t("flow.step_tasks"),
            Page::Step(s) => t(s.key()),
        }
    }

    /// "Next" on a page: make what is missing (requirements from the
    /// intent, tasks from the requirements), then show the next page.
    fn go_next(&mut self, cx: &mut Context<Self>) {
        let Some(next) = self.next() else { return };
        let Some(page) = Page::from_key(&next.page) else { return };
        if next.primary {
            match page {
                Page::Requirements => {
                    // No intent: say so and stay.
                    let empty = self.intent.trim().is_empty();
                    self.derive(cx);
                    if empty {
                        return;
                    }
                }
                Page::Tasks => self.generate(cx),
                _ => {}
            }
        }
        self.show(page, cx);
    }

    /// The platform the Manifest fixed, for the header.
    fn platform_snap(&self) -> PlatformSnap {
        PlatformSnap { label: self.platforms.iter().map(|p| t(p.key())).collect::<Vec<_>>().join(" + "), none: self.platforms.is_empty() }
    }

    fn intent_snap(&self) -> IntentSnap {
        IntentSnap {
            text: self.intent.clone(),
            rev: self.intent_rev,
            has_intent: !self.intent.trim().is_empty(),
            offer: self.offer,
            interviewing: !self.interview.questions.is_empty(),
            idea: self.interview.idea.clone(),
            n: self.interview_n,
            questions: self.interview.questions.iter().map(|q| QuestionSnap { question: q.question.clone(), hint: q.suggestion.clone(), answer: q.answer.clone() }).collect(),
        }
    }

    fn reqs_snap(&self) -> ReqsSnap {
        let fresh = self.reqs_fresh;
        let linked: Vec<String> = self.selected_task.as_ref().and_then(|id| self.tasks.iter().find(|t| &t.id == id)).map(|t| t.requirements.clone()).unwrap_or_default();
        let uncovered = if self.tasks.is_empty() { vec![] } else { pipeline::uncovered(&self.reqs, &self.tasks) };
        let rows = self
            .reqs
            .iter()
            .map(|r| {
                let open = self.selected_req.as_deref() == Some(&r.id);
                ReqSnap {
                    id: r.id.clone(),
                    priority: t(r.priority.key()),
                    level: priority_level(r.priority),
                    text: r.text.clone(),
                    wont: r.priority == Priority::Wont,
                    open,
                    sel: open || linked.contains(&r.id),
                    uncovered: uncovered.contains(&r.id),
                    kind: t(r.kind.key()),
                }
            })
            .collect();
        let editor = self.selected_req.as_ref().and_then(|id| self.reqs.iter().find(|r| &r.id == id)).map(|r| ReqEditor {
            id: r.id.clone(),
            n: self.req_n,
            text: self.req_text.clone(),
            acceptance: self.req_acc.clone(),
            kind: ReqKind::ALL.iter().position(|k| *k == r.kind).unwrap_or(0),
            priority: Priority::ALL.iter().position(|k| *k == r.priority).unwrap_or(0),
            linked: self.tasks.iter().filter(|t| t.requirements.contains(&r.id)).count(),
        });
        ReqsSnap {
            update: fresh == Fresh::Update,
            rows,
            editor,
            kinds: ReqKind::ALL.iter().map(|k| Labeled { key: format!("{k:?}"), label: t(k.key()) }).collect(),
            prios: Priority::ALL.iter().map(|k| Labeled { key: format!("{k:?}"), label: t(k.key()) }).collect(),
            adding: self.adding,
            adding_n: self.adding_n,
        }
    }

    fn ready(&self, cx: &App) -> Vec<String> {
        self.tasks.iter().filter(|t| t.status == TaskStatus::Todo && self.running(t, cx).is_none()).map(|t| t.id.clone()).collect()
    }

    fn tasks_snap(&self, cx: &App) -> TasksSnap {
        let fresh = self.tasks_fresh;
        let runs = &self.state.read(cx).runs;
        let groups_def = [("plan.in_progress", vec![TaskStatus::Doing, TaskStatus::Review]), ("plan.ready", vec![TaskStatus::Todo]), ("plan.done", vec![TaskStatus::Done])];
        let mut ix = 0;
        let mut groups = vec![];
        for (key, statuses) in groups_def {
            let mut rows = vec![];
            for task in self.tasks.iter().filter(|t| statuses.contains(&t.status)) {
                let running = self.running(task, cx);
                let status = match (running, task.status) {
                    (Some(s), _) => s,
                    (None, TaskStatus::Done) => Status::Done,
                    (None, TaskStatus::Review) => Status::Waiting,
                    (None, TaskStatus::Doing) => Status::Working,
                    (None, TaskStatus::Todo) => Status::Idle,
                };
                let run = runs.iter().filter(|r| r.task_id.as_deref() == Some(&task.id)).max_by_key(|r| r.started);
                rows.push(TaskSnap {
                    i: ix,
                    reqs: task.requirements.clone(),
                    id: task.id.clone(),
                    title: task.title.clone(),
                    status: natives::status_key(status),
                    done: task.status == TaskStatus::Done,
                    linked: self.selected_req.as_ref().is_some_and(|r| task.requirements.contains(r)),
                    sel: self.selected_task.as_deref() == Some(&task.id),
                    ready: task.status == TaskStatus::Todo && running.is_none(),
                    branch: run.and_then(|r| r.branch.clone()),
                    agent: run.map(|r| r.agent.id().to_string()).or_else(|| task.agent.as_ref().map(|a| a.agent.id().to_string())),
                    crew: run
                        .and_then(|r| r.crew_id.clone())
                        .or_else(|| task.crew.clone())
                        .map(|id| self.crews.iter().find(|c| c.id == id).map(|c| c.name.clone()).unwrap_or_else(|| t("crew.new_name"))),
                    checked: self.checked.contains(&task.id),
                    run: run.map(|r| r.id.clone()),
                    restart: matches!(task.status, TaskStatus::Doing | TaskStatus::Review) && !run.is_some_and(|r| r.state.is_live() || r.state == cosmo_core::orchestrator::RunState::Queued),
                });
                ix += 1;
            }
            if !rows.is_empty() {
                groups.push(TaskGroup { label: t(key), rows });
            }
        }
        TasksSnap { count: self.tasks.len(), update: fresh == Fresh::Update, uncovered: pipeline::uncovered(&self.reqs, &self.tasks).len(), groups }
    }

    fn step_snap(&self, step: Step, cx: &App) -> StepPage {
        let ws = self.state.read(cx).ws.clone();
        let st = self.pstate.step(step);
        let fresh = self.step_fresh(step);
        let scope = if step == Step::Architecture { self.scope() } else { None };
        let ptype = scope.map(|p| p.ptype).unwrap_or(self.ptype);
        let picks = self.step_picks(step);
        let system = step == Step::Architecture && scope.is_none() && !self.scopes.is_empty();
        let options = if step == Step::Architecture { self.arch_options(scope) } else { pipeline::step_options(step, ptype) };
        let mut groups = vec![];
        for (rec, key) in [(true, "plan.recommended_for"), (false, "plan.more_items")] {
            let items: Vec<OptionSnap> = options
                .iter()
                .filter(|o| (o.need == Need::Recommended) == rec)
                .map(|o| OptionSnap {
                    id: o.id,
                    label: pipeline::option_label(o.id).to_string(),
                    desc: pipeline::option_desc(o.id).to_string(),
                    on: picks.iter().any(|p| p == o.id),
                    unusual: o.need == Need::Unusual,
                    output: ws.as_ref().is_some_and(|w| match scope {
                        Some(p) => pipeline::project_output(&w.store, p, o.id).is_some(),
                        None => pipeline::option_output(&w.store, o.id).is_some(),
                    }),
                })
                .collect();
            if items.is_empty() {
                continue;
            }
            let label = if rec && system {
                t("plan.system_views")
            } else if rec && step == Step::Architecture {
                tf(key, &[("type", &t(ptype.key()))])
            } else if rec {
                t(&format!("{}.items", step.key()))
            } else {
                t(key)
            };
            groups.push(OptionGroup { label, options: items });
        }
        StepPage {
            key: format!("{step:?}"),
            icon: step_icon(step),
            title: t(step.key()),
            desc: t(&format!("{}.desc", step.key())),
            idle: self.busy.is_none(),
            run_label: if fresh == Fresh::New { t("plan.run_step") } else { t("plan.update") },
            fresh: match fresh {
                Fresh::New => "new",
                Fresh::UpToDate => "up_to_date",
                Fresh::Update => "update",
            },
            status: match fresh {
                Fresh::New => t("plan.not_run"),
                Fresh::UpToDate => tf("plan.ran_ago", &[("ago", &ago(st.ran_at))]),
                Fresh::Update => t("plan.sources_changed"),
            },
            no_reqs: self.reqs.is_empty(),
            ptype: (step == Step::Architecture && !system)
                .then(|| ProjectTypeSnap { label: t(ptype.key()), options: ProjectType::ALL.iter().map(|&pt| Choice { key: format!("{pt:?}"), label: t(pt.key()), on: pt == ptype }).collect() }),
            // Several projects: whose diagrams the page shows (the workspace's first).
            projects: (step == Step::Architecture && !self.scopes.is_empty()).then(|| {
                let mut v = vec![Choice { key: String::new(), label: t("plan.scope_workspace"), on: self.arch_scope.is_none() }];
                v.extend(self.scopes.iter().map(|p| Choice { key: p.id.clone(), label: p.name.clone(), on: self.arch_scope.as_deref() == Some(p.id.as_str()) }));
                v
            }),
            groups,
        }
    }

    /// "Open" on an option: its diagram (Project opens it) or its file.
    fn open_output(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        // The option ids are the pipeline's own (`&'static str`).
        let Some(id) = Step::ALL.iter().flat_map(|s| pipeline::step_options(*s, self.ptype)).map(|o| o.id).find(|o| *o == id) else { return };
        let out = match self.scope() {
            Some(p) => pipeline::project_output(&w.store, p, id),
            None => pipeline::option_output(&w.store, id),
        };
        match out {
            Some(pipeline::Output::Diagram(key)) => cx.emit(PlanEvent::OpenDiagram(key)),
            Some(pipeline::Output::File(path)) => crate::ui::system::open(&path, cx),
            None => {}
        }
    }

    fn props(&self, cx: &App) -> Props {
        let filter = self.selected_req.as_ref().and_then(|id| self.reqs.iter().find(|r| &r.id == id)).map(|r| FilterSnap {
            id: r.id.clone(),
            text: r.text.clone(),
            n: self.tasks.iter().filter(|t| t.requirements.contains(&r.id)).count(),
        });
        Props {
            page: self.page.key(),
            busy: self.busy.as_ref().map(|b| b.to_string()),
            platform: self.platform_snap(),
            next: self.next(),
            filter,
            stepper: self.stepper(),
            steps_menu: Step::ALL.iter().map(|&s| StepMenu { key: format!("{s:?}"), label: t(s.key()), icon: step_icon(s), on: self.pstate.step(s).enabled }).collect(),
            intent: self.intent_snap(),
            reqs: self.reqs_snap(),
            tasks: self.tasks_snap(cx),
            step: match self.page {
                Page::Step(s) => Some(self.step_snap(s, cx)),
                _ => None,
            },
            analysis: self.analysis_snap(),
            agent_ask: self.agent_ask_snap(cx),
            assign: self.assign_snap(cx),
        }
    }
}

#[derive(Serialize)]
struct StepSnap {
    label: String,
    icon: Option<&'static str>,
    done: bool,
    num: String,
    view: String,
    stale: bool,
    active: bool,
    removable: Option<String>,
    is_tasks: bool,
}

#[derive(Serialize)]
struct NextSnap {
    label: String,
    icon: &'static str,
    /// Makes the next part first (requirements, tasks).
    primary: bool,
    page: String,
}

#[derive(Serialize)]
struct PlatformSnap {
    label: String,
    none: bool,
}

/// The requirement whose tasks the Tasks page marks.
#[derive(Serialize)]
struct FilterSnap {
    id: String,
    text: String,
    n: usize,
}

#[derive(Serialize)]
struct StepMenu {
    key: String,
    label: String,
    icon: &'static str,
    on: bool,
}

#[derive(Serialize)]
struct QuestionSnap {
    question: String,
    hint: String,
    answer: String,
}

#[derive(Serialize)]
struct IntentSnap {
    text: String,
    rev: u64,
    has_intent: bool,
    offer: bool,
    interviewing: bool,
    idea: String,
    n: u64,
    questions: Vec<QuestionSnap>,
}

#[derive(Serialize)]
struct ReqSnap {
    id: String,
    priority: String,
    level: u8,
    text: String,
    wont: bool,
    open: bool,
    sel: bool,
    uncovered: bool,
    kind: String,
}

#[derive(Serialize)]
struct ReqEditor {
    id: String,
    n: u64,
    text: String,
    acceptance: String,
    kind: usize,
    priority: usize,
    linked: usize,
}

#[derive(Serialize)]
struct Labeled {
    key: String,
    label: String,
}

#[derive(Serialize)]
struct ReqsSnap {
    update: bool,
    rows: Vec<ReqSnap>,
    editor: Option<ReqEditor>,
    kinds: Vec<Labeled>,
    prios: Vec<Labeled>,
    adding: bool,
    adding_n: u64,
}

#[derive(Serialize)]
struct TaskSnap {
    i: usize,
    /// The requirement ids it traces to (links on the selected task).
    reqs: Vec<String>,
    id: String,
    title: String,
    status: &'static str,
    done: bool,
    linked: bool,
    sel: bool,
    ready: bool,
    branch: Option<String>,
    agent: Option<String>,
    /// The crew's name when a crew takes it.
    crew: Option<String>,
    checked: bool,
    /// Its latest session (opened from the row).
    run: Option<String>,
    /// In progress or in review with no agent running: it can start again.
    restart: bool,
}

/// One entry of a "who does it" picker (the ticked tasks', a task's Run).
#[derive(Serialize)]
pub(crate) struct AssignItem {
    key: String,
    label: String,
    agent: Option<String>,
    /// A crew's id: the menu shows the crew's own mark.
    crew: Option<String>,
}

/// A task picker's entries: the default agent and the installed agents,
/// then the crews.
pub(crate) fn assign_items(config: &cosmo_core::config::AppConfig, crews: &[cosmo_core::crew::Crew]) -> (Vec<AssignItem>, Vec<AssignItem>) {
    let mut agents = vec![AssignItem { key: "default".into(), label: tf("plan.assign_default", &[("agent", config.default_agent.label())]), agent: Some(config.default_agent.id().to_string()), crew: None }];
    agents.extend(crate::ui::agent_picker::enabled_agents(config).into_iter().map(|k| AssignItem { key: format!("agent:{}", k.id()), label: k.label().to_string(), agent: Some(k.id().to_string()), crew: None }));
    let crews = crews
        .iter()
        .map(|c| AssignItem { key: format!("crew:{}", c.id), label: if c.name.is_empty() { t("crew.new_name") } else { c.name.clone() }, agent: None, crew: Some(c.id.clone()) })
        .collect();
    (agents, crews)
}

/// Give tasks `ids` to the picker entry `key`: the default agent
/// (`default`), an agent (`agent:<id>`, its default settings) or a crew
/// (`crew:<id>`).
pub(crate) fn assign_tasks(store: &cosmo_core::store::Store, ids: &[String], key: &str, config: &cosmo_core::config::AppConfig) -> anyhow::Result<()> {
    let (crew, agent) = match key.split_once(':') {
        Some(("crew", id)) => (Some(id.to_string()), None),
        Some(("agent", id)) => {
            let Some(k) = AgentKind::from_id(id) else { anyhow::bail!("unknown agent {id}") };
            let p = config.provider(k);
            (None, Some(cosmo_core::crew::Seat { role: "agent".into(), agent: k, model: p.default_model, effort: p.default_effort, permission: p.default_permission, instructions: String::new() }))
        }
        _ => (None, None),
    };
    tasks::assign(store, ids, crew, agent)
}

/// The bar over the list while tasks are ticked.
#[derive(Serialize)]
struct AssignSnap {
    n: usize,
    agents: Vec<AssignItem>,
    crews: Vec<AssignItem>,
}

#[derive(Serialize)]
struct AgentOption {
    id: String,
    label: String,
}

/// Which agent a waiting one-shot job should run on.
#[derive(Serialize)]
struct AgentAskSnap {
    n: u64,
    body: String,
    none: bool,
    options: Vec<AgentOption>,
}

#[derive(Serialize)]
struct TaskGroup {
    label: String,
    rows: Vec<TaskSnap>,
}

#[derive(Serialize)]
struct TasksSnap {
    count: usize,
    update: bool,
    uncovered: usize,
    groups: Vec<TaskGroup>,
}

#[derive(Serialize)]
struct OptionSnap {
    id: &'static str,
    label: String,
    desc: String,
    on: bool,
    unusual: bool,
    output: bool,
}

#[derive(Serialize)]
struct OptionGroup {
    label: String,
    options: Vec<OptionSnap>,
}

#[derive(Serialize)]
struct Choice {
    key: String,
    label: String,
    on: bool,
}

#[derive(Serialize)]
struct ProjectTypeSnap {
    label: String,
    options: Vec<Choice>,
}

#[derive(Serialize)]
struct StepPage {
    key: String,
    icon: &'static str,
    title: String,
    desc: String,
    idle: bool,
    run_label: String,
    fresh: &'static str,
    status: String,
    no_reqs: bool,
    ptype: Option<ProjectTypeSnap>,
    projects: Option<Vec<Choice>>,
    groups: Vec<OptionGroup>,
}

/// The analysis dialog.
#[derive(Serialize)]
struct AnalysisSnap {
    n: u64,
    /// The workspace, then each project.
    scopes: Vec<AnScope>,
    ui: Vec<AnOpt>,
    summary: String,
    idle: bool,
}

#[derive(Serialize)]
struct AnScope {
    /// The project id; empty for the workspace.
    key: String,
    label: String,
    type_label: String,
    options: Vec<AnOpt>,
    /// Kinds not useful for its type, listed only with `all`.
    hidden: usize,
    all: bool,
    n: usize,
}

#[derive(Serialize)]
struct AnOpt {
    id: &'static str,
    label: String,
    on: bool,
    rec: bool,
}

#[derive(Serialize)]
struct Props {
    page: String,
    busy: Option<String>,
    platform: PlatformSnap,
    next: Option<NextSnap>,
    filter: Option<FilterSnap>,
    stepper: Vec<StepSnap>,
    steps_menu: Vec<StepMenu>,
    intent: IntentSnap,
    reqs: ReqsSnap,
    tasks: TasksSnap,
    assign: AssignSnap,
    step: Option<StepPage>,
    analysis: Option<AnalysisSnap>,
    agent_ask: Option<AgentAskSnap>,
}

#[derive(Deserialize)]
struct ViewArg {
    view: String,
}

#[derive(Deserialize)]
struct StepArg {
    step: String,
}

#[derive(Deserialize)]
struct StepOn {
    step: String,
    on: bool,
}

#[derive(Deserialize)]
struct TextArg {
    which: String,
    text: String,
}

#[derive(Deserialize)]
struct Answer {
    i: usize,
    text: String,
}

#[derive(Deserialize)]
struct On {
    on: bool,
}

#[derive(Deserialize)]
struct IdOpt {
    id: Option<String>,
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

#[derive(Deserialize)]
struct RunTask {
    id: String,
    key: Option<String>,
}

#[derive(Deserialize)]
struct IdIx {
    id: String,
    i: usize,
}

#[derive(Deserialize)]
struct Key {
    key: String,
}

#[derive(Deserialize)]
struct Pick {
    step: String,
    id: String,
}

#[derive(Deserialize)]
struct ScopePick {
    /// The project id; empty for the workspace.
    scope: String,
    id: String,
}

#[derive(Deserialize)]
struct ScopeArg {
    scope: String,
}

#[derive(Deserialize)]
struct AddReq {
    text: String,
}

// What the optional steps produced, for the task prompt.
fn design_summary(store: &cosmo_core::store::Store) -> String {
    let st = pipeline::state(store);
    let mut lines = vec![];
    for s in st.enabled() {
        if st.step(s).ran_at > 0 {
            lines.push(format!("- {}", cosmo_core::i18n::t(s.key())));
        }
    }
    let design = if lines.is_empty() {
        String::new()
    } else {
        format!(
            "\n## Design that exists\nRead it before planning (diagrams in .cosmo/diagrams and diagrams/, contracts in contracts/, screens in .cosmo/ui, documents in docs/):\n{}\n",
            lines.join("\n")
        )
    };
    // UI tasks name the screens they implement, to be built 1:1.
    design + &cosmo_core::screens::tasks_note(store)
}

impl Render for PlanView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        if !self.intent_focused
            && let Some(text) = self.pending_intent.take()
        {
            self.intent = text;
            self.intent_rev += 1;
        }
        if let Page::Step(s) = self.page
            && !self.pstate.step(s).enabled
            && std::env::var("COSMO_PLAN_VIEW").is_err()
        {
            self.page = Page::Requirements;
        }
        // The Manifest page is a page of its own, placed inside the Plan's.
        if self.page == Page::Manifest {
            let m = match &self.manifest {
                Some(m) => m.clone(),
                None => {
                    let m = cx.new(|cx| ManifestPage::new(self.state.clone(), window, cx));
                    self.manifest = Some(m.clone());
                    m
                }
            };
            natives::put_view("plan-manifest", m);
        }
        let me = cx.entity().downgrade();
        let surface = jsui::surface("plan", "plan")
            .props(self.props(cx))
            .on("view", on(&me, |this, p: ViewArg, _, cx| {
                if let Some(page) = Page::from_key(&p.view) {
                    this.show(page, cx);
                }
            }))
            .on("next", on(&me, |this, _: Value, _, cx| this.go_next(cx)))
            .on("show_tasks", on(&me, |this, p: Id, _, cx| {
                // The requirement stays selected: the Tasks page marks its tasks.
                this.save_req_edits(cx);
                this.selected_task = None;
                this.selected_req = Some(p.id);
                this.show(Page::Tasks, cx);
            }))
            .on("show_req", on(&me, |this, p: Id, _, cx| {
                this.show(Page::Requirements, cx);
                this.select_req(Some(p.id), cx);
            }))
            .on("clear_filter", on(&me, |this, _: Value, _, cx| this.select_req(None, cx)))
            .on("ask", on(&me, |this, _: Value, _, cx| this.ask_questions(cx)))
            .on("derive", on(&me, |this, _: Value, _, cx| this.derive(cx)))
            .on("generate", on(&me, |this, _: Value, _, cx| this.generate(cx)))
            .on("offer", on(&me, |this, _: Value, _, cx| this.open_analysis(cx)))
            .on("an_close", on(&me, |this, _: Value, _, cx| {
                this.analysis = None;
                cx.notify();
            }))
            .on("an_pick", on(&me, |this, p: ScopePick, _, cx| {
                let key = (!p.scope.is_empty()).then_some(p.scope);
                if let Some(d) = this.analysis.as_mut()
                    && Kind::from_id(&p.id).is_some()
                {
                    toggle(d.diagrams.entry(key).or_default(), &p.id);
                    cx.notify();
                }
            }))
            .on("an_all", on(&me, |this, p: ScopeArg, _, cx| {
                let key = (!p.scope.is_empty()).then_some(p.scope);
                if let Some(d) = this.analysis.as_mut()
                    && !d.all.remove(&key)
                {
                    d.all.insert(key);
                }
                cx.notify();
            }))
            .on("an_ui", on(&me, |this, p: Id, _, cx| {
                if let Some(d) = this.analysis.as_mut() {
                    toggle(&mut d.ui, &p.id);
                    cx.notify();
                }
            }))
            .on("arch_scope", on(&me, |this, p: Key, _, cx| {
                this.arch_scope = (!p.key.is_empty()).then_some(p.key);
                cx.notify();
            }))
            .on("step_enabled", on(&me, |this, p: StepOn, _, cx| {
                if let Some(s) = step_of(&p.step) {
                    this.set_step_enabled(s, p.on, cx);
                }
            }))
            .on("remove_step", on(&me, |this, p: StepArg, _, cx| {
                if let Some(s) = step_of(&p.step) {
                    this.remove_step(s, cx);
                }
            }))
            .on("text", on(&me, |this, p: TextArg, _, _| match p.which.as_str() {
                "intent" => this.intent = p.text,
                "req_text" => this.req_text = p.text,
                _ => this.req_acc = p.text,
            }))
            .on("intent_focus", on(&me, |this, p: On, _, cx| {
                this.intent_focused = p.on;
                if !p.on {
                    this.save_intent(cx);
                    // A change on disk that waited for the field.
                    cx.notify();
                }
            }))
            .on("answer", on(&me, |this, p: Answer, _, _| {
                if let Some(q) = this.interview.questions.get_mut(p.i) {
                    q.answer = p.text;
                }
            }))
            .on("answers_blur", on(&me, |this, _: Value, _, cx| this.collect_answers(cx)))
            .on("write_intent", on(&me, |this, _: Value, _, cx| this.write_intent(cx)))
            .on("skip_interview", on(&me, |this, _: Value, _, cx| this.skip_interview(cx)))
            .on("analyse", on(&me, |this, _: Value, _, cx| this.analyse(cx)))
            .on("not_now", on(&me, |this, _: Value, _, cx| this.dismiss_offer(cx)))
            .on("select_req", on(&me, |this, p: IdOpt, _, cx| this.select_req(p.id, cx)))
            .on("req_blur", on(&me, |this, _: Value, _, cx| this.save_req_edits(cx)))
            .on("req_kind", on(&me, |this, p: IdIx, _, cx| {
                if let Some(&k) = ReqKind::ALL.get(p.i) {
                    this.edit_req(&p.id, |r| r.kind = k, cx);
                }
            }))
            .on("req_priority", on(&me, |this, p: IdIx, _, cx| {
                if let Some(&pr) = Priority::ALL.get(p.i) {
                    this.edit_req(&p.id, |r| r.priority = pr, cx);
                }
            }))
            .on("delete_req", on(&me, |this, p: Id, _, cx| this.delete_req(p.id, cx)))
            .on("adding", on(&me, |this, p: On, _, cx| {
                if p.on && !this.adding {
                    this.adding_n += 1;
                }
                this.adding = p.on;
                cx.notify();
            }))
            .on("add_req", on(&me, |this, p: AddReq, _, cx| this.add_req(p.text, cx)))
            .on("select_task", on(&me, |this, p: Id, _, cx| {
                this.save_req_edits(cx);
                this.selected_req = None;
                this.selected_task = if this.selected_task.as_deref() == Some(p.id.as_str()) { None } else { Some(p.id) };
                cx.notify();
            }))
            // From its Run menu: by whom first (as the ticked tasks' picker).
            .on("run_task", on(&me, |this, p: RunTask, _, cx| {
                if let Some(key) = &p.key {
                    this.assign_ids(std::slice::from_ref(&p.id), key, cx);
                }
                this.run_tasks(vec![p.id], cx);
            }))
            .on("open_run", on(&me, |this, p: Id, _, cx| this.open_run(p.id, cx)))
            .on("restart_task", on(&me, |this, p: Id, _, cx| this.restart_task(&p.id, cx)))
            .on("check_task", on(&me, |this, p: Id, _, cx| this.check_task(p.id, cx)))
            .on(
                "uncheck_all",
                on(&me, |this, _: Value, _, cx| {
                    this.checked.clear();
                    cx.notify();
                }),
            )
            .on("assign", on(&me, |this, p: Key, _, cx| this.assign(&p.key, cx)))
            .on("run_checked", on(&me, |this, _: Value, _, cx| this.run_checked(cx)))
            .on("pick_agent", on(&me, |this, p: Id, _, cx| {
                if let Some(k) = AgentKind::from_id(&p.id) {
                    this.pick_agent(k, cx);
                }
            }))
            .on("agent_close", on(&me, |this, _: Value, _, cx| {
                this.asking_agent = None;
                cx.notify();
            }))
            .on("run_step", on(&me, |this, p: StepArg, _, cx| {
                if let Some(s) = step_of(&p.step) {
                    this.run_step(s, false, cx);
                }
            }))
            .on("project_type", on(&me, |this, p: Key, _, cx| {
                if let Some(&pt) = ProjectType::ALL.iter().find(|pt| format!("{pt:?}") == p.key) {
                    this.set_project_type(pt, cx);
                }
            }))
            .on("pick", on(&me, |this, p: Pick, _, cx| {
                if let Some(s) = step_of(&p.step)
                    && let Some(o) = pipeline::step_options(s, this.ptype).into_iter().find(|o| o.id == p.id)
                {
                    this.toggle_pick(s, o.id, cx);
                }
            }))
            .on("open_output", on(&me, |this, p: Id, _, cx| this.open_output(&p.id, cx)));
        let confirm = self.removing.map(|s| {
            let c = Confirm { title: tf("plan.remove_step_title", &[("step", &t(s.key()))]), body: t("plan.remove_step_body"), action: t("common.remove"), danger: true };
            confirm_dialog(
                c,
                cx.listener(|this, _, _, cx| {
                    this.removing = None;
                    cx.notify();
                }),
                cx.listener(move |this, _, _, cx| {
                    this.removing = None;
                    this.set_step_enabled(s, false, cx);
                }),
                window,
                cx,
            )
        });
        let many = self.many.as_ref().map(|ids| {
            let n = ids.len().to_string();
            let c = Confirm { title: tf("plan.many_title", &[("n", &n)]), body: tf("plan.many_body", &[("max", &MANY_TASKS.to_string())]), action: tf("plan.many_go", &[("n", &n)]), danger: false };
            confirm_dialog(
                c,
                cx.listener(|this, _, _, cx| {
                    this.many = None;
                    cx.notify();
                }),
                cx.listener(|this, _, _, cx| {
                    if let Some(ids) = this.many.take() {
                        this.checked.clear();
                        this.run_tasks(ids, cx);
                    }
                }),
                window,
                cx,
            )
        });
        // The asking dialog is the app's confirm (a script surface too).
        div().size_full().child(surface).children(confirm).children(many)
    }
}

#[cfg(test)]
mod tests {
    use super::{assign_items, assign_tasks};
    use cosmo_core::config::AppConfig;
    use cosmo_core::providers::AgentKind;
    use cosmo_core::store::Store;
    use cosmo_core::tasks::{self, Task};

    /// The pickers' keys give a task to an agent, a crew or back to the default agent.
    #[test]
    fn a_picker_key_gives_tasks_their_agent_or_crew() {
        let dir = std::env::temp_dir().join(format!("cosmo-assign-{}", std::process::id()));
        let store = Store::new(&dir);
        store.ensure().unwrap();
        let config = AppConfig::default();
        let a = tasks::add(&store, Task::new("one", "")).unwrap();
        let ids = [a.id.clone()];
        let get = || tasks::load(&store).into_iter().find(|t| t.id == a.id).unwrap();

        assign_tasks(&store, &ids, &format!("agent:{}", AgentKind::CODEX.id()), &config).unwrap();
        assert_eq!(get().agent.map(|s| s.agent), Some(AgentKind::CODEX));
        assign_tasks(&store, &ids, "crew:c-1", &config).unwrap();
        assert_eq!((get().crew.as_deref(), get().agent.is_none()), (Some("c-1"), true));
        assign_tasks(&store, &ids, "default", &config).unwrap();
        assert!(get().crew.is_none() && get().agent.is_none());
        assert!(assign_tasks(&store, &ids, "agent:nope", &config).is_err());

        // The default agent leads the list; a crew without a name is called as in its list.
        let crew = cosmo_core::crew::Crew { id: "c-1".into(), ..Default::default() };
        let (agents, crews) = assign_items(&config, &[crew]);
        assert_eq!(agents[0].key, "default");
        assert_eq!((crews[0].key.as_str(), crews[0].crew.as_deref()), ("crew:c-1", Some("c-1")));
        assert_eq!(crews[0].label, crate::i18n::t("crew.new_name"));
        let _ = std::fs::remove_dir_all(dir);
    }
}
