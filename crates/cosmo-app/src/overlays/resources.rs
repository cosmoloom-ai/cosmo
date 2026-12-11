//! Resource Manager, opened from the status bar's resource segment or the palette:
//! - **Resources**: Cosmo's own CPU and memory, the computer's memory, and
//!   every running agent and terminal of every open workspace (its
//!   process tree's CPU and memory, pid) with **End**, plus **Kill all
//!   sessions** (asks first);
//! - **Workspaces** (Clean up workspaces): every worktree with its status,
//!   last activity, size on disk, git state, pull request and what the
//!   cleanup rules would do; search, sort, select and delete (asks first;
//!   worktrees with uncommitted changes, running sessions or the main
//!   checkout cannot be selected; unmerged branches are kept and reported);
//! - **Cleanup rules**: Settings › Workspace Cleanup ([`super::cleanup`]).

use gpui_kit::component::scroll::ScrollableElement as _;
use super::cleanup::{CleanupSettings, Target, preview_all, targets, verdict};
use crate::i18n::{t, tf};
use crate::state::AppState;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::cleanup::{self, Blocker, PreviewRow};
use cosmo_core::model::ago;
use cosmo_core::resources::{Sampler, Usage, human_memory};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// One process table for the whole app (CPU use is measured between refreshes).
pub fn shared_sampler() -> Arc<Mutex<Sampler>> {
    static S: OnceLock<Arc<Mutex<Sampler>>> = OnceLock::new();
    S.get_or_init(|| Arc::new(Mutex::new(Sampler::new()))).clone()
}

/// The status bar's last reading: Cosmo and its sessions (CPU %, memory).
static LAST: Mutex<Option<(f32, u64)>> = Mutex::new(None);

pub fn last_reading() -> Option<(f32, u64)> {
    LAST.lock().ok().and_then(|l| *l)
}

/// Sample Cosmo and its sessions for the status bar segment every five
/// seconds while `bar` lives (blocking reads off the UI thread).
pub fn start_status_sampling<T: 'static>(state: Entity<AppState>, bar: WeakEntity<T>, cx: &mut App) {
    cx.spawn(async move |cx| {
        loop {
            cx.background_executor().timer(Duration::from_secs(5)).await;
            let pids = cx.update(|cx| state.update(cx, |s, _| sessions(s).into_iter().filter_map(|x| x.pid).collect::<Vec<u32>>()));
            let sampler = shared_sampler();
            let s = cx.background_executor().spawn(async move { sample(&sampler, &pids) }).await;
            let mut total = s.app;
            for u in s.per_pid.values() {
                total.add(*u);
            }
            if let Ok(mut l) = LAST.lock() {
                *l = Some((total.cpu, total.memory));
            }
            if bar.update(cx, |_, cx| cx.notify()).is_err() {
                break;
            }
        }
    })
    .detach();
}

actions!(
    cosmo,
    [
        /// Resource Manager (status bar › resources).
        ShowResources
    ]
);

pub enum ResourcesEvent {
    Close,
}

impl EventEmitter<ResourcesEvent> for ResourceManager {}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Tab {
    Resources,
    Workspaces,
    Rules,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Sort {
    Activity,
    Size,
    Name,
}

/// A running session as the list shows it.
#[derive(Clone)]
struct Session {
    root: PathBuf,
    project: String,
    agent: bool,
    id: String,
    title: String,
    cwd: PathBuf,
    pid: Option<u32>,
}

/// One sample: per pid, the app, the computer's memory.
#[derive(Clone, Default)]
pub struct Sample {
    pub per_pid: HashMap<u32, Usage>,
    pub app: Usage,
    pub memory: (u64, u64),
}

/// What the resource manager asks before doing.
enum Ask {
    KillAll(usize),
    Delete(Vec<(PathBuf, PathBuf, String)>),
}

/// Running agents and terminals of every open workspace, with their pids.
fn sessions(s: &mut AppState) -> Vec<Session> {
    let roots: Vec<(PathBuf, String)> = s.open_list().iter().map(|w| (w.root().to_path_buf(), w.ws.name())).collect();
    let mut out = vec![];
    for (root, project) in roots {
        let runs: Vec<_> = s.open_list().iter().find(|w| w.root() == root.as_path()).map(|w| w.runs.iter().filter(|r| r.state.is_live()).cloned().collect()).unwrap_or_default();
        for r in runs {
            let pid = s.orch_at(&root).and_then(|o| o.terminal(&r.id)).and_then(|t| t.pid());
            out.push(Session { root: root.clone(), project: project.clone(), agent: true, id: r.id.clone(), title: r.title.clone(), cwd: r.cwd.clone(), pid });
        }
        if let Some(shells) = s.shells_at(&root) {
            for sh in shells.list().iter().filter(|sh| sh.session.as_ref().is_some_and(|t| t.try_wait().is_none())) {
                out.push(Session { root: root.clone(), project: project.clone(), agent: false, id: sh.id().to_string(), title: crate::places::terminal::shell_name(&sh.entry), cwd: sh.entry.cwd.clone(), pid: sh.session.as_ref().and_then(|t| t.pid()) });
            }
        }
    }
    out
}

/// Sample CPU and memory of these pids (blocking).
pub fn sample(sampler: &Arc<Mutex<Sampler>>, pids: &[u32]) -> Sample {
    let Ok(mut s) = sampler.lock() else { return Sample::default() };
    s.refresh();
    Sample { per_pid: pids.iter().map(|p| (*p, s.usage(*p))).collect(), app: s.app(), memory: s.memory() }
}

pub struct ResourceManager {
    state: Entity<AppState>,
    tab: Tab,
    sampler: Arc<Mutex<Sampler>>,
    sample: Sample,
    sessions: Vec<Session>,
    rows: Option<Vec<(String, PathBuf, PreviewRow)>>,
    scanning: bool,
    selected: HashSet<PathBuf>,
    sort: Sort,
    query: Entity<InputState>,
    ask: Option<Ask>,
    rules: Option<Entity<CleanupSettings>>,
    focus: FocusHandle,
    _subs: Vec<Subscription>,
    _tasks: Vec<Task<()>>,
}

impl ResourceManager {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let sampler = shared_sampler();
        let query = cx.new(|cx| InputState::new(window, cx).placeholder(t("resources.search")));
        let sub = cx.subscribe(&query, |_, _, ev: &InputEvent, cx| {
            if matches!(ev, InputEvent::Change) {
                cx.notify();
            }
        });
        // Sample every two seconds while open.
        let poll = cx.spawn(async move |this, cx| {
            loop {
                if this.update(cx, |this, cx| this.refresh_sessions(cx)).is_err() {
                    break;
                }
                cx.background_executor().timer(Duration::from_secs(2)).await;
            }
        });
        Self {
            state,
            tab: Tab::Resources,
            sampler,
            sample: Sample::default(),
            sessions: vec![],
            rows: None,
            scanning: false,
            selected: HashSet::new(),
            sort: Sort::Activity,
            query,
            ask: None,
            rules: None,
            focus: cx.focus_handle(),
            _subs: vec![sub],
            _tasks: vec![poll],
        }
    }

    pub fn focus_target(&self) -> FocusHandle {
        self.focus.clone()
    }

    fn refresh_sessions(&mut self, cx: &mut Context<Self>) {
        self.sessions = self.state.update(cx, |s, _| sessions(s));
        let pids: Vec<u32> = self.sessions.iter().filter_map(|s| s.pid).collect();
        let sampler = self.sampler.clone();
        let job = blocking(cx, move || sample(&sampler, &pids));
        cx.spawn(async move |this, cx| {
            if let Some(s) = job.await {
                let _ = this.update(cx, |this, cx| {
                    this.sample = s;
                    cx.notify();
                });
            }
        })
        .detach();
    }

    fn scan(&mut self, cx: &mut Context<Self>) {
        if self.scanning {
            return;
        }
        self.scanning = true;
        let ts: Vec<Target> = targets(self.state.read(cx));
        let rules = cleanup::Settings::load().rules;
        cx.notify();
        let job = blocking(cx, move || preview_all(ts, rules, true));
        cx.spawn(async move |this, cx| {
            let rows = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.scanning = false;
                this.rows = Some(rows.into_iter().map(|(p, r)| (p, r.candidate.root.clone(), r)).collect());
                this.selected.retain(|p| this.rows.as_ref().is_some_and(|rows| rows.iter().any(|(_, _, r)| &r.candidate.path == p)));
                cx.notify();
            });
        })
        .detach();
    }

    fn end(&mut self, s: &Session, cx: &mut Context<Self>) {
        let (root, id, agent) = (s.root.clone(), s.id.clone(), s.agent);
        self.state.update(cx, |st, cx| {
            if agent {
                if let Some(o) = st.orch_at(&root) {
                    o.stop(&id);
                }
            } else if let Some(sh) = st.shells_at(&root) {
                sh.close(&id);
            }
            st.files_changed();
            cx.notify();
        });
        self.refresh_sessions(cx);
    }

    fn kill_all(&mut self, cx: &mut Context<Self>) {
        for s in self.sessions.clone() {
            self.end(&s, cx);
        }
        self.state.update(cx, |s, cx| {
            s.toast(t("resources.killed_all"), false);
            cx.notify();
        });
    }

    /// A worktree the list may delete: not the main checkout, nothing running,
    /// nothing uncommitted (those need a force delete).
    fn deletable(r: &PreviewRow) -> Option<String> {
        let c = &r.candidate;
        if c.is_main {
            return Some(t("cleanup.keep_not_removable"));
        }
        for (b, key) in [(Blocker::LiveAgent, "cleanup.keep_agent"), (Blocker::RunningTerminal, "cleanup.keep_terminal"), (Blocker::DirtyFiles, "cleanup.keep_uncommitted"), (Blocker::Locked, "cleanup.keep_git_unknown"), (Blocker::ActiveWorkspace, "cleanup.keep_active")] {
            if c.blockers.contains(&b) {
                return Some(t(key));
            }
        }
        None
    }

    fn delete(&mut self, items: Vec<(PathBuf, PathBuf, String)>, cx: &mut Context<Self>) {
        let stores: HashMap<PathBuf, cosmo_core::store::Store> = self.state.read(cx).open_list().iter().map(|w| (w.root().to_path_buf(), w.ws.store.clone())).collect();
        self.scanning = true;
        cx.notify();
        let job = blocking(cx, move || {
            let mut removed = 0usize;
            let mut kept: Vec<String> = vec![];
            let mut failed: Vec<String> = vec![];
            for (root, path, name) in items {
                let Some(store) = stores.get(&root) else { continue };
                let cfg = cosmo_core::git::worktree_config(store);
                match cosmo_core::worktrees::remove(&root, &path, &cfg, false, true) {
                    Ok(r) => {
                        removed += 1;
                        let _ = cosmo_core::worktree_meta::forget(store, &path);
                        kept.extend(r.branch_kept);
                    }
                    Err(e) => failed.push(format!("{name}: {e:#}")),
                }
            }
            (removed, kept, failed)
        });
        cx.spawn(async move |this, cx| {
            let (removed, kept, failed) = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.scanning = false;
                this.selected.clear();
                this.state.update(cx, |s, cx| {
                    if !failed.is_empty() {
                        s.toast(failed.join("\n"), true);
                    } else if !kept.is_empty() {
                        s.toast(tf("resources.deleted_kept", &[("n", &removed.to_string()), ("branches", &kept.join(", "))]), false);
                    } else {
                        s.toast(tf("resources.deleted", &[("n", &removed.to_string())]), false);
                    }
                    s.files_changed();
                    cx.notify();
                });
                this.scan(cx);
            });
        })
        .detach();
    }

    fn resources_tab(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let total = self.sessions.iter().fold(Usage::default(), |mut acc, s| {
            if let Some(u) = s.pid.and_then(|p| self.sample.per_pid.get(&p)) {
                acc.add(*u);
            }
            acc
        });
        let (used, all) = self.sample.memory;
        let stat = |label: String, value: String| col().flex_1().p(px(10.)).rounded(px(8.)).bg(p.bg_sunk).child(div().text_size(px(11.)).text_color(p.fg3).child(label)).child(div().text_size(px(16.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(value));
        let stats = row()
            .gap(px(8.))
            .child(stat(t("resources.app"), format!("{:.0}% \u{b7} {}", self.sample.app.cpu, human_memory(self.sample.app.memory))))
            .child(stat(t("resources.sessions_total"), format!("{:.0}% \u{b7} {}", total.cpu, human_memory(total.memory))))
            .child(stat(t("resources.computer_memory"), format!("{} / {}", human_memory(used), human_memory(all))));
        let mut list = col().gap(px(1.));
        let mut last: Option<PathBuf> = None;
        for (i, s) in self.sessions.iter().enumerate() {
            if last.as_ref() != Some(&s.root) {
                list = list.child(div().pt(px(10.)).pb(px(4.)).child(section_label(s.project.clone(), cx)));
                last = Some(s.root.clone());
            }
            let u = s.pid.and_then(|p| self.sample.per_pid.get(&p)).copied();
            let s2 = s.clone();
            let folder = s.cwd.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            list = list.child(
                row()
                    .h(px(36.))
                    .px(px(8.))
                    .gap(px(10.))
                    .rounded(px(6.))
                    .hover(|d| d.bg(p.hover))
                    .child(ico(if s.agent { IconName::Bot } else { IconName::SquareTerminal }, 14., p.fg3))
                    .child(col().flex_1().min_w_0().child(div().truncate().text_size(px(13.)).text_color(p.fg).child(s.title.clone())).child(div().truncate().text_size(px(11.)).text_color(p.fg3).child(format!("{folder} \u{b7} pid {}", s.pid.map(|p| p.to_string()).unwrap_or_else(|| "\u{2014}".into())))))
                    .child(div().w(px(60.)).text_right().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg2).child(u.map(|u| format!("{:.0}%", u.cpu)).unwrap_or_else(|| "\u{2014}".into())))
                    .child(div().w(px(80.)).text_right().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg2).child(u.map(|u| human_memory(u.memory)).unwrap_or_else(|| "\u{2014}".into())))
                    .child(btn(("res-end", i), t("resources.end"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| this.end(&s2, cx)))),
            );
        }
        if self.sessions.is_empty() {
            list = list.child(div().py(px(24.)).child(muted(t("resources.no_sessions"), cx)));
        }
        let n = self.sessions.len();
        col()
            .p(px(16.))
            .gap(px(12.))
            .child(stats)
            .child(
                row()
                    .gap(px(8.))
                    .child(div().flex_1().child(section_label(tf("resources.running", &[("n", &n.to_string())]), cx)))
                    .child(btn_icon("res-kill-all", IconName::OctagonX, t("resources.kill_all"), Btn::Danger, true, cx).when(n == 0, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, _, cx| {
                        if n > 0 {
                            this.ask = Some(Ask::KillAll(n));
                            cx.notify();
                        }
                    }))),
            )
            .child(list)
            .into_any_element()
    }

    fn workspaces_tab(&self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let query = self.query.read(cx).value().to_string();
        let mut rows: Vec<&(String, PathBuf, PreviewRow)> = self.rows.iter().flatten().filter(|(proj, _, r)| cosmo_core::workspace_status::matches(&query, &[proj, &r.candidate.name, r.candidate.branch.as_deref().unwrap_or(""), r.candidate.status.as_deref().unwrap_or("")])).collect();
        match self.sort {
            Sort::Activity => rows.sort_by_key(|(_, _, r)| std::cmp::Reverse(r.candidate.last_activity)),
            Sort::Size => rows.sort_by_key(|(_, _, r)| std::cmp::Reverse(r.candidate.size.unwrap_or(0))),
            Sort::Name => rows.sort_by_key(|(_, _, r)| r.candidate.name.to_lowercase()),
        }
        let focused = is_focused(&self.query, window, cx);
        let sel = self.selected.len();
        let toolbar = row()
            .gap(px(8.))
            .child(div().w(px(240.)).child(text_field(&self.query, focused, cx).h(px(30.))))
            .child(
                segmented(cx)
                    .child(seg("res-sort-act", t("resources.sort_activity"), self.sort == Sort::Activity, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.sort = Sort::Activity;
                        cx.notify();
                    })))
                    .child(seg("res-sort-size", t("resources.sort_size"), self.sort == Sort::Size, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.sort = Sort::Size;
                        cx.notify();
                    })))
                    .child(seg("res-sort-name", t("resources.sort_name"), self.sort == Sort::Name, cx).on_click(cx.listener(|this, _, _, cx| {
                        this.sort = Sort::Name;
                        cx.notify();
                    }))),
            )
            .child(div().flex_1())
            .when(self.scanning, |d| d.child(div().text_size(px(12.)).text_color(p.fg3).child(t("resources.scanning"))))
            .child(icon_button_sized("res-rescan", IconName::RefreshCw, t("common.refresh"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.scan(cx))))
            .child(btn_icon("res-delete", IconName::Trash, tf("resources.delete_selected", &[("n", &sel.to_string())]), Btn::Danger, true, cx).when(sel == 0, |d| d.opacity(0.5)).on_click(cx.listener(|this, _, _, cx| {
                let items: Vec<(PathBuf, PathBuf, String)> = this.rows.iter().flatten().filter(|(_, _, r)| this.selected.contains(&r.candidate.path)).map(|(_, root, r)| (root.clone(), r.candidate.path.clone(), r.candidate.name.clone())).collect();
                if !items.is_empty() {
                    this.ask = Some(Ask::Delete(items));
                    cx.notify();
                }
            })));
        let header = row()
            .h(px(26.))
            .px(px(8.))
            .gap(px(10.))
            .text_size(px(11.))
            .text_color(p.fg3)
            .child(div().w(px(16.)))
            .child(div().flex_1().child(t("resources.col_workspace")))
            .child(div().w(px(84.)).child(t("resources.col_status")))
            .child(div().w(px(56.)).text_right().child(t("resources.col_activity")))
            .child(div().w(px(70.)).text_right().child(t("resources.col_size")))
            .child(div().w(px(150.)).child(t("resources.col_git")))
            .child(div().w(px(180.)).child(t("resources.col_rules")));
        let mut list = col().gap(px(1.)).child(header);
        for (i, (project, _, r)) in rows.iter().enumerate() {
            let c = &r.candidate;
            let blocked = Self::deletable(r);
            let on = self.selected.contains(&c.path);
            let path = c.path.clone();
            let g = &c.git;
            let mut git_bits = vec![];
            if g.dirty > 0 {
                git_bits.push(tf("resources.git_dirty", &[("n", &g.dirty.to_string())]));
            }
            if c.blockers.contains(&Blocker::UnpushedCommits) {
                git_bits.push(t("cleanup.keep_unpushed"));
            }
            if c.reasons.contains(&cleanup::Reason::Merged) {
                git_bits.push(t("cleanup.reason_merged"));
            } else if c.reasons.contains(&cleanup::Reason::Unchanged) {
                git_bits.push(t("cleanup.reason_unchanged"));
            }
            if git_bits.is_empty() {
                git_bits.push(match g.clean {
                    Some(true) => t("resources.git_clean"),
                    _ => t("cleanup.keep_git_unknown"),
                });
            }
            if let Some(n) = c.open_pr.or(g.merged_pr) {
                git_bits.push(format!("#{n}"));
            }
            let (del, why) = verdict(&r.evaluation);
            let check = hit(("res-check", i))
                .size(px(14.))
                .flex_none()
                .rounded(px(3.))
                .border_1()
                .border_color(p.line_strong)
                .when(on, |d| d.bg(p.accent).border_color(p.accent).child(ico(IconName::Check, 10., p.accent_fg)))
                .when(blocked.is_none(), |d| d.cursor_pointer())
                .when(blocked.is_some(), |d| d.opacity(0.35))
                .when_some(blocked.clone(), |d, why| d.tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(why.clone()).build(window, cx)))
                .on_click(cx.listener(move |this, _, _, cx| {
                    if !this.selected.remove(&path) {
                        this.selected.insert(path.clone());
                    }
                    cx.notify();
                }));
            let check: AnyElement = if blocked.is_some() { div().size(px(14.)).flex_none().rounded(px(3.)).border_1().border_color(p.line).opacity(0.35).into_any_element() } else { check.into_any_element() };
            let status = c.status.as_deref().map(crate::shell::sidebar::status_label).unwrap_or_else(|| "\u{2014}".into());
            list = list.child(
                row()
                    .h(px(42.))
                    .px(px(8.))
                    .gap(px(10.))
                    .rounded(px(6.))
                    .text_size(px(12.))
                    .when(on, |d| d.bg(p.sel))
                    .child(check)
                    .child(col().flex_1().min_w_0().child(div().truncate().text_color(p.fg).child(c.name.clone())).child(div().truncate().text_size(px(11.)).text_color(p.fg3).child(format!("{project}{}", if c.is_main { format!(" \u{b7} {}", t("resources.main")) } else { String::new() }))))
                    .child(div().w(px(84.)).truncate().text_color(p.fg2).child(status))
                    .child(div().w(px(56.)).text_right().text_color(p.fg3).child(if c.last_activity > 0 { ago(c.last_activity as i64) } else { "\u{2014}".into() }))
                    .child(div().w(px(70.)).text_right().text_color(p.fg2).child(c.size.map(cleanup::human_size).unwrap_or_else(|| "\u{2014}".into())))
                    .child(div().w(px(150.)).truncate().text_color(p.fg2).child(git_bits.join(" \u{b7} ")))
                    .child(div().w(px(180.)).truncate().text_color(if del { p.st_err } else { p.fg3 }).child(why)),
            );
        }
        if self.rows.is_none() {
            list = list.child(div().py(px(24.)).child(muted(t("resources.scanning"), cx)));
        } else if rows.is_empty() {
            list = list.child(div().py(px(24.)).child(muted(t("cleanup.no_worktrees"), cx)));
        }
        col().p(px(16.)).gap(px(10.)).child(toolbar).child(list).into_any_element()
    }

    fn ask_view(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let ask = self.ask.as_ref()?;
        let c = match ask {
            Ask::KillAll(n) => Confirm { title: t("resources.kill_all_title"), body: tf("resources.kill_all_body", &[("n", &n.to_string())]), action: t("resources.kill_all"), danger: true },
            Ask::Delete(items) => Confirm {
                title: if items.len() == 1 { tf("resources.delete_one_title", &[("name", &items[0].2)]) } else { tf("resources.delete_title", &[("n", &items.len().to_string())]) },
                body: t("resources.delete_body"),
                action: t("common.delete"),
                danger: true,
            },
        };
        let cancel = cx.listener(|this, _, _, cx| {
            this.ask = None;
            cx.notify();
        });
        let ok = cx.listener(|this, _, _, cx| {
            match this.ask.take() {
                Some(Ask::KillAll(_)) => this.kill_all(cx),
                Some(Ask::Delete(items)) => this.delete(items, cx),
                None => {}
            }
            cx.notify();
        });
        Some(confirm_dialog(c, cancel, ok, window, cx).into_any_element())
    }
}

impl Render for ResourceManager {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let tab = self.tab;
        let tabs = segmented(cx)
            .child(seg("res-tab-res", t("resources.tab_resources"), tab == Tab::Resources, cx).on_click(cx.listener(|this, _, _, cx| {
                this.tab = Tab::Resources;
                cx.notify();
            })))
            .child(seg("res-tab-ws", t("resources.tab_workspaces"), tab == Tab::Workspaces, cx).on_click(cx.listener(|this, _, _, cx| {
                this.tab = Tab::Workspaces;
                if this.rows.is_none() {
                    this.scan(cx);
                }
                cx.notify();
            })))
            .child(seg("res-tab-rules", t("resources.tab_rules"), tab == Tab::Rules, cx).on_click(cx.listener(|this, _, _, cx| {
                this.tab = Tab::Rules;
                cx.notify();
            })));
        let body: AnyElement = match tab {
            Tab::Resources => self.resources_tab(cx),
            Tab::Workspaces => self.workspaces_tab(window, cx),
            Tab::Rules => {
                let state = self.state.clone();
                self.rules.get_or_insert_with(|| cx.new(|cx| CleanupSettings::new(state, cx))).clone().into_any_element()
            }
        };
        modal(cx)
            .id("resources")
            .w(px(900.))
            .h(px(600.))
            .track_focus(&self.focus)
            .on_key_down(cx.listener(|_, ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    cx.emit(ResourcesEvent::Close);
                }
            }))
            .child(modal_header(
                t("resources.title"),
                Some(ico(IconName::Gauge, 16., p.accent_text).into_any_element()),
                Some(tabs.into_any_element()),
                icon_button_sized("res-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(ResourcesEvent::Close))),
                cx,
            ))
            .child(div().id("res-body").flex_1().min_h_0().overflow_y_scrollbar().child(body))
            .children(self.ask_view(window, cx))
    }
}
