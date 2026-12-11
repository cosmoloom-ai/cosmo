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

use crate::places::terminal::shell_name;
use crate::shell::logo;
use crate::shell::side_prefs::{self, AgentSort, SidebarPrefs};
use crate::state::{AppState, HubTab, LaunchOpts, Place, ProjectView, UiRequest};
use crate::theme::pal;
use crate::ui::motion;
use crate::ui::*;
use crate::{OpenFolder, TogglePalette, ToggleTheme};
use cosmo_core::events::Domain;
use cosmo_core::git::same_path;
use cosmo_core::model::ago;
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::worktree_create::{self as wtc, Job, JobState};
use cosmo_core::worktree_meta::{self, Meta, MetaFile, Origin, SetupPolicy};
use cosmo_core::worktrees::{self, Removal, WorktreeCache, WorktreeInfo};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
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
    chosen: HashSet<String>,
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

/// A fold or unfold that is playing: which way, since when, and its number
/// (the animation's id, so the same group can fold again at once).
struct FoldAnim {
    open: bool,
    at: Instant,
    n: u64,
}

/// How long a fold or unfold takes, and the height of one tree row (28 px
/// and the 1 px gap): the rows' height is known, so nothing is measured.
const FOLD_MS: u64 = motion::SLOW;
const ROW_H: f32 = 29.;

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

/// A worktree menu's open submenu.
#[derive(Clone, Copy, PartialEq)]
enum Sub {
    OpenIn,
    Status,
    Parent,
    /// A workspace's badge colour.
    BadgeColor,
    /// A workspace's worktree setup policy.
    SetupPolicy,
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
        let p = pal(cx);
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
    /// Folds and unfolds playing now, by fold key.
    fold_anim: HashMap<String, FoldAnim>,
    fold_n: u64,
    /// Context menu open for this worktree (workspace root, worktree path).
    wt_menu: Option<(PathBuf, PathBuf)>,
    /// Where the right-click was (the menu opens there).
    menu_pos: Point<Pixels>,
    sub: Option<Sub>,
    /// Right-click menu open for this agent (workspace root, run id).
    run_menu: Option<(PathBuf, String)>,
    /// A workspace's menu: (root, opened by right-click: also Close).
    ws_menu: Option<(PathBuf, bool)>,
    /// The header's Add workspace menu.
    add_menu: bool,
    /// The header's filter menu.
    filter_menu: bool,
    /// The header's text filter (shown while `filtering`).
    filter: Entity<InputState>,
    filtering: bool,
    /// Asking before deleting worktrees.
    delete_ask: Option<DeleteAsk>,
    kept: Option<KeptReview>,
    /// The Non-Cosmo worktrees dialog of this workspace.
    externals: Option<PathBuf>,
    caches: HashMap<PathBuf, Worktrees>,
    /// Each git workspace's `.cosmo/worktrees/meta.json`.
    meta: HashMap<PathBuf, MetaFile>,
    /// Per workspace (root, worktrees and git revisions, runs) the caches
    /// were refreshed for.
    seen_rev: Vec<(PathBuf, u64, u64, usize)>,
    jobs_gen: u64,
    /// The sessions the tree last drew, top to bottom (workspace root, run
    /// id): what Alt / Ctrl+1..9 count: the rows it shows, in order.
    shown: std::cell::RefCell<Vec<(PathBuf, String)>>,
    /// The worktrees the tree last drew, top to bottom (Shift-click ranges).
    shown_wts: std::cell::RefCell<Vec<(PathBuf, PathBuf)>>,
    /// Several worktrees selected (Ctrl/Shift-click), and the anchor.
    selected: Vec<(PathBuf, PathBuf)>,
    anchor: Option<(PathBuf, PathBuf)>,
    /// The worktree under the pointer (Ctrl+Shift+Backspace deletes it).
    hovered: Option<(PathBuf, PathBuf)>,
    rename: Option<(RenameTarget, Entity<InputState>)>,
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
    /// The Linked work dialog: (workspace root, worktree path, URL field).
    links: Option<(PathBuf, PathBuf, Entity<InputState>)>,
    /// The cosmo command is on PATH (the setup guide's last step), checked
    /// in the background now and then.
    cli_ok: bool,
    _tasks: Vec<Task<()>>,
    _subs: Vec<Subscription>,
}

impl Sidebar {
    pub fn new(state: Entity<AppState>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |this, _, cx| {
            this.maybe_refresh(cx);
            cx.notify();
        });
        let filter = cx.new(|cx| InputState::new(window, cx).placeholder(t("side.filter_placeholder")));
        let fsub = cx.subscribe(&filter, |_, _, ev: &InputEvent, cx| {
            if matches!(ev, InputEvent::Change) {
                cx.notify();
            }
        });
        // Picks up refreshes as they land; ahead/behind and dirty counts
        // also move without app events, so refresh every few seconds.
        let poll = cx.spawn(async move |this, cx| {
            let mut ticks = 0u32;
            loop {
                cx.background_executor().timer(Duration::from_millis(500)).await;
                ticks += 1;
                let alive = this.update(cx, |this, cx| {
                    if ticks.is_multiple_of(10) {
                        this.refresh(cx);
                    }
                    this.pick_up(cx);
                    this.pick_up_jobs(cx);
                    if ticks % 240 == 2 {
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
        let mut this = Self {
            state,
            folded,
            fold_anim: HashMap::new(),
            fold_n: 0,
            wt_menu: None,
            menu_pos: Point::default(),
            sub: None,
            run_menu: None,
            ws_menu: None,
            add_menu: false,
            filter_menu: false,
            filter,
            filtering: false,
            delete_ask: None,
            kept: None,
            externals: None,
            caches: HashMap::new(),
            meta: HashMap::new(),
            seen_rev: vec![],
            jobs_gen: u64::MAX,
            shown: Default::default(),
            shown_wts: Default::default(),
            selected: vec![],
            anchor: None,
            hovered: None,
            rename: None,
            refocus: false,
            logos: Default::default(),
            editors: vec![],
            width_dirty: false,
            cli_ok: true,
            prs: Default::default(),
            refs: HashMap::new(),
            links: None,
            _tasks: vec![poll, find],
            _subs: vec![sub, fsub],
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
        let roots: Vec<(PathBuf, bool, cosmo_core::store::Store)> = self.state.read(cx).open_list().iter().map(|w| (w.root().to_path_buf(), w.ws.is_git(), w.ws.store.clone())).collect();
        self.caches.retain(|r, _| roots.iter().any(|(x, _, _)| x == r));
        self.meta.retain(|r, _| roots.iter().any(|(x, _, _)| x == r));
        // A closed workspace's question goes with it.
        if self.delete_ask.as_ref().is_some_and(|a| !roots.iter().any(|(x, _, _)| same_path(x, &a.root))) {
            self.delete_ask = None;
        }
        for (root, git, store) in roots {
            // A multi-repo project lists its task folders as worktrees.
            if git || cosmo_core::task_folders::is_multi_repo(&root) {
                let c = self.caches.entry(root.clone()).or_insert_with(|| Worktrees { cache: WorktreeCache::new(), seen_gen: 0 });
                c.cache.refresh(&root);
                let refs = c.cache.get().into_iter().map(|w| (worktree_meta::key(&w.path), cosmo_core::work_items::list(&store, &w.path))).filter(|(_, v)| !v.is_empty()).collect();
                self.refs.insert(root.clone(), refs);
                self.meta.insert(root, worktree_meta::load(&store));
            }
        }
    }

    /// Every git workspace's open pull requests, off the UI thread.
    fn refresh_prs(&mut self, cx: &mut Context<Self>) {
        let roots: Vec<PathBuf> = self.caches.keys().cloned().collect();
        let prs = self.prs.clone();
        let job = cx.background_executor().spawn(async move {
            for r in roots {
                let m = wtc::card_prs(&r);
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

    fn card_pr(&self, root: &Path, branch: Option<&str>) -> Option<wtc::CardPr> {
        self.prs.lock().ok()?.get(root)?.get(branch?).cloned()
    }

    /// Edit Worktree Details › Linked work: the worktree's links with
    /// Remove, and a field to paste another URL.
    fn links_dialog(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (root, wt, input) = self.links.clone()?;
        let p = pal(cx);
        let list = self.refs.get(&root).and_then(|m| m.get(&worktree_meta::key(&wt))).cloned().unwrap_or_default();
        let focused = is_focused(&input, window, cx);
        let mut body = col().gap(px(4.));
        for (i, r) in list.iter().enumerate() {
            let (root, wt, url, url2) = (root.clone(), wt.clone(), r.url.clone(), r.url.clone());
            body = body.child(
                row()
                    .h(px(32.))
                    .gap(px(8.))
                    .child(ico(if r.group == cosmo_core::work_items::Group::Review { IconName::GitPullRequest } else { IconName::CircleDot }, 14., p.fg3))
                    .child(hit(("link-open", i)).flex_1().min_w_0().truncate().cursor_pointer().text_size(px(13.)).text_color(p.fg).child(r.key.clone()).on_click(move |_, _, cx| cx.open_url(&url2)))
                    .child(icon_button_sized(("link-x", i), IconName::X, t("side.link_remove"), 22., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(store) = this.store_of(&root, cx) {
                            let _ = cosmo_core::work_items::remove(&store, &wt, &url);
                        }
                        this.refresh(cx);
                        cx.notify();
                    }))),
            );
        }
        if list.is_empty() {
            body = body.child(div().text_size(px(13.)).text_color(p.fg3).child(t("side.links_none")));
        }
        body = body.child(div().pt(px(8.)).child(text_field(&input, focused, cx)));
        let footer = row()
            .gap(px(8.))
            .child(btn("links-done", t("common.close"), Btn::Ghost, false, cx).on_click(cx.listener(|this, _, _, cx| {
                this.links = None;
                cx.notify();
            })))
            .child(btn("links-add", t("side.link_add"), Btn::Primary, false, cx).on_click(cx.listener(|this, _, _, cx| this.add_link(cx))))
            .into_any_element();
        Some(self.sheet("links", t("side.links_title"), body.into_any_element(), footer, |this, cx| {
            this.links = None;
            cx.notify();
        }, window, cx))
    }

    fn add_link(&mut self, cx: &mut Context<Self>) {
        let Some((root, wt, input)) = self.links.clone() else { return };
        let urls: Vec<String> = input.read(cx).value().split_whitespace().map(str::to_string).collect();
        if urls.is_empty() {
            return;
        }
        if let Some(store) = self.store_of(&root, cx) {
            match cosmo_core::work_items::add(&store, &wt, &urls) {
                Ok(0) => self.toast(t("side.link_bad"), true, cx),
                Ok(_) => {}
                Err(e) => self.toast(format!("{e:#}"), true, cx),
            }
        }
        self.refresh(cx);
        cx.notify();
    }

    fn open_links(&mut self, root: PathBuf, wt: PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        self.close_menus();
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(t("side.link_placeholder")));
        let sub = cx.subscribe_in(&input, window, |this, input, ev: &InputEvent, window, cx| {
            if matches!(ev, InputEvent::PressEnter { .. }) {
                this.add_link(cx);
                input.update(cx, |s, cx| s.set_value("", window, cx));
            }
        });
        self._subs.push(sub);
        input.update(cx, |s, cx| s.focus(window, cx));
        self.links = Some((root, wt, input));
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

    fn toast(&mut self, text: String, error: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.toast(text, error);
            cx.notify();
        });
    }

    /// Refresh when a workspace opened or closed, or its worktrees, git or
    /// run list moved.
    fn maybe_refresh(&mut self, cx: &mut Context<Self>) {
        let key: Vec<(PathBuf, u64, u64, usize)> =
            self.state.read(cx).open_list().iter().map(|w| (w.root().to_path_buf(), w.ws.events.get(Domain::Worktrees), w.ws.events.get(Domain::Git), w.runs.len())).collect();
        if key != self.seen_rev {
            self.seen_rev = key;
            self.refresh(cx);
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

    fn meta_of(&self, root: &Path) -> MetaFile {
        self.meta.get(root).cloned().unwrap_or_default()
    }

    fn go(&mut self, place: Place, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            s.place = place;
            cx.notify();
        });
    }

    fn close_menus(&mut self) {
        self.wt_menu = None;
        self.sub = None;
        self.run_menu = None;
        self.ws_menu = None;
        self.filter_menu = false;
        self.add_menu = false;
    }

    /// Bring a workspace to the front, then do `f` there.
    fn in_ws(&mut self, root: &Path, cx: &mut Context<Self>, f: impl FnOnce(&mut AppState)) {
        self.close_menus();
        self.state.update(cx, |s, cx| {
            s.activate(root);
            f(s);
            cx.notify();
        });
    }

    fn open_shell(&mut self, root: &Path, cwd: Option<PathBuf>, cx: &mut Context<Self>) {
        self.in_ws(root, cx, |s| {
            s.open_shell(cwd);
        });
    }

    fn select_shell(&mut self, root: &Path, id: String, cx: &mut Context<Self>) {
        self.in_ws(root, cx, |s| {
            s.selected_shell = Some(id);
            s.place = Place::Terminal;
        });
    }

    fn select_run(&mut self, root: &Path, id: String, cx: &mut Context<Self>) {
        self.in_ws(root, cx, |s| {
            s.selected_run = Some(id);
            s.place = Place::Agents;
        });
    }

    /// Fold or unfold a group; its rows slide closed or open (not with
    /// Reduce motion), then the folded ones are no longer drawn. Remembered.
    fn toggle(&mut self, key: String, cx: &mut Context<Self>) {
        let open = self.folded.remove(&key);
        if !open {
            self.folded.insert(key.clone());
        }
        self.fold_anim.retain(|_, a| a.at.elapsed() < Duration::from_millis(FOLD_MS * 2));
        if !cx.reduce_motion() {
            self.fold_n += 1;
            self.fold_anim.insert(key, FoldAnim { open, at: Instant::now(), n: self.fold_n });
            // Draw once more after it ended: closed rows go.
            cx.spawn(async move |this, cx| {
                cx.background_executor().timer(Duration::from_millis(FOLD_MS + 40)).await;
                let _ = this.update(cx, |_, cx| cx.notify());
            })
            .detach();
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

    /// The fold of `key` that is playing now, if any.
    fn folding(&self, key: &str) -> Option<&FoldAnim> {
        self.fold_anim.get(key).filter(|a| a.at.elapsed() < Duration::from_millis(FOLD_MS + 40))
    }

    /// The rows under a fold (`rows` of them, `ROW_H` each): drawn as they
    /// are while open; while unfolding they grow from nothing and fade in,
    /// while folding they shrink and fade out; folded, nothing.
    fn fold_body(&self, key: &str, folded: bool, rows: usize, body: Div) -> Option<AnyElement> {
        let Some(a) = self.folding(key) else {
            return (!folded).then(|| body.into_any_element());
        };
        if rows == 0 || a.open == folded {
            return (!folded).then(|| body.into_any_element());
        }
        let h = rows as f32 * ROW_H;
        let open = a.open;
        let id = ElementId::NamedInteger(SharedString::from(format!("fold-{key}")), a.n);
        Some(
            body.with_animation(id, motion::animation(FOLD_MS), move |d, v| {
                let k = if open { v } else { 1. - v };
                if open && v >= 1. { d } else { d.overflow_hidden().max_h(px(h * k)).opacity(k.clamp(0., 1.)) }
            })
            .into_any_element(),
        )
    }

    /// The fold chevron: right when folded, turned down when open; it turns
    /// with the rows while a fold plays.
    fn chevron(&self, key: &str, folded: bool, cx: &App) -> AnyElement {
        let p = pal(cx);
        let quarter = std::f32::consts::FRAC_PI_2;
        let icon = ico(IconName::ChevronRight, 12., p.fg4);
        match self.folding(key) {
            Some(a) if a.open != folded => {
                let open = a.open;
                let id = ElementId::NamedInteger(SharedString::from(format!("chev-{key}")), a.n);
                icon.with_animation(id, motion::animation(FOLD_MS), move |i, v| i.rotate(radians(quarter * if open { v } else { 1. - v }))).into_any_element()
            }
            _ => icon.rotate(radians(if folded { 0. } else { quarter })).into_any_element(),
        }
    }

    fn store_of(&self, root: &Path, cx: &App) -> Option<cosmo_core::store::Store> {
        self.state.read(cx).open_list().iter().find(|w| same_path(w.root(), root)).map(|w| w.ws.store.clone())
    }

    // ---- deleting ---------------------------------------------------------------

    /// "Remove worktree" from its menu (or Ctrl+Shift+Backspace): look at
    /// what deleting it (and, `with_children`, its descendants) would lose,
    /// off the UI thread, then ask.
    fn ask_delete(&mut self, root: PathBuf, wts: Vec<WorktreeInfo>, with_children: bool, cx: &mut Context<Self>) {
        self.close_menus();
        let wts: Vec<WorktreeInfo> = wts.into_iter().filter(|w| !w.is_main).collect();
        if wts.is_empty() {
            return;
        }
        let Some(store) = self.store_of(&root, cx) else { return };
        let job = blocking(cx, move || {
            let items: Vec<(WorktreeInfo, Removal)> = wts.into_iter().map(|w| {
                let r = worktrees::inspect_removal(&w.path);
                (w, r)
            }).collect();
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
        let Some(wt) = self.worktrees(&root).into_iter().find(|w| same_path(&w.path, &path)) else { return };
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
        self.selected.clear();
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
                let force = !removal.dirty.is_empty();
                match worktrees::remove(&root, &wt.path, &cfg, force, true) {
                    Ok(r) => {
                        done += 1;
                        let _ = worktree_meta::forget(&store, &wt.path);
                        kept.extend(r.branch_kept);
                    }
                    Err(e) => {
                        // Refused although it looked clean (changes came in since):
                        // ask again, now offering Force delete (failure → Force delete).
                        refused |= !force && wt.path.exists() && !worktrees::inspect_removal(&wt.path).dirty.is_empty();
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
                // A toast offers Review N Branches for what git kept.
                if !kept.is_empty() {
                    this.kept = Some(KeptReview { root: root.clone(), branches: kept, chosen: HashSet::new(), open: false });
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
        if ask.archive {
            body.push(t("wt.del_archive"));
        }
        let title = if several { tf("side.del_many_title", &[("n", &ask.items.len().to_string())]) } else { tf("wt.del_title", &[("name", &names[0])]) };
        confirm_dialog(
            // Uncommitted changes go too: the button says so ("Force delete").
            Confirm { title, body: body.join(" "), action: if dirty.is_empty() { t("wt.del_action") } else { t("wt.force_delete") }, danger: true },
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

    /// A modal sheet over the window with a custom body (Review branches,
    /// Non-Cosmo worktrees).
    #[allow(clippy::too_many_arguments)]
    fn sheet(&self, id: &'static str, title: String, body: AnyElement, footer: AnyElement, close: impl Fn(&mut Self, &mut Context<Self>) + 'static, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        crate::ui::webview::note_cover();
        let p = pal(cx);
        let size = window.viewport_size();
        let close = std::rc::Rc::new(close);
        let (c1, c2) = (close.clone(), close);
        deferred(
            anchored().position(point(px(0.), px(0.))).child(motion::fade_in(
                div()
                    .w(size.width)
                    .h(size.height)
                    .bg(p.scrim)
                    .flex()
                    .flex_col()
                    .items_center()
                    .occlude()
                    .child(div().id(SharedString::from(format!("{id}-scrim"))).absolute().inset_0().on_click(cx.listener(move |this, _, _, cx| c1(this, cx))))
                    .child(
                        modal(cx)
                            .id(id)
                            .mt(px(120.))
                            .w(px(480.))
                            .child(modal_header(title, None, None, icon_button_sized(SharedString::from(format!("{id}-x")), IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(move |this, _, _, cx| c2(this, cx))), cx))
                            .child(div().id(SharedString::from(format!("{id}-body"))).max_h(px(360.)).overflow_y_scroll().px(px(20.)).py(px(12.)).child(body))
                            .child(modal_footer(div(), footer, cx)),
                    ),
                "sheet",
                motion::BASE,
            )),
        )
        .with_priority(3)
        .into_any_element()
    }

    /// Review N Branches: the branches git kept (unmerged commits);
    /// the chosen ones are force-deleted, the rest stay.
    fn kept_dialog(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let k = self.kept.as_ref().filter(|k| k.open)?;
        let p = pal(cx);
        let mut body = col().gap(px(2.)).child(div().pb(px(8.)).text_size(px(13.)).text_color(p.fg2).child(t("side.kept_body")));
        for (i, b) in k.branches.iter().enumerate() {
            let on = k.chosen.contains(b);
            let b2 = b.clone();
            body = body.child(
                hit(("kept", i))
                    .h(px(30.))
                    .px(px(8.))
                    .flex()
                    .items_center()
                    .gap(px(10.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .hover(|s| s.bg(p.hover))
                    .child(ico(if on { IconName::SquareCheck } else { IconName::Square }, 14., if on { p.accent_text } else { p.fg3 }))
                    .child(ico(IconName::GitBranch, 13., p.fg3))
                    .child(div().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg).child(b.clone()))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Some(k) = this.kept.as_mut()
                            && !k.chosen.remove(&b2)
                        {
                            k.chosen.insert(b2.clone());
                        }
                        cx.notify();
                    })),
            );
        }
        let n = k.chosen.len();
        let footer = row()
            .gap(px(8.))
            .child(btn("kept-keep", t("side.kept_keep"), Btn::Ghost, false, cx).on_click(cx.listener(|this, _, _, cx| {
                this.kept = None;
                cx.notify();
            })))
            .child(btn("kept-delete", tf("side.kept_delete", &[("n", &n.to_string())]), Btn::Danger, false, cx).on_click(cx.listener(|this, _, _, cx| this.delete_kept(cx))))
            .into_any_element();
        Some(self.sheet("kept-review", tf("side.kept_title", &[("n", &k.branches.len().to_string())]), body.into_any_element(), footer, |this, cx| {
            if let Some(k) = this.kept.as_mut() {
                k.open = false;
            }
            cx.notify();
        }, window, cx))
    }

    fn delete_kept(&mut self, cx: &mut Context<Self>) {
        let Some(k) = self.kept.take() else { return };
        let chosen: Vec<String> = k.branches.iter().filter(|b| k.chosen.contains(*b)).cloned().collect();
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

    /// The worktrees of a workspace in tree order (main, pinned, the rest;
    /// children under their parent), with how many external ones are hidden.
    fn nodes(&self, w: &WsRow, cx: &App) -> (Vec<Node>, Vec<WorktreeInfo>) {
        let all = self.worktrees(&w.root);
        let meta = self.meta_of(&w.root);
        let prefs = self.prefs(cx);
        let query = if self.filtering { self.filter.read(cx).value().trim().to_lowercase() } else { String::new() };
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

    // ---- rows -----------------------------------------------------------------

    fn base_row(id: impl Into<ElementId>, indent: f32, selected: bool, cx: &App) -> Stateful<Div> {
        let p = pal(cx);
        hit(id)
            .h(px(28.))
            .flex_none()
            .flex()
            .flex_row()
            .items_center()
            .gap(px(8.))
            .pl(px(indent))
            .pr(px(8.))
            .rounded(px(6.))
            .whitespace_nowrap()
            .cursor_pointer()
            .text_size(px(13.))
            .text_color(p.fg2)
            .when(selected, |d| d.bg(p.lift).shadow(p.lift_shadow()).text_color(p.fg))
            .when(!selected, |d| d.hover(|s| s.bg(p.hover)))
    }

    /// A row as drawn: the selected one's highlight fades in when it becomes selected.
    fn selection(row: Stateful<Div>, key: &str, selected: bool, cx: &App) -> AnyElement {
        if !selected {
            return row.into_any_element();
        }
        let p = pal(cx);
        motion::select_in(row, SharedString::from(format!("sel-{key}")), p.lift, p.lift_shadow()).into_any_element()
    }

    /// Start an inline rename with `text` selected.
    fn start_rename(&mut self, target: RenameTarget, text: String, window: &mut Window, cx: &mut Context<Self>) {
        self.close_menus();
        let input = cx.new(|cx| InputState::new(window, cx).default_value(text));
        let sub = cx.subscribe_in(&input, window, |this, input, ev: &InputEvent, _, cx| match ev {
            InputEvent::PressEnter { .. } => this.commit_rename(cx),
            // Leaving the field keeps the name, unless the focus came
            // straight back (a shortcode suggestion was picked).
            InputEvent::Blur => {
                let input = input.clone();
                cx.spawn(async move |this, cx| {
                    cx.background_executor().timer(Duration::from_millis(200)).await;
                    let _ = this.update(cx, |this, cx| {
                        let same = this.rename.as_ref().is_some_and(|(_, i)| *i == input);
                        if same && !this.refocus {
                            this.commit_rename(cx);
                        }
                        this.refocus = false;
                    });
                })
                .detach();
            }
            InputEvent::Change => cx.notify(),
            _ => {}
        });
        input.update(cx, |s, cx| {
            s.focus(window, cx);
            s.select_all(window, cx);
        });
        self._subs.push(sub);
        self.rename = Some((target, input));
        cx.notify();
    }

    fn commit_rename(&mut self, cx: &mut Context<Self>) {
        let Some((target, input)) = self.rename.take() else { return };
        let text = wtc::expand_shortcodes(input.read(cx).value().trim());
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
        cx.notify();
    }

    /// The inline rename field for `target`, with `:shortcode` suggestions.
    fn rename_field(&self, target: &RenameTarget, indent: f32, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (t2, input) = self.rename.as_ref()?;
        if t2 != target {
            return None;
        }
        let p = pal(cx);
        let value = input.read(cx).value().to_string();
        let suggestions = wtc::typing_shortcode(&value).map(|q| wtc::shortcode_matches(q, 6)).unwrap_or_default();
        let mut out = col().child(
            row()
                .h(px(28.))
                .pl(px(indent))
                .pr(px(4.))
                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, _, cx| {
                    if ev.keystroke.key == "escape" {
                        this.rename = None;
                        cx.notify();
                    }
                }))
                .child(div().flex_1().child(text_field(input, true, cx).h(px(26.)))),
        );
        if !suggestions.is_empty() {
            let items: Vec<AnyElement> = suggestions
                .into_iter()
                .enumerate()
                .map(|(i, (code, emoji))| {
                    let (code, emoji) = (code.to_string(), emoji.to_string());
                    menu_row(("sc", i), Some(div().w(px(18.)).child(emoji.clone()).into_any_element()), format!(":{code}:"), None, false, cx)
                        .h(px(26.))
                        .on_mouse_down(MouseButton::Left, cx.listener(|this, _, _, _| this.refocus = true))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            if let Some((_, input)) = this.rename.as_ref() {
                                let v = input.read(cx).value().to_string();
                                let cut = v.rfind(':').unwrap_or(v.len());
                                let next = format!("{}{}", &v[..cut], emoji);
                                input.update(cx, |s, cx| {
                                    s.set_value(next, window, cx);
                                    s.focus(window, cx);
                                });
                            }
                            cx.notify();
                        }))
                        .into_any_element()
                })
                .collect();
            // Inline under the field (shortcode popover).
            out = out.child(col().ml(px(indent)).mr(px(4.)).py(px(2.)).rounded(px(8.)).bg(p.raised).shadow(p.pop_shadow()).children(items));
        }
        Some(out.into_any_element())
    }

    fn run_name(&self, r: &RunInfo, cx: &App) -> String {
        self.prefs(cx).run_names.get(&r.id).cloned().unwrap_or_else(|| r.title.clone())
    }

    fn agent_row(&self, root: &Path, r: &RunInfo, indent: f32, selected: bool, cx: &mut Context<Self>) -> AnyElement {
        if let Some(f) = self.rename_field(&RenameTarget::Agent(r.id.clone()), indent, cx) {
            return f;
        }
        let p = pal(cx);
        let status = Status::of_run(r);
        let id = r.id.clone();
        let root = root.to_path_buf();
        let glyph = if let Some(crew) = r.crew_id.as_deref().filter(|_| r.parent.is_none()) { crew_glyph(crate::ui::crew_badge(crew), 16., cx) } else { agent_glyph(r.agent, 16., cx) };
        let meta = if r.state.is_live() { ago(r.started) } else { r.ended.map(ago).unwrap_or_default() };
        let pinned = self.prefs(cx).pinned_runs.contains(&r.id);
        let symbols = self.prefs(cx).status_symbols;
        let (root2, id2) = (root.clone(), id.clone());
        let row = Self::base_row(SharedString::from(format!("run-{}", r.id)), indent, selected, cx)
            .child(if symbols { status_symbol(status, cx).into_any_element() } else { status_dot(status, cx).into_any_element() })
            .child(div().flex_1().min_w_0().truncate().when(selected, |d| d.font_weight(FontWeight::MEDIUM)).child(self.run_name(r, cx)))
            .when(pinned, |d| d.child(ico(IconName::Pin, 11., p.fg3)))
            .when(!meta.is_empty(), |d| d.child(div().flex_none().text_size(px(12.)).text_color(p.fg3).child(meta)))
            .child(div().flex_none().size(px(16.)).flex().items_center().justify_center().child(glyph))
            .on_click(cx.listener(move |this, _, _, cx| this.select_run(&root, id.clone(), cx)))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, _, _, cx| {
                    this.close_menus();
                    this.run_menu = Some((root2.clone(), id2.clone()));
                    cx.notify();
                }),
            )
            .map(|d| Self::selection(d, &format!("run-{}", r.id), selected, cx));
        let menu_open = self.run_menu.as_ref().is_some_and(|(_, m)| m == &r.id);
        if menu_open { col().child(row).child(self.run_menu(r, cx)).into_any_element() } else { row }
    }

    /// An agent's right-click menu: Open, Rename, Pin, Stop (while it
    /// runs), Remove agent (asks first, in the app's own dialog).
    fn run_menu(&self, r: &RunInfo, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some((root, _)) = self.run_menu.clone() else { return div().into_any_element() };
        let (r1, r2, r3) = (root.clone(), root.clone(), root);
        let (id1, id2, id3, id4, id5) = (r.id.clone(), r.id.clone(), r.id.clone(), r.id.clone(), r.id.clone());
        let pinned = self.prefs(cx).pinned_runs.contains(&r.id);
        let name = self.run_name(r, cx);
        let mut items = vec![
            menu_row("run-m-open", Some(ico(IconName::MessageSquare, 14., p.fg3).into_any_element()), t("sidebar.open_session"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| this.select_run(&r1, id1.clone(), cx)))
                .into_any_element(),
            menu_row("run-m-rename", Some(ico(IconName::Pencil, 14., p.fg3).into_any_element()), t("side.rename"), None, false, cx)
                .on_click(cx.listener(move |this, _, window, cx| this.start_rename(RenameTarget::Agent(id4.clone()), name.clone(), window, cx)))
                .into_any_element(),
            menu_row("run-m-pin", Some(ico(if pinned { IconName::PinOff } else { IconName::Pin }, 14., p.fg3).into_any_element()), t(if pinned { "side.unpin" } else { "side.pin" }), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.close_menus();
                    let id = id5.clone();
                    this.set_prefs(cx, |p| {
                        if !p.pinned_runs.contains(&id) {
                            p.pinned_runs.push(id);
                        } else {
                            p.pinned_runs.retain(|x| *x != id);
                        }
                    });
                }))
                .into_any_element(),
        ];
        if r.state.is_live() {
            items.push(
                menu_row("run-m-stop", Some(ico(IconName::Square, 14., p.fg3).into_any_element()), t("agents.stop"), None, false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id2.clone();
                        this.in_ws(&r2, cx, |s| {
                            if let Some(o) = s.orch.as_mut() {
                                o.stop(&id);
                            }
                            s.changed();
                        });
                    }))
                    .into_any_element(),
            );
        }
        // Plugin actions offered for agents.
        let plugin_actions = crate::plugin_host::menu_actions(cosmo_core::plugins::ActionContext::Agent, cx);
        if !plugin_actions.is_empty() {
            items.push(menu_sep(cx));
            for (i, (action, title)) in plugin_actions.into_iter().enumerate().take(12) {
                let (root, run) = (self.run_menu.clone().map(|m| m.0).unwrap_or_default(), r.id.clone());
                items.push(
                    menu_row(("run-m-plugin", i), Some(ico(IconName::Puzzle, 14., p.fg3).into_any_element()), title, None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.run_menu = None;
                            crate::plugin_host::invoke_for_run(&this.state, &root, &run, &action, cx);
                            cx.notify();
                        }))
                        .into_any_element(),
                );
            }
        }
        items.push(menu_sep(cx));
        items.push(
            menu_row("run-m-remove", Some(ico(IconName::Trash, 14., p.st_err).into_any_element()), t("remove.action"), None, false, cx)
                .text_color(p.st_err)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.run_menu = None;
                    let (root, id) = (r3.clone(), id3.clone());
                    this.state.update(cx, |s, cx| {
                        s.request(UiRequest::RemoveRun(root, id));
                        cx.notify();
                    });
                }))
                .into_any_element(),
        );
        menu(
            items,
            cx.listener(|this, _, _, cx| {
                this.run_menu = None;
                cx.notify();
            }),
            cx,
        )
        .into_any_element()
    }

    /// A plain terminal: its own icon, the name, a close button.
    fn shell_row(&self, w: &WsRow, sh: &ShellRow, indent: f32, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let s = self.state.read(cx);
        let selected = w.active && s.selected_shell.as_deref() == Some(sh.id.as_str()) && s.place == Place::Terminal;
        let (id, id2) = (sh.id.clone(), sh.id.clone());
        let (root, root2) = (w.root.clone(), w.root.clone());
        let symbols = self.prefs(cx).status_symbols;
        Self::base_row(SharedString::from(format!("shell-{}", sh.id)), indent, selected, cx)
            .map(|d| match &sh.agent {
                // A hand-started agent: its state first, as a session's row.
                Some((_, _, status)) => d.child(if symbols { status_symbol(*status, cx).into_any_element() } else { status_dot(*status, cx).into_any_element() }),
                None => d.child(ico(IconName::SquareTerminal, 14., if sh.failed { p.st_err } else { p.fg3 })),
            })
            .child(div().flex_1().min_w_0().truncate().when(selected, |d| d.font_weight(FontWeight::MEDIUM)).child(sh.name.clone()))
            .when_some(sh.agent.as_ref(), |d, (label, kind, _)| {
                let name = kind.map(|k| k.label().to_string()).unwrap_or_else(|| label.clone());
                d.child(div().flex_none().text_size(px(11.)).text_color(p.fg3).child(name))
            })
            .child(icon_button_sized(SharedString::from(format!("shell-close-{}", sh.id)), IconName::X, t("term.close"), 20., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                let id = id2.clone();
                this.in_ws(&root2, cx, |s| s.close_shell(&id));
            })))
            .on_click(cx.listener(move |this, _, _, cx| this.select_shell(&root, id.clone(), cx)))
            .map(|d| Self::selection(d, &format!("shell-{}", sh.id), selected, cx))
    }

    /// A click on a worktree row: Ctrl/Cmd adds it to the selection, Shift
    /// selects the range from the anchor (multi-select); a plain
    /// click clears the selection and folds or unfolds it.
    fn click_worktree(&mut self, root: &Path, path: &Path, fold_key: String, ev: &ClickEvent, cx: &mut Context<Self>) {
        let me = (root.to_path_buf(), path.to_path_buf());
        let m = ev.modifiers();
        if m.secondary(cx) {
            if let Some(i) = self.selected.iter().position(|x| *x == me) {
                self.selected.remove(i);
            } else {
                // The first Ctrl-click also keeps the anchor row selected.
                if self.selected.is_empty()
                    && let Some(a) = self.anchor.clone().filter(|a| a.0 == me.0 && *a != me)
                {
                    self.selected.push(a);
                }
                self.selected.push(me.clone());
            }
            self.anchor = Some(me);
            cx.notify();
            return;
        }
        if m.shift {
            let order = self.shown_wts.borrow().clone();
            let anchor = self.anchor.clone().filter(|a| a.0 == me.0).unwrap_or_else(|| me.clone());
            let (a, b) = (order.iter().position(|x| *x == anchor), order.iter().position(|x| *x == me));
            if let (Some(a), Some(b)) = (a, b) {
                let (lo, hi) = (a.min(b), a.max(b));
                self.selected = order[lo..=hi].iter().filter(|x| x.0 == me.0).cloned().collect();
            }
            cx.notify();
            return;
        }
        self.selected.clear();
        self.anchor = Some(me);
        // The last focus time is kept (the jump palette's order).
        let (root, path) = (root.to_path_buf(), path.to_path_buf());
        self.edit_meta(&root, &path, cx, |m| m.focused_at = worktree_meta::now());
        self.toggle(fold_key, cx);
    }

    /// A worktree and, unless folded, its agents and terminals; with the
    /// number of tree rows it takes.
    fn worktree_row(&self, w: &WsRow, node: &Node, runs: &[&RunInfo], shells: &[&ShellRow], cx: &mut Context<Self>) -> (AnyElement, usize) {
        let p = pal(cx);
        let wt = &node.wt;
        let indent = 20. + node.depth as f32 * 14.;
        let key = wt.path.to_string_lossy().to_string();
        let fold_key = format!("{}|{key}", w.root.display());
        let folded = self.folded.contains(&fold_key);
        if let Some(f) = self.rename_field(&RenameTarget::Worktree(w.root.clone(), wt.path.clone()), indent, cx) {
            return (f, 1);
        }
        let agg = runs.iter().map(|r| Status::of_run(r)).chain(shells.iter().filter_map(|t| t.agent.as_ref().map(|a| a.2))).max_by_key(|s| s.urgency());
        let st = wt.status.clone().unwrap_or_default();
        let mut ab = Vec::new();
        if st.ahead > 0 && !wt.is_main {
            ab.push(format!("\u{2191}{}", st.ahead));
        }
        if st.behind > 0 && !wt.is_main {
            ab.push(format!("\u{2193}{}", st.behind));
        }
        let branch = wt.branch.clone().unwrap_or_else(|| wt.head.chars().take(7).collect());
        let name = worktree_meta::display_name(&node.meta, wt.branch.as_deref(), &wt.path);
        let me = (w.root.clone(), wt.path.clone());
        let multi = self.selected.contains(&me);
        let menu_open = self.wt_menu.as_ref().is_some_and(|(r, p)| r == &w.root && p == &wt.path);
        let m = &node.meta;
        let symbols = self.prefs(cx).status_symbols;
        let (k2, root2, path2, root3, path3, name2) = (fold_key.clone(), w.root.clone(), wt.path.clone(), w.root.clone(), wt.path.clone(), name.clone());
        let (hover_me, hover_me2) = (me.clone(), me.clone());
        let kids_key = format!("kids|{}|{}", w.root.display(), worktree_meta::key(&wt.path));
        let kids_folded = self.folded.contains(&kids_key);
        let unread = runs.iter().any(|r| r.unseen);
        let card = self.card_pr(&w.root, wt.branch.as_deref());
        let links = self.refs.get(&w.root).and_then(|m| m.get(&worktree_meta::key(&wt.path))).cloned().unwrap_or_default();
        // Card style: PR focused cards draw the pull request in a
        // second line (the status lane); Minimal cards stay one line.
        let pr_focused = self.prefs(cx).card_style == side_prefs::CardStyle::PrFocused;
        let line = Self::base_row(SharedString::from(format!("wt-{key}")), indent, false, cx)
            .when(multi, |d| d.bg(p.sel))
            .child(ico(if wt.is_main { IconName::GitBranch } else if node.depth > 0 { IconName::CornerDownRight } else { IconName::GitBranch }, 14., p.fg3))
            .child(
                div()
                    .flex_shrink_1()
                    .min_w(px(24.))
                    .truncate()
                    .text_color(p.fg)
                    // A worktree whose agent finished out of sight is bold.
                    .when(unread, |d| d.font_weight(FontWeight::SEMIBOLD))
                    .child(name.clone()),
            )
            .when(name != branch, |d| d.child(div().flex_shrink(2.).min_w_0().truncate().text_size(px(11.)).text_color(p.fg3).child(branch.clone())))
            .child(div().flex_1())
            .when(m.pinned, |d| d.child(ico(IconName::Pin, 11., p.fg3)))
            .when(m.muted, |d| d.child(ico(IconName::BellOff, 11., p.fg3)))
            .when_some(m.pr.or(card.as_ref().map(|c| c.number)).filter(|_| !pr_focused), |d, n| d.child(div().flex_none().text_size(px(11.)).text_color(p.fg3).child(format!("#{n}"))))
            // Red chip for failing checks.
            .when(!pr_focused && card.as_ref().is_some_and(|c| c.failed > 0), |d| {
                let n = card.as_ref().map(|c| c.failed).unwrap_or(0);
                d.child(row().flex_none().gap(px(2.)).px(px(4.)).h(px(16.)).rounded(px(8.)).bg(crate::theme::alpha(p.st_err, 0.15)).text_size(px(10.)).text_color(p.st_err).child(ico(IconName::X, 9., p.st_err)).child(n.to_string()))
            })
            .when(node.kids > 0, |d| {
                let k = kids_key.clone();
                d.child(
                    hit(SharedString::from(format!("kids-{key}")))
                        .flex_none()
                        .px(px(5.))
                        .h(px(16.))
                        .flex()
                        .items_center()
                        .rounded(px(8.))
                        .bg(p.hover)
                        .text_size(px(10.))
                        .text_color(p.fg2)
                        .child(tf(
                            match (kids_folded, node.kids) {
                                (true, _) => "side.children_folded",
                                (false, 1) => "side.child_one",
                                _ => "side.children",
                            },
                            &[("n", &node.kids.to_string())],
                        ))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.toggle(k.clone(), cx);
                        })),
                )
            })
            .when(st.dirty > 0, |d| d.child(dot(p.fg3, 6.)))
            .when(!ab.is_empty(), |d| d.child(div().flex_none().font_family(crate::fonts::MONO).text_size(px(11.)).font_weight(FontWeight::MEDIUM).text_color(p.fg3).child(ab.join(" "))))
            .when((folded || runs.is_empty()) && agg.is_some(), |d| {
                let s = agg.unwrap_or(Status::Idle);
                d.child(if symbols { status_symbol(s, cx).into_any_element() } else { status_dot(s, cx).into_any_element() })
            })
            .on_hover(cx.listener(move |this, h: &bool, _, cx| {
                if *h {
                    this.hovered = Some(hover_me.clone());
                } else if this.hovered.as_ref() == Some(&hover_me2) {
                    this.hovered = None;
                }
                let _ = cx;
            }))
            .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                // Double-click on the name renames inline.
                if ev.click_count() > 1 {
                    this.start_rename(RenameTarget::Worktree(root3.clone(), path3.clone()), name2.clone(), window, cx);
                    return;
                }
                this.click_worktree(&root3, &path3, k2.clone(), ev, cx);
            }))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                    let me = (root2.clone(), path2.clone());
                    this.menu_pos = ev.position;
                    // A right-click outside the selection acts on that row only.
                    if !this.selected.contains(&me) {
                        this.selected.clear();
                    }
                    this.close_menus();
                    this.wt_menu = Some(me);
                    cx.notify();
                }),
            );
        self.shown_wts.borrow_mut().push(me);
        let mut out = col().gap(px(1.)).child(line);
        let mut extra = 0;
        // The checkpoint comment and card status (worktree card).
        let pr_chip = card.as_ref().filter(|_| pr_focused).map(|c| pr_card_chip(c, cx));
        let pr_only = m.pr.filter(|_| pr_focused && card.is_none());
        if pr_focused && (!m.comment.is_empty() || m.status.is_some() || !links.is_empty() || pr_chip.is_some() || pr_only.is_some()) {
            let first = m.comment.lines().next().unwrap_or_default().to_string();
            let chips: Vec<AnyElement> = links
                .iter()
                .take(3)
                .enumerate()
                .map(|(i, r)| {
                    let url = r.url.clone();
                    let short = r.key.rsplit('/').next().unwrap_or(&r.key).to_string();
                    hit(SharedString::from(format!("wlink-{key}-{i}")))
                        .flex_none()
                        .px(px(4.))
                        .rounded(px(4.))
                        .bg(p.hover)
                        .cursor_pointer()
                        .child(short)
                        .on_click(move |_, _, cx| {
                            cx.stop_propagation();
                            cx.open_url(&url)
                        })
                        .into_any_element()
                })
                .collect();
            out = out.child(
                row()
                    .h(px(18.))
                    .pl(px(indent + 22.))
                    .pr(px(8.))
                    .gap(px(6.))
                    .text_size(px(11.))
                    .text_color(p.fg3)
                    .when_some(m.status.clone(), |d, s| d.child(status_chip(&s, cx)))
                    .children(pr_chip)
                    .when_some(pr_only, |d, n| d.child(div().flex_none().child(format!("#{n}"))))
                    .children(chips)
                    .child(div().flex_1().min_w_0().truncate().child(first)),
            );
            extra = 1;
        }
        if menu_open {
            out = out.child(if self.selected.len() > 1 && multi { self.bulk_menu(&w.root, cx) } else { self.worktree_menu(&w.root, node, cx) });
        }
        let mut body = col().gap(px(1.));
        let mut rows = 0;
        if !folded || self.folding(&fold_key).is_some() {
            let agents = self.run_rows(w, runs, indent + 22., cx);
            rows += agents.len();
            body = body.children(agents);
            for sh in shells {
                body = body.child(self.shell_row(w, sh, indent + 22., cx));
                rows += 1;
            }
        }
        let shown = if folded { 0 } else { rows };
        let out = out.children(self.fold_body(&fold_key, folded, rows, body));
        (out.into_any_element(), 1 + extra + shown)
    }

    /// Agents (crew members under their leader), selected only in the
    /// workspace on screen; pinned ones first, then as started or (priority
    /// sort) the most urgent first.
    fn run_rows(&self, w: &WsRow, runs: &[&RunInfo], indent: f32, cx: &mut Context<Self>) -> Vec<AnyElement> {
        let s = self.state.read(cx);
        let selected = s.selected_run.clone().filter(|_| w.active);
        let on_agents = matches!(s.place, Place::Agents);
        let prefs = self.prefs(cx);
        let pinned = prefs.pinned_runs.clone();
        let priority = prefs.agent_sort == AgentSort::Priority;
        let mut top: Vec<&RunInfo> = runs.iter().copied().filter(|r| r.parent.is_none()).collect();
        top.sort_by_key(|r| (!pinned.contains(&r.id), if priority { std::cmp::Reverse(Status::of_run(r).urgency()) } else { std::cmp::Reverse(0) }));
        let mut out = vec![];
        let mut shown = self.shown.borrow_mut();
        for r in top {
            out.push(self.agent_row(&w.root, r, indent, selected.as_deref() == Some(&r.id) && on_agents, cx));
            shown.push((w.root.clone(), r.id.clone()));
            for m in runs.iter().filter(|m| m.parent.as_deref() == Some(&r.id)) {
                out.push(self.agent_row(&w.root, m, indent + 14., selected.as_deref() == Some(&m.id), cx));
                shown.push((w.root.clone(), m.id.clone()));
            }
        }
        out
    }

    /// A menu row that opens a submenu.
    fn sub_row(&self, id: &'static str, icon: IconName, label: String, sub: Sub, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        menu_row(id, Some(ico(icon, 14., p.fg3).into_any_element()), label, Some(ico(IconName::ChevronRight, 12., p.fg3).into_any_element()), false, cx)
            .on_click(cx.listener(move |this, _, _, cx| {
                this.sub = Some(sub);
                cx.notify();
            }))
            .into_any_element()
    }

    fn back_row(&self, label: String, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        menu_row("wt-m-back", Some(ico(IconName::ChevronLeft, 14., p.fg3).into_any_element()), label, None, false, cx)
            .on_click(cx.listener(|this, _, _, cx| {
                this.sub = None;
                cx.notify();
            }))
            .into_any_element()
    }

    /// A worktree's menu (worktree context menu): Open in, reveal,
    /// copy name / path, rename, pin, mute, status, lineage, new session /
    /// terminal / task here, delete.
    fn worktree_menu(&self, root: &Path, node: &Node, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let wt = node.wt.clone();
        let m = node.meta.clone();
        let close = cx.listener(|this, _, _, cx| {
            this.wt_menu = None;
            this.sub = None;
            cx.notify();
        });
        let name = worktree_meta::display_name(&m, wt.branch.as_deref(), &wt.path);
        let items: Vec<AnyElement> = match self.sub {
            Some(Sub::OpenIn) => {
                let mut v = vec![self.back_row(t("side.open_in"), cx)];
                let allowed = self.prefs(cx).open_in.clone();
                for (i, e) in self.editors.iter().filter(|e| allowed.is_empty() || allowed.iter().any(|a| a == e.id)).enumerate() {
                    let (e, path) = (e.clone(), wt.path.clone());
                    v.push(
                        menu_row(("open-in", i), Some(ico(IconName::AppWindow, 14., p.fg3).into_any_element()), e.label, None, false, cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.close_menus();
                                if let Err(err) = cosmo_core::open_in::open_at(&e, &path) {
                                    this.toast(format!("{err:#}"), true, cx);
                                }
                                cx.notify();
                            }))
                            .into_any_element(),
                    );
                }
                if self.editors.is_empty() {
                    v.push(menu_label(t("side.no_editors"), cx));
                }
                let path = wt.path.clone();
                v.push(menu_sep(cx));
                v.push(
                    menu_row("wt-reveal", Some(ico(IconName::FolderOpen, 14., p.fg3).into_any_element()), t("side.reveal"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_menus();
                            crate::ui::system::reveal(&path, cx);
                            cx.notify();
                        }))
                        .into_any_element(),
                );
                v
            }
            Some(Sub::Status) => {
                let mut v = vec![self.back_row(t("side.status"), cx)];
                for (i, s) in worktree_meta::STATUSES.iter().enumerate() {
                    let (root, path, s2) = (root.to_path_buf(), wt.path.clone(), s.to_string());
                    v.push(
                        menu_row(("wt-status", i), Some(status_chip(s, cx).into_any_element()), status_label(s), None, m.status.as_deref() == Some(*s), cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.close_menus();
                                let s = s2.clone();
                                this.edit_meta(&root, &path, cx, |m| m.status = Some(s));
                            }))
                            .into_any_element(),
                    );
                }
                let (root, path) = (root.to_path_buf(), wt.path.clone());
                v.push(menu_sep(cx));
                v.push(
                    menu_row("wt-status-clear", None, t("side.status_clear"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_menus();
                            this.edit_meta(&root, &path, cx, |m| {
                                m.status = None;
                                m.comment.clear();
                            });
                        }))
                        .into_any_element(),
                );
                v
            }
            Some(Sub::Parent) => {
                let mut v = vec![self.back_row(t("side.set_parent"), cx)];
                let file = self.meta_of(root);
                for (i, other) in self.worktrees(root).into_iter().filter(|o| !same_path(&o.path, &wt.path)).enumerate() {
                    if file.would_cycle(&wt.path, &other.path) {
                        continue;
                    }
                    let on = m.parent.as_deref() == Some(worktree_meta::key(&other.path).as_str());
                    let label = worktree_meta::display_name(&file.get(&other.path), other.branch.as_deref(), &other.path);
                    let (root, path, parent) = (root.to_path_buf(), wt.path.clone(), worktree_meta::key(&other.path));
                    v.push(
                        menu_row(("wt-parent", i), Some(ico(IconName::GitBranch, 14., p.fg3).into_any_element()), label, None, on, cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.close_menus();
                                let k = parent.clone();
                                this.edit_meta(&root, &path, cx, |m| m.parent = Some(k));
                            }))
                            .into_any_element(),
                    );
                }
                let (root, path) = (root.to_path_buf(), wt.path.clone());
                v.push(menu_sep(cx));
                v.push(
                    menu_row("wt-parent-none", None, t("side.no_parent"), None, m.parent.is_none(), cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_menus();
                            this.edit_meta(&root, &path, cx, |m| m.parent = None);
                        }))
                        .into_any_element(),
                );
                v
            }
            // The workspace menu's own submenus never open here.
            None | Some(Sub::BadgeColor | Sub::SetupPolicy) => {
                let (here, here2, here3, here4) = (wt.path.clone(), wt.path.clone(), wt.path.clone(), wt.path.clone());
                let (r1, r2, r3, r4, r5, r6, r7, r8) = (root.to_path_buf(), root.to_path_buf(), root.to_path_buf(), root.to_path_buf(), root.to_path_buf(), root.to_path_buf(), root.to_path_buf(), root.to_path_buf());
                let (name2, path2) = (name.clone(), wt.path.clone());
                let mut v = vec![
                    self.sub_row("wt-open-in", IconName::SquareArrowOutUpRight, t("side.open_in"), Sub::OpenIn, cx),
                    menu_row("wt-copy-name", Some(ico(IconName::Copy, 14., p.fg3).into_any_element()), t("side.copy_name"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_menus();
                            cx.write_to_clipboard(ClipboardItem::new_string(name2.clone()));
                            cx.notify();
                        }))
                        .into_any_element(),
                    menu_row("wt-copy-path", Some(ico(IconName::Copy, 14., p.fg3).into_any_element()), t("side.copy_path"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_menus();
                            cx.write_to_clipboard(ClipboardItem::new_string(path2.display().to_string()));
                            cx.notify();
                        }))
                        .into_any_element(),
                    menu_sep(cx),
                    menu_row("wt-session", Some(ico(IconName::MessageSquare, 14., p.fg3).into_any_element()), t("sidebar.new_session_here"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let cwd = Some(here.clone());
                            this.in_ws(&r1, cx, |s| s.request(UiRequest::Launch(LaunchOpts { session: true, cwd, ..Default::default() })));
                        }))
                        .into_any_element(),
                    menu_row("wt-terminal", Some(ico(IconName::SquareTerminal, 14., p.fg3).into_any_element()), t("term.new"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| this.open_shell(&r2, Some(here3.clone()), cx)))
                        .into_any_element(),
                    menu_row("wt-task", Some(ico(IconName::Plus, 14., p.fg3).into_any_element()), t("sidebar.new_task_here"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            // "Here": in this worktree, not a new one.
                            let cwd = Some(here2.clone());
                            this.in_ws(&r3, cx, |s| s.request(UiRequest::Launch(LaunchOpts { cwd, ..Default::default() })));
                        }))
                        .into_any_element(),
                    menu_row("wt-child", Some(ico(IconName::GitFork, 14., p.fg3).into_any_element()), t("side.new_child"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            crate::overlays::worktree::set_next_parent(Some(here4.clone()));
                            this.in_ws(&r4, cx, |s| s.request(UiRequest::NewWorktree));
                        }))
                        .into_any_element(),
                    menu_sep(cx),
                ];
                let (sr, sp) = (root.to_path_buf(), wt.path.clone());
                v.push(
                    menu_row("wt-sleep", Some(ico(IconName::Moon, 14., p.fg3).into_any_element()), t("side.sleep"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| this.sleep(&sr.clone(), &sp.clone(), cx)))
                        .into_any_element(),
                );
                let (lr, lp) = (root.to_path_buf(), wt.path.clone());
                v.push(
                    menu_row("wt-links", Some(ico(IconName::Link, 14., p.fg3).into_any_element()), t("side.links_title"), None, false, cx)
                        .on_click(cx.listener(move |this, _, window, cx| this.open_links(lr.clone(), lp.clone(), window, cx)))
                        .into_any_element(),
                );
                let (rename_name, rr, rp) = (name.clone(), root.to_path_buf(), wt.path.clone());
                v.push(
                    menu_row("wt-rename", Some(ico(IconName::Pencil, 14., p.fg3).into_any_element()), t("side.rename"), None, false, cx)
                        .on_click(cx.listener(move |this, _, window, cx| this.start_rename(RenameTarget::Worktree(rr.clone(), rp.clone()), rename_name.clone(), window, cx)))
                        .into_any_element(),
                );
                let (pin_root, pin_path, pinned) = (r5, wt.path.clone(), m.pinned);
                v.push(
                    menu_row("wt-pin", Some(ico(if pinned { IconName::PinOff } else { IconName::Pin }, 14., p.fg3).into_any_element()), t(if pinned { "side.unpin" } else { "side.pin" }), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_menus();
                            this.edit_meta(&pin_root, &pin_path, cx, |m| m.pinned = !pinned);
                        }))
                        .into_any_element(),
                );
                let (mute_root, mute_path, muted) = (r6, wt.path.clone(), m.muted);
                v.push(
                    menu_row("wt-mute", Some(ico(if muted { IconName::Bell } else { IconName::BellOff }, 14., p.fg3).into_any_element()), t(if muted { "side.unmute" } else { "side.mute" }), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_menus();
                            this.edit_meta(&mute_root, &mute_path, cx, |m| m.muted = !muted);
                        }))
                        .into_any_element(),
                );
                v.push(self.sub_row("wt-status", IconName::CircleDot, t("side.status"), Sub::Status, cx));
                if !wt.is_main {
                    v.push(self.sub_row("wt-parent", IconName::ListTree, t("side.set_parent"), Sub::Parent, cx));
                }
                if !wt.is_main {
                    let ext = m.origin.is_none() && m.shown == Some(true);
                    if ext {
                        let (hr, hp) = (r7, wt.path.clone());
                        v.push(
                            menu_row("wt-hide", Some(ico(IconName::EyeOff, 14., p.fg3).into_any_element()), t("side.hide_worktree"), None, false, cx)
                                .on_click(cx.listener(move |this, _, _, cx| {
                                    this.close_menus();
                                    this.edit_meta(&hr, &hp, cx, |m| m.shown = Some(false));
                                }))
                                .into_any_element(),
                        );
                    }
                    v.push(menu_sep(cx));
                    let one = wt.clone();
                    v.push(
                        menu_row("wt-remove", Some(ico(IconName::Trash, 14., p.st_err).into_any_element()), t("wt.remove"), Some(kbd(format!("{} Shift \u{232b}", crate::keymap::modifier()), cx).into_any_element()), false, cx)
                            .text_color(p.st_err)
                            .on_click(cx.listener(move |this, _, _, cx| this.ask_delete(r8.clone(), vec![one.clone()], false, cx)))
                            .into_any_element(),
                    );
                    if node.kids > 0 {
                        let file = self.meta_of(root);
                        let all = self.worktrees(root);
                        let desc: Vec<WorktreeInfo> = file.descendants(&wt.path).iter().filter_map(|k| all.iter().find(|w| worktree_meta::key(&w.path) == *k).cloned()).collect();
                        let n = desc.len();
                        let mut list = vec![wt.clone()];
                        list.extend(desc);
                        let rr = root.to_path_buf();
                        v.push(
                            menu_row("wt-remove-tree", Some(ico(IconName::Trash, 14., p.st_err).into_any_element()), tf("side.delete_with_children", &[("n", &n.to_string())]), None, false, cx)
                                .text_color(p.st_err)
                                .on_click(cx.listener(move |this, _, _, cx| this.ask_delete(rr.clone(), list.clone(), true, cx)))
                                .into_any_element(),
                        );
                    }
                }
                v
            }
        };
        menu_at(self.menu_pos, items, 240., close, cx).into_any_element()
    }

    /// The menu of several selected worktrees: pin, mute, delete them all
    /// with one question (multi-select actions).
    fn bulk_menu(&self, root: &Path, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let sel: Vec<PathBuf> = self.selected.iter().filter(|(r, _)| r == root).map(|(_, p)| p.clone()).collect();
        let n = sel.len().to_string();
        let all = self.worktrees(root);
        let wts: Vec<WorktreeInfo> = all.into_iter().filter(|w| sel.iter().any(|s| same_path(s, &w.path)) && !w.is_main).collect();
        let (s1, s2, s3, s4) = (sel.clone(), sel.clone(), sel.clone(), sel);
        let (r1, r2, r3, r4, r5) = (root.to_path_buf(), root.to_path_buf(), root.to_path_buf(), root.to_path_buf(), root.to_path_buf());
        let set_all = move |this: &mut Self, root: &Path, paths: &[PathBuf], cx: &mut Context<Self>, f: &dyn Fn(&mut Meta)| {
            this.close_menus();
            if let Some(store) = this.store_of(root, cx) {
                let _ = worktree_meta::update_file(&store, |file| {
                    for p in paths {
                        let k = worktree_meta::key(p);
                        let mut m = file.worktrees.remove(&k).unwrap_or_default();
                        f(&mut m);
                        if m != Meta::default() {
                            file.worktrees.insert(k, m);
                        }
                    }
                });
            }
            this.reload_meta(root, cx);
        };
        let items = vec![
            menu_label(tf("side.selected_n", &[("n", &n)]), cx),
            menu_row("bulk-pin", Some(ico(IconName::Pin, 14., p.fg3).into_any_element()), t("side.pin"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| set_all(this, &r1, &s1, cx, &|m| m.pinned = true)))
                .into_any_element(),
            menu_row("bulk-unpin", Some(ico(IconName::PinOff, 14., p.fg3).into_any_element()), t("side.unpin"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| set_all(this, &r2, &s2, cx, &|m| m.pinned = false)))
                .into_any_element(),
            menu_row("bulk-mute", Some(ico(IconName::BellOff, 14., p.fg3).into_any_element()), t("side.mute"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| set_all(this, &r3, &s3, cx, &|m| m.muted = true)))
                .into_any_element(),
            menu_row("bulk-unmute", Some(ico(IconName::Bell, 14., p.fg3).into_any_element()), t("side.unmute"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| set_all(this, &r4, &s4, cx, &|m| m.muted = false)))
                .into_any_element(),
            menu_sep(cx),
            menu_row("bulk-delete", Some(ico(IconName::Trash, 14., p.st_err).into_any_element()), tf("side.delete_n", &[("n", &wts.len().to_string())]), None, false, cx)
                .text_color(p.st_err)
                .on_click(cx.listener(move |this, _, _, cx| this.ask_delete(r5.clone(), wts.clone(), false, cx)))
                .into_any_element(),
        ];
        menu_at(
            self.menu_pos,
            items,
            220.,
            cx.listener(|this, _, _, cx| {
                this.wt_menu = None;
                cx.notify();
            }),
            cx,
        )
        .into_any_element()
    }

    /// A background creation: its progress (with Cancel) or its error
    /// (with Retry), progress row.
    fn job_row(&self, job: &Job, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let id = job.id;
        let name = if job.branch.is_empty() { job.req.name.clone() } else { job.branch.clone() };
        let step = match job.step.as_str() {
            "fetch" => t("side.job_fetch"),
            "checkout" => t("side.job_checkout"),
            "copy" => t("side.job_copy"),
            "cancelling" => t("side.job_cancelling"),
            _ => t("side.job_start"),
        };
        let row = Self::base_row(("job", id as usize), 20., false, cx).cursor_default();
        match &job.state {
            JobState::Failed(e) => col()
                .child(
                    row.child(ico(IconName::CircleAlert, 14., p.st_err))
                        .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(tf("side.job_failed", &[("name", &name)])))
                        .child(btn(("job-retry", id as usize), t("side.retry"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                            wtc::retry(id);
                            this.jobs_gen = u64::MAX;
                            cx.notify();
                        })))
                        .child(icon_button_sized(("job-x", id as usize), IconName::X, t("common.close"), 20., 12., cx).on_click(cx.listener(move |_, _, _, cx| {
                            wtc::dismiss(id);
                            cx.notify();
                        }))),
                )
                .child(div().pl(px(42.)).pr(px(8.)).pb(px(4.)).text_size(px(11.)).text_color(p.st_err).line_clamp(3).text_ellipsis().child(e.clone()))
                .into_any_element(),
            _ => row
                .child(ico(IconName::LoaderCircle, 14., p.accent_text).with_animation(("job-spin", id as usize), Animation::new(Duration::from_millis(900)).repeat(), |i, v| i.rotate(percentage(v))))
                .child(div().flex_1().min_w_0().truncate().text_color(p.fg).child(name))
                .child(div().flex_none().text_size(px(11.)).text_color(p.fg3).child(step))
                .child(icon_button_sized(("job-cancel", id as usize), IconName::X, t("common.cancel"), 20., 12., cx).on_click(cx.listener(move |_, _, _, cx| {
                    wtc::cancel(id);
                    cx.notify();
                })))
                .into_any_element(),
        }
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
                shells: w.shells.map(|x| x.list().iter().map(|sh| ShellRow {
                            id: sh.id().to_string(),
                            name: shell_name(&sh.entry),
                            cwd: sh.entry.cwd.clone(),
                            failed: sh.error.is_some(),
                            agent: x.agents.get(sh.id()).zip(x.agents.level(sh.id())).map(|(a, l)| (a.label.clone(), a.kind, Status::of_level(l))),
                        }).collect()).unwrap_or_default(),
            })
            .collect()
    }

    /// Repository icon before a workspace's name: its emoji, else the
    /// logo file found in it, else (with a badge colour) its initial; the
    /// badge colour tints the tile.
    fn repo_badge(&self, w: &WsRow, cx: &App) -> Option<AnyElement> {
        let prefs = self.prefs(cx);
        let k = w.root.display().to_string();
        let color = prefs.ws_colors.get(&k).and_then(|c| side_prefs::parse_hex(c)).map(crate::theme::hex);
        let emoji = prefs.ws_icons.get(&k).cloned();
        let logo = self.logos.borrow_mut().entry(w.root.clone()).or_insert_with(|| side_prefs::find_logo(&w.root)).clone();
        let tile = div().size(px(18.)).flex_none().flex().items_center().justify_center().rounded(px(5.)).overflow_hidden();
        let tile = match color {
            Some(c) => tile.bg(crate::theme::alpha(c, 0.25)),
            None => tile,
        };
        if let Some(e) = emoji {
            return Some(tile.text_size(px(12.)).child(e).into_any_element());
        }
        if let Some(path) = logo {
            return Some(tile.child(img(path).size(px(16.))).into_any_element());
        }
        let c = color?;
        let initial: String = w.name.chars().next().map(|c| c.to_uppercase().collect()).unwrap_or_default();
        Some(tile.bg(c).text_size(px(11.)).font_weight(FontWeight::BOLD).text_color(crate::theme::hex(0xffffff)).child(initial).into_any_element())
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

    fn tree(&self, cx: &mut Context<Self>) -> AnyElement {
        self.shown.borrow_mut().clear();
        self.shown_wts.borrow_mut().clear();
        let rows = self.ws_rows(cx);
        let several = rows.len() > 1;
        let mut list = col().gap(px(1.));
        for (i, w) in rows.iter().enumerate() {
            list = list.child(self.ws_section(i, w, several, cx));
        }
        scroll("sidebar-tree").flex_1().min_h_0().child(list).into_any_element()
    }

    /// A workspace: its row, then its worktrees (or, outside Git, its agents
    /// and terminals straight under it).
    fn ws_section(&self, i: usize, w: &WsRow, several: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let fold_key = w.root.display().to_string();
        let folded = self.folded.contains(&fold_key) && !(self.filtering && !self.filter.read(cx).value().trim().is_empty());
        let agg = w.runs.iter().map(Status::of_run).chain(w.shells.iter().filter_map(|t| t.agent.as_ref().map(|a| a.2))).max_by_key(|s| s.urgency());
        let needs = w.runs.iter().filter(|r| r.state.needs_you()).count();
        let branch = self.main_branch(&w.root).unwrap_or_default();
        let group = SharedString::from(format!("ws-g-{i}"));
        let menu_open = self.ws_menu.as_ref().is_some_and(|(r, _)| r == &w.root);
        let (k, k2) = (fold_key.clone(), fold_key.clone());
        let (r1, r2, r3, r4, r5) = (w.root.clone(), w.root.clone(), w.root.clone(), w.root.clone(), w.root.clone());
        let active = w.active;
        // With several open, the one on screen reads stronger.
        let name_color = if active || !several { p.fg } else { p.fg2 };
        let actions = row()
            .flex_none()
            .gap(px(2.))
            .when(!menu_open, |d| d.invisible().group_hover(group.clone(), |s| s.visible()))
            .child(icon_button_sized(("ws-new", i), IconName::Plus, t("ws.new_in"), 22., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.close_menus();
                this.ws_menu = Some((r1.clone(), false));
                cx.notify();
            })))
            .child(icon_button_sized(("ws-close", i), IconName::X, t("palette.close_ws"), 22., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                cx.stop_propagation();
                this.ws_menu = None;
                let root = r2.clone();
                this.state.update(cx, |s, cx| {
                    s.request(UiRequest::CloseWorkspace(Some(root)));
                    cx.notify();
                });
            })));
        let ws_name = w.name.clone();
        let drag = WsDrag { root: w.root.clone(), name: w.name.clone() };
        let head = if let Some(f) = self.rename_field(&RenameTarget::Workspace(w.root.clone()), 4., cx) {
            f
        } else {
            Self::base_row(("ws-row", i), 4., false, cx)
                .group(group)
                .child(
                    hit(("ws-fold", i))
                        .size(px(16.))
                        .flex_none()
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(px(4.))
                        .hover(|s| s.bg(p.hover))
                        .child(self.chevron(&fold_key, folded, cx))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.toggle(k.clone(), cx);
                        })),
                )
                .children(self.repo_badge(w, cx))
                .child(div().flex_none().max_w(px(150.)).truncate().text_color(name_color).font_weight(FontWeight::SEMIBOLD).child(w.name.clone()))
                // The machine it is on (SSH or WSL; Settings → Machines).
                .children(crate::overlays::machines::badge(&w.root, cx))
                .when(!branch.is_empty(), |d| d.child(div().min_w_0().truncate().text_size(px(12.)).text_color(p.fg3).child(branch)))
                .child(div().flex_1())
                // What waits for the user stays visible while another workspace is in front.
                .when(needs > 0 && (folded || !active), |d| {
                    d.child(div().flex_none().px(px(5.)).h(px(16.)).flex().items_center().rounded(px(8.)).bg(p.st_wait_soft).text_color(p.st_wait_text).text_size(px(11.)).font_weight(FontWeight::SEMIBOLD).child(needs.to_string()))
                })
                .when(folded && needs == 0, |d| d.when_some(agg, |d, a| d.child(status_dot(a, cx))))
                .child(actions)
                // Drag a workspace to reorder; the drop line shows where.
                .on_drag(drag, |d, _, _, cx| cx.new(|_| DragGhost(d.name.clone())))
                .drag_over::<WsDrag>(move |s, _, _, cx| s.border_t_2().border_color(pal(cx).accent))
                .on_drop(cx.listener(move |this, d: &WsDrag, _, cx| {
                    let to = this.state.read(cx).order.iter().position(|r| same_path(r, &r5)).unwrap_or(0);
                    let root = d.root.clone();
                    this.state.update(cx, |s, cx| {
                        s.move_workspace(&root, to);
                        cx.notify();
                    });
                }))
                // On screen: a click folds it; another workspace comes to the front.
                // A double-click renames it (workspace rename).
                .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                    if ev.click_count() > 1 {
                        this.start_rename(RenameTarget::Workspace(r3.clone()), ws_name.clone(), window, cx);
                        return;
                    }
                    if active {
                        this.toggle(k2.clone(), cx);
                    } else {
                        this.in_ws(&r3, cx, |_| {});
                    }
                }))
                .on_mouse_down(
                    MouseButton::Right,
                    cx.listener(move |this, _, _, cx| {
                        this.close_menus();
                        this.ws_menu = Some((r4.clone(), true));
                        cx.notify();
                    }),
                )
                .into_any_element()
        };
        let mut list = col().id(("ws-sec", i)).gap(px(1.)).child(head);
        if let Some((_, full)) = self.ws_menu.as_ref().filter(|(r, _)| r == &w.root) {
            list = list.child(self.ws_actions_menu(w, *full, cx));
        }
        let mut body = col().gap(px(1.));
        let mut rows = 0;
        if !folded || self.folding(&fold_key).is_some() {
            for job in wtc::jobs().iter().filter(|j| same_path(&j.req.root, &w.root) && !matches!(j.state, JobState::Done | JobState::Cancelled)) {
                body = body.child(self.job_row(job, cx));
                rows += 1;
            }
            let all = if w.git { self.worktrees(&w.root) } else { vec![] };
            if all.is_empty() {
                // Not a git repo (or still loading): agents straight under the folder.
                let runs: Vec<&RunInfo> = w.runs.iter().collect();
                let agents = self.run_rows(w, &runs, 20., cx);
                rows += agents.len();
                body = body.children(agents);
                for sh in &w.shells {
                    body = body.child(self.shell_row(w, sh, 20., cx));
                    rows += 1;
                }
            } else {
                let (nodes, hidden) = self.nodes(w, cx);
                let owns = |wt: &WorktreeInfo, r: &RunInfo| same_path(&r.cwd, &wt.path) || (!wt.is_main && r.branch.is_some() && r.branch == wt.branch);
                for node in &nodes {
                    let wt = &node.wt;
                    let mine: Vec<&RunInfo> = w.runs.iter().filter(|r| owns(wt, r) || (wt.is_main && !all.iter().any(|x| owns(x, r)))).collect();
                    let terms: Vec<&ShellRow> = w.shells.iter().filter(|t| same_path(&t.cwd, &wt.path) || (wt.is_main && !all.iter().any(|x| same_path(&t.cwd, &x.path)))).collect();
                    let (el, n) = self.worktree_row(w, node, &mine, &terms, cx);
                    body = body.child(el);
                    rows += n;
                }
                // "hidden worktrees" card opens Other worktrees.
                if !hidden.is_empty() {
                    let root = w.root.clone();
                    body = body.child(
                        Self::base_row(("ws-hidden", i), 20., false, cx)
                            .text_size(px(12.))
                            .text_color(p.fg3)
                            .child(ico(IconName::EyeOff, 13., p.fg4))
                            .child(div().flex_1().truncate().child(tf("side.hidden_n", &[("n", &hidden.len().to_string())])))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.externals = Some(root.clone());
                                cx.notify();
                            })),
                    );
                    rows += 1;
                }
            }
        }
        list = list.children(self.fold_body(&fold_key, folded, rows, body));
        // A workspace added below others fades in (the first one stays put).
        if i > 0 {
            motion::fade_in(list, SharedString::from(format!("ws-in-{}", w.root.display())), motion::BASE).into_any_element()
        } else {
            list.into_any_element()
        }
    }

    /// Other worktrees: worktrees of this repository Cosmo did
    /// not create, each shown or hidden in the sidebar.
    fn externals_dialog(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let root = self.externals.clone()?;
        let p = pal(cx);
        let file = self.meta_of(&root);
        let mut body = col().gap(px(2.)).child(div().pb(px(8.)).text_size(px(13.)).text_color(p.fg2).child(t("side.externals_body")));
        let all = self.worktrees(&root);
        let mut any = false;
        for (i, wt) in all.iter().filter(|w| !w.is_main).enumerate() {
            let m = file.get(&wt.path);
            if m.origin.is_some() && m.shown != Some(false) {
                continue;
            }
            let base = worktrees::repo_dir(&self.state.read(cx).config.worktree_base(), &root);
            if m.shown.is_none() && cosmo_core::git::inside(&wt.path, &base) {
                continue;
            }
            any = true;
            let shown = m.shown == Some(true);
            let (r, path) = (root.clone(), wt.path.clone());
            body = body.child(
                row()
                    .h(px(40.))
                    .gap(px(10.))
                    .child(ico(IconName::GitBranch, 14., p.fg3))
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .child(div().truncate().text_size(px(13.)).text_color(p.fg).child(wt.branch.clone().unwrap_or_else(|| wt.head.chars().take(7).collect())))
                            .child(div().truncate().text_size(px(11.)).text_color(p.fg3).child(wt.path.display().to_string())),
                    )
                    .child(btn(("ext-toggle", i), t(if shown { "side.hide" } else { "side.show" }), if shown { Btn::Ghost } else { Btn::Primary }, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                        this.edit_meta(&r, &path, cx, |m| m.shown = Some(!shown));
                    }))),
            );
        }
        if !any {
            body = body.child(div().py(px(8.)).text_size(px(13.)).text_color(p.fg3).child(t("side.externals_none")));
        }
        let footer = btn("ext-done", t("common.close"), Btn::Primary, false, cx)
            .on_click(cx.listener(|this, _, _, cx| {
                this.externals = None;
                cx.notify();
            }))
            .into_any_element();
        Some(self.sheet("externals", t("side.externals_title"), body.into_any_element(), footer, |this, cx| {
            this.externals = None;
            cx.notify();
        }, window, cx))
    }

    /// New session / terminal / worktree in a workspace (its + or its
    /// right-click menu, which can also rename or close it, set its setup
    /// policy and show its other worktrees). Each brings it to the front.
    fn ws_actions_menu(&self, w: &WsRow, full: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (r1, r2, r3, r4, r5) = (w.root.clone(), w.root.clone(), w.root.clone(), w.root.clone(), w.root.clone());
        let mut items = vec![
            menu_row("ws-m-session", Some(ico(IconName::MessageSquare, 14., p.fg3).into_any_element()), t("session.new"), Some(kbd("Ctrl Shift T", cx).into_any_element()), false, cx)
                .on_click(cx.listener(move |this, _, _, cx| this.in_ws(&r1, cx, |s| s.request(UiRequest::Launch(LaunchOpts { session: true, ..Default::default() })))))
                .into_any_element(),
            menu_row("ws-m-terminal", Some(ico(IconName::SquareTerminal, 14., p.fg3).into_any_element()), t("term.new"), Some(kbd("Ctrl Shift `", cx).into_any_element()), false, cx)
                .on_click(cx.listener(move |this, _, _, cx| this.open_shell(&r2, None, cx)))
                .into_any_element(),
        ];
        // Worktrees need Git: a repository, or a folder inside one (which
        // then offers to open the repository).
        if w.git || crate::app::repo_above(&w.root).is_some() {
            items.push(
                menu_row("ws-m-worktree", Some(ico(IconName::GitBranch, 14., p.fg3).into_any_element()), t("sidebar.new_worktree"), Some(kbd("Ctrl Shift N", cx).into_any_element()), false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        crate::overlays::worktree::set_next_parent(None);
                        this.in_ws(&r3, cx, |s| s.request(UiRequest::NewWorktree))
                    }))
                    .into_any_element(),
            );
        }
        // Programs.json entries with `run`: your own commands in
        // the + menu, each started in a new terminal of this workspace.
        let programs = custom_programs();
        if !programs.is_empty() {
            items.push(menu_sep(cx));
            for (i, (label, line)) in programs.into_iter().enumerate() {
                let root = w.root.clone();
                items.push(
                    menu_row(("ws-m-prog", i), Some(ico(IconName::SquareTerminal, 14., p.fg3).into_any_element()), label, None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            let (root, line) = (root.clone(), line.clone());
                            this.in_ws(&root.clone(), cx, move |s| {
                                if let Some(id) = s.open_shell_in(&root, &root, Some(line)) {
                                    s.selected_shell = Some(id);
                                    s.place = Place::Terminal;
                                }
                            });
                        }))
                        .into_any_element(),
                );
            }
        }
        if full {
            match self.sub {
                Some(Sub::BadgeColor) => return self.ws_color_menu(w, cx),
                Some(Sub::SetupPolicy) => return self.ws_setup_menu(w, cx),
                _ => {}
            }
            // Grouped: what the workspace is called and looks like, then
            // its folder and worktrees, then put it away.
            items.push(menu_sep(cx));
            let name = w.name.clone();
            items.push(
                menu_row("ws-m-rename", Some(ico(IconName::Pencil, 14., p.fg3).into_any_element()), t("side.rename"), None, false, cx)
                    .on_click(cx.listener(move |this, _, window, cx| this.start_rename(RenameTarget::Workspace(r5.clone()), name.clone(), window, cx)))
                    .into_any_element(),
            );
            let (icon_root, icon_now) = (w.root.clone(), self.prefs(cx).ws_icons.get(&w.root.display().to_string()).cloned().unwrap_or_default());
            items.push(
                menu_row("ws-m-icon", Some(ico(IconName::Sticker, 14., p.fg3).into_any_element()), t("side.repo_icon"), None, false, cx)
                    .on_click(cx.listener(move |this, _, window, cx| this.start_rename(RenameTarget::WorkspaceIcon(icon_root.clone()), icon_now.clone(), window, cx)))
                    .into_any_element(),
            );
            items.push(self.sub_row("ws-m-color", IconName::Palette, t("side.badge_color"), Sub::BadgeColor, cx));
            items.push(menu_sep(cx));
            let path = w.root.clone();
            items.push(
                menu_row("ws-m-copy", Some(ico(IconName::Copy, 14., p.fg3).into_any_element()), t("side.copy_path"), None, false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.close_menus();
                        cx.write_to_clipboard(ClipboardItem::new_string(path.display().to_string()));
                        cx.notify();
                    }))
                    .into_any_element(),
            );
            if w.git {
                let root = w.root.clone();
                items.push(
                    menu_row("ws-m-externals", Some(ico(IconName::Eye, 14., p.fg3).into_any_element()), t("side.externals_title"), None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.close_menus();
                            this.externals = Some(root.clone());
                            cx.notify();
                        }))
                        .into_any_element(),
                );
                items.push(self.sub_row("ws-m-setup", IconName::Wrench, t("side.setup_policy"), Sub::SetupPolicy, cx));
            }
            items.push(menu_sep(cx));
            let sleep_root = w.root.clone();
            items.push(
                menu_row("ws-m-sleep", Some(ico(IconName::Moon, 14., p.fg3).into_any_element()), t("side.sleep"), None, false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.sleep(&sleep_root.clone(), &sleep_root.clone(), cx)))
                    .into_any_element(),
            );
            items.push(
                menu_row("ws-m-close", Some(ico(IconName::X, 14., p.fg3).into_any_element()), t("palette.close_ws"), None, false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.ws_menu = None;
                        let root = r4.clone();
                        this.state.update(cx, |s, cx| {
                            s.request(UiRequest::CloseWorkspace(Some(root)));
                            cx.notify();
                        });
                    }))
                    .into_any_element(),
            );
        }
        self.ws_menu_box(items, cx)
    }

    /// The workspace menu's box (closes on a click outside).
    fn ws_menu_box(&self, items: Vec<AnyElement>, cx: &mut Context<Self>) -> AnyElement {
        menu_w(
            items,
            240.,
            cx.listener(|this, _, _, cx| {
                this.ws_menu = None;
                this.sub = None;
                cx.notify();
            }),
            cx,
        )
        .into_any_element()
    }

    /// Workspace menu › Badge colour: the swatches (the chosen one again
    /// clears it).
    fn ws_color_menu(&self, w: &WsRow, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let current = self.prefs(cx).ws_colors.get(&w.root.display().to_string()).cloned();
        let mut swatches = row().px(px(12.)).py(px(8.)).gap(px(8.)).flex_wrap();
        for (i, c) in side_prefs::BADGE_COLORS.iter().enumerate() {
            let (root, c2) = (w.root.display().to_string(), c.to_string());
            let on = current.as_deref() == Some(*c);
            swatches = swatches.child(
                hit(("ws-color", i))
                    .size(px(18.))
                    .rounded_full()
                    .cursor_pointer()
                    .bg(crate::theme::hex(side_prefs::parse_hex(c).unwrap_or(0)))
                    .when(on, |d| d.border_2().border_color(p.fg))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let (root, c) = (root.clone(), c2.clone());
                        this.set_prefs(cx, |p| {
                            if p.ws_colors.get(&root) == Some(&c) {
                                p.ws_colors.remove(&root);
                            } else {
                                p.ws_colors.insert(root, c);
                            }
                        });
                    })),
            );
        }
        let items = vec![self.back_row(t("side.badge_color"), cx), menu_sep(cx), swatches.into_any_element()];
        self.ws_menu_box(items, cx)
    }

    /// Workspace menu › Worktree setup: runs, asks, or is skipped (as in
    /// Settings › Repository).
    fn ws_setup_menu(&self, w: &WsRow, cx: &mut Context<Self>) -> AnyElement {
        let mut items = vec![self.back_row(t("side.setup_policy"), cx), menu_sep(cx)];
        let policy = self.meta_of(&w.root).setup;
        for (i, sp) in SetupPolicy::ALL.into_iter().enumerate() {
            let root = w.root.clone();
            items.push(
                menu_row(("ws-m-setup", i), None, t(&format!("side.setup_{}", sp.id())), None, policy == sp, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.close_menus();
                        if let Some(store) = this.store_of(&root, cx) {
                            let _ = worktree_meta::update_file(&store, |f| f.setup = sp);
                        }
                        this.reload_meta(&root, cx);
                    }))
                    .into_any_element(),
            );
        }
        self.ws_menu_box(items, cx)
    }

    /// Sidebar filter menu: hide toggles with an active count and
    /// Clear; agent sort and status indicators.
    fn filter_menu(&self, cx: &mut Context<Self>) -> AnyElement {
        let prefs = self.prefs(cx).clone();
        let mut items = vec![menu_label(t("side.filter_hide"), cx)];
        for (i, id) in side_prefs::HIDE_ALL.iter().enumerate() {
            let on = prefs.hides(id);
            let id2 = id.to_string();
            items.push(
                menu_row(("hide", i), None, t(&format!("side.hide_{id}")), None, on, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let id = id2.clone();
                        this.set_prefs(cx, |p| {
                            if p.hide.contains(&id) {
                                p.hide.retain(|h| *h != id);
                            } else {
                                p.hide.push(id);
                            }
                        });
                    }))
                    .into_any_element(),
            );
        }
        if !prefs.hide.is_empty() {
            items.push(
                menu_row("hide-clear", None, t("side.filter_clear"), None, false, cx)
                    .on_click(cx.listener(|this, _, _, cx| this.set_prefs(cx, |p| p.hide.clear())))
                    .into_any_element(),
            );
        }
        items.push(menu_sep(cx));
        items.push(menu_label(t("side.agent_sort"), cx));
        for (i, (sort, key)) in [(AgentSort::Spaces, "side.sort_spaces"), (AgentSort::Priority, "side.sort_priority")].into_iter().enumerate() {
            items.push(
                menu_row(("sort", i), None, t(key), None, prefs.agent_sort == sort, cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.set_prefs(cx, |p| p.agent_sort = sort)))
                    .into_any_element(),
            );
        }
        items.push(menu_sep(cx));
        items.push(
            menu_row("symbols", None, t("side.status_symbols"), None, prefs.status_symbols, cx)
                .on_click(cx.listener(|this, _, _, cx| this.set_prefs(cx, |p| p.status_symbols = !p.status_symbols)))
                .into_any_element(),
        );
        // Card style: PR focused or Minimal worktree cards.
        items.push(menu_sep(cx));
        items.push(menu_label(t("side.card_style"), cx));
        for (i, (style, key)) in [(side_prefs::CardStyle::PrFocused, "side.card_pr_focused"), (side_prefs::CardStyle::Minimal, "side.card_minimal")].into_iter().enumerate() {
            items.push(
                menu_row(("card-style", i), None, t(key), None, prefs.card_style == style, cx)
                    .on_click(cx.listener(move |this, _, _, cx| this.set_prefs(cx, |p| p.card_style = style)))
                    .into_any_element(),
            );
        }
        menu_w(
            items,
            240.,
            cx.listener(|this, _, _, cx| {
                this.filter_menu = false;
                cx.notify();
            }),
            cx,
        )
        .into_any_element()
    }

    /// "Workspaces", its filter controls (text filter, filter menu with the
    /// active count, collapse / expand all) and the + that adds one: recent
    /// folders not open yet, and Open folder (the system folder picker).
    fn ws_header(&self, window: &Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let s = self.state.read(cx);
        let recent: Vec<PathBuf> = s.config.recent.iter().filter(|r| !s.is_open(r)).take(8).cloned().collect();
        let active_filters = self.prefs(cx).hide.len();
        let all_folded = s.open_list().iter().all(|w| self.folded.contains(&w.root().display().to_string()));
        let mut out = col().child(
            row()
                .h(px(28.))
                .pl(px(8.))
                .gap(px(2.))
                .child(div().flex_1().child(section_label(t("palette.workspaces"), cx)))
                .child(icon_button_sized("side-find", IconName::Search, t("side.filter"), 22., 12., cx).when(self.filtering, |d| d.bg(p.hover)).on_click(cx.listener(|this, _, window, cx| {
                    this.filtering = !this.filtering;
                    if this.filtering {
                        this.filter.update(cx, |s, cx| s.focus(window, cx));
                    } else {
                        this.filter.update(cx, |s, cx| s.set_value("", window, cx));
                    }
                    cx.notify();
                })))
                .child(
                    div()
                        .relative()
                        .child(icon_button_sized("side-filter", IconName::ListFilter, t("side.filter_menu"), 22., 12., cx).on_click(cx.listener(|this, _, _, cx| {
                            let open = !this.filter_menu;
                            this.close_menus();
                            this.filter_menu = open;
                            cx.notify();
                        })))
                        .when(active_filters > 0, |d| {
                            d.child(div().absolute().top(px(-2.)).right(px(-2.)).min_w(px(12.)).h(px(12.)).px(px(3.)).rounded(px(6.)).bg(p.count_bg).text_color(p.count_fg).text_size(px(9.)).flex().items_center().justify_center().child(active_filters.to_string()))
                        }),
                )
                // Workspace Board (kanban of worktrees by status).
                .child(icon_button_sized("side-board", IconName::SquareKanban, t("board.title"), 22., 12., cx).on_click(cx.listener(|this, _, window, cx| {
                    this.close_menus();
                    window.dispatch_action(Box::new(crate::overlays::board::ToggleWorkspaceBoard), cx);
                })))
                .child(
                    icon_button_sized("side-fold-all", if all_folded { IconName::ChevronsUpDown } else { IconName::ChevronsDownUp }, t(if all_folded { "side.expand_all" } else { "side.collapse_all" }), 22., 12., cx)
                        .on_click(cx.listener(move |this, _, _, cx| this.fold_all(!all_folded, cx))),
                )
                .child(icon_button_sized("add-ws", IconName::Plus, format!("{} \u{b7} Ctrl O", t("ws.add")), 22., 12., cx).on_click(cx.listener(|this, _, _, cx| {
                    let open = !this.add_menu;
                    this.close_menus();
                    this.add_menu = open;
                    cx.notify();
                }))),
        );
        if self.filter_menu {
            out = out.child(self.filter_menu(cx));
        }
        if self.filtering {
            let focused = is_focused(&self.filter, window, cx);
            out = out.child(
                div()
                    .px(px(4.))
                    .pb(px(4.))
                    .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                        if ev.keystroke.key == "escape" {
                            this.filtering = false;
                            this.filter.update(cx, |s, cx| s.set_value("", window, cx));
                            cx.notify();
                        }
                    }))
                    .child(text_field(&self.filter, focused, cx).h(px(28.))),
            );
        }
        if self.add_menu {
            let mut items = vec![];
            if !recent.is_empty() {
                items.push(menu_label(t("welcome.recent"), cx));
            }
            for (i, path) in recent.into_iter().enumerate() {
                let n = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| path.display().to_string());
                let path2 = path.clone();
                items.push(
                    menu_row(("ws-recent", i), Some(ico(IconName::Folder, 14., p.fg3).into_any_element()), n, None, false, cx)
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.add_menu = false;
                            let path = path2.clone();
                            this.state.update(cx, |s, cx| {
                                s.request(UiRequest::OpenPath(path));
                                cx.notify();
                            });
                        }))
                        .into_any_element(),
                );
            }
            if !items.is_empty() {
                items.push(menu_sep(cx));
            }
            items.push(
                menu_row("ws-open", Some(ico(IconName::FolderOpen, 14., p.fg3).into_any_element()), t("ws.open_folder"), Some(kbd("Ctrl O", cx).into_any_element()), false, cx)
                    .on_click(cx.listener(|this, _, window, cx| {
                        this.add_menu = false;
                        window.dispatch_action(Box::new(OpenFolder), cx);
                    }))
                    .into_any_element(),
            );
            out = out.child(menu_w(
                items,
                240.,
                cx.listener(|this, _, _, cx| {
                    this.add_menu = false;
                    cx.notify();
                }),
                cx,
            ));
        }
        out.into_any_element()
    }

    /// Setup guide in the sidebar (P12): the first steps' progress
    /// (one segment per step) until all are done; a click opens Settings › General, where
    /// the checklist is.
    fn guide_entry(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        use cosmo_core::providers::{AgentKind, detect};
        let s = self.state.read(cx);
        let wts = self.caches.values().any(|w| w.cache.get().iter().any(|x| !x.is_main && !x.prunable));
        let steps = [AgentKind::all().any(|k| detect::installed(k) == Some(true)), s.ws.is_some(), wts, s.open_list().iter().any(|w| !w.runs.is_empty()), self.cli_ok];
        let done = steps.iter().filter(|d| **d).count();
        if done == steps.len() {
            return None;
        }
        let p = pal(cx);
        // One segment per step, filled when done.
        let ring = row().flex_none().gap(px(2.)).children(steps.iter().map(|d| div().w(px(4.)).h(px(10.)).rounded(px(2.)).bg(if *d { p.accent } else { p.hover })));
        Some(
            hit("side-guide")
                .flex_none()
                .h(px(30.))
                .px(px(8.))
                .gap(px(8.))
                .flex()
                .items_center()
                .rounded(px(7.))
                .cursor_pointer()
                .hover(|d| d.bg(p.hover))
                .child(ring)
                .child(div().flex_1().text_size(px(13.)).text_color(p.fg2).child(t("guide.title")))
                .child(div().text_size(px(12.)).text_color(p.fg3).child(tf("guide.progress", &[("done", &done.to_string()), ("total", &steps.len().to_string())])))
                .on_click(cx.listener(|this, _, _, cx| {
                    this.state.update(cx, |s, cx| {
                        s.request(UiRequest::Settings);
                        cx.notify();
                    })
                }))
                .into_any_element(),
        )
    }

    /// Toast after a delete that kept branches: Review N Branches.
    fn kept_notice(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let k = self.kept.as_ref()?;
        let p = pal(cx);
        Some(
            row()
                .flex_none()
                .mt(px(4.))
                .px(px(8.))
                .py(px(6.))
                .gap(px(8.))
                .rounded(px(8.))
                .bg(p.lift)
                .shadow(p.lift_shadow())
                .text_size(px(12.))
                .child(ico(IconName::GitBranch, 13., p.fg3))
                .child(div().flex_1().min_w_0().text_color(p.fg2).child(tf("side.kept_notice", &[("n", &k.branches.len().to_string())])))
                .child(btn("kept-review", tf("side.kept_review", &[("n", &k.branches.len().to_string())]), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                    if let Some(k) = this.kept.as_mut() {
                        k.open = true;
                    }
                    cx.notify();
                })))
                .child(icon_button_sized("kept-x", IconName::X, t("common.close"), 20., 12., cx).on_click(cx.listener(|this, _, _, cx| {
                    this.kept = None;
                    cx.notify();
                })))
                .into_any_element(),
        )
    }

    fn nav_item(&self, id: &'static str, name: IconName, label: String, on: bool, cx: &mut Context<Self>) -> Stateful<Div> {
        let p = pal(cx);
        hit(id)
            .h(px(30.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(10.))
            .px(px(8.))
            .rounded(px(7.))
            .cursor_pointer()
            .text_size(px(13.))
            .font_weight(FontWeight::MEDIUM)
            .when(on, |d| d.bg(p.lift).shadow(p.lift_shadow()).text_color(p.fg))
            .when(!on, |d| d.text_color(p.fg2).hover(|s| s.bg(p.hover)))
            .child(ico(name, 16., if on { p.accent_text } else { p.fg3 }))
            .child(label)
    }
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

/// PR-focused card chip: the pull request's number, draft or open,
/// its review state, and failing checks in red (a click opens it).
fn pr_card_chip(c: &wtc::CardPr, cx: &App) -> AnyElement {
    let p = pal(cx);
    let url = c.url.clone();
    let (review, tone) = match c.review.as_str() {
        "APPROVED" => (Some(t("side.pr_approved")), p.st_done),
        "CHANGES_REQUESTED" => (Some(t("side.pr_changes")), p.st_err),
        "REVIEW_REQUIRED" => (Some(t("side.pr_review_required")), p.st_wait_text),
        _ => (None, p.fg3),
    };
    hit(SharedString::from(format!("prchip-{}-{}", c.number, c.url)))
        .flex_none()
        .flex()
        .flex_row()
        .items_center()
        .gap(px(4.))
        .px(px(4.))
        .rounded(px(4.))
        .bg(p.hover)
        .cursor_pointer()
        .child(ico(IconName::GitPullRequest, 10., if c.draft { p.fg4 } else { p.st_done }))
        .child(format!("#{}", c.number))
        .when(c.draft, |d| d.child(div().text_color(p.fg4).child(t("side.pr_draft"))))
        .when_some(review, |d, r| d.child(div().text_color(tone).child(r)))
        .when(c.failed > 0, |d| d.child(row().gap(px(2.)).px(px(3.)).rounded(px(6.)).bg(crate::theme::alpha(p.st_err, 0.15)).text_color(p.st_err).child(ico(IconName::X, 9., p.st_err)).child(c.failed.to_string())))
        .when(c.failed == 0 && c.pending > 0, |d| d.child(div().text_color(p.st_wait_text).child(ico(IconName::LoaderCircle, 9., p.st_wait_text))))
        .on_click(move |_, _, cx| {
            cx.stop_propagation();
            cx.open_url(&url)
        })
        .into_any_element()
}

/// A card status as a small chip.
fn status_chip(id: &str, cx: &App) -> Div {
    let p = pal(cx);
    let color = match id {
        "todo" => p.fg3,
        "in-progress" => p.st_run,
        "in-review" => p.st_wait,
        "completed" => p.st_done,
        _ => p.fg2,
    };
    row().flex_none().gap(px(4.)).child(dot(color, 6.)).child(div().text_size(px(11.)).text_color(color).child(status_label(id)))
}

/// `status_indicators = "symbols"`: a distinct static shape per
/// state (colour-blind safe) instead of coloured dots.
pub fn status_symbol(s: Status, cx: &App) -> Div {
    let p = pal(cx);
    let (icon, color) = match s {
        Status::Working => (IconName::LoaderCircle, p.st_run),
        Status::Waiting => (IconName::CircleQuestionMark, p.st_wait),
        Status::Done => (IconName::CircleCheck, p.st_done),
        Status::Unseen => (IconName::BellDot, p.st_done),
        Status::Idle => (IconName::CircleDashed, p.st_idle),
        Status::Error => (IconName::CircleX, p.st_err),
    };
    div().size(px(14.)).flex_none().flex().items_center().justify_center().child(ico(icon, 13., color))
}

impl Render for Sidebar {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        let delete_ask = self.delete_ask.clone().map(|ask| self.delete_dialog(ask, window, cx));
        let kept_dialog = self.kept_dialog(window, cx);
        let externals = self.externals_dialog(window, cx);
        let links = self.links_dialog(window, cx);
        let place = self.state.read(cx).place;
        let mac = cfg!(target_os = "macos");
        let top = row()
            .id("side-top")
            .h(px(48.))
            .flex_none()
            .pl(px(if mac { 76. } else { 8. }))
            .pr(px(4.))
            .gap(px(8.))
            // Only the logo and the empty part drag the window: on Windows a drag
            // area is the OS caption and takes the click before a button inside it.
            .child(row().id("side-drag").flex_1().h_full().gap(px(8.)).window_control_area(WindowControlArea::Drag).child(logo(28., cx)))
            .child(icon_button_sized("side-search", IconName::Search, format!("{} · Ctrl K", t("palette.title")), 28., 14., cx).on_click(cx.listener(|_, _, window, cx| {
                window.dispatch_action(Box::new(TogglePalette), cx);
            })))
            .child(icon_button_sized("side-collapse", IconName::PanelLeft, t("sidebar.hide"), 28., 14., cx).on_click(cx.listener(|_, _, _, cx| cx.emit(SidebarEvent::Collapse))));
        let new_task = row()
            .id("new-task")
            .h(px(32.))
            .flex_none()
            .mb(px(8.))
            .pl(px(10.))
            .pr(px(8.))
            .gap(px(8.))
            .rounded(px(6.))
            .bg(p.lift)
            .shadow(p.lift_shadow())
            .cursor_pointer()
            .hover(|s| s.bg(p.sheet))
            .child(ico(IconName::Plus, 14., p.accent_text))
            .child(div().flex_1().text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(t("task.new")))
            .child(kbd("Ctrl N", cx))
            .on_click(cx.listener(|this, _, _, cx| {
                this.state.update(cx, |s, cx| {
                    s.request(UiRequest::NewTask(String::new()));
                    cx.notify();
                })
            }));
        let agents_on = matches!(place, Place::Hub(_));
        let project_on = matches!(place, Place::Project(v) if v != ProjectView::Code);
        let code_on = matches!(place, Place::Project(ProjectView::Code));
        let git_on = matches!(place, Place::Git(_));
        let tabs_on = place == Place::Tabs;
        let nav = col()
            .flex_none()
            .gap(px(1.))
            .mb(px(12.))
            .child(
                self.nav_item("nav-agents", IconName::Bot, t("nav.agents"), agents_on, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let last = match this.state.read(cx).place {
                            Place::Hub(v) => v,
                            _ => HubTab::Sessions,
                        };
                        this.go(Place::Hub(last), cx)
                    }))
                    .map(|d| Self::selection(d, "nav-agents", agents_on, cx)),
            )
            .child(
                self.nav_item("nav-project", IconName::Layers, t("nav.project"), project_on, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        let last = match this.state.read(cx).place {
                            Place::Project(v) if v != ProjectView::Code => v,
                            _ => ProjectView::Plan,
                        };
                        this.go(Place::Project(last), cx)
                    }))
                    .map(|d| Self::selection(d, "nav-project", project_on, cx)),
            )
            // Project › Code, one click from anywhere.
            .child(
                self.nav_item("nav-code", IconName::FileCode, t("project.code"), code_on, cx)
                    .on_click(cx.listener(|this, _, _, cx| this.go(Place::Project(ProjectView::Code), cx)))
                    .map(|d| Self::selection(d, "nav-code", code_on, cx)),
            )
            // Tabs and panes of a worktree.
            .child(
                self.nav_item("nav-tabs", IconName::PanelsTopLeft, t("nav.tabs"), tabs_on, cx)
                    .on_click(cx.listener(|this, _, _, cx| {
                        let state = this.state.clone();
                        crate::places::tabs::open_in_tabs(&state, None, None, cx);
                    }))
                    .map(|d| Self::selection(d, "nav-tabs", tabs_on, cx)),
            )
            .child(
                self.nav_item("nav-git", IconName::GitBranch, t("nav.git"), git_on, cx)
                    .on_click(cx.listener(|this, _, _, cx| this.go(Place::Git(crate::state::GitView::Changes), cx)))
                    .map(|d| Self::selection(d, "nav-git", git_on, cx)),
            );
        let foot = row()
            .flex_none()
            .pt(px(4.))
            .gap(px(2.))
            .child(icon_button_sized("foot-settings", IconName::Settings, format!("{} · Ctrl ,", t("nav.settings")), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                this.state.update(cx, |s, cx| {
                    s.request(UiRequest::Settings);
                    cx.notify();
                })
            })))
            .child(div().flex_1())
            .child(icon_button_sized("foot-theme", if p.dark { IconName::Moon } else { IconName::Sun }, t("settings.toggle_theme"), 28., 14., cx).on_click(cx.listener(|_, _, window, cx| {
                window.dispatch_action(Box::new(ToggleTheme), cx);
            })));
        let width = self.width(cx);
        // Drag the sidebar's edge to resize it (remembered).
        let edge = div()
            .id("side-resize")
            .absolute()
            .top_0()
            .bottom_0()
            .right(px(-4.))
            .w(px(8.))
            .cursor_col_resize()
            .on_drag(SideResize, |_, _, _, cx| cx.new(|_| DragGhost(String::new())))
            .on_click(cx.listener(|this, ev: &ClickEvent, _, cx| {
                // Double-click: back to the default width.
                if ev.click_count() > 1 {
                    this.set_prefs(cx, |p| p.width = side_prefs::DEFAULT_WIDTH);
                }
            }));
        col()
            .id("sidebar")
            .relative()
            .w(px(width))
            .h_full()
            .flex_none()
            .px(px(8.))
            .pb(px(8.))
            .on_drag_move(cx.listener(|this, ev: &DragMoveEvent<SideResize>, _, cx| {
                let w = SidebarPrefs::clamp_width(f32::from(ev.event.position.x - ev.bounds.left()));
                this.state.update(cx, |s, _| s.prefs.sidebar.width = w);
                this.width_dirty = true;
                cx.notify();
            }))
            .child(top)
            .child(new_task)
            .child(nav)
            .child(self.ws_header(window, cx))
            .child(self.tree(cx))
            .children(self.kept_notice(cx))
            .children(self.guide_entry(cx))
            .child(foot)
            .child(edge)
            .children(delete_ask)
            .children(kept_dialog)
            .children(externals)
            .children(links)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn programs_with_run_become_menu_entries() {
        let v = super::parse_programs(r#"{"programs": {"lazygit": {"name": "Git"}, "claude-alt": {"name": "Claude (alt)", "run": ["my-claude", "--model", "big one"]}, "x": {"run": ["x"]}}}"#);
        assert_eq!(v, vec![("Claude (alt)".to_string(), "my-claude --model \"big one\"".to_string()), ("x".to_string(), "x".to_string())]);
        assert!(super::parse_programs("not json").is_empty());
    }
}
