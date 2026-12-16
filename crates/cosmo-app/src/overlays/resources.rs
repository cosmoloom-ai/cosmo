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

use super::cleanup::{CleanupSettings, Target, preview_all, targets, verdict};
use crate::i18n::{t, tf};
use crate::state::AppState;
use crate::ui::{Confirm, blocking, confirm_dialog};
use cosmo_core::cleanup::{self, Blocker, PreviewRow};
use cosmo_core::model::ago;
use cosmo_core::resources::{Sampler, Usage, human_memory};
use gpui_kit::*;
use serde::Serialize;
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
/// seconds while `bar` lives (blocking reads off the UI thread), and only
/// while the app is in front (`app::app_active`): nobody reads it otherwise.
pub fn start_status_sampling<T: 'static>(state: Entity<AppState>, bar: WeakEntity<T>, cx: &mut App) {
    cx.spawn(async move |cx| {
        loop {
            cx.background_executor().timer(Duration::from_secs(5)).await;
            if !cx.update(|cx| crate::app::app_active(cx)) {
                if bar.upgrade().is_none() {
                    break;
                }
                continue;
            }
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
            // One whose shell is being started is listed too (it has no process yet).
            for sh in shells.list().iter().filter(|sh| shells.live(sh.id())) {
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
    /// The workspaces search as typed.
    query: String,
    ask: Option<Ask>,
    rules: Option<Entity<CleanupSettings>>,
    focus: FocusHandle,
    _tasks: Vec<Task<()>>,
}

impl ResourceManager {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        crate::overlays::task_natives::register(cx);
        let sampler = shared_sampler();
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
            query: String::new(),
            ask: None,
            rules: None,
            focus: cx.focus_handle(),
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
                // Confirmed by the user: git runs even where not trusted.
                match cosmo_core::git::user_asked(|| cosmo_core::worktrees::remove(&root, &path, &cfg, false, true)) {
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

    fn handle(&mut self, msg: Msg, window: &mut Window, cx: &mut Context<Self>) {
        match msg {
            Msg::Tab { tab } => {
                self.tab = match tab.as_str() {
                    "workspaces" => Tab::Workspaces,
                    "rules" => Tab::Rules,
                    _ => Tab::Resources,
                };
                if self.tab == Tab::Workspaces && self.rows.is_none() {
                    self.scan(cx);
                }
                // The search field may go with its tab: the manager keeps the
                // keyboard (Escape).
                window.focus(&self.focus, cx);
            }
            Msg::End { root, id } => {
                if let Some(s) = self.sessions.iter().find(|s| s.root == root && s.id == id).cloned() {
                    self.end(&s, cx);
                }
            }
            Msg::KillAll => {
                let n = self.sessions.len();
                if n > 0 {
                    self.ask = Some(Ask::KillAll(n));
                }
            }
            Msg::Sort { by } => {
                self.sort = match by.as_str() {
                    "size" => Sort::Size,
                    "name" => Sort::Name,
                    _ => Sort::Activity,
                }
            }
            Msg::Scan => self.scan(cx),
            Msg::Check { path } => {
                if !self.selected.remove(&path) {
                    self.selected.insert(path);
                }
            }
            Msg::Delete => {
                let items: Vec<(PathBuf, PathBuf, String)> = self.rows.iter().flatten().filter(|(_, _, r)| self.selected.contains(&r.candidate.path)).map(|(_, root, r)| (root.clone(), r.candidate.path.clone(), r.candidate.name.clone())).collect();
                if !items.is_empty() {
                    self.ask = Some(Ask::Delete(items));
                }
            }
            Msg::Close => return cx.emit(ResourcesEvent::Close),
            Msg::Query { text } => self.query = text,
        }
        cx.notify();
    }

    fn props(&self) -> Props {
        let total = self.sessions.iter().fold(Usage::default(), |mut acc, s| {
            if let Some(u) = s.pid.and_then(|p| self.sample.per_pid.get(&p)) {
                acc.add(*u);
            }
            acc
        });
        let (used, all) = self.sample.memory;
        let none = || "\u{2014}".to_string();
        let mut groups: Vec<SessionGroup> = vec![];
        for s in &self.sessions {
            if groups.last().is_none_or(|g| g.root != s.root.display().to_string()) {
                groups.push(SessionGroup { root: s.root.display().to_string(), project: s.project.clone(), rows: vec![] });
            }
            let u = s.pid.and_then(|p| self.sample.per_pid.get(&p)).copied();
            let folder = s.cwd.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            if let Some(g) = groups.last_mut() {
                g.rows.push(SessionRow {
                    id: s.id.clone(),
                    agent: s.agent,
                    title: s.title.clone(),
                    sub: format!("{folder} \u{b7} pid {}", s.pid.map(|p| p.to_string()).unwrap_or_else(none)),
                    cpu: u.map(|u| format!("{:.0}%", u.cpu)).unwrap_or_else(none),
                    mem: u.map(|u| human_memory(u.memory)).unwrap_or_else(none),
                });
            }
        }
        let workspaces = (self.tab == Tab::Workspaces).then(|| self.workspace_rows());
        Props {
            tab: match self.tab {
                Tab::Resources => "resources",
                Tab::Workspaces => "workspaces",
                Tab::Rules => "rules",
            },
            app: format!("{:.0}% \u{b7} {}", self.sample.app.cpu, human_memory(self.sample.app.memory)),
            sessions_total: format!("{:.0}% \u{b7} {}", total.cpu, human_memory(total.memory)),
            memory: format!("{} / {}", human_memory(used), human_memory(all)),
            running: tf("resources.running", &[("n", &self.sessions.len().to_string())]),
            sessions: groups,
            count: self.sessions.len(),
            sort: match self.sort {
                Sort::Activity => "activity",
                Sort::Size => "size",
                Sort::Name => "name",
            },
            scanning: self.scanning,
            scanned: self.rows.is_some(),
            selected: self.selected.len(),
            delete_label: tf("resources.delete_selected", &[("n", &self.selected.len().to_string())]),
            workspaces: workspaces.unwrap_or_default(),
        }
    }

    fn workspace_rows(&self) -> Vec<WsRow> {
        let query = self.query.clone();
        let mut rows: Vec<&(String, PathBuf, PreviewRow)> = self.rows.iter().flatten().filter(|(proj, _, r)| cosmo_core::workspace_status::matches(&query, &[proj, &r.candidate.name, r.candidate.branch.as_deref().unwrap_or(""), r.candidate.status.as_deref().unwrap_or("")])).collect();
        match self.sort {
            Sort::Activity => rows.sort_by_key(|(_, _, r)| std::cmp::Reverse(r.candidate.last_activity)),
            Sort::Size => rows.sort_by_key(|(_, _, r)| std::cmp::Reverse(r.candidate.size.unwrap_or(0))),
            Sort::Name => rows.sort_by_key(|(_, _, r)| r.candidate.name.to_lowercase()),
        }
        rows.into_iter()
            .map(|(project, _, r)| {
                let c = &r.candidate;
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
                WsRow {
                    path: c.path.display().to_string(),
                    name: c.name.clone(),
                    sub: format!("{project}{}", if c.is_main { format!(" \u{b7} {}", t("resources.main")) } else { String::new() }),
                    blocked: Self::deletable(r),
                    on: self.selected.contains(&c.path),
                    status: c.status.as_deref().map(crate::shell::sidebar::status_label).unwrap_or_else(|| "\u{2014}".into()),
                    activity: if c.last_activity > 0 { ago(c.last_activity as i64) } else { "\u{2014}".into() },
                    size: c.size.map(cleanup::human_size).unwrap_or_else(|| "\u{2014}".into()),
                    git: git_bits.join(" \u{b7} "),
                    del,
                    why,
                }
            })
            .collect()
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

/// What the manager's script asks for (`emit("do", { op, ... })`).
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Tab { tab: String },
    End { root: PathBuf, id: String },
    KillAll,
    Sort { by: String },
    Scan,
    Check { path: PathBuf },
    Delete,
    Close,
    Query { text: String },
}

#[derive(Serialize)]
struct SessionRow {
    id: String,
    /// An agent (else a terminal).
    agent: bool,
    title: String,
    /// "folder · pid 123".
    sub: String,
    cpu: String,
    mem: String,
}

#[derive(Serialize)]
struct SessionGroup {
    root: String,
    project: String,
    rows: Vec<SessionRow>,
}

#[derive(Serialize)]
struct WsRow {
    path: String,
    name: String,
    sub: String,
    /// Why it cannot be selected (main checkout, running, uncommitted…).
    blocked: Option<String>,
    on: bool,
    status: String,
    activity: String,
    size: String,
    git: String,
    /// The cleanup rules would delete it; `why` says what they would do.
    del: bool,
    why: String,
}

#[derive(Serialize)]
struct Props {
    tab: &'static str,
    app: String,
    sessions_total: String,
    memory: String,
    running: String,
    sessions: Vec<SessionGroup>,
    count: usize,
    sort: &'static str,
    scanning: bool,
    scanned: bool,
    selected: usize,
    delete_label: String,
    workspaces: Vec<WsRow>,
}

impl Render for ResourceManager {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::overlays::task_natives::put_focus("resources", &self.focus);
        if self.tab == Tab::Rules {
            let state = self.state.clone();
            let rules = self.rules.get_or_insert_with(|| cx.new(|cx| CleanupSettings::new(state, cx))).clone();
            crate::overlays::task_natives::put_view("res-rules", rules.into());
        }
        let me = cx.entity().downgrade();
        let surface = crate::jsui::surface("resources", "resources-surface").props(self.props()).on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
            Ok(m) => {
                let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
            }
            Err(e) => cosmo_core::store::log_warn(&format!("resources: {e}")),
        });
        div().flex().flex_col().min_h_0().child(surface).children(self.ask_view(window, cx))
    }
}
