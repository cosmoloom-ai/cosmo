//! Agents › Tasks: every task with where it stands (running · open · failed
//! · done), who works on it (agent or crew), its session and branch. The
//! tasks of `.cosmo/tasks.json` (design flow, issues, screens) plus the ones
//! started from New task (a session with a brief). A row opens the task's
//! latest session; a task without one has Start.

use crate::agents::state_label;
use crate::state::{AppState, Place};
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::crew::{self, Crew};
use cosmo_core::events::Domain;
use cosmo_core::model::ago;
use cosmo_core::orchestrator::{RunInfo, RunState};
use cosmo_core::tasks::{self, Task, TaskStatus};
use gpui_kit::assets::IconName;
use gpui_kit::*;

/// The groups, in the order shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Bucket {
    Running,
    Open,
    Failed,
    Done,
}

impl Bucket {
    const ALL: [Bucket; 4] = [Bucket::Running, Bucket::Open, Bucket::Failed, Bucket::Done];

    fn key(self) -> &'static str {
        match self {
            Bucket::Running => "taskview.running",
            Bucket::Open => "taskview.open",
            Bucket::Failed => "taskview.failed",
            Bucket::Done => "taskview.done",
        }
    }
}

/// One row: a task of tasks.json, or a New task run without one.
struct Row {
    /// The task's id (`None`: a run started from New task).
    task: Option<String>,
    title: String,
    bucket: Bucket,
    status: Status,
    label: String,
    run: Option<RunInfo>,
    crew: Option<String>,
    agent: Option<cosmo_core::providers::AgentKind>,
    when: i64,
}

pub struct TasksView {
    state: Entity<AppState>,
    tasks: Vec<Task>,
    crews: Vec<Crew>,
    rev: Option<u64>,
    loading: bool,
    _sub: Subscription,
}

impl TasksView {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |this, _, cx| {
            this.reload(cx);
            cx.notify();
        });
        let mut this = Self { state, tasks: vec![], crews: vec![], rev: None, loading: false, _sub: sub };
        this.reload(cx);
        this
    }

    /// Read tasks.json and the crews off the UI thread when they changed.
    fn reload(&mut self, cx: &mut Context<Self>) {
        let s = self.state.read(cx);
        let rev = s.domain(Domain::Tasks).wrapping_add(s.domain(Domain::Crews)).wrapping_add(s.revision);
        if self.loading || self.rev == Some(rev) {
            return;
        }
        let Some(ws) = s.ws.clone() else {
            self.tasks.clear();
            self.rev = Some(rev);
            return;
        };
        self.loading = true;
        let job = blocking(cx, move || (tasks::load(&ws.store), crew::load(&ws.store)));
        cx.spawn(async move |this, cx| {
            let loaded = job.await;
            let _ = this.update(cx, |this, cx| {
                this.loading = false;
                this.rev = Some(rev);
                if let Some((tasks, crews)) = loaded {
                    crate::ui::note_crews(&crews);
                    this.tasks = tasks;
                    this.crews = crews;
                }
                this.reload(cx);
                cx.notify();
            });
        })
        .detach();
    }

    fn rows(&self, cx: &App) -> Vec<Row> {
        let runs = &self.state.read(cx).runs;
        // The newest top-level run of each task.
        let latest = |task: &str| runs.iter().filter(|r| r.parent.is_none() && r.task_id.as_deref() == Some(task)).max_by_key(|r| r.started).cloned();
        let mut rows: Vec<Row> = self
            .tasks
            .iter()
            .map(|task| {
                let run = latest(&task.id);
                let (bucket, label) = match (&run, task.status) {
                    (Some(r), _) if r.state.is_live() => (Bucket::Running, state_label(r)),
                    (_, TaskStatus::Done | TaskStatus::Review) => (Bucket::Done, t(task.status.key())),
                    (Some(r), _) if r.state == RunState::Failed => (Bucket::Failed, t("run.failed")),
                    (Some(r), _) if r.state == RunState::Stopped => (Bucket::Open, t("run.stopped")),
                    _ => (Bucket::Open, t("taskview.open")),
                };
                let status = match bucket {
                    Bucket::Running => run.as_ref().map(Status::of_run).unwrap_or(Status::Working),
                    Bucket::Open => Status::Idle,
                    Bucket::Failed => Status::Error,
                    Bucket::Done => Status::Done,
                };
                let crew = run.as_ref().and_then(|r| r.crew_id.clone()).or_else(|| task.crew.clone());
                let agent = run.as_ref().map(|r| r.agent).or_else(|| task.agent.as_ref().map(|a| a.agent));
                let when = run.as_ref().map(|r| r.ended.unwrap_or(r.started)).unwrap_or(task.updated).max(task.updated);
                Row { task: Some(task.id.clone()), title: task.title.clone(), bucket, status, label, run, crew, agent, when }
            })
            .collect();
        // New task runs (a brief, no tasks.json entry).
        for r in runs.iter().filter(|r| r.parent.is_none() && r.task_id.is_none() && !r.plain) {
            let bucket = match r.state {
                s if s.is_live() => Bucket::Running,
                RunState::Failed => Bucket::Failed,
                RunState::Stopped => Bucket::Open,
                _ => Bucket::Done,
            };
            let label = if bucket == Bucket::Running { state_label(r) } else { t(r.state.key()) };
            rows.push(Row {
                task: None,
                title: r.title.clone(),
                bucket,
                status: Status::of_run(r),
                label,
                crew: r.crew_id.clone(),
                agent: Some(r.agent),
                when: r.ended.unwrap_or(r.started),
                run: Some(r.clone()),
            });
        }
        rows.sort_by_key(|r| std::cmp::Reverse(r.when));
        rows
    }

    fn open_run(&mut self, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.selected_run = Some(id);
            s.place = Place::Agents;
            cx.notify();
        });
    }

    fn start(&mut self, task: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            match s.orch.as_mut().map(|o| o.start_task(&task)) {
                Some(Ok(run)) => {
                    s.selected_run = Some(run);
                    s.place = Place::Agents;
                    s.files_changed();
                }
                Some(Err(e)) => s.toast(e.to_string(), true),
                None => {}
            }
            cx.notify();
        });
    }

    fn row(&self, it: &Row, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let crew_name = it.crew.as_ref().map(|id| self.crews.iter().find(|c| &c.id == id).map(|c| c.name.clone()).unwrap_or_else(|| t("crew.new_name")));
        let glyph = match (&crew_name, it.agent) {
            (Some(_), _) => crew_glyph(it.crew.as_deref().map(crate::ui::crew_badge).unwrap_or_default(), 16., cx),
            (None, Some(k)) => agent_glyph(k, 16., cx),
            (None, None) => ico(IconName::Bot, 14., p.fg3).into_any_element(),
        };
        let who = crew_name.or_else(|| it.agent.map(|k| k.label().to_string())).unwrap_or_else(|| t("taskview.default_agent"));
        let branch = it.run.as_ref().and_then(|r| r.branch.clone());
        let run_id = it.run.as_ref().map(|r| r.id.clone());
        let can_start = it.run.is_none() && it.bucket != Bucket::Done;
        let key = it.task.clone().or_else(|| run_id.clone()).unwrap_or_default();
        hit(SharedString::from(format!("task-row-{key}")))
            .h(px(44.))
            .px(px(12.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(12.))
            .rounded(px(8.))
            .when(run_id.is_some(), |d| d.cursor_pointer().hover(|s| s.bg(p.hover)))
            .child(status_dot(it.status, cx))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().text_size(px(13.)).text_color(if it.bucket == Bucket::Done { p.fg2 } else { p.fg }).child(it.title.clone()))
                    .child(div().truncate().text_size(px(12.)).text_color(it.status.text_color(&p)).child(format!("{} \u{b7} {who}", it.label))),
            )
            .when_some(branch, |d, b| {
                d.child(row().flex_none().max_w(px(220.)).gap(px(4.)).font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg3).child(ico(IconName::GitBranch, 12., p.fg3)).child(div().truncate().child(b)))
            })
            .when(can_start, |d| {
                let task = it.task.clone().unwrap_or_default();
                d.child(btn_icon(SharedString::from(format!("task-start-{key}")), IconName::Play, t("hub.start"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.start(task.clone(), cx);
                })))
            })
            .child(div().size(px(20.)).flex_none().flex().items_center().justify_center().child(glyph))
            .child(div().w(px(44.)).flex_none().text_right().text_size(px(12.)).text_color(p.fg3).child(ago(it.when)))
            .when_some(run_id, |d, id| d.on_click(cx.listener(move |this, _, _, cx| this.open_run(id.clone(), cx))))
            .into_any_element()
    }
}

impl Render for TasksView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let rows = self.rows(cx);
        if rows.is_empty() {
            // New task is in the header.
            return col().id("tasks-view").size_full().child(empty(IconName::ListChecks, t("tasks.empty"), t("tasks.empty_hint"), cx));
        }
        let mut list = col().w_full().max_w(px(880.)).mx_auto().p(px(16.)).gap(px(2.));
        for bucket in Bucket::ALL {
            let group: Vec<&Row> = rows.iter().filter(|r| r.bucket == bucket).collect();
            if group.is_empty() {
                continue;
            }
            list = list.child(row().px(px(12.)).pt(px(12.)).pb(px(4.)).gap(px(6.)).child(section_label(t(bucket.key()), cx)).child(seg_count(group.len(), cx)));
            for r in group {
                list = list.child(self.row(r, cx));
            }
        }
        col().id("tasks-view").size_full().child(scroll("tasks-scroll").size_full().child(list))
    }
}
