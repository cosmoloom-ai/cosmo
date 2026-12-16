//! The full-height sidebar: logo mark, New task, Agents, Project and Git, then
//! every open workspace as a section (repositories, spaces):
//! its name and branch, its worktrees (branch, ahead/behind,
//! dirty), its agents and plain terminals. The header's + adds a workspace;
//! each workspace row has its own + (new session, terminal, worktree) and a
//! close button. Clicking into another workspace brings it to the front.
//!
//! Sidebar on top of that: worktrees show their custom name (double-click renames inline,
//! `:emoji:` shortcodes), checkpoint comment and card status (set by agents
//! with `cosmo worktree set`), PR, pin, mute and children chip (lineage);
//! the header has a text filter, a filter menu with hide toggles and
//! collapse / expand all; Ctrl-click and Shift-click select several
//! worktrees and the right-click menu acts on all; projects reorder by drag;
//! worktrees Cosmo did not create stay hidden until shown; creating runs in
//! the background with a progress row, Cancel and Retry; Ctrl+Shift+Backspace
//! deletes the hovered worktree (still asking); branches git kept after a
//! delete can be reviewed and force-deleted. Drag the right edge to
//! resize, rename and reorder workspaces, pin / rename / sort agents.
//!
//! Deleting a worktree asks first, listing what goes: agents
//! and terminals running there (stopped), uncommitted changes and git-ignored
//! files (a copied `.env`). The branch is deleted only when merged; nothing
//! is committed or merged on the way. The archive script runs only after the
//! user confirmed.
//!
//! Drawn by the UI script `ui/surfaces/sidebar.js`. This entity is its
//! controller: it keeps the worktree caches and details, publishes the
//! `sidebar` topic ([`snap`]) and runs the `side.*` actions; the text fields
//! (filter, rename, links), drag and drop, the resize edge and the floating
//! layers are natives ([`natives`]).

mod natives;
mod snap;

use crate::jsui::{self, bridge};
use crate::places::terminal::shell_name;
use crate::shell::side_prefs::{self, AgentSort, CardStyle, SidebarPrefs};
use crate::state::{AppState, HubTab, LaunchOpts, OpenWs, Place, ProjectView, UiRequest};
use crate::ui::*;
use crate::{OpenFolder, TogglePalette, ToggleTheme};
use cosmo_core::events::Domain;
use cosmo_core::git::same_path;
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::worktree_create::{self as wtc, Job, JobState};
use cosmo_core::worktree_meta::{self, Meta, MetaFile, Origin, SetupPolicy};
use cosmo_core::worktrees::{self, Removal, WorktreeCache, WorktreeInfo};
use gpui_kit::*;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// "Delete worktree …?": the worktrees and what deleting each loses
/// (looked at just before asking). Several when deleting a selection or a
/// worktree with its descendants.
#[derive(Clone)]
struct DeleteAsk {
    root: PathBuf,
    items: Vec<(WorktreeInfo, Removal)>,
    /// Its archive script will run (a trusted workspace with one).
    archive: bool,
    /// Deleting a parent with its descendants (Delete with Descendants).
    with_children: bool,
}

/// Branches git kept after a delete (Review N Branches).
struct KeptReview {
    root: PathBuf,
    branches: Vec<String>,
    open: bool,
}

/// A terminal as the tree draws it.
struct ShellRow {
    id: String,
    /// Its name ("Terminal N", or the one the user gave it).
    name: String,
    cwd: PathBuf,
    failed: bool,
    /// An agent started by hand in it (foreground detection), its
    /// catalogue entry and how it stands.
    agent: Option<(String, Option<cosmo_core::providers::AgentKind>, Status)>,
}

/// One open workspace as the tree draws it (copied out of the state).
struct WsRow {
    root: PathBuf,
    name: String,
    git: bool,
    active: bool,
    runs: Vec<RunInfo>,
    shells: Vec<ShellRow>,
}

/// A worktree as the tree draws it.
struct Node {
    wt: WorktreeInfo,
    meta: Meta,
    depth: usize,
    /// Children it has (shown or folded).
    kids: usize,
}

/// Worktrees of one workspace with status, refreshed off the UI thread by core.
struct Worktrees {
    cache: WorktreeCache,
    seen_gen: u64,
}

/// What an inline rename edits.
#[derive(Clone, PartialEq)]
enum RenameTarget {
    Worktree(PathBuf, PathBuf),
    Workspace(PathBuf),
    /// The workspace's icon emoji (`:shortcode:` or the emoji itself).
    WorkspaceIcon(PathBuf),
    Agent(String),
}

impl RenameTarget {
    /// How the script names it (`rename.target` in the topic).
    fn key(&self) -> String {
        match self {
            RenameTarget::Worktree(r, p) => format!("wt:{}|{}", r.display(), p.display()),
            RenameTarget::Workspace(r) => format!("ws:{}", r.display()),
            RenameTarget::WorkspaceIcon(r) => format!("icon:{}", r.display()),
            RenameTarget::Agent(id) => format!("run:{id}"),
        }
    }
}

/// An inline rename in progress. The field is the script's (kit `field`):
/// its text comes back with `side.rename_text`.
struct RenameEdit {
    target: RenameTarget,
    /// Which rename this is (the field's key: a new rename, a new field).
    n: u64,
    text: String,
    /// Bumped when Rust sets the text (a picked suggestion) / wants the
    /// keyboard back in the field.
    set: u64,
    focus: u64,
}

/// The Linked work dialog: workspace root, worktree, the URL field's text
/// (and its `set` counter: cleared after an add).
struct LinksEdit {
    root: PathBuf,
    wt: PathBuf,
    text: String,
    set: u64,
}

/// Dragging a workspace row (reorder).
#[derive(Clone)]
struct WsDrag {
    root: PathBuf,
    name: String,
}

/// Dragging the sidebar's right edge.
#[derive(Clone)]
struct SideResize;

/// What follows the pointer while dragging.
struct DragGhost(String);

impl Render for DragGhost {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = crate::theme::pal(cx);
        if self.0.is_empty() {
            return div().into_any_element();
        }
        div().px(px(10.)).py(px(4.)).rounded(px(6.)).bg(p.raised).shadow(p.pop_shadow()).text_size(px(13.)).text_color(p.fg).child(self.0.clone()).into_any_element()
    }
}

pub enum SidebarEvent {
    Collapse,
}

impl EventEmitter<SidebarEvent> for Sidebar {}

pub struct Sidebar {
    state: Entity<AppState>,
    /// Folded rows: a workspace root, root + worktree path, or `kids|` +
    /// that (a parent's children). Saved in the preferences.
    folded: HashSet<String>,
    /// The header's text filter (shown while `filtering`; the field is the
    /// script's, its text comes back with `side.filter_text`).
    filter: String,
    filtering: bool,
    /// Asking before deleting worktrees.
    delete_ask: Option<DeleteAsk>,
    kept: Option<KeptReview>,
    /// The Non-Cosmo worktrees dialog of this workspace.
    externals: Option<PathBuf>,
    caches: HashMap<PathBuf, Worktrees>,
    /// When each workspace's worktrees were last refreshed, and whether
    /// work its watcher cannot see went on then ([`Sidebar::refresh_due`]).
    passes: HashMap<PathBuf, Pass>,
    /// Workspaces whose missing git counts (not trusted) were logged, once.
    untrusted_noted: HashSet<PathBuf>,
    /// Each git workspace's `.cosmo/worktrees/meta.json`.
    meta: HashMap<PathBuf, MetaFile>,
    /// Per workspace (root, worktrees and git revisions, runs) the caches
    /// were refreshed for.
    seen_rev: Vec<(PathBuf, u64, u64, usize)>,
    jobs_gen: u64,
    /// The sessions the tree last showed, top to bottom (workspace root, run
    /// id): what Alt / Ctrl+1..9 count: the rows it shows, in order.
    shown: std::cell::RefCell<Vec<(PathBuf, String)>>,
    /// The worktree under the pointer (Ctrl+Shift+Backspace deletes it).
    hovered: Option<(PathBuf, PathBuf)>,
    rename: Option<RenameEdit>,
    renames: u64,
    /// A suggestion took the click: the rename field gets the focus back.
    refocus: bool,
    /// Each workspace's logo file, looked for once (repo icons).
    logos: std::cell::RefCell<HashMap<PathBuf, Option<PathBuf>>>,
    /// External editors found here (the Open in menu).
    editors: Vec<cosmo_core::open_in::Editor>,
    /// Width changed by a drag, not saved yet.
    width_dirty: bool,
    /// Open pull requests by head branch, per workspace (PR and failing-check
    /// chips), refreshed in the background every two minutes.
    prs: std::sync::Arc<std::sync::Mutex<HashMap<PathBuf, HashMap<String, wtc::CardPr>>>>,
    /// Linked work items per worktree key, per workspace (card links).
    refs: HashMap<PathBuf, HashMap<String, Vec<cosmo_core::work_items::Reference>>>,
    /// The Linked work dialog.
    links: Option<LinksEdit>,
    /// The cosmo command is on PATH (the setup guide's last step), checked
    /// in the background now and then.
    cli_ok: bool,
    /// Where the keyboard goes when a sidebar field closes (a zero-size
    /// element inside the sidebar: the app's keys keep working, and a click
    /// on a row never takes the focus from a terminal).
    focus: FocusHandle,
    _tasks: Vec<Task<()>>,
    _subs: Vec<Subscription>,
}

impl Sidebar {
    pub fn new(state: Entity<AppState>, _window: &mut Window, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |this, _, cx| {
            this.maybe_refresh(cx);
            cx.notify();
        });
        // Picks up refreshes as they land. A change the workspace's watcher
        // sees refreshes its workspace at once ([`Sidebar::maybe_refresh`]);
        // what it cannot see is looked at every few seconds while the app is
        // in front, in the workspaces where it may happen
        // ([`Sidebar::refresh_due`]), and everywhere when the app comes back.
        let poll = cx.spawn(async move |this, cx| {
            let mut ticks = 0u32;
            let mut was_active = true;
            loop {
                cx.background_executor().timer(Duration::from_millis(500)).await;
                ticks += 1;
                let alive = this.update(cx, |this, cx| {
                    let active = crate::app::app_active(cx);
                    if active && !was_active {
                        this.refresh(cx);
                    } else if active && ticks.is_multiple_of(10) {
                        this.refresh_due(cx);
                    }
                    was_active = active;
                    this.pick_up(cx);
                    this.pick_up_jobs(cx);
                    if active && ticks % 240 == 2 {
                        this.refresh_prs(cx);
                    }
                    if ticks % 60 == 1 {
                        let job = cx.background_executor().spawn(async move { matches!(cosmo_core::cli_path::state(), cosmo_core::cli_path::State::Registered(_)) });
                        cx.spawn(async move |this, cx| {
                            let ok = job.await;
                            let _ = this.update(cx, |this, cx| {
                                if this.cli_ok != ok {
                                    this.cli_ok = ok;
                                    cx.notify();
                                }
                            });
                        })
                        .detach();
                    }
                    if this.width_dirty && !cx.has_active_drag() {
                        this.width_dirty = false;
                        this.save_prefs(cx);
                    }
                });
                if alive.is_err() {
                    break;
                }
            }
        });
        let editors = cx.background_executor().spawn(async move { cosmo_core::open_in::detect() });
        let find = cx.spawn(async move |this, cx| {
            let found = editors.await;
            let _ = this.update(cx, |this, _| this.editors = found);
        });
        let folded: HashSet<String> = state.read(cx).prefs.sidebar.folded.iter().cloned().collect();
        let me = cx.weak_entity();
        register(&me, cx);
        natives::register(&me, cx);
        // The topic follows this entity (it exists once `new` returned).
        cx.defer(move |cx| {
            if let Some(this) = me.upgrade() {
                bridge::watch(cx, "sidebar", &this);
            }
        });
        let mut this = Self {
            state,
            folded,
            filter: String::new(),
            filtering: false,
            delete_ask: None,
            kept: None,
            externals: None,
            caches: HashMap::new(),
            passes: HashMap::new(),
            untrusted_noted: HashSet::new(),
            meta: HashMap::new(),
            seen_rev: vec![],
            jobs_gen: u64::MAX,
            shown: Default::default(),
            hovered: None,
            rename: None,
            renames: 0,
            refocus: false,
            logos: Default::default(),
            editors: vec![],
            width_dirty: false,
            cli_ok: true,
            prs: Default::default(),
            refs: HashMap::new(),
            links: None,
            focus: cx.focus_handle(),
            _tasks: vec![poll, find],
            _subs: vec![sub],
        };
        this.maybe_refresh(cx);
        this
    }

    fn prefs<'a>(&self, cx: &'a App) -> &'a SidebarPrefs {
        &self.state.read(cx).prefs.sidebar
    }

    /// Change the sidebar preferences and save them.
    fn set_prefs(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut SidebarPrefs)) {
        self.state.update(cx, |s, cx| {
            f(&mut s.prefs.sidebar);
            s.save_prefs();
            cx.notify();
        });
        cx.notify();
    }

    fn save_prefs(&mut self, cx: &mut Context<Self>) {
        let folded: Vec<String> = self.folded.iter().cloned().collect();
        self.set_prefs(cx, |p| p.folded = folded);
    }

    /// The width the sidebar is drawn at.
    pub fn width(&self, cx: &App) -> f32 {
        SidebarPrefs::clamp_width(self.prefs(cx).width)
    }

    /// Refresh the worktrees of every open Git workspace (closed ones go).
    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.refresh_roots(None, cx);
    }

    /// Refresh the worktrees of the open Git workspaces in `only` (all of
    /// them when `None`); closed ones go.
    fn refresh_roots(&mut self, only: Option<&[PathBuf]>, cx: &mut Context<Self>) {
        struct Open {
            root: PathBuf,
            git: bool,
            store: cosmo_core::store::Store,
            busy: Vec<PathBuf>,
            unwatched: bool,
        }
        let roots: Vec<Open> = self
            .state
            .read(cx)
            .open_list()
            .iter()
            .map(|w| Open { root: w.root().to_path_buf(), git: w.ws.is_git(), store: w.ws.store.clone(), busy: busy_folders(w), unwatched: unwatched_work(w) })
            .collect();
        self.caches.retain(|r, _| roots.iter().any(|o| &o.root == r));
        self.passes.retain(|r, _| roots.iter().any(|o| &o.root == r));
        self.meta.retain(|r, _| roots.iter().any(|o| &o.root == r));
        self.refs.retain(|r, _| roots.iter().any(|o| &o.root == r));
        // A closed workspace's question goes with it.
        if self.delete_ask.as_ref().is_some_and(|a| !roots.iter().any(|o| same_path(&o.root, &a.root))) {
            self.delete_ask = None;
        }
        for Open { root, git, store, busy, unwatched } in roots {
            if only.is_some_and(|o| !o.contains(&root)) {
                continue;
            }
            // A multi-repo project lists its task folders as worktrees.
            if git || cosmo_core::task_folders::is_multi_repo(&root) {
                // Not trusted: the worktrees show without counts (no git
                // runs there); said once in the log.
                if cosmo_core::git::may_read(&root) {
                    self.untrusted_noted.remove(&root);
                } else if self.untrusted_noted.insert(root.clone()) {
                    cosmo_core::store::log_debug(&format!("{}: not trusted, so no git runs there by itself (no worktree counts)", root.display()));
                }
                let c = self.caches.entry(root.clone()).or_insert_with(|| Worktrees { cache: WorktreeCache::new(), seen_gen: 0 });
                c.cache.refresh_busy(&root, busy);
                self.passes.insert(root.clone(), Pass { at: Instant::now(), unwatched });
                // The links file read once for all the workspace's cards.
                let refs = cosmo_core::work_items::all(&store).into_iter().filter(|(_, v)| !v.is_empty()).collect();
                self.refs.insert(root.clone(), refs);
                self.meta.insert(root, worktree_meta::load(&store));
            }
        }
    }

    /// The poll's refresh. Each pass runs `git` in the worktrees of a
    /// workspace, so only the workspaces where something may have changed
    /// unseen get one: those where work goes on that the workspace's
    /// watcher cannot see ([`unwatched_work`]) and, once, those where it
    /// just stopped (its last edits), and the others once [`SAFETY_PASS`]
    /// went by. A change the watcher sees refreshes its workspace at once
    /// ([`Sidebar::maybe_refresh`]).
    fn refresh_due(&mut self, cx: &mut Context<Self>) {
        let open: Vec<(PathBuf, bool)> = self.state.read(cx).open_list().iter().map(|w| (w.root().to_path_buf(), unwatched_work(w))).collect();
        let due = due_roots(&open, &self.passes, Instant::now());
        if !due.is_empty() {
            self.refresh_roots(Some(&due), cx);
        }
    }

    /// Every git workspace's open pull requests, off the UI thread.
    fn refresh_prs(&mut self, cx: &mut Context<Self>) {
        let roots: Vec<PathBuf> = self.caches.keys().cloned().collect();
        let prs = self.prs.clone();
        let job = cx.background_executor().spawn(async move {
            for r in roots {
                // Not trusted: no gh (it runs git) and no PR chips there.
                let m = if cosmo_core::git::may_read(&r) { wtc::card_prs(&r) } else { Default::default() };
                if let Ok(mut all) = prs.lock() {
                    all.insert(r, m);
                }
            }
        });
        cx.spawn(async move |this, cx| {
            job.await;
            let _ = this.update(cx, |_, cx| cx.notify());
        })
        .detach();
    }

    /// The worktrees of the workspace at `root` as last read, with their
    /// counts (`None`: none read).
    #[cfg(test)]
    pub(crate) fn worktrees_of(&self, root: &Path) -> Vec<WorktreeInfo> {
        self.caches.get(root).map(|c| c.cache.get()).unwrap_or_default()
    }

    fn card_pr(&self, root: &Path, branch: Option<&str>) -> Option<wtc::CardPr> {
        self.prs.lock().ok()?.get(root)?.get(branch?).cloned()
    }

    fn add_link(&mut self, cx: &mut Context<Self>) {
        let Some(l) = self.links.as_ref() else { return };
        let (root, wt) = (l.root.clone(), l.wt.clone());
        let urls: Vec<String> = l.text.split_whitespace().map(str::to_string).collect();
        if urls.is_empty() {
            return;
        }
        if let Some(store) = self.store_of(&root, cx) {
            match cosmo_core::work_items::add(&store, &wt, &urls) {
                Ok(0) => self.toast(t("side.link_bad"), true, cx),
                Ok(_) => {
                    if let Some(l) = self.links.as_mut() {
                        l.text.clear();
                        l.set += 1;
                    }
                }
                Err(e) => self.toast(format!("{e:#}"), true, cx),
            }
        }
        self.refresh(cx);
        cx.notify();
    }

    /// Edit Worktree Details › Linked work: the worktree's links with
    /// Remove, and a field to paste another URL.
    fn open_links(&mut self, root: PathBuf, wt: PathBuf, cx: &mut Context<Self>) {
        // The script's field takes the keyboard when it appears.
        self.links = Some(LinksEdit { root, wt, text: String::new(), set: 0 });
        cx.notify();
    }

    fn close_links(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.links = None;
        self.give_back_focus(window, cx);
    }

    /// A sidebar field or dialog closed: the keyboard stays in the app.
    fn give_back_focus(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        window.focus(&self.focus, cx);
        cx.notify();
    }

    /// Read one workspace's worktree details again (after a change here).
    fn reload_meta(&mut self, root: &Path, cx: &mut Context<Self>) {
        if let Some(store) = self.store_of(root, cx) {
            self.meta.insert(root.to_path_buf(), worktree_meta::load(&store));
        }
        cx.notify();
    }

    /// Change one worktree's details.
    fn edit_meta(&mut self, root: &Path, wt: &Path, cx: &mut Context<Self>, f: impl FnOnce(&mut Meta)) {
        let Some(store) = self.store_of(root, cx) else { return };
        if let Err(e) = worktree_meta::update(&store, wt, f) {
            self.toast(format!("{e:#}"), true, cx);
        }
        self.reload_meta(root, cx);
    }

    /// Change the details of several worktrees at once (one write).
    fn edit_metas(&mut self, root: &Path, paths: &[PathBuf], cx: &mut Context<Self>, f: &dyn Fn(&mut Meta)) {
        let Some(store) = self.store_of(root, cx) else { return };
        let done = worktree_meta::update_file(&store, |file| {
            for p in paths {
                let k = worktree_meta::key(p);
                let mut m = file.worktrees.remove(&k).unwrap_or_default();
                f(&mut m);
                if m != Meta::default() {
                    file.worktrees.insert(k, m);
                }
            }
        });
        if let Err(e) = done {
            self.toast(format!("{e:#}"), true, cx);
        }
        self.reload_meta(root, cx);
    }

    fn toast(&mut self, text: String, error: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }

    /// Refresh the workspaces that opened, or whose worktrees, git or run
    /// list moved (a closed one goes).
    fn maybe_refresh(&mut self, cx: &mut Context<Self>) {
        let key: Vec<(PathBuf, u64, u64, usize)> =
            self.state.read(cx).open_list().iter().map(|w| (w.root().to_path_buf(), w.ws.events.get(Domain::Worktrees), w.ws.events.get(Domain::Git), w.runs.len())).collect();
        if key != self.seen_rev {
            let moved: Vec<PathBuf> = key.iter().filter(|k| !self.seen_rev.contains(k)).map(|k| k.0.clone()).collect();
            self.seen_rev = key;
            self.refresh_roots(Some(&moved), cx);
        }
    }

    /// A refresh landed: redraw and tell the app the active one's main branch.
    fn pick_up(&mut self, cx: &mut Context<Self>) {
        let mut moved = false;
        for w in self.caches.values_mut() {
            let g = w.cache.generation();
            if g != w.seen_gen {
                w.seen_gen = g;
                moved = true;
            }
        }
        let active = self.state.read(cx).ws.as_ref().map(|w| w.root.clone());
        let base = active.and_then(|r| self.main_branch(&r)).unwrap_or_default();
        if self.state.read(cx).base != base {
            self.state.update(cx, |s, cx| {
                s.base = base;
                cx.notify();
            });
        }
        if moved {
            cx.notify();
        }
    }

    /// Background creations moved: redraw; a finished one opens its Setup
    /// terminal and default tabs, then leaves the list.
    fn pick_up_jobs(&mut self, cx: &mut Context<Self>) {
        let g = wtc::generation();
        if g == self.jobs_gen {
            return;
        }
        self.jobs_gen = g;
        for job in wtc::jobs() {
            if job.state == JobState::Done && !job.handled {
                wtc::mark_handled(job.id);
                self.finish_job(&job, cx);
                wtc::dismiss(job.id);
            } else if job.state == JobState::Cancelled {
                wtc::dismiss(job.id);
            }
        }
        self.refresh(cx);
        cx.notify();
    }

    /// A worktree was created in the background: its Setup terminal runs
    /// the setup script visibly, `defaultTabs` open as terminals with their
    /// commands, then (in the workspace on screen) the first surface shows.
    fn finish_job(&mut self, job: &Job, cx: &mut Context<Self>) {
        let Some(path) = job.path.clone() else { return };
        let root = job.req.root.clone();
        if !self.state.read(cx).is_open(&root) {
            return;
        }
        let cfg = job.req.cfg.clone();
        let start = crate::overlays::worktree::take_start(job.id);
        let runs_dir = cosmo_core::store::Store::new(&root).runs_dir();
        let setup_line = (!cfg.setup.is_empty())
            .then(|| cosmo_core::worktree_setup::write_runner(&runs_dir, &format!("setup-{}", job.id), &cfg.setup, &cosmo_core::worktree_setup::setup_env(&root, &path)).ok())
            .flatten()
            .map(|(_, line)| line);
        let name = job.branch.clone();
        self.state.update(cx, |s, cx| {
            let mut first = None;
            if let Some(line) = setup_line {
                first = s.open_shell_in(&root, &path, Some(line));
            }
            for tab in &cfg.tabs {
                let id = s.open_shell_in(&root, &path, Some(tab.command.clone()).filter(|c| !c.is_empty()));
                first = first.or(id);
            }
            let here = s.is_active(&root);
            match start {
                crate::overlays::worktree::Start::Terminal if first.is_none() => {
                    first = s.open_shell_in(&root, &path, None);
                }
                crate::overlays::worktree::Start::Session if here => {
                    s.request(UiRequest::Launch(LaunchOpts { session: true, cwd: Some(path.clone()), ..Default::default() }));
                }
                _ => {}
            }
            // A create that finishes while another workspace is on screen
            // does not pull the user there.
            if here && start != crate::overlays::worktree::Start::Session && let Some(id) = first {
                s.selected_shell = Some(id);
                s.place = Place::Terminal;
            }
            s.toast(tf("wt.created_named", &[("name", &name)]), false);
            s.files_changed();
            cx.notify();
        });
    }

    /// The branch of a workspace's main checkout (once its worktrees loaded).
    fn main_branch(&self, root: &Path) -> Option<String> {
        self.caches.get(root)?.cache.get().into_iter().find(|w| w.is_main).and_then(|w| w.branch)
    }

    fn worktrees(&self, root: &Path) -> Vec<WorktreeInfo> {
        self.caches.get(root).map(|w| w.cache.get().into_iter().filter(|w| !w.prunable).collect()).unwrap_or_default()
    }

    fn worktree(&self, root: &Path, path: &Path) -> Option<WorktreeInfo> {
        self.worktrees(root).into_iter().find(|w| same_path(&w.path, path))
    }

    fn meta_of(&self, root: &Path) -> MetaFile {
        self.meta.get(root).cloned().unwrap_or_default()
    }

    fn go(&mut self, place: Place, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.place = place;
            cx.notify();
        });
    }

    /// Bring a workspace to the front, then do `f` there.
    fn in_ws(&mut self, root: &Path, cx: &mut Context<Self>, f: impl FnOnce(&mut AppState)) {
        self.state.update(cx, |s, cx| {
            s.activate(root);
            f(s);
            cx.notify();
        });
    }

    fn request(&mut self, req: UiRequest, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.request(req);
            cx.notify();
        });
    }

    /// Fold or unfold a group (the script plays the rows sliding).
    /// Remembered.
    fn toggle(&mut self, key: String, cx: &mut Context<Self>) {
        if !self.folded.remove(&key) {
            self.folded.insert(key);
        }
        self.save_prefs(cx);
        cx.notify();
    }

    /// Collapse / expand all projects.
    fn fold_all(&mut self, fold: bool, cx: &mut Context<Self>) {
        let roots: Vec<String> = self.state.read(cx).open_list().iter().map(|w| w.root().display().to_string()).collect();
        for r in roots {
            if fold {
                self.folded.insert(r);
            } else {
                self.folded.remove(&r);
            }
        }
        self.save_prefs(cx);
        cx.notify();
    }

    fn store_of(&self, root: &Path, cx: &App) -> Option<cosmo_core::store::Store> {
        self.state.read(cx).open_list().iter().find(|w| same_path(w.root(), root)).map(|w| w.ws.store.clone())
    }

    // ---- deleting ---------------------------------------------------------------

    /// "Remove worktree" from its menu (or Ctrl+Shift+Backspace): look at
    /// what deleting it (and, `with_children`, its descendants) would lose,
    /// off the UI thread, then ask.
    fn ask_delete(&mut self, root: PathBuf, wts: Vec<WorktreeInfo>, with_children: bool, cx: &mut Context<Self>) {
        let wts: Vec<WorktreeInfo> = wts.into_iter().filter(|w| !w.is_main).collect();
        if wts.is_empty() {
            return;
        }
        let Some(store) = self.store_of(&root, cx) else { return };
        let job = blocking(cx, move || {
            let items: Vec<(WorktreeInfo, Removal)> = wts
                .into_iter()
                .map(|w| {
                    // The check before a delete the user asked for: git
                    // runs even in a workspace not trusted.
                    let r = cosmo_core::git::user_asked(|| worktrees::inspect_removal(&w.path));
                    (w, r)
                })
                .collect();
            (items, !cosmo_core::git::worktree_config(&store).archive.is_empty())
        });
        cx.spawn(async move |this, cx| {
            let Some((items, archive)) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                this.delete_ask = Some(DeleteAsk { root, items, archive, with_children });
                cx.notify();
            });
        })
        .detach();
        cx.notify();
    }

    /// Delete the worktree under the pointer (Ctrl+Shift+Backspace);
    /// the usual question still comes.
    pub fn delete_hovered(&mut self, cx: &mut Context<Self>) {
        let Some((root, path)) = self.hovered.clone() else { return };
        let Some(wt) = self.worktree(&root, &path) else { return };
        if !wt.is_main {
            self.ask_delete(root, vec![wt], false, cx);
        }
    }

    /// The confirmed delete: agents and terminals there stop, the archive
    /// script runs (trusted workspaces), git removes the folders (with the
    /// uncommitted changes the user was shown), merged branches go; kept
    /// ones can be reviewed.
    fn delete_worktrees(&mut self, ask: DeleteAsk, cx: &mut Context<Self>) {
        self.delete_ask = None;
        let Some(store) = self.store_of(&ask.root, cx) else { return };
        self.state.update(cx, |s, cx| {
            for (wt, _) in &ask.items {
                s.stop_in(&ask.root, &wt.path);
            }
            cx.notify();
        });
        let single = (ask.items.len() == 1).then(|| ask.items[0].0.clone());
        let root = ask.root.clone();
        let items = ask.items.clone();
        let job = blocking(cx, move || {
            let cfg = cosmo_core::git::worktree_config(&store);
            let mut done = 0usize;
            let mut kept = Vec::new();
            let mut errors = Vec::new();
            let mut refused = false;
            for (wt, removal) in &items {
                // The user saw what goes (or that git could not tell) and said Force delete.
                let force = !removal.dirty.is_empty() || removal.unchecked.is_some();
                match cosmo_core::git::user_asked(|| worktrees::remove(&root, &wt.path, &cfg, force, true)) {
                    Ok(r) => {
                        done += 1;
                        let _ = worktree_meta::forget(&store, &wt.path);
                        kept.extend(r.branch_kept);
                    }
                    Err(e) => {
                        // Refused although it looked clean (changes came in since):
                        // ask again, now offering Force delete (failure → Force delete).
                        refused |= !force && wt.path.exists() && {
                            let now = cosmo_core::git::user_asked(|| worktrees::inspect_removal(&wt.path));
                            now.unchecked.is_some() || !now.dirty.is_empty()
                        };
                        errors.push(format!("{e:#}"));
                    }
                }
            }
            (done, kept, errors, refused)
        });
        let root = ask.root.clone();
        cx.spawn(async move |this, cx| {
            let Some((done, kept, errors, refused)) = job.await else { return };
            let _ = this.update(cx, |this, cx| {
                if refused && let Some(wt) = single.clone() {
                    this.ask_delete(root.clone(), vec![wt], false, cx);
                    return;
                }
                let msg = match (errors.first(), done, kept.len()) {
                    (Some(e), 0, _) => (tf("wt.delete_failed", &[("error", e)]), true),
                    (Some(e), _, _) => (tf("side.deleted_some_failed", &[("n", &done.to_string()), ("error", e)]), true),
                    (None, 1, 1) => (tf("wt.deleted_branch_kept", &[("branch", &kept[0])]), false),
                    (None, 1, 0) => (t("wt.deleted"), false),
                    (None, n, _) => (tf("side.deleted_n", &[("n", &n.to_string())]), false),
                };
                this.toast(msg.0, msg.1, cx);
                // A notice offers Review N Branches for what git kept.
                if !kept.is_empty() {
                    this.kept = Some(KeptReview { root: root.clone(), branches: kept, open: false });
                }
                this.state.update(cx, |s, cx| {
                    s.files_changed();
                    cx.notify();
                });
                this.refresh(cx);
            });
        })
        .detach();
    }

    /// "Delete worktree …?": what stops and what is lost (delete
    /// dialog). Agents and terminals are counted as they are now.
    fn delete_dialog(&self, ask: DeleteAsk, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let list = |items: &[String]| {
            const SHOWN: usize = 4;
            let mut l = items.iter().take(SHOWN).cloned().collect::<Vec<_>>().join(", ");
            if items.len() > SHOWN {
                l.push(' ');
                l.push_str(&tf("wt.del_more", &[("n", &(items.len() - SHOWN).to_string())]));
            }
            l
        };
        let mut agents = Vec::new();
        let mut terminals = 0;
        for (wt, _) in &ask.items {
            let (a, n) = self.state.read(cx).running_in(&ask.root, &wt.path);
            agents.extend(a);
            terminals += n;
        }
        let meta = self.meta_of(&ask.root);
        let names: Vec<String> = ask.items.iter().map(|(w, _)| worktree_meta::display_name(&meta.get(&w.path), w.branch.as_deref(), &w.path)).collect();
        let dirty: Vec<String> = ask.items.iter().flat_map(|(_, r)| r.dirty.clone()).collect();
        let ignored: Vec<String> = ask.items.iter().flat_map(|(_, r)| r.ignored.clone()).collect();
        let unchecked = ask.items.iter().any(|(_, r)| r.unchecked.is_some());
        let several = ask.items.len() > 1;
        let mut body = vec![if several { tf("side.del_many_body", &[("names", &list(&names))]) } else { t("wt.del_body") }];
        if ask.with_children {
            body.push(tf("side.del_children", &[("n", &(ask.items.len() - 1).to_string())]));
        }
        if !several && let Some(b) = &ask.items[0].0.branch {
            body.push(tf("wt.del_branch", &[("branch", b)]));
        }
        if several {
            body.push(t("side.del_branches"));
        }
        if !agents.is_empty() {
            body.push(tf("wt.del_agents", &[("n", &agents.len().to_string()), ("names", &list(&agents))]));
        }
        if terminals > 0 {
            body.push(tf("wt.del_terminals", &[("n", &terminals.to_string())]));
        }
        if !dirty.is_empty() {
            body.push(tf("wt.del_dirty", &[("n", &dirty.len().to_string()), ("files", &list(&dirty))]));
        }
        if !ignored.is_empty() {
            body.push(tf("wt.del_ignored", &[("n", &ignored.len().to_string()), ("files", &list(&ignored))]));
        }
        if unchecked {
            body.push(t("wt.del_unchecked"));
        }
        if ask.archive {
            body.push(t("wt.del_archive"));
        }
        let title = if several { tf("side.del_many_title", &[("n", &ask.items.len().to_string())]) } else { tf("wt.del_title", &[("name", &names[0])]) };
        confirm_dialog(
            // Uncommitted changes (or ones git could not rule out) go too:
            // the button says so ("Force delete").
            Confirm { title, body: body.join(" "), action: if dirty.is_empty() && !unchecked { t("wt.del_action") } else { t("wt.force_delete") }, danger: true },
            cx.listener(|this, _, _, cx| {
                this.delete_ask = None;
                cx.notify();
            }),
            cx.listener(move |this, _, _, cx| this.delete_worktrees(ask.clone(), cx)),
            window,
            cx,
        )
        .into_any_element()
    }

    /// Review N Branches › Delete: the chosen branches are force-deleted,
    /// the rest stay.
    fn delete_kept(&mut self, chosen: Vec<String>, cx: &mut Context<Self>) {
        let Some(k) = self.kept.take() else { return };
        let chosen: Vec<String> = k.branches.iter().filter(|b| chosen.contains(b)).cloned().collect();
        if chosen.is_empty() {
            return;
        }
        let root = k.root.clone();
        let job = blocking(cx, move || wtc::force_delete_branches(&root, &chosen));
        cx.spawn(async move |this, cx| {
            let failed = job.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                match failed.first() {
                    Some((b, e)) => this.toast(format!("{b}: {e}"), true, cx),
                    None => this.toast(t("side.kept_deleted"), false, cx),
                }
                this.refresh(cx);
            });
        })
        .detach();
        cx.notify();
    }

    // ---- which worktrees show -----------------------------------------------------

    /// Did Cosmo make this worktree (or the user show it)? Worktrees it
    /// did not create stay hidden until shown from Other worktrees.
    fn is_ours(&self, root: &Path, wt: &WorktreeInfo, meta: &Meta, busy: bool, cx: &App) -> bool {
        if wt.is_main || meta.shown == Some(true) {
            return true;
        }
        if meta.shown == Some(false) {
            return false;
        }
        let base = worktrees::repo_dir(&self.state.read(cx).config.worktree_base(), root);
        meta.origin.is_some() || busy || cosmo_core::git::inside(&wt.path, &base) || cosmo_core::git::inside(&wt.path, &root.join(".cosmo").join("worktrees"))
    }

    /// The text filter's query (lower case; empty when not filtering).
    fn query(&self) -> String {
        if self.filtering { self.filter.trim().to_lowercase() } else { String::new() }
    }

    /// The worktrees of a workspace in tree order (main, pinned, the rest;
    /// children under their parent), with how many external ones are hidden.
    fn nodes(&self, w: &WsRow, cx: &App) -> (Vec<Node>, Vec<WorktreeInfo>) {
        let all = self.worktrees(&w.root);
        let meta = self.meta_of(&w.root);
        let prefs = self.prefs(cx);
        let query = self.query();
        let busy = |wt: &WorktreeInfo| w.runs.iter().any(|r| cosmo_core::git::inside(&r.cwd, &wt.path) && !wt.is_main) || w.shells.iter().any(|s| same_path(&s.cwd, &wt.path) && !wt.is_main);
        let live = |wt: &WorktreeInfo| {
            w.runs.iter().any(|r| r.state.is_live() && (same_path(&r.cwd, &wt.path) || (!wt.is_main && cosmo_core::git::inside(&r.cwd, &wt.path)))) || w.shells.iter().any(|s| same_path(&s.cwd, &wt.path))
        };
        let mut hidden = vec![];
        let mut shown: Vec<(WorktreeInfo, Meta)> = vec![];
        for wt in all {
            let m = meta.get(&wt.path);
            if !self.is_ours(&w.root, &wt, &m, busy(&wt), cx) {
                hidden.push(wt);
                continue;
            }
            // Hide toggles; a typed query still finds rows they hide.
            if query.is_empty() {
                if wt.is_main && prefs.hides(side_prefs::HIDE_DEFAULT_BRANCH) {
                    continue;
                }
                if m.origin == Some(Origin::Cli) && prefs.hides(side_prefs::HIDE_CLI) {
                    continue;
                }
                if wt.branch.is_none() && prefs.hides(side_prefs::HIDE_DETACHED) {
                    continue;
                }
                if !wt.is_main && !live(&wt) && prefs.hides(side_prefs::HIDE_IDLE) {
                    continue;
                }
            } else {
                let name = worktree_meta::display_name(&m, wt.branch.as_deref(), &wt.path).to_lowercase();
                let hay = format!("{name} {} {} {}", wt.branch.clone().unwrap_or_default().to_lowercase(), wt.path.display().to_string().to_lowercase(), m.comment.to_lowercase());
                let agent_hit = w.runs.iter().any(|r| same_path(&r.cwd, &wt.path) && r.title.to_lowercase().contains(&query));
                if !hay.contains(&query) && !crate::palette::fuzzy(&name, &query) && !agent_hit {
                    continue;
                }
            }
            shown.push((wt, m));
        }
        // Lineage: children under their (shown) parent.
        let keys: Vec<String> = shown.iter().map(|(w, _)| worktree_meta::key(&w.path)).collect();
        let parent_of = |m: &Meta| m.parent.clone().filter(|p| keys.contains(p));
        let mut out = vec![];
        let mut order: Vec<usize> = (0..shown.len()).collect();
        // Main first, then pinned, then the rest in git's order.
        order.sort_by_key(|&i| (!shown[i].0.is_main, !shown[i].1.pinned));
        let fold_kids = |k: &str| self.folded.contains(&format!("kids|{}|{k}", w.root.display()));
        #[allow(clippy::too_many_arguments)]
        fn walk(i: usize, depth: usize, shown: &[(WorktreeInfo, Meta)], keys: &[String], order: &[usize], parent_of: &dyn Fn(&Meta) -> Option<String>, fold_kids: &dyn Fn(&str) -> bool, out: &mut Vec<Node>, seen: &mut HashSet<usize>) {
            if !seen.insert(i) {
                return;
            }
            let kids: Vec<usize> = order.iter().copied().filter(|&j| parent_of(&shown[j].1).as_deref() == Some(keys[i].as_str())).collect();
            out.push(Node { wt: shown[i].0.clone(), meta: shown[i].1.clone(), depth, kids: kids.len() });
            if fold_kids(&keys[i]) {
                for j in kids {
                    seen.insert(j);
                }
                return;
            }
            for j in kids {
                walk(j, depth + 1, shown, keys, order, parent_of, fold_kids, out, seen);
            }
        }
        let mut seen = HashSet::new();
        for &i in &order {
            if parent_of(&shown[i].1).is_none() {
                walk(i, 0, &shown, &keys, &order, &parent_of, &fold_kids, &mut out, &mut seen);
            }
        }
        // A cycle left out by the walk still shows, at the top level.
        for &i in &order {
            if !seen.contains(&i) {
                walk(i, 0, &shown, &keys, &order, &parent_of, &fold_kids, &mut out, &mut seen);
            }
        }
        (out, hidden)
    }

    // ---- inline rename ---------------------------------------------------------

    /// Start an inline rename with `text` selected (the script's field
    /// takes the keyboard when it appears).
    fn start_rename(&mut self, target: RenameTarget, text: String, cx: &mut Context<Self>) {
        self.renames += 1;
        self.rename = Some(RenameEdit { target, n: self.renames, text, set: 0, focus: 0 });
        cx.notify();
    }

    /// The field lost the keyboard: that keeps the name, unless the focus
    /// comes straight back (a shortcode suggestion was picked).
    fn rename_blur(&mut self, n: u64, window: &mut Window, cx: &mut Context<Self>) {
        cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(Duration::from_millis(200)).await;
            let _ = this.update_in(cx, |this, window, cx| {
                let same = this.rename.as_ref().is_some_and(|r| r.n == n);
                if same && !this.refocus {
                    this.commit_rename(false, window, cx);
                }
                this.refocus = false;
            });
        })
        .detach();
    }

    /// Save the rename. `keyboard`: Enter in the field, so the keyboard
    /// stays in the app (after a click elsewhere it is there already).
    fn commit_rename(&mut self, keyboard: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(RenameEdit { target, text, .. }) = self.rename.take() else { return };
        let text = wtc::expand_shortcodes(text.trim());
        match target {
            // Cleared: back to the branch's name.
            RenameTarget::Worktree(root, wt) => self.edit_meta(&root, &wt, cx, |m| m.name = Some(text).filter(|n| !n.is_empty())),
            RenameTarget::Workspace(root) => {
                let k = root.display().to_string();
                self.set_prefs(cx, |p| {
                    if text.is_empty() {
                        p.ws_names.remove(&k);
                    } else {
                        p.ws_names.insert(k, text);
                    }
                })
            }
            RenameTarget::WorkspaceIcon(root) => {
                let k = root.display().to_string();
                let icon: String = text.chars().take(8).collect();
                self.set_prefs(cx, |p| {
                    if icon.is_empty() {
                        p.ws_icons.remove(&k);
                    } else {
                        p.ws_icons.insert(k, icon);
                    }
                })
            }
            RenameTarget::Agent(id) => self.set_prefs(cx, |p| {
                if text.is_empty() {
                    p.run_names.remove(&id);
                } else {
                    p.run_names.insert(id, text);
                }
            }),
        }
        if keyboard {
            self.give_back_focus(window, cx);
        }
        cx.notify();
    }

    fn cancel_rename(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.rename.take().is_some() {
            self.give_back_focus(window, cx);
        }
    }

    /// A `:shortcode` suggestion was picked: it replaces what was typed, and
    /// the field gets the keyboard back.
    fn pick_shortcode(&mut self, emoji: String, cx: &mut Context<Self>) {
        if let Some(r) = self.rename.as_mut() {
            let cut = r.text.rfind(':').unwrap_or(r.text.len());
            r.text = format!("{}{}", &r.text[..cut], emoji);
            r.set += 1;
            r.focus += 1;
        }
        cx.notify();
    }

    fn run_name(&self, r: &RunInfo, cx: &App) -> String {
        self.prefs(cx).run_names.get(&r.id).cloned().unwrap_or_else(|| r.title.clone())
    }

    /// The header's text filter: shown and focused, or hidden and cleared.
    fn set_filtering(&mut self, on: bool, window: &mut Window, cx: &mut Context<Self>) {
        self.filtering = on;
        // On: the script's field appears and takes the keyboard.
        if !on {
            self.filter.clear();
            self.give_back_focus(window, cx);
        }
        cx.notify();
    }

    /// Sleep: every agent working in `folder` (or below) stops with
    /// its conversation kept (opening it resumes), and the terminals there
    /// close. `folder` is a worktree or the whole workspace.
    fn sleep(&mut self, root: &Path, folder: &Path, cx: &mut Context<Self>) {
        let folder = folder.to_path_buf();
        let whole = same_path(root, &folder);
        self.in_ws(root, cx, |s| {
            let n = s.orch.as_mut().map(|o| o.sleep_in(&folder)).unwrap_or(0);
            let shells: Vec<String> = s
                .shells
                .as_ref()
                .map(|x| x.list().iter().filter(|sh| if whole { cosmo_core::git::inside(&sh.entry.cwd, &folder) } else { same_path(&sh.entry.cwd, &folder) }).map(|sh| sh.id().to_string()).collect())
                .unwrap_or_default();
            for id in shells {
                s.close_shell(&id);
            }
            s.toast(tf("side.slept", &[("n", &n.to_string())]), false);
            s.changed();
        });
    }

    /// Every open workspace, copied out of the state for drawing.
    fn ws_rows(&self, cx: &App) -> Vec<WsRow> {
        let names = &self.prefs(cx).ws_names;
        self.state
            .read(cx)
            .open_list()
            .into_iter()
            .map(|w| WsRow {
                root: w.root().to_path_buf(),
                name: names.get(&w.root().display().to_string()).cloned().unwrap_or_else(|| w.ws.name()),
                // A multi-repo project (its task folders are cached) too.
                git: w.ws.is_git() || self.caches.contains_key(w.root()),
                active: w.active,
                runs: w.runs.to_vec(),
                shells: w
                    .shells
                    .map(|x| {
                        x.list()
                            .iter()
                            .map(|sh| ShellRow {
                                id: sh.id().to_string(),
                                name: shell_name(&sh.entry),
                                cwd: sh.entry.cwd.clone(),
                                failed: sh.error.is_some(),
                                agent: x.agents.get(sh.id()).zip(x.agents.level(sh.id())).map(|(a, l)| (a.label.clone(), a.kind, Status::of_level(l))),
                            })
                            .collect()
                    })
                    .unwrap_or_default(),
            })
            .collect()
    }

    /// Each open git workspace's worktrees and details, for the jump palette.
    pub fn jump_data(&self, cx: &App) -> Vec<crate::palette::JumpData> {
        self.ws_rows(cx)
            .into_iter()
            .filter(|w| w.git)
            .map(|w| crate::palette::JumpData { worktrees: self.worktrees(&w.root), meta: self.meta_of(&w.root), name: w.name, root: w.root })
            .collect()
    }

    /// The sessions on screen in the tree, top to bottom (workspace root, run id).
    pub fn shown_sessions(&self) -> Vec<(PathBuf, String)> {
        self.shown.borrow().clone()
    }
}

// ---- actions ----------------------------------------------------------------------

/// A workspace (or a worktree, or an agent / terminal in it) named by the script.
#[derive(Deserialize)]
struct At {
    #[serde(default)]
    root: PathBuf,
    #[serde(default)]
    path: Option<PathBuf>,
    #[serde(default)]
    id: Option<String>,
}

#[derive(Deserialize)]
struct Launch {
    root: PathBuf,
    session: bool,
    cwd: Option<PathBuf>,
}

#[derive(Deserialize)]
struct Rename {
    kind: String,
    #[serde(default)]
    root: PathBuf,
    #[serde(default)]
    path: PathBuf,
    #[serde(default)]
    id: String,
    text: String,
}

/// A change to the details of one or several worktrees.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum MetaChange {
    Pinned { on: bool },
    Muted { on: bool },
    Status { id: String },
    StatusClear,
    Parent { key: Option<String> },
    Shown { on: bool },
}

#[derive(Deserialize)]
struct Metas {
    root: PathBuf,
    paths: Vec<PathBuf>,
    change: MetaChange,
}

#[derive(Deserialize)]
struct Delete {
    root: PathBuf,
    paths: Vec<PathBuf>,
    #[serde(default)]
    with_children: bool,
}

#[derive(Deserialize)]
struct Key {
    key: String,
}

#[derive(Deserialize)]
struct Text {
    text: String,
}

/// Which rename (`side.rename_blur`).
#[derive(Deserialize)]
struct Num {
    n: u64,
}

#[derive(Deserialize)]
struct Flag {
    on: bool,
}

#[derive(Deserialize)]
struct JobOp {
    id: u64,
    op: String,
}

#[derive(Deserialize)]
struct Opt<T> {
    value: Option<T>,
}

/// An action the script runs on this sidebar.
fn on<P: DeserializeOwned + 'static>(cx: &mut App, me: &WeakEntity<Sidebar>, name: &'static str, f: impl Fn(&mut Sidebar, P, &mut Window, &mut Context<Sidebar>) + 'static) {
    let me = me.clone();
    bridge::action(cx, name, move |p: P, window, cx| {
        let _ = me.update(cx, |this, cx| f(this, p, window, cx));
    });
}

/// A query the script asks this sidebar.
fn ask<P: DeserializeOwned + 'static, R: serde::Serialize + Default + 'static>(cx: &mut App, me: &WeakEntity<Sidebar>, name: &'static str, f: impl Fn(&Sidebar, P, &App) -> R + 'static) {
    let me = me.clone();
    bridge::query(cx, name, move |p: P, cx| match me.upgrade() {
        Some(this) => f(this.read(cx), p, cx),
        None => R::default(),
    });
}

/// The `sidebar` topic and the `side.*` actions and queries.
fn register(me: &WeakEntity<Sidebar>, cx: &mut App) {
    let weak = me.clone();
    bridge::topic(cx, "sidebar", move |cx| weak.upgrade().map(|s| s.read(cx).snapshot(cx)));

    // Places and app commands.
    on(cx, me, "side.go", |this, p: Text, _, cx| {
        let place = this.state.read(cx).place;
        let to = match p.text.as_str() {
            "agents" => Place::Hub(match place {
                Place::Hub(v) => v,
                _ => HubTab::Sessions,
            }),
            "project" => Place::Project(match place {
                Place::Project(v) if v != ProjectView::Code => v,
                _ => ProjectView::Plan,
            }),
            "code" => Place::Project(ProjectView::Code),
            "git" => Place::Git(crate::state::GitView::Changes),
            "tabs" => {
                let state = this.state.clone();
                crate::places::tabs::open_in_tabs(&state, None, None, cx);
                return;
            }
            _ => return,
        };
        this.go(to, cx);
    });
    on(cx, me, "side.cmd", |this, p: Text, window, cx| match p.text.as_str() {
        "new_task" => this.request(UiRequest::NewTask(String::new()), cx),
        "settings" => this.request(UiRequest::Settings, cx),
        "palette" => window.dispatch_action(Box::new(TogglePalette), cx),
        "theme" => window.dispatch_action(Box::new(ToggleTheme), cx),
        "board" => window.dispatch_action(Box::new(crate::overlays::board::ToggleWorkspaceBoard), cx),
        "open_folder" => window.dispatch_action(Box::new(OpenFolder), cx),
        "collapse" => cx.emit(SidebarEvent::Collapse),
        _ => {}
    });

    // Folding and filtering.
    on(cx, me, "side.fold", |this, p: Key, _, cx| this.toggle(p.key, cx));
    on(cx, me, "side.fold_all", |this, p: Flag, _, cx| this.fold_all(p.on, cx));
    on(cx, me, "side.filter", |this, p: Flag, window, cx| this.set_filtering(p.on, window, cx));
    on(cx, me, "side.filter_text", |this, p: Text, _, cx| {
        this.filter = p.text;
        cx.notify();
    });
    on(cx, me, "side.hide", |this, p: Key, _, cx| {
        this.set_prefs(cx, |s| {
            if s.hide.contains(&p.key) {
                s.hide.retain(|h| *h != p.key);
            } else {
                s.hide.push(p.key);
            }
        })
    });
    on(cx, me, "side.hide_clear", |this, _: serde_json::Value, _, cx| this.set_prefs(cx, |p| p.hide.clear()));
    on(cx, me, "side.sort", |this, p: Key, _, cx| {
        let sort = if p.key == "priority" { AgentSort::Priority } else { AgentSort::Spaces };
        this.set_prefs(cx, |p| p.agent_sort = sort)
    });
    on(cx, me, "side.symbols", |this, _: serde_json::Value, _, cx| this.set_prefs(cx, |p| p.status_symbols = !p.status_symbols));
    on(cx, me, "side.card_style", |this, p: Key, _, cx| {
        let style = if p.key == "minimal" { CardStyle::Minimal } else { CardStyle::PrFocused };
        this.set_prefs(cx, |p| p.card_style = style)
    });

    // Workspaces.
    on(cx, me, "side.activate", |this, p: At, _, cx| this.in_ws(&p.root, cx, |_| {}));
    on(cx, me, "side.close_ws", |this, p: At, _, cx| this.request(UiRequest::CloseWorkspace(Some(p.root)), cx));
    on(cx, me, "side.open_path", |this, p: At, _, cx| this.request(UiRequest::OpenPath(p.root), cx));
    on(cx, me, "side.launch", |this, p: Launch, _, cx| {
        let opts = LaunchOpts { session: p.session, cwd: p.cwd, ..Default::default() };
        this.in_ws(&p.root, cx, |s| s.request(UiRequest::Launch(opts)));
    });
    on(cx, me, "side.open_shell", |this, p: At, _, cx| this.in_ws(&p.root, cx, |s| {
        s.open_shell(p.path);
    }));
    on(cx, me, "side.new_worktree", |this, p: At, _, cx| {
        crate::overlays::worktree::set_next_parent(p.path);
        this.in_ws(&p.root, cx, |s| s.request(UiRequest::NewWorktree));
    });
    on(cx, me, "side.program", |this, p: At, _, cx| {
        let i: usize = p.id.and_then(|i| i.parse().ok()).unwrap_or(usize::MAX);
        let Some((_, line)) = custom_programs().into_iter().nth(i) else { return };
        let root = p.root;
        this.in_ws(&root.clone(), cx, move |s| {
            if let Some(id) = s.open_shell_in(&root, &root, Some(line)) {
                s.selected_shell = Some(id);
                s.place = Place::Terminal;
            }
        });
    });
    on(cx, me, "side.ws_color", |this, p: At, _, cx| {
        let (root, c) = (p.root.display().to_string(), p.id.unwrap_or_default());
        this.set_prefs(cx, |p| {
            if p.ws_colors.get(&root) == Some(&c) || c.is_empty() {
                p.ws_colors.remove(&root);
            } else {
                p.ws_colors.insert(root, c);
            }
        });
    });
    on(cx, me, "side.setup_policy", |this, p: At, _, cx| {
        let Some(sp) = SetupPolicy::ALL.into_iter().find(|s| Some(s.id()) == p.id.as_deref()) else { return };
        if let Some(store) = this.store_of(&p.root, cx) {
            let _ = worktree_meta::update_file(&store, |f| f.setup = sp);
        }
        this.reload_meta(&p.root, cx);
    });
    on(cx, me, "side.externals", |this, p: Opt<PathBuf>, window, cx| {
        let closing = p.value.is_none() && this.externals.is_some();
        this.externals = p.value;
        if closing {
            this.give_back_focus(window, cx);
        }
        cx.notify();
    });
    on(cx, me, "side.sleep", |this, p: At, _, cx| {
        let folder = p.path.unwrap_or_else(|| p.root.clone());
        this.sleep(&p.root, &folder, cx);
    });

    // Sessions and terminals.
    on(cx, me, "side.select_run", |this, p: At, _, cx| {
        let id = p.id.unwrap_or_default();
        this.in_ws(&p.root, cx, |s| {
            s.selected_run = Some(id);
            s.place = Place::Agents;
        });
    });
    on(cx, me, "side.select_shell", |this, p: At, _, cx| {
        let id = p.id.unwrap_or_default();
        this.in_ws(&p.root, cx, |s| {
            s.selected_shell = Some(id);
            s.place = Place::Terminal;
        });
    });
    on(cx, me, "side.close_shell", |this, p: At, _, cx| {
        let id = p.id.unwrap_or_default();
        this.in_ws(&p.root, cx, |s| s.close_shell(&id));
    });
    on(cx, me, "side.pin_run", |this, p: At, _, cx| {
        let id = p.id.unwrap_or_default();
        this.set_prefs(cx, |p| {
            if !p.pinned_runs.contains(&id) {
                p.pinned_runs.push(id);
            } else {
                p.pinned_runs.retain(|x| *x != id);
            }
        });
    });
    on(cx, me, "side.stop_run", |this, p: At, _, cx| {
        let id = p.id.unwrap_or_default();
        this.in_ws(&p.root, cx, |s| {
            if let Some(o) = s.orch.as_mut() {
                o.stop(&id);
            }
            s.changed();
        });
    });
    on(cx, me, "side.remove_run", |this, p: At, _, cx| this.request(UiRequest::RemoveRun(p.root, p.id.unwrap_or_default()), cx));
    on(cx, me, "side.run_plugin", |this, p: At, _, cx| {
        let (run, action) = p.id.unwrap_or_default().split_once('\n').map(|(a, b)| (a.to_string(), b.to_string())).unwrap_or_default();
        crate::plugin_host::invoke_for_run(&this.state, &p.root, &run, &action, cx);
        cx.notify();
    });

    // Worktrees.
    on(cx, me, "side.wt_click", |this, p: At, _, cx| {
        let Some(path) = p.path else { return };
        // The last focus time is kept (the jump palette's order).
        this.edit_meta(&p.root, &path, cx, |m| m.focused_at = worktree_meta::now());
        this.toggle(p.id.unwrap_or_default(), cx);
    });
    // The pointer entered (or, `id: "off"`, left) a worktree row.
    on(cx, me, "side.hover", |this, p: At, _, _| {
        let Some(path) = p.path else { return };
        let me = (p.root, path);
        if p.id.as_deref() != Some("off") {
            this.hovered = Some(me);
        } else if this.hovered.as_ref() == Some(&me) {
            this.hovered = None;
        }
    });
    on(cx, me, "side.meta", |this, p: Metas, _, cx| {
        let f: Box<dyn Fn(&mut Meta)> = match p.change {
            MetaChange::Pinned { on } => Box::new(move |m| m.pinned = on),
            MetaChange::Muted { on } => Box::new(move |m| m.muted = on),
            MetaChange::Status { id } => Box::new(move |m| m.status = Some(id.clone())),
            MetaChange::StatusClear => Box::new(|m| {
                m.status = None;
                m.comment.clear();
            }),
            MetaChange::Parent { key } => Box::new(move |m| m.parent = key.clone()),
            MetaChange::Shown { on } => Box::new(move |m| m.shown = Some(on)),
        };
        this.edit_metas(&p.root, &p.paths, cx, &*f);
    });
    on(cx, me, "side.delete", |this, p: Delete, _, cx| {
        let all = this.worktrees(&p.root);
        let wts: Vec<WorktreeInfo> = p.paths.iter().filter_map(|x| all.iter().find(|w| same_path(&w.path, x)).cloned()).collect();
        let wts = if p.with_children {
            // The worktree first, then its descendants.
            let file = this.meta_of(&p.root);
            let mut list = wts.clone();
            for w in &wts {
                list.extend(file.descendants(&w.path).iter().filter_map(|k| all.iter().find(|x| worktree_meta::key(&x.path) == *k).cloned()));
            }
            list
        } else {
            wts
        };
        this.ask_delete(p.root, wts, p.with_children, cx);
    });
    on(cx, me, "side.copy", |_, p: Text, _, cx| {
        cx.write_to_clipboard(ClipboardItem::new_string(p.text));
    });
    on(cx, me, "side.reveal", |_, p: At, _, cx| crate::ui::system::reveal(&p.root, cx));
    on(cx, me, "side.open_in", |this, p: At, _, cx| {
        let Some(e) = this.editors.iter().find(|e| Some(e.id) == p.id.as_deref()).cloned() else { return };
        if let Err(err) = cosmo_core::open_in::open_at(&e, &p.root) {
            this.toast(format!("{err:#}"), true, cx);
        }
    });
    on(cx, me, "side.open_url", |_, p: Text, _, cx| cx.open_url(&p.text));

    // Linked work.
    on(cx, me, "side.links", |this, p: At, window, cx| match p.path {
        Some(path) => this.open_links(p.root, path, cx),
        None => this.close_links(window, cx),
    });
    on(cx, me, "side.link_text", |this, p: Text, _, _| {
        if let Some(l) = this.links.as_mut() {
            l.text = p.text;
        }
    });
    on(cx, me, "side.link_add", |this, _: serde_json::Value, _, cx| this.add_link(cx));
    on(cx, me, "side.link_remove", |this, p: At, _, cx| {
        if let (Some(store), Some(path)) = (this.store_of(&p.root, cx), p.path) {
            let _ = cosmo_core::work_items::remove(&store, &path, &p.id.unwrap_or_default());
        }
        this.refresh(cx);
        cx.notify();
    });

    // Rename.
    on(cx, me, "side.rename", |this, p: Rename, _, cx| {
        let target = match p.kind.as_str() {
            "wt" => RenameTarget::Worktree(p.root, p.path),
            "ws" => RenameTarget::Workspace(p.root),
            "icon" => RenameTarget::WorkspaceIcon(p.root),
            _ => RenameTarget::Agent(p.id),
        };
        this.start_rename(target, p.text, cx);
    });
    // The script's rename field: what is typed, Enter, Escape, leaving it.
    on(cx, me, "side.rename_text", |this, p: Text, _, cx| {
        if let Some(r) = this.rename.as_mut() {
            r.text = p.text;
            cx.notify();
        }
    });
    on(cx, me, "side.rename_commit", |this, _: serde_json::Value, window, cx| this.commit_rename(true, window, cx));
    on(cx, me, "side.rename_cancel", |this, _: serde_json::Value, window, cx| this.cancel_rename(window, cx));
    on(cx, me, "side.rename_blur", |this, p: Num, window, cx| this.rename_blur(p.n, window, cx));
    on(cx, me, "side.shortcode", |this, p: Text, _, cx| this.pick_shortcode(p.text, cx));
    on(cx, me, "side.shortcode_press", |this, _: serde_json::Value, _, _| this.refocus = true);

    // Kept branches, background creations.
    on(cx, me, "side.kept", |this, p: Flag, window, cx| {
        if let Some(k) = this.kept.as_mut() {
            k.open = p.on;
        }
        if !p.on {
            this.give_back_focus(window, cx);
        }
        cx.notify();
    });
    on(cx, me, "side.kept_dismiss", |this, _: serde_json::Value, window, cx| {
        let open = this.kept.take().is_some_and(|k| k.open);
        if open {
            this.give_back_focus(window, cx);
        }
        cx.notify();
    });
    on(cx, me, "side.kept_delete", |this, p: Vec<String>, window, cx| {
        this.delete_kept(p, cx);
        this.give_back_focus(window, cx);
    });
    on(cx, me, "side.job", |this, p: JobOp, _, cx| {
        match p.op.as_str() {
            "retry" => {
                wtc::retry(p.id);
                this.jobs_gen = u64::MAX;
            }
            "dismiss" => wtc::dismiss(p.id),
            _ => wtc::cancel(p.id),
        }
        cx.notify();
    });

    // Menus' contents, asked for when a menu opens.
    ask(cx, me, "side.recent", |this, _: serde_json::Value, cx| {
        let s = this.state.read(cx);
        s.config
            .recent
            .iter()
            .filter(|r| !s.is_open(r))
            .take(8)
            .map(|path| {
                let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.display().to_string());
                serde_json::json!({ "path": path, "name": name })
            })
            .collect::<Vec<_>>()
    });
    ask(cx, me, "side.editors", |this, _: serde_json::Value, cx| {
        let allowed = this.prefs(cx).open_in.clone();
        this.editors.iter().filter(|e| allowed.is_empty() || allowed.iter().any(|a| a == e.id)).map(|e| serde_json::json!({ "id": e.id, "label": e.label })).collect::<Vec<_>>()
    });
    ask(cx, me, "side.parents", |this, p: At, _| {
        let Some(path) = p.path else { return vec![] };
        let file = this.meta_of(&p.root);
        let mine = file.get(&path);
        this.worktrees(&p.root)
            .into_iter()
            .filter(|o| !same_path(&o.path, &path) && !file.would_cycle(&path, &o.path))
            .map(|o| {
                let key = worktree_meta::key(&o.path);
                let label = worktree_meta::display_name(&file.get(&o.path), o.branch.as_deref(), &o.path);
                serde_json::json!({ "key": key, "label": label, "on": mine.parent.as_deref() == Some(key.as_str()) })
            })
            .collect::<Vec<_>>()
    });
    ask(cx, me, "side.programs", |_, _: serde_json::Value, _| custom_programs().into_iter().map(|(label, _)| label).collect::<Vec<_>>());
    bridge::query(cx, "side.plugins", |_: serde_json::Value, cx| {
        crate::plugin_host::menu_actions(cosmo_core::plugins::ActionContext::Agent, cx).into_iter().take(12).map(|(action, title)| serde_json::json!({ "action": action, "title": title })).collect::<Vec<_>>()
    });
}

/// The longest a workspace's worktree counts go unrefreshed while the app
/// is in front: the safety net for a change no one reported (a file saved
/// in a worktree outside the repository from another app).
const SAFETY_PASS: Duration = Duration::from_secs(60);

/// Work may be going on in `w` that its watcher cannot see: an agent runs
/// (it edits worktrees outside the repository, which nothing watches, and
/// sets cards' comments and statuses with `cosmo worktree set`, a file the
/// watcher leaves out), or a terminal runs in a folder outside the
/// repository.
fn unwatched_work(w: &OpenWs) -> bool {
    let outside_terminal = || w.shells.is_some_and(|s| s.list().iter().any(|t| s.live(t.id()) && !cosmo_core::git::inside(&t.entry.cwd, w.root())));
    w.runs.iter().any(|r| r.state.is_live()) || outside_terminal()
}

/// A workspace's last worktree refresh ([`Sidebar::passes`]).
#[derive(Clone, Copy, Debug)]
struct Pass {
    at: Instant,
    /// [`unwatched_work`] went on then.
    unwatched: bool,
}

/// The workspaces of `open` (root, [`unwatched_work`]) the poll refreshes:
/// those with unwatched work now or at their last pass (it just stopped:
/// one more pass sees its last edits), never refreshed, or last refreshed
/// [`SAFETY_PASS`] ago.
fn due_roots(open: &[(PathBuf, bool)], passes: &HashMap<PathBuf, Pass>, now: Instant) -> Vec<PathBuf> {
    let due = |root: &PathBuf, unwatched: bool| unwatched || passes.get(root).is_none_or(|p| p.unwatched || now.saturating_duration_since(p.at) >= SAFETY_PASS);
    open.iter().filter(|(root, unwatched)| due(root, *unwatched)).map(|(root, _)| root.clone()).collect()
}

/// The folders where work goes on in `w`: its running agents' and its
/// live terminals'. The worktrees holding one have their uncommitted files
/// counted on every pass ([`WorktreeCache::refresh_busy`]); the others'
/// counts are read again only when their index moved, or after a minute.
fn busy_folders(w: &OpenWs) -> Vec<PathBuf> {
    let runs = w.runs.iter().filter(|r| r.state.is_live()).map(|r| r.cwd.clone());
    let terminals = w.shells.into_iter().flat_map(|s| s.list().iter().filter(move |t| s.live(t.id())).map(|t| t.entry.cwd.clone()));
    runs.chain(terminals).collect()
}

/// `programs.json` (in the config folder): entries with `run`
/// as (name, command line).
fn custom_programs() -> Vec<(String, String)> {
    let path = cosmo_core::config::AppConfig::dir().join("programs.json");
    let Ok(text) = std::fs::read_to_string(path) else { return vec![] };
    parse_programs(&text)
}

/// `{"programs": {"id": {"name": "…", "run": ["cmd", "arg"]}}}` → the
/// entries with a `run`, in file order.
pub fn parse_programs(text: &str) -> Vec<(String, String)> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else { return vec![] };
    let Some(map) = v.get("programs").and_then(|p| p.as_object()) else { return vec![] };
    map.iter()
        .filter_map(|(id, e)| {
            let run: Vec<String> = e.get("run")?.as_array()?.iter().filter_map(|a| a.as_str().map(str::to_string)).collect();
            if run.is_empty() {
                return None;
            }
            let name = e.get("name").and_then(|n| n.as_str()).unwrap_or(id).to_string();
            let line = run.iter().map(|a| if a.contains(' ') { format!("\"{a}\"") } else { a.clone() }).collect::<Vec<_>>().join(" ");
            Some((name, line))
        })
        .collect()
}

/// A card status's label (defaults; a custom id as written).
pub fn status_label(id: &str) -> String {
    match id {
        "todo" | "in-progress" | "in-review" | "completed" => t(&format!("side.status_{}", id.replace('-', "_"))),
        other => other.to_string(),
    }
}

impl Render for Sidebar {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // The asking dialog is the app's confirm (a script surface too).
        let delete_ask = self.delete_ask.clone().map(|ask| self.delete_dialog(ask, window, cx));
        div().h_full().flex_none().child(jsui::surface("sidebar", "sidebar")).children(delete_ask)
    }
}

#[cfg(test)]
mod tests {
    // Not `super::*`: it brings gpui's own `test` attribute, which `#[test]`
    // would then name.
    use super::{Pass, SAFETY_PASS, due_roots};
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    /// The poll refreshes a workspace with work its watcher cannot see on
    /// every round, and once more after that work stopped; the others only
    /// once the safety interval went by (a change the watcher sees
    /// refreshes them at once, elsewhere).
    #[test]
    fn the_poll_refreshes_only_unwatched_or_stale_workspaces() {
        let (busy, quiet, fresh_open) = (PathBuf::from("/w/busy"), PathBuf::from("/w/quiet"), PathBuf::from("/w/new"));
        let now = Instant::now() + SAFETY_PASS * 2;
        let pass = |at: Instant, unwatched: bool| Pass { at, unwatched };
        let open = vec![(busy.clone(), true), (quiet.clone(), false), (fresh_open.clone(), false)];
        let mut passes = HashMap::from([(busy.clone(), pass(now, true)), (quiet.clone(), pass(now - Duration::from_secs(5), false))]);
        assert_eq!(due_roots(&open, &passes, now), vec![busy.clone(), fresh_open.clone()], "never refreshed: due");
        passes.insert(fresh_open.clone(), pass(now, false));
        assert_eq!(due_roots(&open, &passes, now), vec![busy.clone()], "a quiet workspace waits");
        assert_eq!(due_roots(&open, &passes, now + SAFETY_PASS), vec![busy.clone(), quiet.clone(), fresh_open.clone()], "until the safety interval");
        // The agent finished: one more pass for its last edits, then quiet.
        let stopped = vec![(busy.clone(), false), (quiet, false), (fresh_open, false)];
        assert_eq!(due_roots(&stopped, &passes, now), vec![busy.clone()], "work just stopped: once more");
        passes.insert(busy, pass(now, false));
        assert!(due_roots(&stopped, &passes, now).is_empty(), "then it waits like the others");
    }

    #[test]
    fn programs_with_run_become_menu_entries() {
        let v = super::parse_programs(r#"{"programs": {"lazygit": {"name": "Git"}, "claude-alt": {"name": "Claude (alt)", "run": ["my-claude", "--model", "big one"]}, "x": {"run": ["x"]}}}"#);
        assert_eq!(v, vec![("Claude (alt)".to_string(), "my-claude --model \"big one\"".to_string()), ("x".to_string(), "x".to_string())]);
        assert!(super::parse_programs("not json").is_empty());
    }
}
