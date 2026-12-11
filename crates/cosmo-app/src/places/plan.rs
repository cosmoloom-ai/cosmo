//! Project › Plan: Intent → Requirements → Tasks in three columns, plus the
//! optional design steps the user adds (architecture & diagrams, database,
//! API contracts, UI design, documents), each on its own page.
//!
//! The intent can come from a short interview (questions answered inline);
//! requirements are edited in place and keep their ids; tasks are generated
//! without duplicates. Selecting a requirement highlights its tasks and the
//! other way round. A folder with code and no plan offers "Analyse this
//! project" in place — never a popup.

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::state::{AppState, Place};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::model::ago;
use cosmo_core::pipeline::{self, Fresh, Interview, Job, Need, PipelineState, Priority, ProjectType, ReqKind, Requirement, Step};
use cosmo_core::tasks::{self, Task, TaskStatus};
use cosmo_core::{manifest, providers};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState, Textarea, TextareaState};
use gpui_kit::*;
use std::collections::VecDeque;

/// Requests the Project place handles (it owns the diagrams page).
pub enum PlanEvent {
    OpenDiagram(String),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum View {
    Flow,
    Step(Step),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Menu {
    None,
    More,
    Steps,
    ProjectType,
}

pub struct PlanView {
    state: Entity<AppState>,
    view: View,
    intent: Entity<TextareaState>,
    /// Text to put into the intent editor at the next render (needs a window).
    pending_intent: Option<String>,
    reqs: Vec<Requirement>,
    tasks: Vec<Task>,
    pstate: PipelineState,
    ptype: ProjectType,
    interview: Interview,
    answers: Vec<Entity<InputState>>,
    answer_subs: Vec<Subscription>,
    selected_req: Option<String>,
    selected_task: Option<String>,
    req_text: Entity<TextareaState>,
    req_acc: Entity<TextareaState>,
    /// Load the selected requirement into the editors at the next render.
    load_req: bool,
    new_req: Entity<InputState>,
    adding: bool,
    busy: Option<SharedString>,
    menu: Menu,
    /// Asking whether to remove a step that has work in it.
    removing: Option<Step>,
    offer: bool,
    analyse_diagrams: bool,
    analyse_ui: bool,
    rev: u64,
    _subs: Vec<Subscription>,
}

impl EventEmitter<PlanEvent> for PlanView {}

fn priority_level(p: Priority) -> u8 {
    match p {
        Priority::Must => 0,
        Priority::Should => 1,
        Priority::Could | Priority::Wont => 2,
    }
}

fn step_icon(s: Step) -> IconName {
    match s {
        Step::Architecture => IconName::Shapes,
        Step::Database => IconName::Database,
        Step::Api => IconName::Plug,
        Step::UiDesign => IconName::Monitor,
        Step::Documents => IconName::FileText,
    }
}

fn step_from_env(name: &str) -> Option<Step> {
    Some(match name.to_ascii_lowercase().as_str() {
        "architecture" | "diagrams" => Step::Architecture,
        "database" | "erd" => Step::Database,
        "api" => Step::Api,
        "ui" => Step::UiDesign,
        "docs" | "documents" => Step::Documents,
        _ => return None,
    })
}

/// A 16 px checkbox drawn like the design's controls.
fn check_box(on: bool, cx: &App) -> Div {
    let p = pal(cx);
    div()
        .size(px(16.))
        .flex_none()
        .rounded(px(4.))
        .flex()
        .items_center()
        .justify_center()
        .when(on, |d| d.bg(p.accent).child(ico(IconName::Check, 11., p.accent_fg)))
        .when(!on, |d| d.border_1().border_color(p.line_strong).when(!p.dark, |d| d.bg(p.sheet)))
}

impl PlanView {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let text = state.read(cx).ws.as_ref().map(|w| pipeline::intent(&w.store)).unwrap_or_default();
        let intent = cx.new(|cx| TextareaState::new(window, cx).auto_grow(6, 40).placeholder(t("flow.intent_placeholder")).default_value(text));
        let new_req = cx.new(|cx| InputState::new(window, cx).placeholder(t("flow.add_req")));
        let req_text = cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 12).placeholder(t("flow.req_text_placeholder")));
        let req_acc = cx.new(|cx| TextareaState::new(window, cx).auto_grow(2, 12).placeholder(t("flow.acceptance_placeholder")));
        let subs = vec![
            cx.observe(&state, |this, state, cx| {
                if state.read(cx).revision != this.rev {
                    this.reload(cx);
                }
            }),
            cx.subscribe(&intent, |this, _, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::Blur) {
                    this.save_intent(cx);
                }
            }),
            cx.subscribe(&req_text, |this, _, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::Blur) {
                    this.save_req_edits(cx);
                }
            }),
            cx.subscribe(&req_acc, |this, _, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::Blur) {
                    this.save_req_edits(cx);
                }
            }),
            cx.subscribe_in(&new_req, window, |this, _, ev: &InputEvent, window, cx| match ev {
                InputEvent::PressEnter { .. } => this.add_req(window, cx),
                InputEvent::Blur => {
                    this.adding = false;
                    cx.notify();
                }
                _ => {}
            }),
        ];
        // Developer aid for screenshots: open a step page directly.
        let view = std::env::var("COSMO_PLAN_VIEW").ok().and_then(|v| step_from_env(&v)).map(View::Step).unwrap_or(View::Flow);
        let mut this = Self {
            state,
            view,
            intent,
            pending_intent: None,
            reqs: vec![],
            tasks: vec![],
            pstate: PipelineState::default(),
            ptype: ProjectType::default(),
            interview: Interview::default(),
            answers: vec![],
            answer_subs: vec![],
            selected_req: None,
            selected_task: None,
            req_text,
            req_acc,
            load_req: false,
            new_req,
            adding: false,
            busy: None,
            menu: Menu::None,
            removing: None,
            offer: false,
            analyse_diagrams: false,
            analyse_ui: false,
            rev: 0,
            _subs: subs,
        };
        this.reload(cx);
        this.check_offer(cx);
        this
    }

    fn reload(&mut self, cx: &mut Context<Self>) {
        self.rev = self.state.read(cx).revision;
        if let Some(w) = self.state.read(cx).ws.clone() {
            self.reqs = pipeline::requirements(&w.store);
            self.tasks = tasks::load(&w.store);
            self.pstate = pipeline::state(&w.store);
            self.ptype = self.pstate.project_type.unwrap_or(self.ptype);
            let interview = pipeline::interview(&w.store);
            if interview != self.interview {
                self.interview = interview;
                self.answers.clear();
            }
            // The intent changed on disk (an agent, the analysis): show it.
            let disk = pipeline::intent(&w.store);
            if disk != self.intent.read(cx).value().as_ref() && self.pending_intent.is_none() {
                self.pending_intent = Some(disk);
            }
            if self.selected_req.as_ref().is_some_and(|id| !self.reqs.iter().any(|r| &r.id == id)) {
                self.selected_req = None;
            }
        }
        cx.notify();
    }

    /// Work out in the background whether to offer an analysis, and the project type.
    fn check_offer(&mut self, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        let job = blocking(cx, move || (pipeline::offer_analysis(&w.store, &w.root), pipeline::project_type(&w.store, &w.root)));
        cx.spawn(async move |this, cx| {
            if let Some((offer, ptype)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.offer = offer;
                    if this.pstate.project_type.is_none() {
                        this.ptype = ptype;
                    }
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn save_intent(&mut self, cx: &mut Context<Self>) {
        let text = self.intent.read(cx).value().to_string();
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
        // The editors still hold the previous requirement until the next render.
        if self.load_req {
            return;
        }
        let Some(id) = self.selected_req.clone() else { return };
        let text = self.req_text.read(cx).value().trim().to_string();
        let acc = self.req_acc.read(cx).value().trim().to_string();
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
        self.selected_req = id;
        self.load_req = true;
        cx.notify();
    }

    fn delete_req(&mut self, id: String, cx: &mut Context<Self>) {
        self.selected_req = None;
        self.change_reqs(|all| all.retain(|r| r.id != id), cx);
    }

    fn add_req(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let text = self.new_req.read(cx).value().trim().to_string();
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
        self.new_req.update(cx, |s, cx| s.set_value("", window, cx));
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
        self.menu = Menu::None;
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

    // ---- intent ----------------------------------------------------------

    /// Start the interview: the model asks a few clarifying questions.
    fn ask_questions(&mut self, cx: &mut Context<Self>) {
        self.save_intent(cx);
        let idea = self.intent.read(cx).value().trim().to_string();
        if idea.is_empty() {
            self.toast(Err(anyhow::anyhow!(t("flow.intent_empty"))), cx);
            return;
        }
        let label = tf("plan.asking", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let reply = providers::complete(&s, "default", &pipeline::interview_prompt(&idea), &w.root)?;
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
        for (q, a) in self.interview.questions.iter_mut().zip(&self.answers) {
            q.answer = a.read(cx).value().trim().to_string();
        }
        if let Some(w) = self.state.read(cx).ws.clone() {
            let _ = pipeline::save_interview(&w.store, &self.interview);
        }
    }

    /// Write the intent from the description and the answers.
    fn write_intent(&mut self, cx: &mut Context<Self>) {
        self.collect_answers(cx);
        let interview = self.interview.clone();
        let label = tf("plan.writing_intent", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let reply = providers::complete(&s, "default", &pipeline::intent_prompt(&interview), &w.root)?;
                let text = pipeline::clean_text(&reply);
                pipeline::save_intent(&w.store, text.trim())?;
                pipeline::clear_interview(&w.store)?;
                Ok(text)
            },
            |this, res, cx| match res {
                Ok(text) => {
                    this.pending_intent = Some(text.trim().to_string());
                    this.interview = Interview::default();
                    this.answers.clear();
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
        self.answers.clear();
        cx.notify();
    }

    // ---- requirements and tasks --------------------------------------------

    /// Requirements from the intent (new or updated; ids are kept).
    fn derive(&mut self, cx: &mut Context<Self>) {
        self.save_intent(cx);
        let text = self.intent.read(cx).value().to_string();
        if text.trim().is_empty() {
            self.toast(Err(anyhow::anyhow!(t("flow.intent_empty"))), cx);
            return;
        }
        let label = tf("plan.writing_reqs", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let m = manifest::load(&w.store);
                let rules = if m.in_use() { m.to_markdown() } else { String::new() };
                let prompt = pipeline::requirements_prompt(&text, &rules, &pipeline::requirements(&w.store));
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
        let worktree = self.state.read(cx).prefs.new_worktree;
        let label = tf("plan.writing_tasks", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let design = design_summary(&w.store);
                let prompt = pipeline::tasks_prompt(&pipeline::intent(&w.store), &pipeline::requirements(&w.store), &tasks::load(&w.store), &design);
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
                match s.orch.as_mut().map(|o| o.start_task(id)) {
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
        self.menu = Menu::None;
        self.view = if on {
            View::Step(step)
        } else if self.view == View::Step(step) {
            View::Flow
        } else {
            self.view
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
            self.menu = Menu::None;
            cx.notify();
        } else {
            self.set_step_enabled(step, false, cx);
        }
    }

    fn toggle_pick(&mut self, step: Step, id: &str, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        let mut picks = self.pstate.picks(step, self.ptype);
        if let Some(i) = picks.iter().position(|p| p == id) {
            picks.remove(i);
        } else {
            picks.push(id.to_string());
        }
        let _ = pipeline::update_state(&w.store, |s| s.steps.entry(step).or_default().picks = Some(picks));
        self.reload(cx);
    }

    fn set_project_type(&mut self, t: ProjectType, cx: &mut Context<Self>) {
        let Some(w) = self.state.read(cx).ws.clone() else { return };
        self.ptype = t;
        self.menu = Menu::None;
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
        let picks = self.pstate.picks(step, self.ptype);
        let jobs = pipeline::step_jobs(step, &picks, from_code);
        if jobs.is_empty() {
            self.toast(Err(anyhow::anyhow!(t("plan.nothing_picked"))), cx);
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
        self.menu = Menu::None;
        cx.spawn(async move |this, cx| {
            let mut queue: VecDeque<Job> = jobs.into();
            let (mut made, mut errors) = (0usize, Vec::<String>::new());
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
                    Ok(more) => {
                        made += 1;
                        queue.extend(more);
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
                this.reload(cx);
            });
        })
        .detach();
    }

    // ---- analysis ----------------------------------------------------------

    fn analyse(&mut self, cx: &mut Context<Self>) {
        let (diagrams, ui) = (self.analyse_diagrams, self.analyse_ui);
        let ptype = self.ptype;
        let label = tf("plan.analysing", &[("agent", &self.agent_label(cx))]);
        self.job(
            label,
            move |w, s| {
                let reply = providers::complete(&s, "default", &pipeline::analysis_prompt(), &w.root)?;
                let n = pipeline::apply_analysis(&w.store, &reply)?;
                for (on, step) in [(diagrams, Step::Architecture), (ui, Step::UiDesign)] {
                    if on {
                        pipeline::update_state(&w.store, |st| {
                            st.steps.entry(step).or_default().enabled = true;
                            st.project_type.get_or_insert(ptype);
                        })?;
                    }
                }
                Ok(n)
            },
            move |this, res, cx| match res {
                Ok(n) => {
                    this.offer = false;
                    this.toast(Ok(tf("plan.analysed", &[("n", &n.to_string())])), cx);
                    let mut jobs = vec![];
                    let mut steps = vec![];
                    for (on, step) in [(diagrams, Step::Architecture), (ui, Step::UiDesign)] {
                        if on {
                            jobs.extend(pipeline::step_jobs(step, &this.pstate.picks(step, ptype), true));
                            steps.push(step);
                        }
                    }
                    if !jobs.is_empty() {
                        this.run_jobs(jobs, steps, cx);
                    }
                }
                Err(e) => this.toast(Err(e), cx),
            },
            cx,
        );
    }

    fn dismiss_offer(&mut self, cx: &mut Context<Self>) {
        if let Some(w) = self.state.read(cx).ws.clone() {
            let _ = pipeline::update_state(&w.store, |s| s.analysis_dismissed = true);
        }
        self.offer = false;
        cx.notify();
    }

    // ---- rendering -----------------------------------------------------------

    fn column(title: String, count: Option<usize>, action: Option<AnyElement>, body: AnyElement, width: Option<f32>, cx: &App) -> Div {
        let p = pal(cx);
        let mut c = col().h_full().min_w_0();
        c = match width {
            Some(w) => c.w(px(w)).flex_none().border_r_1().border_color(p.sheet_line),
            None => c.flex_1(),
        };
        c.child(
            row()
                .h(px(44.))
                .flex_none()
                .pl(px(20.))
                .pr(px(12.))
                .gap(px(8.))
                .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(title))
                .when_some(count, |d, n| d.child(div().text_size(px(13.)).text_color(p.fg3).child(n.to_string())))
                .child(div().flex_1())
                .children(action),
        )
        .child(div().flex_1().min_h_0().child(body))
    }

    fn update_chip(id: &'static str, cx: &mut Context<Self>, on_click: impl Fn(&mut Self, &mut Context<Self>) + 'static) -> AnyElement {
        chip(id, t("plan.update"), Some(IconName::RefreshCw), ChipKind::Outline, cx)
            .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("plan.update_hint")).build(w, cx))
            .on_click(cx.listener(move |this, _, _, cx| on_click(this, cx)))
            .into_any_element()
    }

    fn stepper(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let has_intent = !self.intent.read(cx).value().trim().is_empty();
        let ws = self.state.read(cx).ws.clone();
        // (label, icon, done, number, view, needs update)
        let mut steps: Vec<(String, Option<IconName>, bool, String, View, bool)> =
            vec![(t("flow.step_intent"), None, has_intent, "1".into(), View::Flow, false), (t("flow.step_reqs"), None, !self.reqs.is_empty(), "2".into(), View::Flow, false)];
        for s in self.pstate.enabled() {
            let stale = ws.as_ref().is_some_and(|w| pipeline::step_fresh(&w.store, &self.pstate, s) == Fresh::Update);
            steps.push((t(s.key()), Some(step_icon(s)), self.pstate.step(s).ran_at > 0, String::new(), View::Step(s), stale));
        }
        steps.push((t("flow.step_tasks"), None, !self.tasks.is_empty(), "3".into(), View::Flow, false));
        let current_flow = if !has_intent { 0 } else if self.reqs.is_empty() { 1 } else { steps.len() - 1 };
        let mut r = row().gap(px(4.)).min_w_0();
        let n = steps.len();
        for (i, (label, icon, done, num, view, stale)) in steps.into_iter().enumerate() {
            if i > 0 {
                r = r.child(div().px(px(4.)).child(ico(IconName::ChevronRight, 12., p.fg4)));
            }
            if i == n - 1 {
                // "+" between the design steps and Tasks adds an optional step.
                r = r.child(
                    col()
                        .child(icon_button_sized("add-step", IconName::Plus, t("plan.add_step"), 24., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                            this.menu = if this.menu == Menu::Steps { Menu::None } else { Menu::Steps };
                            cx.notify();
                        })))
                        .when(self.menu == Menu::Steps, |d| d.child(self.steps_menu(cx))),
                );
                r = r.child(div().px(px(4.)).child(ico(IconName::ChevronRight, 12., p.fg4)));
            }
            let active = match (self.view, view) {
                (View::Step(a), View::Step(b)) => a == b,
                (View::Flow, View::Flow) => i == current_flow,
                _ => false,
            };
            let is_tasks = i == n - 1;
            // Optional steps can be removed; Intent, Requirements and Tasks cannot.
            let remove = match view {
                View::Step(s) => Some(
                    div().when(!active, |d| d.invisible().group_hover("plan-step", |st| st.visible())).child(
                        icon_button_sized(SharedString::from(format!("rm-step-{s:?}")), IconName::X, t("plan.remove_step"), 16., 11., cx).on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.remove_step(s, cx);
                        })),
                    ),
                ),
                View::Flow => None,
            };
            let mark = if done && !active && !is_tasks {
                div().size(px(18.)).rounded_full().bg(p.accent).flex().items_center().justify_center().child(ico(IconName::Check, 11., p.accent_fg)).into_any_element()
            } else if let Some(ic) = icon {
                div().size(px(18.)).flex().items_center().justify_center().child(ico(ic, 13., if active { p.accent_text } else { p.fg3 })).into_any_element()
            } else {
                div()
                    .size(px(18.))
                    .rounded_full()
                    .bg(if active { p.seg_on } else { p.bg_sunk })
                    .border_1()
                    .border_color(p.line_strong)
                    .flex()
                    .items_center()
                    .justify_center()
                    .text_size(px(11.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(p.fg2)
                    .child(num)
                    .into_any_element()
            };
            r = r.child(
                hit(("step", i))
                    .h(px(28.))
                    .px(px(8.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .when(active, |d| d.bg(p.active))
                    .when(!active, |d| d.hover(|s| s.bg(p.hover)))
                    .text_size(px(13.))
                    .font_weight(FontWeight::MEDIUM)
                    .text_color(if active { p.fg } else { p.fg2 })
                    .whitespace_nowrap()
                    .child(mark)
                    .child(label)
                    .when(stale, |d| d.child(dot(p.st_wait, 6.)))
                    .when_some(remove, |d, x| d.group("plan-step").pr(px(4.)).child(x))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.view = view;
                        cx.notify();
                    })),
            );
        }
        r.into_any_element()
    }

    fn steps_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut items = vec![menu_label(t("plan.optional_steps"), cx)];
        for s in Step::ALL {
            let on = self.pstate.step(s).enabled;
            items.push(
                menu_row(SharedString::from(format!("sm-{s:?}")), Some(ico(step_icon(s), 14., p.fg3).into_any_element()), t(s.key()), None, on, cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.set_step_enabled(s, !on, cx)))
                    .into_any_element(),
            );
        }
        menu_w(
            items,
            240.,
            cx.listener(|this, _, _, cx| {
                this.menu = Menu::None;
                cx.notify();
            }),
            cx,
        )
        .into_any_element()
    }

    fn analysis_card(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let opt = |id: &'static str, label: String, on: bool, cx: &mut Context<Self>, f: fn(&mut Self)| {
            div()
                .id(id)
                .flex()
                .flex_row()
                .items_center()
                .gap(px(8.))
                .py(px(3.))
                .cursor_pointer()
                .text_size(px(12.5))
                .text_color(p.fg2)
                .child(check_box(on, cx))
                .child(div().flex_1().min_w_0().child(label))
                .on_click(cx.listener(move |this, _, _, cx| {
                    f(this);
                    cx.notify();
                }))
        };
        div()
            .mx(px(12.))
            .mb(px(12.))
            .p(px(14.))
            .rounded(px(8.))
            .border_1()
            .border_color(p.line)
            .bg(p.bg_sunk)
            .child(
                col()
                    .gap(px(8.))
                    .child(row().gap(px(8.)).child(ico(IconName::ScanSearch, 14., p.accent_text)).child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("plan.analyse_title"))))
                    .child(muted(t("plan.analyse_hint"), cx))
                    .child(
                        col()
                            .child(opt("an-diagrams", t("plan.analyse_diagrams"), self.analyse_diagrams, cx, |this| this.analyse_diagrams = !this.analyse_diagrams))
                            .child(opt("an-ui", t("plan.analyse_ui"), self.analyse_ui, cx, |this| this.analyse_ui = !this.analyse_ui)),
                    )
                    .child(
                        row()
                            .gap(px(8.))
                            .pt(px(2.))
                            .child(btn("analyse", t("plan.analyse"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| this.analyse(cx))))
                            .child(btn("not-now", t("plan.not_now"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.dismiss_offer(cx)))),
                    ),
            )
            .into_any_element()
    }

    fn intent_body(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let has_intent = !self.intent.read(cx).value().trim().is_empty();
        let interviewing = !self.interview.questions.is_empty();
        if interviewing && self.answers.len() != self.interview.questions.len() {
            self.answer_subs.clear();
            self.answers = self
                .interview
                .questions
                .iter()
                .map(|q| {
                    let (hint, answer) = (q.suggestion.clone(), q.answer.clone());
                    cx.new(|cx| InputState::new(window, cx).placeholder(hint).default_value(answer))
                })
                .collect();
            for a in &self.answers {
                self.answer_subs.push(cx.subscribe(a, |this, _, ev: &InputEvent, cx| {
                    if matches!(ev, InputEvent::Blur) {
                        this.collect_answers(cx);
                    }
                }));
            }
        }
        let mut body = col().pb(px(16.));
        if self.offer && !interviewing {
            body = body.child(self.analysis_card(cx));
        }
        if interviewing {
            let mut qs = col().px(px(20.)).gap(px(14.)).child(div().text_size(px(12.5)).line_height(px(19.)).text_color(p.fg3).child(self.interview.idea.clone()));
            for (i, (q, a)) in self.interview.questions.iter().zip(&self.answers).enumerate() {
                let focused = is_focused(a, window, cx);
                qs = qs.child(
                    col()
                        .id(("q", i))
                        .gap(px(6.))
                        .child(div().text_size(px(13.)).line_height(px(19.)).text_color(p.fg).font_weight(FontWeight::MEDIUM).child(q.question.clone()))
                        .child(text_field(a, focused, cx)),
                );
            }
            qs = qs.child(
                row()
                    .gap(px(8.))
                    .pt(px(4.))
                    .child(btn_icon("write-intent", IconName::Sparkles, t("plan.write_intent"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, _, cx| this.write_intent(cx))))
                    .child(btn("skip-int", t("plan.skip_questions"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.skip_interview(cx)))),
            );
            body = body.child(qs);
        } else {
            body = body.child(hit("intent-text").px(px(12.)).text_size(px(14.)).line_height(px(22.)).child(Textarea::new(&self.intent).appearance(false)));
            if self.busy.is_none() {
                body = body.child(
                    row().px(px(20.)).pt(px(8.)).gap(px(8.)).child(
                        btn_icon("ask-q", IconName::MessageCircleQuestionMark, t(if has_intent { "plan.refine" } else { "plan.ask_questions" }), if has_intent { Btn::Ghost } else { Btn::Secondary }, true, cx)
                            .on_click(cx.listener(|this, _, _, cx| this.ask_questions(cx))),
                    ),
                );
            }
        }
        div().id("intent").size_full().overflow_y_scrollbar().child(body).into_any_element()
    }

    fn req_editor(&self, r: &Requirement, linked: usize, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let id = r.id.clone();
        let kinds = ReqKind::ALL.iter().fold(segmented(cx), |s, &k| {
            let id = id.clone();
            s.child(seg(SharedString::from(format!("k-{k:?}")), t(k.key()), r.kind == k, cx).on_click(cx.listener(move |this, _, _, cx| this.edit_req(&id, |r| r.kind = k, cx))))
        });
        let prios = Priority::ALL.iter().fold(segmented(cx), |s, &pr| {
            let id = id.clone();
            s.child(seg(SharedString::from(format!("p-{pr:?}")), t(pr.key()), r.priority == pr, cx).on_click(cx.listener(move |this, _, _, cx| this.edit_req(&id, |r| r.priority = pr, cx))))
        });
        let del_id = id.clone();
        col()
            .gap(px(10.))
            .pt(px(4.))
            .child(div().text_size(px(13.)).line_height(px(20.)).text_color(p.fg).child(Textarea::new(&self.req_text).appearance(false)))
            .child(section_label(t("flow.acceptance"), cx))
            .child(div().text_size(px(12.5)).line_height(px(19.)).text_color(p.fg2).child(Textarea::new(&self.req_acc).appearance(false)))
            .child(kinds)
            .child(prios)
            .child(
                row()
                    .gap(px(8.))
                    .child(code(r.id.clone(), cx))
                    .child(muted(tf("flow.linked_tasks", &[("n", &linked.to_string())]), cx))
                    .child(div().flex_1())
                    .child(icon_button_sized("del-req", IconName::Trash, t("common.delete"), 24., 13., cx).on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.delete_req(del_id.clone(), cx);
                    }))),
            )
            .into_any_element()
    }

    fn reqs_body(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        if self.reqs.is_empty() && !self.adding {
            return col()
                .size_full()
                .items_center()
                .pt(px(48.))
                .px(px(24.))
                .gap(px(12.))
                .child(div().text_size(px(13.)).text_color(p.fg3).child(t("flow.no_reqs")))
                .child(btn("derive", t("plan.derive"), Btn::Primary, false, cx).on_click(cx.listener(|this, _, _, cx| this.derive(cx))))
                .into_any_element();
        }
        if self.load_req {
            self.load_req = false;
            let r = self.selected_req.as_ref().and_then(|id| self.reqs.iter().find(|r| &r.id == id)).cloned().unwrap_or_default();
            self.req_text.update(cx, |s, cx| s.set_value(r.text, window, cx));
            self.req_acc.update(cx, |s, cx| s.set_value(r.acceptance, window, cx));
        }
        let linked: Vec<String> = self.selected_task.as_ref().and_then(|id| self.tasks.iter().find(|t| &t.id == id)).map(|t| t.requirements.clone()).unwrap_or_default();
        let uncovered = if self.tasks.is_empty() { vec![] } else { pipeline::uncovered(&self.reqs, &self.tasks) };
        let mut list = col().px(px(8.)).pb(px(12.)).gap(px(2.));
        for (i, r) in self.reqs.clone().iter().enumerate() {
            let open = self.selected_req.as_deref() == Some(&r.id);
            let sel = open || linked.contains(&r.id);
            let id = r.id.clone();
            let n_tasks = self.tasks.iter().filter(|t| t.requirements.contains(&r.id)).count();
            let head = row()
                .items_start()
                .gap(px(12.))
                .child(div().w(px(52.)).flex_none().child(badge(t(r.priority.key()), priority_level(r.priority), cx)))
                .when(!open, |d| {
                    d.child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_size(px(13.))
                            .line_height(px(20.))
                            .text_color(if r.priority == Priority::Wont { p.fg3 } else { p.fg })
                            .whitespace_normal()
                            .child(r.text.clone()),
                    )
                    .when(uncovered.contains(&r.id), |d| {
                        d.child(div().id(("unc", i)).pt(px(7.)).child(dot(p.st_wait, 6.)).tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(t("flow.no_task")).build(w, cx)))
                    })
                })
                .when(open, |d| d.child(div().flex_1().text_size(px(12.)).text_color(p.fg3).pt(px(2.)).child(t(r.kind.key()))));
            list = list.child(
                div()
                    .id(("req", i))
                    .px(px(12.))
                    .py(px(8.))
                    .rounded(px(8.))
                    .cursor_pointer()
                    .when(sel, |d| d.bg(p.sel))
                    .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
                    .child(hit(("req-head", i)).child(head).on_click(cx.listener(move |this, _, _, cx| {
                        let next = if this.selected_req.as_deref() == Some(id.as_str()) { None } else { Some(id.clone()) };
                        this.select_req(next, cx);
                    })))
                    .when(open, |d| d.child(self.req_editor(r, n_tasks, cx))),
            );
        }
        if self.adding {
            list = list.child(div().px(px(4.)).pt(px(4.)).child(text_field(&self.new_req, true, cx)));
        }
        div().id("reqs").size_full().overflow_y_scrollbar().child(list).into_any_element()
    }

    fn task_row(&self, i: usize, task: &Task, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let running = self.running(task, cx);
        let status = match (running, task.status) {
            (Some(s), _) => s,
            (None, TaskStatus::Done) => Status::Done,
            (None, TaskStatus::Review) => Status::Waiting,
            (None, TaskStatus::Doing) => Status::Working,
            (None, TaskStatus::Todo) => Status::Idle,
        };
        let linked = self.selected_req.as_ref().is_some_and(|r| task.requirements.contains(r));
        let sel = self.selected_task.as_deref() == Some(&task.id);
        let ready = task.status == TaskStatus::Todo && running.is_none();
        let run = self.state.read(cx).runs.iter().find(|r| r.task_id.as_deref() == Some(&task.id)).cloned();
        let branch = run.as_ref().and_then(|r| r.branch.clone());
        let glyph = run.as_ref().map(|r| agent_glyph(r.agent, 16., cx)).or_else(|| task.agent.as_ref().map(|a| agent_glyph(a.agent, 16., cx)));
        let id = task.id.clone();
        let id2 = task.id.clone();
        div()
            .id(("task", i))
            .h(px(40.))
            .px(px(12.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .rounded(px(8.))
            .relative()
            .cursor_pointer()
            .group("task")
            .when(sel, |d| d.bg(p.sel))
            .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
            .when(linked, |d| d.child(div().debug_selector(move || format!("linked-{i}")).absolute().left(px(-8.)).top(px(6.)).bottom(px(6.)).w(px(2.)).rounded(px(1.)).bg(p.accent)))
            .child(status_dot(status, cx))
            .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).text_color(if task.status == TaskStatus::Done { p.fg2 } else { p.fg }).child(task.title.clone()))
            .when_some(branch, |d, b| d.child(div().text_size(px(12.)).text_color(p.fg3).child(b)))
            .when(ready, |d| {
                d.child(
                    div().invisible().group_hover("task", |s| s.visible()).when(sel, |d| d.visible()).child(
                        btn_icon(("run-task", i), IconName::Play, t("tasks.run"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.run_tasks(vec![id2.clone()], cx);
                        })),
                    ),
                )
            })
            .children(glyph)
            .on_click(cx.listener(move |this, _, _, cx| {
                this.save_req_edits(cx);
                this.selected_req = None;
                this.selected_task = if this.selected_task.as_deref() == Some(id.as_str()) { None } else { Some(id.clone()) };
                cx.notify();
            }))
            .into_any_element()
    }

    fn tasks_body(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        if self.tasks.is_empty() {
            return col()
                .size_full()
                .items_center()
                .pt(px(48.))
                .gap(px(12.))
                .child(div().text_size(px(13.)).text_color(p.fg3).child(t("tasks.empty")))
                .when(!self.reqs.is_empty(), |d| d.child(btn("gen", t("flow.generate_tasks"), Btn::Primary, false, cx).on_click(cx.listener(|this, _, _, cx| this.generate(cx)))))
                .into_any_element();
        }
        let groups = [("plan.in_progress", vec![TaskStatus::Doing, TaskStatus::Review]), ("plan.ready", vec![TaskStatus::Todo]), ("plan.done", vec![TaskStatus::Done])];
        let mut list = col().pl(px(16.)).pr(px(12.)).pb(px(12.));
        let uncovered = pipeline::uncovered(&self.reqs, &self.tasks).len();
        if uncovered > 0 {
            list = list.child(
                row()
                    .px(px(12.))
                    .pb(px(6.))
                    .gap(px(8.))
                    .child(dot(p.st_wait, 6.))
                    .child(muted(tf("flow.uncovered", &[("n", &uncovered.to_string())]), cx))
                    .when(self.busy.is_none(), |d| d.child(btn("cover", t("flow.cover"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.generate(cx))))),
            );
        }
        let mut ix = 0;
        for (key, statuses) in groups {
            let items: Vec<Task> = self.tasks.iter().filter(|t| statuses.contains(&t.status)).cloned().collect();
            if items.is_empty() {
                continue;
            }
            list = list.child(div().px(px(12.)).pt(px(8.)).pb(px(4.)).child(section_label(t(key), cx)));
            for task in &items {
                list = list.child(self.task_row(ix, task, cx));
                ix += 1;
            }
        }
        div().id("tasks").size_full().overflow_y_scrollbar().child(list).into_any_element()
    }

    fn flow(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let ws = self.state.read(cx).ws.clone();
        let reqs_fresh = ws.as_ref().map(|w| pipeline::requirements_fresh(&w.store, &self.pstate)).unwrap_or(Fresh::New);
        let tasks_fresh = ws.as_ref().map(|w| pipeline::tasks_fresh(&w.store, &self.pstate)).unwrap_or(Fresh::New);
        let ready: Vec<String> = self.tasks.iter().filter(|t| t.status == TaskStatus::Todo && self.running(t, cx).is_none()).map(|t| t.id.clone()).collect();
        let n_ready = ready.len();
        let intent_body = self.intent_body(window, cx);
        let intent = Self::column(t("flow.step_intent"), None, None, intent_body, Some(280.), cx);
        let idle = self.busy.is_none();
        let mut req_actions = row().gap(px(4.));
        if idle && reqs_fresh == Fresh::Update {
            req_actions = req_actions.child(Self::update_chip("reqs-update", cx, |this, cx| this.derive(cx)));
        }
        req_actions = req_actions.child(icon_button_sized("req-add", IconName::Plus, t("flow.add_req"), 24., 14., cx).on_click(cx.listener(|this, _, window, cx| {
            this.adding = true;
            let h = this.new_req.read(cx).focus_handle(cx);
            window.focus(&h, cx);
            cx.notify();
        })));
        let reqs_body = self.reqs_body(window, cx);
        let reqs = Self::column(t("flow.step_reqs"), Some(self.reqs.len()), Some(req_actions.into_any_element()), reqs_body, Some(312.), cx);
        let mut task_actions = row().gap(px(6.));
        if idle && tasks_fresh == Fresh::Update {
            task_actions = task_actions.child(Self::update_chip("tasks-update", cx, |this, cx| this.generate(cx)));
        }
        if n_ready > 0 {
            task_actions = task_actions.child(
                btn_icon("run-ready", IconName::Play, tf("plan.run_n", &[("n", &n_ready.to_string())]), Btn::Primary, true, cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.run_tasks(ready.clone(), cx))),
            );
        }
        let tasks_body = self.tasks_body(cx);
        let tasks = Self::column(t("flow.step_tasks"), Some(self.tasks.len()), Some(task_actions.into_any_element()), tasks_body, None, cx);
        row().flex_1().min_h_0().items_start().child(intent).child(reqs).child(tasks).into_any_element()
    }

    fn option_card(&self, step: Step, id: &'static str, need: Need, on: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let ws = self.state.read(cx).ws.clone();
        let output = ws.as_ref().and_then(|w| pipeline::option_output(&w.store, id));
        let open = output.map(|o| {
            chip(SharedString::from(format!("open-{id}")), t("plan.open"), Some(IconName::ExternalLink), ChipKind::Ghost, cx)
                .on_click(cx.listener(move |_, _, _, cx| {
                    cx.stop_propagation();
                    match &o {
                        pipeline::Output::Diagram(key) => cx.emit(PlanEvent::OpenDiagram(key.clone())),
                        pipeline::Output::File(path) => crate::ui::system::open(path, cx),
                    }
                }))
                .into_any_element()
        });
        div()
            .id(SharedString::from(format!("opt-{id}")))
            .p(px(12.))
            .rounded(px(8.))
            .border_1()
            .border_color(if on { p.line_strong } else { p.line })
            .when(on, |d| d.bg(p.card))
            .cursor_pointer()
            .hover(|s| s.bg(p.hover))
            .child(
                row()
                    .items_start()
                    .gap(px(10.))
                    .child(div().pt(px(1.)).child(check_box(on, cx)))
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .gap(px(2.))
                            .child(
                                row()
                                    .gap(px(6.))
                                    .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(if need == Need::Unusual { p.fg2 } else { p.fg }).child(pipeline::option_label(id)))

                            )
                            .child(div().text_size(px(12.)).line_height(px(17.)).text_color(p.fg3).child(pipeline::option_desc(id))),
                    )
                    .children(open),
            )
            .on_click(cx.listener(move |this, _, _, cx| this.toggle_pick(step, id, cx)))
            .into_any_element()
    }

    fn step_page(&mut self, step: Step, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let ws = self.state.read(cx).ws.clone();
        let st = self.pstate.step(step);
        let fresh = ws.as_ref().map(|w| pipeline::step_fresh(&w.store, &self.pstate, step)).unwrap_or(Fresh::New);
        let picks = self.pstate.picks(step, self.ptype);
        let options = pipeline::step_options(step, self.ptype);
        let idle = self.busy.is_none();
        let no_reqs = self.reqs.is_empty();
        let run_label = if fresh == Fresh::New { t("plan.run_step") } else { t("plan.update") };
        let status = match fresh {
            Fresh::New => t("plan.not_run"),
            Fresh::UpToDate => tf("plan.ran_ago", &[("ago", &ago(st.ran_at))]),
            Fresh::Update => t("plan.sources_changed"),
        };
        let header = row()
            .gap(px(10.))
            .items_start()
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .gap(px(4.))
                    .child(row().gap(px(8.)).child(ico(step_icon(step), 16., p.accent_text)).child(div().text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t(step.key()))))
                    .child(muted(t(&format!("{}.desc", step.key())), cx)),
            )
            .when(idle, |d| {
                d.child(btn_icon("run-step", if fresh == Fresh::New { IconName::Play } else { IconName::RefreshCw }, run_label, Btn::Primary, false, cx).on_click(cx.listener(move |this, _, _, cx| this.run_step(step, false, cx))))
            });
        let type_picker = (step == Step::Architecture).then(|| {
            row()
                .gap(px(10.))
                .child(div().text_size(px(12.5)).text_color(p.fg2).child(t("plan.project_type")))
                .child(
                    col()
                        .w(px(220.))
                        .child(select("ptype", t(self.ptype.key()), None, self.menu == Menu::ProjectType, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.menu = if this.menu == Menu::ProjectType { Menu::None } else { Menu::ProjectType };
                            cx.notify();
                        })))
                        .when(self.menu == Menu::ProjectType, |d| {
                            let items = ProjectType::ALL
                                .iter()
                                .map(|&pt| menu_item(SharedString::from(format!("pt-{pt:?}")), t(pt.key()), pt == self.ptype, cx).on_click(cx.listener(move |this, _, _, cx| this.set_project_type(pt, cx))).into_any_element())
                                .collect();
                            d.child(menu_w(
                                items,
                                220.,
                                cx.listener(|this, _, _, cx| {
                                    this.menu = Menu::None;
                                    cx.notify();
                                }),
                                cx,
                            ))
                        }),
                )
                .child(muted(t("plan.project_type_hint"), cx))
        });
        // Recommended for this kind of project first, the rest below.
        let mut groups = col().gap(px(16.));
        for (rec, key) in [(true, "plan.recommended_for"), (false, "plan.more_items")] {
            let items: Vec<_> = options.iter().filter(|o| (o.need == Need::Recommended) == rec).collect();
            if items.is_empty() {
                continue;
            }
            let label = if rec && step == Step::Architecture { tf(key, &[("type", &t(self.ptype.key()))]) } else if rec { t(&format!("{}.items", step.key())) } else { t(key) };
            let mut grid = div().grid().grid_cols(2).gap(px(8.));
            for o in items {
                grid = grid.child(self.option_card(step, o.id, o.need, picks.iter().any(|p| p == o.id), cx));
            }
            groups = groups.child(col().gap(px(8.)).child(section_label(label, cx)).child(grid));
        }
        let footer = row()
            .gap(px(8.))
            .child(dot(if fresh == Fresh::Update { p.st_wait } else if fresh == Fresh::UpToDate { p.st_done } else { p.st_idle }, 6.))
            .child(muted(status, cx))
            .when(no_reqs, |d| d.child(muted(t("plan.step_needs_reqs"), cx)));
        let body = col()
            .max_w(px(880.))
            .w_full()
            .mx_auto()
            .p(px(24.))
            .gap(px(16.))
            .child(header)
            .children(type_picker)
            .child(groups)
            .child(footer);
        div().id("step-page").flex_1().min_h_0().overflow_y_scrollbar().child(body).into_any_element()
    }

    fn more_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let item = |id: &'static str, icon: IconName, label: String, cx: &mut Context<Self>, f: fn(&mut Self, &mut Context<Self>)| {
            menu_row(id, Some(ico(icon, 14., p.fg3).into_any_element()), label, None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.menu = Menu::None;
                    f(this, cx);
                }))
                .into_any_element()
        };
        let mut items = vec![
            item("pm-ask", IconName::MessageCircleQuestionMark, t("plan.ask_questions"), cx, |this, cx| this.ask_questions(cx)),
            item("pm-derive", IconName::Sparkles, t("plan.derive"), cx, |this, cx| this.derive(cx)),
            item("pm-gen", IconName::ListChecks, t("flow.generate_tasks"), cx, |this, cx| this.generate(cx)),
        ];
        if !self.offer {
            items.push(menu_sep(cx));
            items.push(item("pm-analyse", IconName::ScanSearch, t("plan.analyse"), cx, |this, cx| {
                this.offer = true;
                this.view = View::Flow;
                cx.notify();
            }));
        }
        menu_w(
            items,
            240.,
            cx.listener(|this, _, _, cx| {
                this.menu = Menu::None;
                cx.notify();
            }),
            cx,
        )
        .into_any_element()
    }
}

/// What the optional steps produced, for the task prompt.
fn design_summary(store: &cosmo_core::store::Store) -> String {
    let st = pipeline::state(store);
    let mut lines = vec![];
    for s in st.enabled() {
        if st.step(s).ran_at > 0 {
            lines.push(format!("- {}", cosmo_core::i18n::t(s.key())));
        }
    }
    if lines.is_empty() {
        String::new()
    } else {
        format!(
            "\n## Design that exists\nRead it before planning (diagrams in .cosmo/diagrams and diagrams/, contracts in contracts/, screens in .cosmo/ui, documents in docs/):\n{}\n",
            lines.join("\n")
        )
    }
}

impl Render for PlanView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        if let Some(text) = self.pending_intent.take() {
            let focused = self.intent.read(cx).focus_handle(cx).is_focused(window);
            if !focused {
                self.intent.update(cx, |s, cx| s.set_value(text, window, cx));
            }
        }
        if let View::Step(s) = self.view
            && !self.pstate.step(s).enabled
            && std::env::var("COSMO_PLAN_VIEW").is_err()
        {
            self.view = View::Flow;
        }
        let stepper = self.stepper(cx);
        let header = row()
            .h(px(48.))
            .flex_none()
            .pl(px(16.))
            .pr(px(12.))
            .gap(px(8.))
            .border_b_1()
            .border_color(p.sheet_line)
            .child(div().flex_1().min_w_0().overflow_hidden().child(stepper))
            .when_some(self.busy.clone(), |d, b| d.child(busy(b, cx)))
            .when(self.busy.is_none() && self.view == View::Flow, |d| {
                d.child(btn_icon("regen", IconName::Sparkles, t("plan.regenerate"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    if this.reqs.is_empty() { this.derive(cx) } else { this.generate(cx) }
                })))
            })
            .child(
                col()
                    .child(icon_button_sized("plan-more", IconName::Ellipsis, t("common.more"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                        this.menu = if this.menu == Menu::More { Menu::None } else { Menu::More };
                        cx.notify();
                    })))
                    .when(self.menu == Menu::More, |d| d.child(self.more_menu(cx))),
            );
        let body = match self.view {
            View::Flow => self.flow(window, cx),
            View::Step(s) => self.step_page(s, cx),
        };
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
        col().size_full().child(header).child(body).children(confirm)
    }
}
