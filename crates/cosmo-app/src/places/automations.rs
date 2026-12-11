//! Automations (Automations page), a tab of the Agents page: the
//! workspace's scheduled automations on the left (search, this workspace or
//! all), the selected one on the right (Overview: schedule, next run,
//! agent, where it runs, precheck, session; Run now, Edit, Delete, the
//! Enabled switch; its run history with Rerun and Open session). New and
//! Edit open the editor (editor dialog), which starts from
//! templates. The scheduler itself is [`crate::automations`].

use crate::state::{AppState, Place};
use crate::theme::pal;
use crate::ui::agent_picker::enabled_agents;
use crate::ui::*;
use cosmo_core::automations::schedule::{self, Describe, Preset};
use cosmo_core::automations::{self, Automation, Draft, Precheck, Run, RunStatus, Trigger, WorkspaceMode, extra_args};
use crate::automations::same_folder;
use cosmo_core::providers::AgentKind;
use cosmo_core::session::limits::clock;
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState, Textarea, TextareaState};
use gpui_kit::*;
use std::path::PathBuf;

/// One of the automation templates: id, preset, (hour, minute), day,
/// missed-run grace (minutes).
type Template = (&'static str, Preset, (u8, u8), u8, u32);

/// Automation templates.
const TEMPLATES: [Template; 4] = [
    ("repo_health", Preset::Weekdays, (9, 0), 1, 720),
    ("release_prep", Preset::Weekly, (14, 0), 4, 1440),
    ("recurring_review", Preset::Daily, (16, 30), 1, 180),
    ("maintenance", Preset::Hourly, (0, 15), 1, 30),
];

const DAY_KEYS: [&str; 7] = ["automations.day.sun", "automations.day.mon", "automations.day.tue", "automations.day.wed", "automations.day.thu", "automations.day.fri", "automations.day.sat"];

/// Where a run works.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Target {
    Main,
    Worktree(PathBuf),
    NewPerRun,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Menu {
    Agent,
    Model,
    Target,
    Template,
}

struct Editor {
    id: Option<String>,
    workspace: PathBuf,
    name: Entity<InputState>,
    prompt: Entity<TextareaState>,
    /// `None`: a custom cron or RRULE.
    preset: Option<Preset>,
    time: Entity<InputState>,
    day: u8,
    custom: Entity<InputState>,
    timezone: Entity<InputState>,
    agent: AgentKind,
    model: String,
    target: Target,
    worktrees: Vec<cosmo_core::worktrees::WorktreeInfo>,
    precheck: Entity<InputState>,
    precheck_timeout: Entity<InputState>,
    reuse: bool,
    extra: Entity<InputState>,
    grace: Entity<InputState>,
    enabled: bool,
    error: Option<String>,
}

pub struct AutomationsView {
    state: Entity<AppState>,
    selected: Option<String>,
    all: bool,
    search: Entity<InputState>,
    editor: Option<Editor>,
    menu: Option<Menu>,
    confirm_delete: Option<String>,
    _subs: Vec<Subscription>,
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

fn status_tone(s: RunStatus) -> Tone {
    match s {
        RunStatus::Completed => Tone::Ok,
        RunStatus::Dispatched | RunStatus::Pending => Tone::Accent,
        RunStatus::DispatchFailed | RunStatus::SkippedUnavailable => Tone::Err,
        RunStatus::SkippedPrecheck | RunStatus::SkippedMissed => Tone::Neutral,
    }
}

fn when(at: i64) -> String {
    if at <= 0 || at == i64::MAX { "—".into() } else { clock(at) }
}

impl AutomationsView {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let search = cx.new(|cx| InputState::new(window, cx).placeholder(t("automations.search")));
        let subs = vec![
            cx.observe(&state, |_, _, cx| cx.notify()),
            cx.subscribe(&search, |_, _, ev: &InputEvent, cx| {
                if matches!(ev, InputEvent::Change) {
                    cx.notify();
                }
            }),
        ];
        state.update(cx, |s, _| s.automations.refresh());
        Self { state, selected: None, all: false, search, editor: None, menu: None, confirm_delete: None, _subs: subs }
    }

    fn root(&self, cx: &App) -> Option<PathBuf> {
        self.state.read(cx).ws.as_ref().map(|w| w.root.clone())
    }

    /// The automations shown: this workspace's (or all), matching the search.
    fn listed(&self, cx: &App) -> Vec<Automation> {
        let s = self.state.read(cx);
        let root = s.ws.as_ref().map(|w| w.root.clone());
        let q = self.search.read(cx).value().to_lowercase();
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

    fn open_editor(&mut self, existing: Option<&Automation>, template: Option<usize>, window: &mut Window, cx: &mut Context<Self>) {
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
            let (id, p, time, dd, g) = TEMPLATES[i];
            name = t(&format!("automations.tpl.{id}.name"));
            prompt = t(&format!("automations.tpl.{id}.prompt"));
            (preset, hm, day, grace) = (Some(p), time, dd, g);
        }
        let time_text = if preset == Some(Preset::Hourly) { format!("{:02}", hm.1) } else { format!("{:02}:{:02}", hm.0, hm.1) };
        let input = |window: &mut Window, cx: &mut Context<Self>, ph: String, v: String| cx.new(|cx| InputState::new(window, cx).placeholder(ph).default_value(v));
        let target = match (d.workspace_mode, &d.target) {
            (WorkspaceMode::NewPerRun, _) => Target::NewPerRun,
            (_, Some(p)) => Target::Worktree(p.clone()),
            _ => Target::Main,
        };
        let pre = d.precheck.clone().unwrap_or_default();
        let editor = Editor {
            id: existing.map(|a| a.id.clone()),
            workspace: root.clone(),
            name: input(window, cx, t("automations.name_placeholder"), name),
            prompt: cx.new(|cx| TextareaState::new(window, cx).auto_grow(4, 10).placeholder(t("automations.prompt_placeholder")).default_value(prompt)),
            preset,
            time: input(window, cx, "09:00".into(), time_text),
            day,
            custom: input(window, cx, "0 9 * * 1-5".into(), custom),
            timezone: input(window, cx, t("automations.timezone_placeholder"), d.timezone.clone()),
            agent: d.agent.unwrap_or(config.default_agent),
            model: d.model.clone(),
            target,
            worktrees: cosmo_core::worktrees::list(&root).into_iter().filter(|w| !w.is_main && !w.prunable).collect(),
            precheck: input(window, cx, t("automations.precheck_placeholder"), pre.command.clone()),
            precheck_timeout: input(window, cx, "60".into(), if pre.timeout_secs > 0 { pre.timeout_secs.to_string() } else { String::new() }),
            reuse: d.reuse_session,
            extra: input(window, cx, extra_args::placeholder(d.agent.unwrap_or(config.default_agent)), d.extra_args.clone()),
            grace: input(window, cx, automations::DEFAULT_GRACE_MINUTES.to_string(), grace.to_string()),
            enabled: d.enabled,
            error: None,
        };
        self.editor = Some(editor);
        self.menu = None;
        cx.notify();
    }

    /// The schedule the editor describes.
    fn editor_schedule(e: &Editor, cx: &App) -> Result<String, String> {
        let Some(p) = e.preset else { return Ok(e.custom.read(cx).value().trim().to_string()) };
        let text = e.time.read(cx).value().trim().to_string();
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
        let sched = match Self::editor_schedule(e, cx) {
            Ok(s) => s,
            Err(msg) => {
                e.error = Some(msg);
                cx.notify();
                return;
            }
        };
        let num = |s: &Entity<InputState>, cx: &App| s.read(cx).value().trim().parse::<u32>().ok();
        let precheck = e.precheck.read(cx).value().trim().to_string();
        let d = Draft {
            name: e.name.read(cx).value().to_string(),
            prompt: e.prompt.read(cx).value().to_string(),
            agent: Some(e.agent),
            model: e.model.clone(),
            workspace: e.workspace.clone(),
            target: match &e.target {
                Target::Worktree(p) => Some(p.clone()),
                _ => None,
            },
            workspace_mode: if e.target == Target::NewPerRun { WorkspaceMode::NewPerRun } else { WorkspaceMode::Existing },
            schedule: sched,
            timezone: e.timezone.read(cx).value().to_string(),
            enabled: e.enabled,
            missed_run_grace_minutes: Some(num(&e.grace, cx).unwrap_or(automations::DEFAULT_GRACE_MINUTES)),
            precheck: (!precheck.is_empty()).then(|| Precheck { command: precheck, timeout_secs: num(&e.precheck_timeout, cx).unwrap_or(0) }),
            reuse_session: e.reuse,
            extra_args: e.extra.read(cx).value().to_string(),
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
                self.menu = None;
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

    fn row_view(&self, a: &Automation, selected: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let id = a.id.clone();
        let last = self.state.read(cx).automations.book.latest_run(&a.id).cloned();
        let sub = match (&last, a.enabled) {
            (_, false) => t("automations.paused"),
            (Some(r), _) => format!("{} \u{b7} {}", status_label(r.status), when(r.listed_at())),
            (None, _) => t("automations.never_ran"),
        };
        clickable(SharedString::from(format!("auto-row-{}", a.id)), selected, cx)
            .px(px(10.))
            .py(px(8.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(10.))
            .child(agent_glyph(a.agent, 16., cx))
            .child(
                col()
                    .flex_1()
                    .min_w_0()
                    .child(div().truncate().text_size(px(13.)).text_color(if a.enabled { p.fg } else { p.fg3 }).child(a.name.clone()))
                    .child(div().truncate().text_size(px(12.)).text_color(p.fg3).child(format!("{} \u{b7} {sub}", schedule_label(&a.schedule)))),
            )
            .when(a.enabled, |d| d.child(div().flex_none().text_size(px(11.)).text_color(p.fg3).child(when(a.next_run_at))))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.selected = Some(id.clone());
                this.confirm_delete = None;
                cx.notify();
            }))
            .into_any_element()
    }

    fn list_view(&mut self, list: &[Automation], selected: Option<&str>, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let all = self.all;
        let filters = segmented(cx)
            .child(seg("auto-f-here", t("automations.this_workspace"), !all, cx).on_click(cx.listener(|this, _, _, cx| {
                this.all = false;
                cx.notify();
            })))
            .child(seg("auto-f-all", t("automations.all_workspaces"), all, cx).on_click(cx.listener(|this, _, _, cx| {
                this.all = true;
                cx.notify();
            })));
        let rows: Vec<AnyElement> = list.iter().map(|a| self.row_view(a, selected == Some(a.id.as_str()), cx)).collect();
        col()
            .w(px(340.))
            .flex_none()
            .h_full()
            .border_r_1()
            .border_color(p.sheet_line)
            .child(col().p(px(12.)).gap(px(8.)).child(text_field(&self.search, false, cx)).child(filters))
            .child(scroll("auto-list").flex_1().px(px(6.)).pb(px(8.)).children(rows))
            .into_any_element()
    }

    fn empty_view(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let cards: Vec<AnyElement> = TEMPLATES
            .iter()
            .enumerate()
            .map(|(i, (id, ..))| {
                let id = *id;
                card(cx)
                    .id(SharedString::from(format!("auto-tpl-{id}")))
                    .w(px(260.))
                    .p(px(12.))
                    .gap(px(4.))
                    .cursor_pointer()
                    .hover(|s| s.bg(p.hover))
                    .child(div().text_size(px(11.)).text_color(p.fg3).child(t(&format!("automations.tpl.{id}.category"))))
                    .child(div().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(t(&format!("automations.tpl.{id}.label"))))
                    .child(div().text_size(px(12.)).text_color(p.fg3).child(t(&format!("automations.tpl.{id}.desc"))))
                    .on_click(cx.listener(move |this, _, window, cx| this.open_editor(None, Some(i), window, cx)))
                    .into_any_element()
            })
            .collect();
        col()
            .size_full()
            .items_center()
            .justify_center()
            .gap(px(16.))
            .p(px(32.))
            .child(ico(IconName::Clock, 22., p.fg4))
            .child(div().text_size(px(14.)).font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(t("automations.empty")))
            .child(div().max_w(px(460.)).text_center().text_size(px(12.)).text_color(p.fg3).child(t("automations.empty_hint")))
            .child(div().flex().flex_row().flex_wrap().justify_center().max_w(px(560.)).gap(px(10.)).children(cards))
            .into_any_element()
    }

    fn detail_view(&mut self, a: &Automation, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let runs: Vec<Run> = self.state.read(cx).automations.book.runs_of(&a.id).into_iter().cloned().collect();
        let config = self.state.read(cx).config.clone();
        let id = a.id.clone();
        let on = a.enabled;
        let (id1, id2, id3, id4) = (id.clone(), id.clone(), id.clone(), id.clone());
        let deleting = self.confirm_delete.as_deref() == Some(a.id.as_str());
        let editing = a.clone();
        let actions = row()
            .gap(px(8.))
            .child(switch("auto-enabled", on, cx).on_click(cx.listener(move |this, _, _, cx| {
                let id = id1.clone();
                this.change(cx, move |b| b.set_enabled(&id, !on, cosmo_core::model::now()).map(|_| ()));
            })))
            .child(div().text_size(px(12.)).text_color(p.fg3).child(if on { t("automations.enabled") } else { t("automations.paused") }))
            .child(btn_icon("auto-run-now", IconName::Play, t("automations.run_now"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.run_now(id2.clone(), None, cx))))
            .child(btn_icon("auto-edit", IconName::Pencil, t("automations.edit"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, window, cx| this.open_editor(Some(&editing), None, window, cx))))
            .child(if deleting {
                btn_icon("auto-delete-yes", IconName::Trash, t("automations.delete_confirm"), Btn::Danger, true, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id3.clone();
                        this.confirm_delete = None;
                        this.selected = None;
                        this.change(cx, move |b| b.remove(&id).map(|_| ()));
                    }))
                    .into_any_element()
            } else {
                icon_button("auto-delete", IconName::Trash, t("automations.delete"), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.confirm_delete = Some(id4.clone());
                        cx.notify();
                    }))
                    .into_any_element()
            });
        let model = if a.model.is_empty() { t("picker.cli_default") } else { config.provider(a.agent).model_label(&a.model) };
        let place = match a.workspace_mode {
            WorkspaceMode::NewPerRun => t("automations.target_new"),
            WorkspaceMode::Existing => match &a.target {
                None => t("automations.target_main"),
                Some(p) => p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.display().to_string()),
            },
        };
        let info = |label: String, value: String, cx: &App| {
            row()
                .gap(px(12.))
                .items_start()
                .child(div().w(px(140.)).flex_none().text_size(px(12.)).text_color(pal(cx).fg3).child(label))
                .child(div().flex_1().min_w_0().overflow_hidden().text_size(px(13.)).text_color(pal(cx).fg).child(value))
        };
        let zone = if a.timezone.is_empty() { t("automations.local_zone") } else { a.timezone.clone() };
        let mut overview = col()
            .gap(px(8.))
            .child(info(t("automations.schedule"), format!("{} \u{b7} {zone}", schedule_label(&a.schedule)), cx))
            .child(info(t("automations.next_run"), if a.enabled { when(a.next_run_at) } else { t("automations.paused") }, cx))
            .child(info(t("automations.agent"), format!("{} \u{b7} {model}", a.agent.label()), cx))
            .child(info(t("automations.workspace"), format!("{} \u{b7} {place}", a.workspace.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()), cx))
            .child(info(t("automations.session"), if a.reuse_session { t("automations.session_reuse") } else { t("automations.session_fresh") }, cx))
            .child(info(t("automations.grace"), tf("automations.grace_value", &[("n", &a.missed_run_grace_minutes.to_string())]), cx));
        if let Some(pc) = &a.precheck {
            overview = overview.child(info(t("automations.precheck"), format!("{} \u{b7} {}s", pc.command, pc.timeout_secs), cx));
        }
        if !a.extra_args.is_empty() {
            overview = overview.child(info(t("automations.extra_args"), a.extra_args.clone(), cx));
        }
        let mut history = col().gap(px(2.));
        if runs.is_empty() {
            history = history.child(muted(t("automations.no_runs"), cx));
        }
        for r in runs.iter().take(50) {
            history = history.child(self.run_row(a, r, cx));
        }
        scroll("auto-detail")
            .flex_1()
            .min_w_0()
            .h_full()
            .child(
                col()
                    .w_full()
                    .max_w(px(880.))
                    .p(px(20.))
                    .gap(px(16.))
                    .child(row().gap(px(10.)).child(agent_glyph(a.agent, 20., cx)).child(div().flex_1().min_w_0().truncate().text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(a.name.clone())).child(actions))
                    .child(overview)
                    .child(section_label(t("automations.prompt"), cx))
                    .child(div().p(px(10.)).rounded(px(6.)).bg(p.bg_sunk).text_size(px(12.5)).text_color(p.fg2).child(selectable("auto-prompt", a.prompt.clone(), cx)))
                    .child(section_label(t("automations.runs"), cx))
                    .child(history),
            )
            .into_any_element()
    }

    fn run_row(&self, a: &Automation, r: &Run, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let trigger = match r.trigger {
            Trigger::Scheduled => t("automations.trigger_scheduled"),
            Trigger::Manual => t("automations.trigger_manual"),
        };
        let times = if r.occurrences > 1 { format!(" \u{d7}{}", r.occurrences) } else { String::new() };
        let detail = r.error.clone().unwrap_or_default();
        let (aa, rr) = (a.clone(), r.clone());
        let (aid, rid) = (a.id.clone(), r.id.clone());
        row()
            .id(SharedString::from(format!("auto-run-{}", r.id)))
            .min_h(px(36.))
            .px(px(8.))
            .gap(px(10.))
            .rounded(px(6.))
            .hover(|s| s.bg(p.hover))
            .child(div().w(px(150.)).flex_none().child(tag(format!("{}{times}", status_label(r.status)), status_tone(r.status), cx)))
            .child(div().w(px(120.)).flex_none().text_size(px(12.)).text_color(p.fg2).child(when(r.listed_at())))
            .child(div().w(px(80.)).flex_none().text_size(px(12.)).text_color(p.fg3).child(trigger))
            .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).text_color(p.fg3).child(detail))
            .when(r.session.is_some(), |d| {
                d.child(btn("auto-open-session", t("automations.open_session"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.open_session(&aa, &rr, cx))))
            })
            .when(r.status.is_final() && r.status != RunStatus::Completed, |d| {
                d.child(btn_icon("auto-rerun", IconName::RotateCcw, t("automations.rerun"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.run_now(aid.clone(), Some(rid.clone()), cx))))
            })
            .into_any_element()
    }

    fn menu_items(&mut self, which: Menu, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let Some(e) = self.editor.as_ref() else { return vec![] };
        let config = self.state.read(cx).config.clone();
        let close = |this: &mut Self| this.menu = None;
        match which {
            Menu::Agent => {
                let mut kinds = enabled_agents(&config);
                if !kinds.contains(&e.agent) {
                    kinds.insert(0, e.agent);
                }
                kinds
                    .into_iter()
                    .map(|k| {
                        menu_row(SharedString::from(format!("auto-agent-{}", k.id())), Some(agent_glyph(k, 14., cx)), k.label(), None, k == e.agent, cx)
                            .on_click(cx.listener(move |this, _, window, cx| {
                                close(this);
                                if let Some(e) = this.editor.as_mut()
                                    && e.agent != k
                                {
                                    e.agent = k;
                                    e.model.clear();
                                    let ph = extra_args::placeholder(k);
                                    e.extra.update(cx, |s, cx| s.set_placeholder(ph, window, cx));
                                }
                                cx.notify();
                            }))
                            .into_any_element()
                    })
                    .collect()
            }
            Menu::Model => {
                let mut items = vec![menu_item("auto-model-default", t("picker.cli_default"), e.model.is_empty(), cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        close(this);
                        if let Some(e) = this.editor.as_mut() {
                            e.model.clear();
                        }
                        cx.notify();
                    }))
                    .into_any_element()];
                for m in config.provider(e.agent).model_choices() {
                    let id = m.id.clone();
                    items.push(
                        menu_item(SharedString::from(format!("auto-model-{}", m.id)), m.label.clone(), e.model == m.id, cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                close(this);
                                if let Some(e) = this.editor.as_mut() {
                                    e.model = id.clone();
                                }
                                cx.notify();
                            }))
                            .into_any_element(),
                    );
                }
                items
            }
            Menu::Target => {
                let mut opts = vec![(Target::Main, t("automations.target_main"))];
                opts.extend(e.worktrees.iter().map(|w| (Target::Worktree(w.path.clone()), w.branch.clone().unwrap_or_else(|| w.path.display().to_string()))));
                opts.push((Target::NewPerRun, t("automations.target_new")));
                opts.into_iter()
                    .enumerate()
                    .map(|(i, (target, label))| {
                        let sel = target == e.target;
                        menu_item(SharedString::from(format!("auto-target-{i}")), label, sel, cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                close(this);
                                if let Some(e) = this.editor.as_mut() {
                                    e.target = target.clone();
                                    if e.target == Target::NewPerRun {
                                        e.reuse = false;
                                    }
                                }
                                cx.notify();
                            }))
                            .into_any_element()
                    })
                    .collect()
            }
            Menu::Template => TEMPLATES
                .iter()
                .enumerate()
                .map(|(i, (id, ..))| {
                    menu_item(SharedString::from(format!("auto-tplm-{id}")), t(&format!("automations.tpl.{id}.label")), false, cx)
                        .on_click(cx.listener(move |this, _, window, cx| {
                            let existing = this.editor.as_ref().and_then(|e| e.id.clone()).and_then(|id| this.state.read(cx).automations.book.get(&id).cloned());
                            this.open_editor(existing.as_ref(), Some(i), window, cx);
                        }))
                        .into_any_element()
                })
                .collect(),
        }
    }

    fn dropdown_field(&mut self, which: Menu, id: &'static str, label: String, lead: Option<AnyElement>, width: f32, cx: &mut Context<Self>) -> AnyElement {
        let open = self.menu == Some(which);
        let items = if open { self.menu_items(which, cx) } else { vec![] };
        col()
            .child(select(id, label, lead, open, cx).on_click(cx.listener(move |this, _, _, cx| {
                this.menu = if this.menu == Some(which) { None } else { Some(which) };
                cx.notify();
            })))
            .when(open, |d| {
                d.child(menu_w(
                    items,
                    width,
                    cx.listener(|this, _, _, cx| {
                        this.menu = None;
                        cx.notify();
                    }),
                    cx,
                ))
            })
            .into_any_element()
    }

    fn editor_view(&mut self, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(e) = self.editor.as_ref() else { return div().into_any_element() };
        let config = self.state.read(cx).config.clone();
        let (preset, day, agent, reuse, enabled, is_new) = (e.preset, e.day, e.agent, e.reuse, e.enabled, e.id.is_none());
        let error = e.error.clone();
        let model_label = if e.model.is_empty() { t("picker.cli_default") } else { config.provider(e.agent).model_label(&e.model) };
        let target_label = match &e.target {
            Target::Main => t("automations.target_main"),
            Target::NewPerRun => t("automations.target_new"),
            Target::Worktree(p) => e.worktrees.iter().find(|w| &w.path == p).and_then(|w| w.branch.clone()).unwrap_or_else(|| p.display().to_string()),
        };
        let (name, prompt, time, custom, tz, pre, pre_t, extra, grace) =
            (e.name.clone(), e.prompt.clone(), e.time.clone(), e.custom.clone(), e.timezone.clone(), e.precheck.clone(), e.precheck_timeout.clone(), e.extra.clone(), e.grace.clone());
        let focused = |s: &Entity<InputState>, window: &Window, cx: &App| is_focused(s, window, cx);
        let mut presets = segmented(cx);
        for (i, pr) in Preset::ALL.into_iter().map(Some).chain([None]).enumerate() {
            let label = match pr {
                Some(x) => t(&format!("automations.preset.{}", x.key())),
                None => t("automations.preset.custom"),
            };
            presets = presets.child(seg(SharedString::from(format!("auto-preset-{i}")), label, preset == pr, cx).on_click(cx.listener(move |this, _, window, cx| {
                if let Some(e) = this.editor.as_mut() {
                    let was_hourly = e.preset == Some(Preset::Hourly);
                    e.preset = pr;
                    let now_hourly = pr == Some(Preset::Hourly);
                    if was_hourly != now_hourly {
                        let v = if now_hourly { "00".to_string() } else { "09:00".to_string() };
                        e.time.update(cx, |s, cx| s.set_value(v, window, cx));
                    }
                }
                cx.notify();
            })));
        }
        let mut when_row = row().flex_wrap().gap(px(12.)).items_end();
        match preset {
            Some(Preset::Hourly) => when_row = when_row.child(field(t("automations.minute"), div().w(px(80.)).child(text_field(&time, focused(&time, window, cx), cx)), cx)),
            Some(_) => when_row = when_row.child(field(t("automations.time"), div().w(px(100.)).child(text_field(&time, focused(&time, window, cx), cx)), cx)),
            None => when_row = when_row.child(field(t("automations.custom"), div().w(px(260.)).child(text_field(&custom, focused(&custom, window, cx), cx)), cx)),
        }
        if preset == Some(Preset::Weekly) {
            let mut days = segmented(cx);
            for d in [1u8, 2, 3, 4, 5, 6, 0] {
                days = days.child(seg(SharedString::from(format!("auto-day-{d}")), t(DAY_KEYS[d as usize]), day == d, cx).on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(e) = this.editor.as_mut() {
                        e.day = d;
                    }
                    cx.notify();
                })));
            }
            when_row = when_row.child(field(t("automations.day"), days, cx));
        }
        when_row = when_row.child(field(t("automations.timezone"), div().w(px(200.)).child(text_field(&tz, focused(&tz, window, cx), cx)), cx));
        let agent_dd = self.dropdown_field(Menu::Agent, "auto-agent", agent.label().to_string(), Some(agent_glyph(agent, 14., cx)), 220., cx);
        let model_dd = self.dropdown_field(Menu::Model, "auto-model", model_label, None, 220., cx);
        let target_dd = self.dropdown_field(Menu::Target, "auto-target", target_label, Some(ico(IconName::GitBranch, 14., p.fg3).into_any_element()), 260., cx);
        let tpl_dd = self.dropdown_field(Menu::Template, "auto-template", t("automations.templates"), None, 240., cx);
        let new_per_run = self.editor.as_ref().is_some_and(|e| e.target == Target::NewPerRun);
        let body = col()
            .gap(px(14.))
            .p(px(20.))
            .child(row().gap(px(12.)).items_end().child(div().flex_1().child(field(t("automations.name"), text_field(&name, focused(&name, window, cx), cx), cx))).child(div().w(px(200.)).child(tpl_dd)))
            .child(field(t("automations.prompt"), div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&prompt)), cx))
            .child(field(t("automations.schedule"), presets, cx))
            .child(when_row)
            .child(row().gap(px(12.)).child(div().w(px(220.)).child(field(t("automations.agent"), agent_dd, cx))).child(div().w(px(220.)).child(field(t("automations.model"), model_dd, cx))).child(div().flex_1().child(field(t("automations.runs_in"), target_dd, cx))))
            .child(
                row()
                    .gap(px(12.))
                    .child(div().flex_1().child(field(t("automations.precheck"), text_field(&pre, focused(&pre, window, cx), cx), cx)))
                    .child(div().w(px(120.)).child(field(t("automations.precheck_timeout"), text_field(&pre_t, focused(&pre_t, window, cx), cx), cx))),
            )
            .child(muted(t("automations.precheck_hint"), cx))
            .child(
                row()
                    .gap(px(12.))
                    .child(div().flex_1().child(field(t("automations.extra_args"), text_field(&extra, focused(&extra, window, cx), cx), cx)))
                    .child(div().w(px(160.)).child(field(t("automations.grace_minutes"), text_field(&grace, focused(&grace, window, cx), cx), cx))),
            )
            .child(
                row()
                    .gap(px(10.))
                    .child(switch("auto-reuse", reuse, cx).when(!new_per_run, |d| {
                        d.on_click(cx.listener(|this, _, _, cx| {
                            if let Some(e) = this.editor.as_mut() {
                                e.reuse = !e.reuse;
                            }
                            cx.notify();
                        }))
                    }))
                    .child(div().text_size(px(13.)).text_color(if new_per_run { p.fg4 } else { p.fg }).child(t("automations.reuse_session")))
                    .child(div().w(px(24.)))
                    .child(switch("auto-editor-enabled", enabled, cx).on_click(cx.listener(|this, _, _, cx| {
                        if let Some(e) = this.editor.as_mut() {
                            e.enabled = !e.enabled;
                        }
                        cx.notify();
                    })))
                    .child(div().text_size(px(13.)).text_color(p.fg).child(t("automations.enabled"))),
            )
            .when_some(error, |d, err| d.child(div().text_size(px(12.)).text_color(p.st_err).child(err)));
        let close = icon_button("auto-editor-close", IconName::Close, t("automations.cancel"), cx).on_click(cx.listener(|this, _, _, cx| {
            this.editor = None;
            this.menu = None;
            cx.notify();
        }));
        let footer = modal_footer(
            div(),
            row()
                .gap(px(8.))
                .child(btn("auto-editor-cancel", t("automations.cancel"), Btn::Secondary, false, cx).on_click(cx.listener(|this, _, _, cx| {
                    this.editor = None;
                    this.menu = None;
                    cx.notify();
                })))
                .child(btn("auto-editor-save", if is_new { t("automations.create") } else { t("automations.save") }, Btn::Primary, false, cx).on_click(cx.listener(|this, _, _, cx| this.save(cx)))),
            cx,
        );
        overlay(cx)
            .justify_center()
            .child(
                modal(cx)
                    .w(px(760.))
                    .max_h(relative(0.92))
                    .child(modal_header(if is_new { t("automations.new") } else { t("automations.edit_title") }, Some(ico(IconName::Clock, 16., p.fg3).into_any_element()), None, close, cx))
                    .child(scroll("auto-editor-body").flex_1().min_h_0().child(body))
                    .child(footer),
            )
            .into_any_element()
    }
}

impl Render for AutomationsView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let list = self.listed(cx);
        let any = !self.state.read(cx).automations.book.automations.is_empty();
        if self.selected.as_ref().is_none_or(|id| !list.iter().any(|a| &a.id == id)) {
            self.selected = list.first().map(|a| a.id.clone());
        }
        let selected = self.selected.clone();
        let body = if !any && self.search.read(cx).value().is_empty() {
            self.empty_view(cx)
        } else {
            let left = self.list_view(&list, selected.as_deref(), cx);
            let right = match list.iter().find(|a| Some(&a.id) == selected.as_ref()) {
                Some(a) => self.detail_view(a, cx),
                None => col().flex_1().child(empty(IconName::Clock, t("automations.none_here"), t("automations.none_here_hint"), cx)).into_any_element(),
            };
            row().size_full().child(left).child(right).into_any_element()
        };
        let editor = self.editor.is_some().then(|| self.editor_view(window, cx));
        div().id("automations").relative().size_full().child(body).children(editor)
    }
}

/// The New automation button of the Agents page header.
pub fn new_button(view: &Entity<AutomationsView>, cx: &App) -> AnyElement {
    let view = view.clone();
    btn_icon("hub-new-automation", IconName::Plus, t("automations.new"), Btn::Primary, true, cx)
        .on_click(move |_, window, cx| {
            view.update(cx, |this, cx| this.open_editor(None, None, window, cx));
        })
        .into_any_element()
}
