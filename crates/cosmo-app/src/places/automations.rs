//! Automations (Automations page), a tab of the Agents page: the
//! workspace's scheduled automations on the left (search, this workspace or
//! all), the selected one on the right (Overview: schedule, next run,
//! agent, where it runs, precheck, session; Run now, Edit, Delete, the
//! Enabled switch; its run history with Rerun and Open session). New and
//! Edit open the editor (editor dialog), which starts from
//! templates. The scheduler itself is [`crate::automations`].

//!
//! Drawn by the UI script `ui/surfaces/automations.js`; this entity is its
//! controller. The editor's fields are the script's: what is typed comes
//! back with `input` and is kept here until Save.

use super::natives::{self, on};
use crate::automations::same_folder;
use crate::jsui;
use crate::state::{AppState, Place};
use crate::ui::agent_picker::enabled_agents;
use crate::ui::*;
use cosmo_core::automations::schedule::{self, Describe, Preset};
use cosmo_core::automations::{self, Automation, Draft, Precheck, Run, RunStatus, Trigger, WorkspaceMode, extra_args, precheck};
use cosmo_core::providers::AgentKind;
use cosmo_core::session::limits::clock;
use gpui_kit::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;

/// One of the automation templates: id, preset, (hour, minute), day. Its
/// catch-up window is the core's default
/// ([`automations::DEFAULT_GRACE_MINUTES`]), as for any new automation.
type Template = (&'static str, Preset, (u8, u8), u8);

/// Automation templates.
const TEMPLATES: [Template; 4] = [
    ("repo_health", Preset::Weekdays, (9, 0), 1),
    ("release_prep", Preset::Weekly, (14, 0), 4),
    ("recurring_review", Preset::Daily, (16, 30), 1),
    ("maintenance", Preset::Hourly, (0, 15), 1),
];

const DAY_KEYS: [&str; 7] = ["automations.day.sun", "automations.day.mon", "automations.day.tue", "automations.day.wed", "automations.day.thu", "automations.day.fri", "automations.day.sat"];

/// Where a run works.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Target {
    Main,
    Worktree(PathBuf),
    NewPerRun,
}

/// The editor's state; its text fields are the script's, their text kept
/// here as typed (`n` names this editing round: a new round, new fields).
struct Editor {
    n: u64,
    id: Option<String>,
    workspace: PathBuf,
    name: String,
    prompt: String,
    /// `None`: a custom cron or RRULE.
    preset: Option<Preset>,
    time: String,
    /// Bumped when Rust sets the time (switching to and from Hourly).
    time_rev: u64,
    day: u8,
    custom: String,
    timezone: String,
    agent: AgentKind,
    model: String,
    target: Target,
    worktrees: Vec<cosmo_core::worktrees::WorktreeInfo>,
    precheck: String,
    precheck_timeout: String,
    reuse: bool,
    extra: String,
    /// Bumped with the agent (its placeholder changes).
    extra_rev: u64,
    grace: String,
    enabled: bool,
    error: Option<String>,
}

pub struct AutomationsView {
    state: Entity<AppState>,
    selected: Option<String>,
    all: bool,
    /// The search field's text (the script's field).
    search: String,
    editor: Option<Editor>,
    editors: u64,
    confirm_delete: Option<String>,
    focus: FocusHandle,
    _subs: Vec<Subscription>,
}

#[derive(Serialize)]
struct RowSnap {
    id: String,
    name: String,
    agent: String,
    enabled: bool,
    sub: String,
    next: String,
}

#[derive(Serialize)]
struct TemplateSnap {
    id: &'static str,
    category: String,
    label: String,
    desc: String,
}

#[derive(Serialize)]
struct RunSnap {
    id: String,
    status: String,
    tone: &'static str,
    when: String,
    trigger: String,
    detail: String,
    session: bool,
    rerun: bool,
}

#[derive(Serialize)]
struct DetailSnap {
    id: String,
    name: String,
    agent: String,
    enabled: bool,
    deleting: bool,
    info: Vec<(String, String)>,
    prompt: String,
    runs: Vec<RunSnap>,
}

#[derive(Serialize)]
struct Choice {
    id: String,
    label: String,
    on: bool,
}

#[derive(Serialize)]
struct DaySnap {
    d: u8,
    label: String,
}

#[derive(Serialize)]
struct EditorSnap {
    n: u64,
    is_new: bool,
    name: String,
    prompt: String,
    presets: Vec<String>,
    preset: usize,
    custom_preset: bool,
    hourly: bool,
    weekly: bool,
    time: String,
    time_rev: u64,
    custom: String,
    day: u8,
    days: Vec<DaySnap>,
    timezone: String,
    agent: String,
    agent_label: String,
    agents: Vec<Choice>,
    model_label: String,
    models: Vec<Choice>,
    target_label: String,
    targets: Vec<Choice>,
    templates: Vec<TemplateSnap>,
    precheck: String,
    precheck_timeout: String,
    timeout_placeholder: String,
    extra: String,
    extra_rev: u64,
    extra_placeholder: String,
    grace: String,
    grace_placeholder: String,
    reuse: bool,
    enabled: bool,
    new_per_run: bool,
    error: Option<String>,
}

#[derive(Serialize)]
struct Props {
    empty: bool,
    all: bool,
    selected: Option<String>,
    list: Vec<RowSnap>,
    detail: Option<DetailSnap>,
    templates: Vec<TemplateSnap>,
    editor: Option<EditorSnap>,
}

#[derive(Deserialize)]
struct Id {
    id: String,
}

#[derive(Deserialize)]
struct RunArg {
    id: String,
    run: String,
}

#[derive(Deserialize)]
struct Ix {
    i: usize,
}

#[derive(Deserialize)]
struct Text {
    text: String,
}

#[derive(Deserialize)]
struct Input {
    field: String,
    text: String,
}

fn template_snaps() -> Vec<TemplateSnap> {
    TEMPLATES
        .iter()
        .map(|(id, ..)| TemplateSnap {
            id,
            category: t(&format!("automations.tpl.{id}.category")),
            label: t(&format!("automations.tpl.{id}.label")),
            desc: t(&format!("automations.tpl.{id}.desc")),
        })
        .collect()
}

/// "Daily at 09:00" in the app's language.
pub fn schedule_label(text: &str) -> String {
    let hm = |h: u8, m: u8| format!("{h:02}:{m:02}");
    match schedule::describe(text) {
        Describe::Hourly { minute } => tf("automations.sched.hourly", &[("minute", &format!("{minute:02}"))]),
        Describe::Daily { hour, minute } => tf("automations.sched.daily", &[("time", &hm(hour, minute))]),
        Describe::Weekdays { hour, minute } => tf("automations.sched.weekdays", &[("time", &hm(hour, minute))]),
        Describe::Weekly { hour, minute, day } => tf("automations.sched.weekly", &[("day", &t(DAY_KEYS[day as usize % 7])), ("time", &hm(hour, minute))]),
        Describe::Custom(s) => s,
        Describe::Invalid => t("automations.sched.invalid"),
    }
}

fn status_label(s: RunStatus) -> String {
    t(&format!("automations.status.{}", s.key()))
}

fn status_tone(s: RunStatus) -> &'static str {
    match s {
        RunStatus::Completed => "ok",
        RunStatus::Dispatched | RunStatus::Pending => "accent",
        RunStatus::DispatchFailed | RunStatus::SkippedUnavailable => "err",
        RunStatus::SkippedPrecheck | RunStatus::SkippedMissed => "neutral",
    }
}

fn when(at: i64) -> String {
    if at <= 0 || at == i64::MAX { "—".into() } else { clock(at) }
}

impl AutomationsView {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        natives::ensure(cx);
        let subs = vec![cx.observe(&state, |_, _, cx| cx.notify())];
        state.update(cx, |s, _| s.automations.refresh());
        let focus = cx.focus_handle();
        natives::put_focus("automations", &focus);
        Self { state, selected: None, all: false, search: String::new(), editor: None, editors: 0, confirm_delete: None, focus, _subs: subs }
    }

    /// New automation (the Agents page's header button).
    pub fn new_automation(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.open_editor(None, None, window, cx);
    }

    fn root(&self, cx: &App) -> Option<PathBuf> {
        self.state.read(cx).ws.as_ref().map(|w| w.root.clone())
    }

    /// The automations shown: this workspace's (or all), matching the search.
    fn listed(&self, cx: &App) -> Vec<Automation> {
        let s = self.state.read(cx);
        let root = s.ws.as_ref().map(|w| w.root.clone());
        let q = self.search.to_lowercase();
        let mut v: Vec<Automation> = s
            .automations
            .book
            .automations
            .iter()
            .filter(|a| self.all || root.as_ref().is_some_and(|r| same_folder(r, &a.workspace)))
            .filter(|a| q.is_empty() || a.name.to_lowercase().contains(&q) || a.prompt.to_lowercase().contains(&q))
            .cloned()
            .collect();
        v.sort_by_key(|a| a.name.to_lowercase());
        v
    }

    fn change(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut automations::Book) -> anyhow::Result<()>) {
        let res = automations::update(f).and_then(|r| r);
        self.state.update(cx, |s, cx| {
            if let Err(e) = res {
                s.toast(format!("{e:#}"), true);
            }
            s.automations.refresh();
            cx.notify();
        });
        cx.notify();
    }

    fn run_now(&mut self, id: String, rerun: Option<String>, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            match crate::automations::run_now(s, &id, rerun.as_deref()) {
                Ok(_) => s.toast(t("automations.toast_run_now"), false),
                Err(e) => s.toast(e, true),
            }
            cx.notify();
        });
    }

    fn open_session(&mut self, a: &Automation, run: &Run, cx: &mut Context<Self>) {
        let Some(session) = run.session.clone() else { return };
        let ws = a.workspace.clone();
        self.state.update(cx, |s, cx| {
            let ws = s.order.iter().find(|r| same_folder(r, &ws)).cloned().unwrap_or(ws);
            if s.activate(&ws) {
                s.selected_run = Some(session);
                s.place = Place::Agents;
                s.changed();
            } else {
                s.toast(t("automations.err_not_open"), true);
            }
            cx.notify();
        });
    }

    fn open_editor(&mut self, existing: Option<&Automation>, template: Option<usize>, _window: &mut Window, cx: &mut Context<Self>) {
        let Some(root) = existing.map(|a| a.workspace.clone()).or_else(|| self.root(cx)) else { return };
        let config = self.state.read(cx).config.clone();
        let d = existing.map(Draft::of).unwrap_or_else(|| Draft { agent: Some(config.default_agent), enabled: true, ..Default::default() });
        let (mut name, mut prompt) = (d.name.clone(), d.prompt.clone());
        let (mut preset, mut hm, mut day, mut custom) = (Some(Preset::Daily), (9u8, 0u8), 1u8, String::new());
        if existing.is_some() {
            match schedule::describe(&d.schedule) {
                Describe::Hourly { minute } => (preset, hm) = (Some(Preset::Hourly), (0, minute)),
                Describe::Daily { hour, minute } => (preset, hm) = (Some(Preset::Daily), (hour, minute)),
                Describe::Weekdays { hour, minute } => (preset, hm) = (Some(Preset::Weekdays), (hour, minute)),
                Describe::Weekly { hour, minute, day: dd } => (preset, hm, day) = (Some(Preset::Weekly), (hour, minute), dd),
                _ => (preset, custom) = (None, d.schedule.clone()),
            }
        }
        let mut grace = d.missed_run_grace_minutes.unwrap_or(automations::DEFAULT_GRACE_MINUTES);
        if let Some(i) = template {
            let (id, p, time, dd) = TEMPLATES[i];
            name = t(&format!("automations.tpl.{id}.name"));
            prompt = t(&format!("automations.tpl.{id}.prompt"));
            (preset, hm, day) = (Some(p), time, dd);
            grace = automations::DEFAULT_GRACE_MINUTES;
        }
        let time_text = if preset == Some(Preset::Hourly) { format!("{:02}", hm.1) } else { format!("{:02}:{:02}", hm.0, hm.1) };
        let target = match (d.workspace_mode, &d.target) {
            (WorkspaceMode::NewPerRun, _) => Target::NewPerRun,
            (_, Some(p)) => Target::Worktree(p.clone()),
            _ => Target::Main,
        };
        let pre = d.precheck.clone().unwrap_or_default();
        self.editors += 1;
        let editor = Editor {
            n: self.editors,
            id: existing.map(|a| a.id.clone()),
            workspace: root.clone(),
            name,
            prompt,
            preset,
            time: time_text,
            time_rev: 0,
            day,
            custom,
            timezone: d.timezone.clone(),
            agent: d.agent.unwrap_or(config.default_agent),
            model: d.model.clone(),
            target,
            worktrees: cosmo_core::worktrees::list(&root).into_iter().filter(|w| !w.is_main && !w.prunable).collect(),
            precheck: pre.command.clone(),
            precheck_timeout: if pre.timeout_secs > 0 { pre.timeout_secs.to_string() } else { String::new() },
            reuse: d.reuse_session,
            extra: d.extra_args.clone(),
            extra_rev: 0,
            grace: grace.to_string(),
            enabled: d.enabled,
            error: None,
        };
        self.editor = Some(editor);
        cx.notify();
    }

    /// The schedule the editor describes.
    fn editor_schedule(e: &Editor) -> Result<String, String> {
        let Some(p) = e.preset else { return Ok(e.custom.trim().to_string()) };
        let text = e.time.trim().to_string();
        let (h, m) = if p == Preset::Hourly {
            let m = text.trim_start_matches(':').parse::<u8>().ok().filter(|m| *m <= 59).ok_or_else(|| t("automations.err_minute"))?;
            (0, m)
        } else {
            schedule::parse_time(&text).ok_or_else(|| t("automations.err_time"))?
        };
        Ok(schedule::build_rrule(p, h, m, e.day))
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        let Some(e) = self.editor.as_mut() else { return };
        let sched = match Self::editor_schedule(e) {
            Ok(s) => s,
            Err(msg) => {
                e.error = Some(msg);
                cx.notify();
                return;
            }
        };
        let num = |s: &str| s.trim().parse::<u32>().ok();
        let precheck = e.precheck.trim().to_string();
        let d = Draft {
            name: e.name.clone(),
            prompt: e.prompt.clone(),
            agent: Some(e.agent),
            model: e.model.clone(),
            workspace: e.workspace.clone(),
            target: match &e.target {
                Target::Worktree(p) => Some(p.clone()),
                _ => None,
            },
            workspace_mode: if e.target == Target::NewPerRun { WorkspaceMode::NewPerRun } else { WorkspaceMode::Existing },
            schedule: sched,
            timezone: e.timezone.clone(),
            enabled: e.enabled,
            missed_run_grace_minutes: Some(num(&e.grace).unwrap_or(automations::DEFAULT_GRACE_MINUTES)),
            precheck: (!precheck.is_empty()).then(|| Precheck { command: precheck, timeout_secs: num(&e.precheck_timeout).unwrap_or(0) }),
            reuse_session: e.reuse,
            extra_args: e.extra.clone(),
        };
        let now = cosmo_core::model::now();
        let id = e.id.clone();
        let res = automations::update(|b| match &id {
            Some(id) => b.edit(id, &d, now),
            None => b.create(&d, now),
        })
        .and_then(|r| r);
        match res {
            Ok(a) => {
                self.selected = Some(a.id);
                self.editor = None;
                self.state.update(cx, |s, cx| {
                    s.automations.refresh();
                    cx.notify();
                });
            }
            Err(err) => {
                if let Some(e) = self.editor.as_mut() {
                    e.error = Some(format!("{err:#}"));
                }
            }
        }
        cx.notify();
    }

    fn close_editor(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.editor = None;
        window.focus(&self.focus, cx);
        cx.notify();
    }

    fn input(&mut self, field: &str, text: String) {
        let Some(e) = self.editor.as_mut() else { return };
        match field {
            "name" => e.name = text,
            "prompt" => e.prompt = text,
            "time" => e.time = text,
            "custom" => e.custom = text,
            "timezone" => e.timezone = text,
            "precheck" => e.precheck = text,
            "precheck_timeout" => e.precheck_timeout = text,
            "extra" => e.extra = text,
            "grace" => e.grace = text,
            _ => {}
        }
    }

    fn set_preset(&mut self, i: usize, cx: &mut Context<Self>) {
        let Some(e) = self.editor.as_mut() else { return };
        let pr = Preset::ALL.get(i).copied();
        let was_hourly = e.preset == Some(Preset::Hourly);
        e.preset = pr;
        let now_hourly = pr == Some(Preset::Hourly);
        if was_hourly != now_hourly {
            e.time = if now_hourly { "00".to_string() } else { "09:00".to_string() };
            e.time_rev += 1;
        }
        cx.notify();
    }

    fn row_snap(&self, a: &Automation, cx: &App) -> RowSnap {
        let last = self.state.read(cx).automations.book.latest_run(&a.id).cloned();
        let sub = match (&last, a.enabled) {
            (_, false) => t("automations.paused"),
            (Some(r), _) => format!("{} \u{b7} {}", status_label(r.status), when(r.listed_at())),
            (None, _) => t("automations.never_ran"),
        };
        RowSnap { id: a.id.clone(), name: a.name.clone(), agent: a.agent.id().to_string(), enabled: a.enabled, sub: format!("{} \u{b7} {sub}", schedule_label(&a.schedule)), next: when(a.next_run_at) }
    }

    fn detail_snap(&self, a: &Automation, cx: &App) -> DetailSnap {
        let runs: Vec<Run> = self.state.read(cx).automations.book.runs_of(&a.id).into_iter().cloned().collect();
        let config = &self.state.read(cx).config;
        let model = if a.model.is_empty() { t("picker.cli_default") } else { config.provider(a.agent).model_label(&a.model) };
        let place = match a.workspace_mode {
            WorkspaceMode::NewPerRun => t("automations.target_new"),
            WorkspaceMode::Existing => match &a.target {
                None => t("automations.target_main"),
                Some(p) => p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.display().to_string()),
            },
        };
        let zone = if a.timezone.is_empty() { t("automations.local_zone") } else { a.timezone.clone() };
        let mut info = vec![
            (t("automations.schedule"), format!("{} \u{b7} {zone}", schedule_label(&a.schedule))),
            (t("automations.next_run"), if a.enabled { when(a.next_run_at) } else { t("automations.paused") }),
            (t("automations.agent"), format!("{} \u{b7} {model}", a.agent.label())),
            (t("automations.workspace"), format!("{} \u{b7} {place}", a.workspace.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default())),
            (t("automations.session"), if a.reuse_session { t("automations.session_reuse") } else { t("automations.session_fresh") }),
            (t("automations.grace"), tf("automations.grace_value", &[("n", &a.missed_run_grace_minutes.to_string())])),
        ];
        if let Some(pc) = &a.precheck {
            info.push((t("automations.precheck"), format!("{} \u{b7} {}s", pc.command, pc.timeout_secs)));
        }
        if !a.extra_args.is_empty() {
            info.push((t("automations.extra_args"), a.extra_args.clone()));
        }
        DetailSnap {
            id: a.id.clone(),
            name: a.name.clone(),
            agent: a.agent.id().to_string(),
            enabled: a.enabled,
            deleting: self.confirm_delete.as_deref() == Some(a.id.as_str()),
            info,
            prompt: a.prompt.clone(),
            runs: runs
                .iter()
                .take(50)
                .map(|r| RunSnap {
                    id: r.id.clone(),
                    status: format!("{}{}", status_label(r.status), if r.occurrences > 1 { format!(" \u{d7}{}", r.occurrences) } else { String::new() }),
                    tone: status_tone(r.status),
                    when: when(r.listed_at()),
                    trigger: match r.trigger {
                        Trigger::Scheduled => t("automations.trigger_scheduled"),
                        Trigger::Manual => t("automations.trigger_manual"),
                    },
                    detail: r.error.clone().unwrap_or_default(),
                    session: r.session.is_some(),
                    rerun: r.status.is_final() && r.status != RunStatus::Completed,
                })
                .collect(),
        }
    }

    fn editor_snap(&self, e: &Editor, cx: &App) -> EditorSnap {
        let config = &self.state.read(cx).config;
        let mut kinds = enabled_agents(config);
        if !kinds.contains(&e.agent) {
            kinds.insert(0, e.agent);
        }
        let mut models = vec![Choice { id: String::new(), label: t("picker.cli_default"), on: e.model.is_empty() }];
        models.extend(config.provider(e.agent).model_choices().into_iter().map(|m| Choice { on: e.model == m.id, id: m.id, label: m.label }));
        let mut targets = vec![(Target::Main, t("automations.target_main"))];
        targets.extend(e.worktrees.iter().map(|w| (Target::Worktree(w.path.clone()), w.branch.clone().unwrap_or_else(|| w.path.display().to_string()))));
        targets.push((Target::NewPerRun, t("automations.target_new")));
        let target_label = targets.iter().find(|(t, _)| *t == e.target).map(|(_, l)| l.clone()).unwrap_or_else(|| match &e.target {
            Target::Worktree(p) => p.display().to_string(),
            _ => String::new(),
        });
        let mut presets: Vec<String> = Preset::ALL.iter().map(|x| t(&format!("automations.preset.{}", x.key()))).collect();
        presets.push(t("automations.preset.custom"));
        EditorSnap {
            n: e.n,
            is_new: e.id.is_none(),
            name: e.name.clone(),
            prompt: e.prompt.clone(),
            preset: e.preset.and_then(|p| Preset::ALL.iter().position(|x| *x == p)).unwrap_or(Preset::ALL.len()),
            presets,
            custom_preset: e.preset.is_none(),
            hourly: e.preset == Some(Preset::Hourly),
            weekly: e.preset == Some(Preset::Weekly),
            time: e.time.clone(),
            time_rev: e.time_rev,
            custom: e.custom.clone(),
            day: e.day,
            days: [1u8, 2, 3, 4, 5, 6, 0].iter().map(|&d| DaySnap { d, label: t(DAY_KEYS[d as usize]) }).collect(),
            timezone: e.timezone.clone(),
            agent: e.agent.id().to_string(),
            agent_label: e.agent.label().to_string(),
            agents: kinds.into_iter().map(|k| Choice { id: k.id().to_string(), label: k.label().to_string(), on: k == e.agent }).collect(),
            model_label: if e.model.is_empty() { t("picker.cli_default") } else { config.provider(e.agent).model_label(&e.model) },
            models,
            target_label,
            targets: targets.into_iter().map(|(t, label)| Choice { id: String::new(), on: t == e.target, label }).collect(),
            templates: template_snaps(),
            precheck: e.precheck.clone(),
            precheck_timeout: e.precheck_timeout.clone(),
            timeout_placeholder: precheck::DEFAULT_TIMEOUT_SECS.to_string(),
            extra: e.extra.clone(),
            extra_rev: e.extra_rev,
            extra_placeholder: extra_args::placeholder(e.agent),
            grace: e.grace.clone(),
            grace_placeholder: automations::DEFAULT_GRACE_MINUTES.to_string(),
            reuse: e.reuse,
            enabled: e.enabled,
            new_per_run: e.target == Target::NewPerRun,
            error: e.error.clone(),
        }
    }
}

impl Render for AutomationsView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let list = self.listed(cx);
        let any = !self.state.read(cx).automations.book.automations.is_empty();
        if self.selected.as_ref().is_none_or(|id| !list.iter().any(|a| &a.id == id)) {
            self.selected = list.first().map(|a| a.id.clone());
        }
        let props = Props {
            empty: !any && self.search.is_empty(),
            all: self.all,
            selected: self.selected.clone(),
            detail: list.iter().find(|a| Some(&a.id) == self.selected.as_ref()).map(|a| self.detail_snap(a, cx)),
            list: list.iter().map(|a| self.row_snap(a, cx)).collect(),
            templates: template_snaps(),
            editor: self.editor.as_ref().map(|e| self.editor_snap(e, cx)),
        };
        let me = cx.entity().downgrade();
        jsui::surface("automations", "automations")
            .props(props)
            .on("select", on(&me, |this, p: Id, _, cx| {
                this.selected = Some(p.id);
                this.confirm_delete = None;
                cx.notify();
            }))
            .on("all", on(&me, |this, p: Value, _, cx| {
                this.all = p.get("all").and_then(|v| v.as_bool()).unwrap_or(false);
                cx.notify();
            }))
            .on("search", on(&me, |this, p: Text, _, cx| {
                this.search = p.text;
                cx.notify();
            }))
            .on("template", on(&me, |this, p: Ix, window, cx| this.open_editor(None, Some(p.i.min(TEMPLATES.len() - 1)), window, cx)))
            .on("run_now", on(&me, |this, p: Id, _, cx| this.run_now(p.id, None, cx)))
            .on("rerun", on(&me, |this, p: RunArg, _, cx| this.run_now(p.id, Some(p.run), cx)))
            .on("open_session", on(&me, |this, p: RunArg, _, cx| {
                let book = &this.state.read(cx).automations.book;
                let found = book.get(&p.id).cloned().zip(book.runs_of(&p.id).into_iter().find(|r| r.id == p.run).cloned());
                if let Some((a, r)) = found {
                    this.open_session(&a, &r, cx);
                }
            }))
            .on("edit", on(&me, |this, p: Id, window, cx| {
                let a = this.state.read(cx).automations.book.get(&p.id).cloned();
                if let Some(a) = a {
                    this.open_editor(Some(&a), None, window, cx);
                }
            }))
            .on("enabled", on(&me, |this, p: Id, _, cx| {
                let on = this.state.read(cx).automations.book.get(&p.id).is_some_and(|a| a.enabled);
                this.change(cx, move |b| b.set_enabled(&p.id, !on, cosmo_core::model::now()).map(|_| ()));
            }))
            .on("ask_delete", on(&me, |this, p: Id, _, cx| {
                this.confirm_delete = Some(p.id);
                cx.notify();
            }))
            .on("delete", on(&me, |this, p: Id, _, cx| {
                this.confirm_delete = None;
                this.selected = None;
                this.change(cx, move |b| b.remove(&p.id).map(|_| ()));
            }))
            .on("close", on(&me, |this, _: Value, window, cx| this.close_editor(window, cx)))
            .on("save", on(&me, |this, _: Value, window, cx| {
                this.save(cx);
                if this.editor.is_none() {
                    window.focus(&this.focus, cx);
                }
            }))
            .on("input", on(&me, |this, p: Input, _, _| this.input(&p.field, p.text)))
            .on("preset", on(&me, |this, p: Ix, _, cx| this.set_preset(p.i, cx)))
            .on("day", on(&me, |this, p: Value, _, cx| {
                if let (Some(e), Some(d)) = (this.editor.as_mut(), p.get("d").and_then(|d| d.as_u64())) {
                    e.day = d as u8;
                }
                cx.notify();
            }))
            .on("agent", on(&me, |this, p: Id, _, cx| {
                if let (Some(e), Some(k)) = (this.editor.as_mut(), AgentKind::from_id(&p.id))
                    && e.agent != k
                {
                    e.agent = k;
                    e.model.clear();
                    e.extra_rev += 1;
                }
                cx.notify();
            }))
            .on("model", on(&me, |this, p: Id, _, cx| {
                if let Some(e) = this.editor.as_mut() {
                    e.model = p.id;
                }
                cx.notify();
            }))
            .on("target", on(&me, |this, p: Ix, _, cx| {
                if let Some(e) = this.editor.as_mut() {
                    let mut targets = vec![Target::Main];
                    targets.extend(e.worktrees.iter().map(|w| Target::Worktree(w.path.clone())));
                    targets.push(Target::NewPerRun);
                    if let Some(t) = targets.get(p.i) {
                        e.target = t.clone();
                        if e.target == Target::NewPerRun {
                            e.reuse = false;
                        }
                    }
                }
                cx.notify();
            }))
            .on("template_pick", on(&me, |this, p: Ix, window, cx| {
                let existing = this.editor.as_ref().and_then(|e| e.id.clone()).and_then(|id| this.state.read(cx).automations.book.get(&id).cloned());
                this.open_editor(existing.as_ref(), Some(p.i.min(TEMPLATES.len() - 1)), window, cx);
            }))
            .on("reuse", on(&me, |this, _: Value, _, cx| {
                if let Some(e) = this.editor.as_mut() {
                    e.reuse = !e.reuse;
                }
                cx.notify();
            }))
            .on("editor_enabled", on(&me, |this, _: Value, _, cx| {
                if let Some(e) = this.editor.as_mut() {
                    e.enabled = !e.enabled;
                }
                cx.notify();
            }))
    }
}
