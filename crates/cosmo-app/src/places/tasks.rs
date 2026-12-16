//! Agents › Tasks: every task with where it stands (running · open · failed
//! · done), who works on it (agent or crew), its session and branch. The
//! tasks of `.cosmo/tasks.json` (design flow, issues, screens) plus the ones
//! started from New task (a session with a brief). A row opens the task's
//! latest session; a task without one has Start.
//!
//! Drawn by the UI script `ui/surfaces/tasks.js`; this entity is its
//! controller.

use super::natives::{self, on};
use crate::agents::state_label;
use crate::jsui;
use crate::state::{AppState, Place};
use crate::ui::*;
use cosmo_core::crew::{self, Crew};
use cosmo_core::events::Domain;
use cosmo_core::model::ago;
use cosmo_core::orchestrator::{RunInfo, RunState};
use cosmo_core::tasks::{self, Task, TaskStatus};
use gpui_kit::*;
use serde::{Deserialize, Serialize};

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

#[derive(Serialize)]
struct RowProps {
    key: String,
    task: Option<String>,
    run: Option<String>,
    title: String,
    done: bool,
    status: &'static str,
    /// The palette colour of the status line.
    tone: &'static str,
    label: String,
    who: String,
    crew: Option<String>,
    agent: Option<String>,
    branch: Option<String>,
    can_start: bool,
    ago: String,
}

#[derive(Serialize)]
struct Group {
    key: &'static str,
    rows: Vec<RowProps>,
}

#[derive(Serialize)]
struct Props {
    groups: Vec<Group>,
    /// Who can take a task (its Start menu).
    agents: Vec<super::plan::AssignItem>,
    crews: Vec<super::plan::AssignItem>,
}

#[derive(Deserialize)]
struct Open {
    id: String,
}

#[derive(Deserialize)]
struct Start {
    task: Option<String>,
    /// The Start menu's choice: given the task first.
    key: Option<String>,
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
        natives::ensure(cx);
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

    fn start(&mut self, task: String, key: Option<String>, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if let (Some(key), Some(w)) = (&key, &s.ws)
                && let Err(e) = super::plan::assign_tasks(&w.store, std::slice::from_ref(&task), key, &s.config)
            {
                s.toast(e.to_string(), true);
                return;
            }
            // Asked for: a worktree it needs is made even where not trusted.
            match cosmo_core::git::user_asked(|| s.orch.as_mut().map(|o| o.start_task(&task))) {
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

    fn row_props(&self, it: &Row) -> RowProps {
        let crew_name = it.crew.as_ref().map(|id| self.crews.iter().find(|c| &c.id == id).map(|c| c.name.clone()).unwrap_or_else(|| t("crew.new_name")));
        let who = crew_name.clone().or_else(|| it.agent.map(|k| k.label().to_string())).unwrap_or_else(|| t("taskview.default_agent"));
        let run = it.run.as_ref().map(|r| r.id.clone());
        let tone = match it.status {
            Status::Working => "accent_text",
            Status::Waiting => "st_wait_text",
            Status::Error => "st_err",
            _ => "fg3",
        };
        RowProps {
            key: it.task.clone().or_else(|| run.clone()).unwrap_or_default(),
            task: it.task.clone(),
            can_start: it.run.is_none() && it.bucket != Bucket::Done,
            run,
            title: it.title.clone(),
            done: it.bucket == Bucket::Done,
            status: natives::status_key(it.status),
            tone,
            label: it.label.clone(),
            who,
            crew: crew_name.and(it.crew.clone()),
            agent: it.agent.map(|k| k.id().to_string()),
            branch: it.run.as_ref().and_then(|r| r.branch.clone()),
            ago: ago(it.when),
        }
    }
}

impl Render for TasksView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let rows = self.rows(cx);
        let groups = Bucket::ALL
            .iter()
            .filter_map(|&b| {
                let rows: Vec<RowProps> = rows.iter().filter(|r| r.bucket == b).map(|r| self.row_props(r)).collect();
                (!rows.is_empty()).then_some(Group { key: b.key(), rows })
            })
            .collect();
        let me = cx.entity().downgrade();
        jsui::surface("tasks", "tasks-view")
            .props({
                let (agents, crews) = super::plan::assign_items(&self.state.read(cx).config, &self.crews);
                Props { groups, agents, crews }
            })
            .on("open", on(&me, |this, p: Open, _, cx| this.open_run(p.id, cx)))
            .on("start", on(&me, |this, p: Start, _, cx| {
                if let Some(task) = p.task {
                    this.start(task, p.key, cx);
                }
            }))
    }
}
