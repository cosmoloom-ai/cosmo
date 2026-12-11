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

use gpui_kit::component::scroll::ScrollableElement as _;
use crate::i18n::{t, tf};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::cleanup::{self, Evaluation, KeepWhen, Live, PreviewRow, ProjectPolicy, Rules, Settings, Trigger};
use cosmo_core::model::ago;
use cosmo_core::store::Store;
use gpui_kit::assets::IconName;
use gpui_kit::*;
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
        .filter(|w| w.ws.is_git())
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
    pub fn new(state: Entity<AppState>, _cx: &mut Context<Self>) -> Self {
        let s = Settings::load();
        Self { state, rules: s.rules, runs: s.runs, preview: None, busy: None, ask: None, open_run: None, query: String::new() }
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

    #[allow(clippy::too_many_arguments)]
    fn rule_row(&self, id: &'static str, title: String, hint: String, on: bool, days: Option<u32>, cx: &mut Context<Self>, toggle: fn(&mut Rules), step: Option<fn(&mut Rules, i32)>) -> AnyElement {
        let p = pal(cx);
        // Settings search: a rule that does not match is left out.
        if !self.query.trim().is_empty() && !super::settings_extra::matches(&format!("{title} {hint}"), &self.query) {
            return div().into_any_element();
        }
        let mut r = row().py(px(8.)).gap(px(12.)).child(col().flex_1().min_w_0().child(div().text_size(px(13.)).text_color(p.fg).child(title)).child(muted(hint, cx)));
        if let (Some(d), Some(step)) = (days, step) {
            r = r.child(
                row()
                    .gap(px(4.))
                    .child(icon_button_sized((id, 1usize), IconName::Minus, t("cleanup.fewer_days"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| this.change_rules(|r| step(r, -1), cx))))
                    .child(div().min_w(px(56.)).text_center().text_size(px(12.)).text_color(p.fg2).child(tf("cleanup.days", &[("n", &d.to_string())])))
                    .child(icon_button_sized((id, 2usize), IconName::Plus, t("cleanup.more_days"), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| this.change_rules(|r| step(r, 1), cx)))),
            );
        }
        r.child(switch((id, 0usize), on, cx).on_click(cx.listener(move |this, _, _, cx| this.change_rules(toggle, cx)))).into_any_element()
    }

    fn preview_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(rows) = &self.preview else {
            return muted(t("cleanup.preview_hint"), cx).into_any_element();
        };
        if rows.is_empty() {
            return muted(t("cleanup.no_worktrees"), cx).into_any_element();
        }
        let deleting = rows.iter().filter(|(_, r)| r.evaluation.deletes()).count();
        let mut c = col().gap(px(2.)).child(div().pb(px(4.)).text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(tf("cleanup.preview_summary", &[("n", &deleting.to_string()), ("total", &rows.len().to_string())])));
        for (project, r) in rows.iter().filter(|(_, r)| !r.candidate.is_main) {
            let (del, why) = verdict(&r.evaluation);
            c = c.child(
                row()
                    .h(px(28.))
                    .gap(px(8.))
                    .text_size(px(12.))
                    .child(ico(if del { IconName::Trash } else { IconName::Shield }, 13., if del { p.st_err } else { p.fg3 }))
                    .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(format!("{project} / {}", r.candidate.name)))
                    .child(div().text_color(p.fg3).child(r.candidate.size.map(cleanup::human_size).unwrap_or_default()))
                    .child(div().w(px(220.)).truncate().text_color(if del { p.st_err } else { p.fg3 }).child(why)),
            );
        }
        c.into_any_element()
    }

    fn activity_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        if self.runs.is_empty() {
            return muted(t("cleanup.no_runs"), cx).into_any_element();
        }
        let mut c = col().gap(px(2.));
        for (i, r) in self.runs.iter().enumerate() {
            let open = self.open_run.as_deref() == Some(r.id.as_str());
            let id = r.id.clone();
            let project = r.root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            c = c.child(
                clickable(("cl-run", i), open, cx)
                    .h(px(30.))
                    .px(px(6.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .text_size(px(12.))
                    .child(ico(if open { IconName::ChevronDown } else { IconName::ChevronRight }, 12., p.fg3))
                    .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(format!("{project} \u{b7} {}", t(match r.trigger {
                        Trigger::Startup => "cleanup.trigger_startup",
                        Trigger::Hourly => "cleanup.trigger_hourly",
                        Trigger::RunNow => "cleanup.trigger_run_now",
                        Trigger::Cli => "cleanup.trigger_cli",
                    }))))
                    .child(div().text_color(p.fg2).child(tf("cleanup.run_counts", &[("removed", &r.removed.to_string()), ("kept", &r.kept.to_string()), ("failed", &r.failed.to_string())])))
                    .child(div().text_color(p.fg3).child(cleanup::human_size(r.freed)))
                    .child(div().w(px(36.)).text_right().text_color(p.fg3).child(ago(r.finished as i64)))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.open_run = if this.open_run.as_deref() == Some(id.as_str()) { None } else { Some(id.clone()) };
                        cx.notify();
                    })),
            );
            if open {
                for row_ in &r.rows {
                    let (icon, color, why) = match row_.outcome {
                        cleanup::Outcome::Removed => (IconName::Trash, p.st_err, row_.reason.map(|x| t(x.key())).unwrap_or_default()),
                        cleanup::Outcome::Failed => (IconName::CircleX, p.st_err, row_.error.clone().unwrap_or_default()),
                        cleanup::Outcome::Kept => (IconName::Shield, p.fg3, row_.keep_cause.map(|x| t(x.key())).unwrap_or_default()),
                    };
                    let mut why = why;
                    if row_.kept_on_recheck {
                        why = format!("{why} ({})", t("cleanup.kept_on_recheck"));
                    }
                    if let Some(b) = &row_.branch_kept {
                        why = format!("{why} \u{b7} {}", tf("cleanup.branch_kept", &[("branch", b)]));
                    }
                    c = c.child(row().h(px(24.)).pl(px(26.)).gap(px(8.)).text_size(px(11.)).child(ico(icon, 12., color)).child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(row_.name.clone())).child(div().max_w(px(320.)).truncate().text_color(p.fg3).child(why)));
                }
            }
        }
        c.into_any_element()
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

impl Render for CleanupSettings {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let r = self.rules;
        let project = self.state.read(cx).ws.as_ref().filter(|w| w.is_git()).map(|w| (w.name(), w.store.clone()));
        let policy = project.as_ref().map(|(_, s)| cleanup::project_policy(s));
        let busy = self.busy;
        let mut c = col().gap(px(4.)).p(px(20.));
        c = c.child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("cleanup.title")));
        c = c.child(muted(t("cleanup.intro"), cx));
        c = c.child(div().pt(px(12.)).child(section_label(t("cleanup.rules"), cx)));
        c = c.child(self.rule_row("cl-merged", t("cleanup.rule_merged"), t("cleanup.rule_merged_hint"), r.merged.enabled, None, cx, |r| r.merged.enabled = !r.merged.enabled, None));
        c = c.child(self.rule_row(
            "cl-unchanged",
            t("cleanup.rule_unchanged"),
            t("cleanup.rule_unchanged_hint"),
            r.unchanged.enabled,
            Some(r.unchanged.after_days),
            cx,
            |r| r.unchanged.enabled = !r.unchanged.enabled,
            Some(|r, d| r.unchanged.after_days = (r.unchanged.after_days as i32 + d).clamp(cleanup::MIN_DAYS as i32, cleanup::MAX_DAYS as i32) as u32),
        ));
        c = c.child(self.rule_row(
            "cl-inactive",
            t("cleanup.rule_inactive"),
            t("cleanup.rule_inactive_hint"),
            r.inactive.enabled,
            Some(r.inactive.after_days),
            cx,
            |r| r.inactive.enabled = !r.inactive.enabled,
            Some(|r, d| r.inactive.after_days = (r.inactive.after_days as i32 + d * if r.inactive.after_days >= 7 { 7 } else { 1 }).clamp(cleanup::MIN_DAYS as i32, cleanup::MAX_DAYS as i32) as u32),
        ));
        // What protects local files.
        let keep = segmented(cx)
            .child(seg("cl-keep-any", t("cleanup.keep_any_local"), r.keep_when == KeepWhen::AnyLocalFiles, cx).on_click(cx.listener(|this, _, _, cx| this.change_rules(|r| r.keep_when = KeepWhen::AnyLocalFiles, cx))))
            .child(seg("cl-keep-unc", t("cleanup.keep_when_uncommitted"), r.keep_when == KeepWhen::Uncommitted, cx).on_click(cx.listener(|this, _, _, cx| this.change_rules(|r| r.keep_when = KeepWhen::Uncommitted, cx))));
        c = c.child(row().py(px(8.)).gap(px(12.)).child(col().flex_1().child(div().text_size(px(13.)).text_color(p.fg).child(t("cleanup.keep_when"))).child(muted(t("cleanup.keep_when_hint"), cx))).child(keep));
        if let (Some((name, store)), Some(policy)) = (project, policy) {
            let off = policy == ProjectPolicy::Off;
            let s2 = store.clone();
            c = c.child(
                row()
                    .py(px(8.))
                    .gap(px(12.))
                    .child(col().flex_1().child(div().text_size(px(13.)).text_color(p.fg).child(tf("cleanup.project_rules", &[("project", &name)]))).child(muted(t("cleanup.project_rules_hint"), cx)))
                    .child(
                        segmented(cx)
                            .child(seg("cl-proj-global", t("cleanup.project_global"), !off, cx).on_click(cx.listener(move |this, _, _, cx| {
                                if let Err(e) = cleanup::set_project_policy(&store, ProjectPolicy::Global) {
                                    this.toast(format!("{e:#}"), true, cx);
                                }
                                this.preview = None;
                                cx.notify();
                            })))
                            .child(seg("cl-proj-off", t("cleanup.project_off"), off, cx).on_click(cx.listener(move |this, _, _, cx| {
                                if let Err(e) = cleanup::set_project_policy(&s2, ProjectPolicy::Off) {
                                    this.toast(format!("{e:#}"), true, cx);
                                }
                                this.preview = None;
                                cx.notify();
                            }))),
                    ),
            );
        }
        c = c.child(
            row()
                .pt(px(14.))
                .gap(px(8.))
                .child(div().flex_1().child(section_label(t("cleanup.preview"), cx)))
                .when_some(busy, |d, b| d.child(div().text_size(px(12.)).text_color(p.fg3).child(t(b))))
                .child(btn_icon("cl-preview", IconName::Eye, t("cleanup.preview_action"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.make_preview(false, cx))))
                .child(btn_icon("cl-run", IconName::Play, t("cleanup.run_now"), Btn::Primary, true, cx).when(!r.any_enabled(), |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, _, cx| {
                    if this.rules.any_enabled() {
                        this.make_preview(true, cx);
                    }
                }))),
        );
        c = c.child(self.preview_view(cx));
        c = c.child(div().pt(px(14.)).child(section_label(t("cleanup.activity"), cx)));
        c = c.child(self.activity_view(cx));
        div().id("cleanup-settings").size_full().overflow_y_scrollbar().child(c).children(self.ask_view(window, cx))
    }
}
