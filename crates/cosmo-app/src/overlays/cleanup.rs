//! Settings › Workspace Cleanup (also
//! a tab of the Resource Manager): the cleanup rules — merged, unchanged
//! for N days, inactive for N days, and what local files protect a
//! worktree — all off by default; this project's choice (global rules or
//! off); a deletion preview of what the rules would remove or keep and
//! why; Run now; and the activity log with the disk space each run
//! reclaimed. Turning a rule on that would delete worktrees right away
//! shows how many first and asks; Run now asks too. The rules themselves
//! are `cosmo_core::cleanup`; the app runs them hourly once one is on
//! ([`start_scheduler`]).

use crate::i18n::{t, tf};
use crate::state::AppState;
use crate::ui::{Confirm, blocking, confirm_dialog};
use cosmo_core::cleanup::{self, Evaluation, KeepWhen, Live, PreviewRow, ProjectPolicy, Rules, Settings, Trigger};
use cosmo_core::model::ago;
use cosmo_core::store::Store;
use gpui_kit::*;
use serde::Serialize;
use std::path::PathBuf;
use std::time::Duration;

/// One open Git workspace and what the app knows about it (for a scan).
#[derive(Clone)]
pub struct Target {
    pub root: PathBuf,
    pub name: String,
    pub store: Store,
    pub live: Live,
}

/// What the app knows that git does not, for every open Git workspace:
/// running agents and terminals, the worktree on screen, session activity.
pub fn targets(s: &AppState) -> Vec<Target> {
    let active = s.current_run().map(|r| r.cwd.clone());
    let mut agents = vec![];
    let mut terminals = vec![];
    let mut activity = vec![];
    for w in s.open_list() {
        for r in w.runs {
            if r.state.is_live() {
                agents.push(r.cwd.clone());
            }
            activity.push((r.cwd.clone(), r.ended.unwrap_or(r.started).max(r.started).max(0) as u64));
        }
        for sh in w.shells.map(|x| x.list()).unwrap_or_default() {
            if sh.session.as_ref().is_some_and(|t| t.try_wait().is_none()) {
                terminals.push(sh.entry.cwd.clone());
            }
        }
    }
    s.open_list()
        .iter()
        // Not trusted: Cosmo runs no git there by itself, so cleanup leaves
        // it alone.
        .filter(|w| w.ws.is_git() && cosmo_core::git::may_read(w.root()))
        .map(|w| Target {
            root: w.root().to_path_buf(),
            name: w.ws.name(),
            store: w.ws.store.clone(),
            live: Live { agents: agents.clone(), terminals: terminals.clone(), active: active.clone(), activity: activity.clone(), ..Default::default() },
        })
        .collect()
}

/// Fill in the pull requests (one `gh` call each; blocking).
fn with_prs(mut t: Target) -> Target {
    t.live.open_prs = cosmo_core::worktree_create::card_prs(&t.root).into_iter().map(|(b, p)| (b, p.number)).collect();
    t.live.merged_prs = cleanup::merged_prs(&t.root);
    t
}

/// The preview of every target with `rules` as the global rules (blocking).
pub fn preview_all(targets: Vec<Target>, rules: Rules, measure: bool) -> Vec<(String, PreviewRow)> {
    let now = cosmo_core::worktree_meta::now();
    let mut out = vec![];
    for t in targets {
        let t = with_prs(t);
        let policy = cleanup::resolve(rules, cleanup::project_policy(&t.store));
        for row in cleanup::preview(cleanup::scan(&t.root, &t.store, &t.live, measure), &policy, now) {
            out.push((t.name.clone(), row));
        }
    }
    out
}

/// Run the rules on every target (blocking).
pub fn run_all(targets: Vec<Target>, trigger: Trigger) -> Vec<cleanup::Run> {
    let now = cosmo_core::worktree_meta::now();
    targets.into_iter().map(with_prs).map(|t| cleanup::run(&t.root, &t.store, &t.live, trigger, now)).collect()
}

/// Run the rules once an hour while one is on (hourly runner; the
/// first check comes a minute after start). Reports a removal as a toast.
pub fn start_scheduler(state: Entity<AppState>, cx: &mut App) {
    cx.spawn(async move |cx| {
        let mut first = true;
        loop {
            cx.background_executor().timer(Duration::from_secs(if first { 60 } else { 300 })).await;
            let trigger = if first { Trigger::Startup } else { Trigger::Hourly };
            first = false;
            let now = cosmo_core::worktree_meta::now();
            if cfg!(test) || !cleanup::scheduled_due(&Settings::load(), now) {
                continue;
            }
            let targets = cx.update(|cx| targets(state.read(cx)));
            let _ = Settings::update(|s| s.last_scheduled = now);
            let job = cx.background_executor().spawn(async move { run_all(targets, trigger) });
            let runs = job.await;
            let removed: usize = runs.iter().map(|r| r.removed).sum();
            let freed: u64 = runs.iter().map(|r| r.freed).sum();
            if removed > 0 {
                cx.update(|cx| {
                    state.update(cx, |s, cx| {
                        s.toast(tf("cleanup.removed_toast", &[("n", &removed.to_string()), ("size", &cleanup::human_size(freed))]), false);
                        s.files_changed();
                        cx.notify();
                    })
                });
            }
        }
    })
    .detach();
}

/// What the pane asks before doing.
enum Ask {
    /// Turn on rules that would delete this many worktrees now.
    Enable(Rules, usize),
    /// Run the rules now (deleting this many).
    RunNow(usize),
}

pub struct CleanupSettings {
    state: Entity<AppState>,
    rules: Rules,
    runs: Vec<cleanup::Run>,
    preview: Option<Vec<(String, PreviewRow)>>,
    busy: Option<&'static str>,
    ask: Option<Ask>,
    open_run: Option<String>,
    pub query: String,
    /// Draws its own title; off inside Settings, whose pane title already names it.
    pub titled: bool,
}

/// Plain words for an evaluation ("delete · merged", "keep · uncommitted changes").
pub fn verdict(e: &Evaluation) -> (bool, String) {
    match e {
        Evaluation::Delete { reason } => (true, tf("cleanup.would_delete", &[("reason", &t(reason.key()))])),
        Evaluation::Keep { cause, waiting: Some(w), .. } if *cause == cleanup::KeepCause::Waiting => (false, tf("cleanup.keep_waiting_days", &[("n", &w.elapsed_days.to_string()), ("of", &w.after_days.to_string())])),
        Evaluation::Keep { cause, .. } => (false, t(cause.key())),
    }
}

impl CleanupSettings {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        let s = Settings::load();
        Self { state, rules: s.rules, runs: s.runs, preview: None, busy: None, ask: None, open_run: None, query: String::new(), titled: true }
    }

    fn reload(&mut self) {
        let s = Settings::load();
        self.rules = s.rules;
        self.runs = s.runs;
    }

    fn toast(&self, text: String, error: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }

    fn save_rules(&mut self, rules: Rules, cx: &mut Context<Self>) {
        let rules = rules.normalized();
        match Settings::update(|s| s.rules = rules) {
            Ok(()) => self.rules = rules,
            Err(e) => self.toast(format!("{e:#}"), true, cx),
        }
        self.preview = None;
        cx.notify();
    }

    /// Change the rules; turning one on previews first and asks when it
    /// would delete worktrees now (review the deletion preview first).
    fn change_rules(&mut self, f: impl FnOnce(&mut Rules), cx: &mut Context<Self>) {
        let mut next = self.rules;
        f(&mut next);
        // A change that leaves a rule on may delete worktrees now: preview it first.
        let may_delete = next.any_enabled() && next != self.rules;
        if !may_delete || self.busy.is_some() {
            self.save_rules(next, cx);
            return;
        }
        let targets = targets(self.state.read(cx));
        self.busy = Some("cleanup.previewing");
        cx.notify();
        let job = blocking(cx, move || preview_all(targets, next, true));
        cx.spawn(async move |this, cx| {
            let rows = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                let n = rows.iter().filter(|(_, r)| r.evaluation.deletes()).count();
                if n > 0 {
                    this.preview = Some(rows);
                    this.ask = Some(Ask::Enable(next, n));
                    cx.notify();
                } else {
                    this.save_rules(next, cx);
                    this.preview = Some(rows);
                }
            });
        })
        .detach();
    }

    fn make_preview(&mut self, then_ask: bool, cx: &mut Context<Self>) {
        if self.busy.is_some() {
            return;
        }
        let targets = targets(self.state.read(cx));
        let rules = self.rules;
        self.busy = Some("cleanup.previewing");
        cx.notify();
        let job = blocking(cx, move || preview_all(targets, rules, true));
        cx.spawn(async move |this, cx| {
            let rows = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                let n = rows.iter().filter(|(_, r)| r.evaluation.deletes()).count();
                this.preview = Some(rows);
                if then_ask {
                    this.ask = Some(Ask::RunNow(n));
                }
                cx.notify();
            });
        })
        .detach();
    }

    fn run_now(&mut self, cx: &mut Context<Self>) {
        let targets = targets(self.state.read(cx));
        self.busy = Some("cleanup.running");
        cx.notify();
        let job = blocking(cx, move || run_all(targets, Trigger::RunNow));
        cx.spawn(async move |this, cx| {
            let runs = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.busy = None;
                this.preview = None;
                this.reload();
                let removed: usize = runs.iter().map(|r| r.removed).sum();
                let freed: u64 = runs.iter().map(|r| r.freed).sum();
                this.open_run = runs.first().map(|r| r.id.clone());
                this.toast(tf("cleanup.run_done", &[("n", &removed.to_string()), ("size", &cleanup::human_size(freed))]), false, cx);
                this.state.update(cx, |s, cx| {
                    s.files_changed();
                    cx.notify();
                });
            });
        })
        .detach();
    }

    /// A rule row, or `None` when the settings search leaves it out.
    fn rule(&self, id: &'static str, title: String, hint: String, on: bool, days: Option<u32>) -> Option<RuleProps> {
        if !self.query.trim().is_empty() && !super::settings_extra::matches(&format!("{title} {hint}"), &self.query) {
            return None;
        }
        Some(RuleProps { id, title, hint, on, days: days.map(|d| tf("cleanup.days", &[("n", &d.to_string())])) })
    }

    fn props(&self, cx: &App) -> Props {
        let r = self.rules;
        let project = self.state.read(cx).ws.as_ref().filter(|w| w.is_git()).map(|w| ProjectProps { title: tf("cleanup.project_rules", &[("project", &w.name())]), off: cleanup::project_policy(&w.store) == ProjectPolicy::Off });
        let rules = [
            self.rule("cl-merged", t("cleanup.rule_merged"), t("cleanup.rule_merged_hint"), r.merged.enabled, None),
            self.rule("cl-unchanged", t("cleanup.rule_unchanged"), t("cleanup.rule_unchanged_hint"), r.unchanged.enabled, Some(r.unchanged.after_days)),
            self.rule("cl-inactive", t("cleanup.rule_inactive"), t("cleanup.rule_inactive_hint"), r.inactive.enabled, Some(r.inactive.after_days)),
        ]
        .into_iter()
        .flatten()
        .collect();
        let preview = self.preview.as_ref().map(|rows| PreviewProps {
            summary: tf("cleanup.preview_summary", &[("n", &rows.iter().filter(|(_, r)| r.evaluation.deletes()).count().to_string()), ("total", &rows.len().to_string())]),
            rows: rows
                .iter()
                .filter(|(_, r)| !r.candidate.is_main)
                .map(|(project, r)| {
                    let (del, why) = verdict(&r.evaluation);
                    PreviewRowProps { del, name: format!("{project} / {}", r.candidate.name), size: r.candidate.size.map(cleanup::human_size).unwrap_or_default(), why }
                })
                .collect(),
            empty: rows.is_empty(),
        });
        let runs = self
            .runs
            .iter()
            .map(|r| {
                let open = self.open_run.as_deref() == Some(r.id.as_str());
                let project = r.root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                RunProps {
                    id: r.id.clone(),
                    title: format!(
                        "{project} \u{b7} {}",
                        t(match r.trigger {
                            Trigger::Startup => "cleanup.trigger_startup",
                            Trigger::Hourly => "cleanup.trigger_hourly",
                            Trigger::RunNow => "cleanup.trigger_run_now",
                            Trigger::Cli => "cleanup.trigger_cli",
                        })
                    ),
                    counts: tf("cleanup.run_counts", &[("removed", &r.removed.to_string()), ("kept", &r.kept.to_string()), ("failed", &r.failed.to_string())]),
                    size: cleanup::human_size(r.freed),
                    ago: ago(r.finished as i64),
                    open,
                    rows: if !open {
                        vec![]
                    } else {
                        r.rows
                            .iter()
                            .map(|row_| {
                                let (icon, err, mut why) = match row_.outcome {
                                    cleanup::Outcome::Removed => ("trash", true, row_.reason.map(|x| t(x.key())).unwrap_or_default()),
                                    cleanup::Outcome::Failed => ("circle-x", true, row_.error.clone().unwrap_or_default()),
                                    cleanup::Outcome::Kept => ("shield", false, row_.keep_cause.map(|x| t(x.key())).unwrap_or_default()),
                                };
                                if row_.kept_on_recheck {
                                    why = format!("{why} ({})", t("cleanup.kept_on_recheck"));
                                }
                                if let Some(b) = &row_.branch_kept {
                                    why = format!("{why} \u{b7} {}", tf("cleanup.branch_kept", &[("branch", b)]));
                                }
                                RunRowProps { icon, err, name: row_.name.clone(), why }
                            })
                            .collect()
                    },
                }
            })
            .collect();
        Props { titled: self.titled, rules, keep_any: r.keep_when == KeepWhen::AnyLocalFiles, project, busy: self.busy.map(t), any_enabled: r.any_enabled(), preview, runs }
    }

    fn handle(&mut self, msg: Msg, cx: &mut Context<Self>) {
        match msg {
            Msg::Toggle { rule } => match rule.as_str() {
                "cl-merged" => self.change_rules(|r| r.merged.enabled = !r.merged.enabled, cx),
                "cl-unchanged" => self.change_rules(|r| r.unchanged.enabled = !r.unchanged.enabled, cx),
                "cl-inactive" => self.change_rules(|r| r.inactive.enabled = !r.inactive.enabled, cx),
                _ => {}
            },
            Msg::Days { rule, d } => {
                let d = d.signum();
                let (lo, hi) = (cleanup::MIN_DAYS as i32, cleanup::MAX_DAYS as i32);
                match rule.as_str() {
                    "cl-unchanged" => self.change_rules(|r| r.unchanged.after_days = (r.unchanged.after_days as i32 + d).clamp(lo, hi) as u32, cx),
                    "cl-inactive" => self.change_rules(|r| r.inactive.after_days = (r.inactive.after_days as i32 + d * if r.inactive.after_days >= 7 { 7 } else { 1 }).clamp(lo, hi) as u32, cx),
                    _ => {}
                }
            }
            Msg::Keep { any } => self.change_rules(|r| r.keep_when = if any { KeepWhen::AnyLocalFiles } else { KeepWhen::Uncommitted }, cx),
            Msg::Project { off } => {
                if let Some(store) = self.state.read(cx).ws.as_ref().filter(|w| w.is_git()).map(|w| w.store.clone())
                    && let Err(e) = cleanup::set_project_policy(&store, if off { ProjectPolicy::Off } else { ProjectPolicy::Global })
                {
                    self.toast(format!("{e:#}"), true, cx);
                }
                self.preview = None;
                cx.notify();
            }
            Msg::Preview => self.make_preview(false, cx),
            Msg::Run => {
                if self.rules.any_enabled() {
                    self.make_preview(true, cx);
                }
            }
            Msg::OpenRun { id } => {
                self.open_run = if self.open_run.as_deref() == Some(id.as_str()) { None } else { Some(id) };
                cx.notify();
            }
        }
    }

    fn ask_view(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let ask = self.ask.as_ref()?;
        let c = match ask {
            Ask::Enable(_, n) => Confirm { title: t("cleanup.enable_title"), body: tf("cleanup.enable_body", &[("n", &n.to_string())]), action: t("cleanup.enable_action"), danger: true },
            Ask::RunNow(n) => Confirm { title: t("cleanup.run_title"), body: tf("cleanup.run_body", &[("n", &n.to_string())]), action: t("cleanup.run_now"), danger: *n > 0 },
        };
        let cancel = cx.listener(|this, _, _, cx| {
            this.ask = None;
            cx.notify();
        });
        let ok = cx.listener(|this, _, _, cx| {
            match this.ask.take() {
                Some(Ask::Enable(rules, _)) => {
                    let keep = this.preview.take();
                    this.save_rules(rules, cx);
                    this.preview = keep;
                }
                Some(Ask::RunNow(_)) => this.run_now(cx),
                None => {}
            }
            cx.notify();
        });
        Some(confirm_dialog(c, cancel, ok, window, cx).into_any_element())
    }
}

/// What the pane's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Toggle { rule: String },
    Days { rule: String, d: i32 },
    Keep { any: bool },
    Project { off: bool },
    Preview,
    Run,
    OpenRun { id: String },
}

#[derive(Serialize)]
struct RuleProps {
    /// Also the selectors' stem (`<id>-0` the switch, `-1` fewer, `-2` more days).
    id: &'static str,
    title: String,
    hint: String,
    on: bool,
    days: Option<String>,
}

#[derive(Serialize)]
struct ProjectProps {
    title: String,
    off: bool,
}

#[derive(Serialize)]
struct PreviewRowProps {
    del: bool,
    name: String,
    size: String,
    why: String,
}

#[derive(Serialize)]
struct PreviewProps {
    summary: String,
    rows: Vec<PreviewRowProps>,
    /// No worktree to judge at all.
    empty: bool,
}

#[derive(Serialize)]
struct RunRowProps {
    icon: &'static str,
    err: bool,
    name: String,
    why: String,
}

#[derive(Serialize)]
struct RunProps {
    id: String,
    title: String,
    counts: String,
    size: String,
    ago: String,
    open: bool,
    rows: Vec<RunRowProps>,
}

#[derive(Serialize)]
struct Props {
    titled: bool,
    rules: Vec<RuleProps>,
    keep_any: bool,
    project: Option<ProjectProps>,
    busy: Option<String>,
    any_enabled: bool,
    preview: Option<PreviewProps>,
    runs: Vec<RunProps>,
}

impl Render for CleanupSettings {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        let pane = crate::jsui::surface("cleanup", "cleanup-surface").props(self.props(cx)).on("do", move |v, _, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("cleanup: {e}")),
        });
        div().id("cleanup-settings").size_full().child(pane).children(self.ask_view(window, cx))
    }
}
