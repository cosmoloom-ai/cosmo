//! Tabs: general tabs and panes of a worktree. Every surface is a tab — a terminal, an
//! agent session (its chat, the session page itself), a file, a diff —
//! inside a tab group; groups split right or down and nest
//! ([`cosmo_core::tabs`] holds the rules). Each worktree owns its own
//! layout: the header's folder switch swaps the whole pane tree.
//!
//! - Drag a tab within its strip to reorder, onto another group to move it,
//!   onto a group's edge to open a new group there (drop zones, with
//!   the same highlight); dividers drag and the layout is kept per worktree.
//! - An empty group shows the landing: `/` searches agents, terminals
//!   and files; new terminal and new agent sit on top.
//! - Ctrl+Tab is the recent-tab switcher (hold Ctrl, Tab moves on,
//!   releasing Ctrl or Enter switches); Mod+Shift+] / [ step through the
//!   group's tabs, Mod+Alt+] / [ through the tabs of the same type; Mod+T a
//!   new terminal tab, Mod+W closes the tab, Mod+Alt+W every file tab;
//!   Split keys split the group (a terminal tab's split gets a new
//!   terminal, as the "Split terminal right / down" does).
//! - The header's window button opens this worktree's tabs in a window of
//!   their own (pop-out, `places::popout`); both windows show the
//!   same layout.
//!
//! The processes behind tabs are the workspace's own: a terminal tab is
//! one of its terminals (closing the tab closes it), an agent
//! tab one of its sessions (closing the tab leaves the session running).

use crate::agents::AgentsView;
use crate::agents::code::{CodeEvent, CodeViewer};
use crate::state::{AppState, LaunchOpts, Place, UiRequest};
use crate::theme::pal;
use crate::ui::browser::{BrowserEvent, BrowserView};
use crate::ui::terminal::TerminalView;
use crate::ui::{FluentBuilder, blocking, ico, row, t, tf};
use cosmo_core::panes::{Axis, Node, Pane, Rect};
use cosmo_core::store::Store;
use cosmo_core::tabs::{self, Tab, TabKind, TabLayout, Zone};
use gpui_kit::assets::IconName;
use serde::Serialize;
use gpui_kit::*;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};

actions!(
    tab_groups,
    [
        RecentTab,
        RecentTabBack,
        NextTabAll,
        PreviousTabAll,
        NextTabSameType,
        PreviousTabSameType,
        NewTerminalTab,
        NewBrowserTab,
        CloseActiveTab,
        CloseFileTabs,
        SplitGroupRight,
        SplitGroupDown,
        OpenTabs,
        PopOutTabs,
        PopOutBoard
    ]
);

/// The key context of the tab groups: their keys work only there.
pub const CONTEXT: &str = "TabGroups";

/// Tab keys, in the tab groups only (listed and remappable in
/// `keymap`).
pub fn bind_keys(cx: &mut App) {
    let c = Some(CONTEXT);
    cx.bind_keys([KeyBinding::new("ctrl-tab", RecentTab, c), KeyBinding::new("ctrl-shift-tab", RecentTabBack, c)]);
    if cfg!(target_os = "macos") {
        cx.bind_keys([
            KeyBinding::new("cmd-shift-]", NextTabAll, c),
            KeyBinding::new("cmd-shift-[", PreviousTabAll, c),
            KeyBinding::new("cmd-alt-]", NextTabSameType, c),
            KeyBinding::new("cmd-alt-[", PreviousTabSameType, c),
            KeyBinding::new("cmd-t", NewTerminalTab, c),
            KeyBinding::new("cmd-w", CloseActiveTab, c),
            KeyBinding::new("cmd-alt-w", CloseFileTabs, c),
            KeyBinding::new("cmd-d", SplitGroupRight, c),
            KeyBinding::new("cmd-shift-d", SplitGroupDown, c),
        ]);
    } else {
        cx.bind_keys([
            KeyBinding::new("ctrl-shift-]", NextTabAll, c),
            KeyBinding::new("ctrl-shift-[", PreviousTabAll, c),
            KeyBinding::new("ctrl-alt-]", NextTabSameType, c),
            KeyBinding::new("ctrl-alt-[", PreviousTabSameType, c),
            KeyBinding::new("ctrl-t", NewTerminalTab, c),
            KeyBinding::new("ctrl-w", CloseActiveTab, c),
            KeyBinding::new("ctrl-alt-w", CloseFileTabs, c),
            KeyBinding::new("ctrl-shift-d", SplitGroupRight, c),
            KeyBinding::new("alt-shift-d", SplitGroupDown, c),
        ]);
    }
}

/// How long a new agent session started from a group may take to appear
/// and still land in that group.
const AGENT_WAIT: Duration = Duration::from_secs(600);

/// What every window's tab views share: the layouts on screen (so a
/// pop-out window and the main one show the same tabs), tabs other places
/// asked to open, and the app's state for the global actions.
#[derive(Default)]
struct Shared {
    layouts: HashMap<String, TabLayout>,
    /// (workspace root, worktree folder, what to open).
    pending: Vec<(PathBuf, Option<PathBuf>, Option<TabKind>)>,
    state: Option<WeakEntity<AppState>>,
    main: Option<AnyWindowHandle>,
    registered: bool,
    /// The layout the main window's Tabs place drew last.
    shown: Option<String>,
}

impl Global for Shared {}

fn same(a: &Path, b: &Path) -> bool {
    cosmo_core::worktree_meta::key(a) == cosmo_core::worktree_meta::key(b)
}

fn layout_key(root: &Path, folder: &Path) -> String {
    format!("{}|{}", cosmo_core::worktree_meta::key(root), cosmo_core::worktree_meta::key(folder))
}

/// The main window's app state and window (called when it opens): the
/// global tab actions (open the tabs, pop-out windows) act on them.
pub fn register(state: &Entity<AppState>, window: &Window, cx: &mut App) {
    let first = !cx.default_global::<Shared>().registered;
    let g = cx.default_global::<Shared>();
    g.state = Some(state.downgrade());
    g.main = Some(window.window_handle());
    g.registered = true;
    if !first {
        return;
    }
    cx.on_action(|_: &OpenTabs, cx| {
        if let Some(state) = shared_state(cx) {
            open_in_tabs(&state, None, None, cx);
        }
    });
    // A new browser tab, its address bar waiting (anywhere in the app).
    cx.on_action(|_: &NewBrowserTab, cx| crate::ui::browser::open("", cx));
    cx.on_action(|_: &PopOutTabs, cx| {
        let Some(state) = shared_state(cx) else { return };
        let Some(root) = state.read(cx).ws.as_ref().map(|w| w.root.clone()) else { return };
        crate::places::popout::open_tabs(state, root.clone(), root, cx);
    });
    cx.on_action(|_: &PopOutBoard, cx| {
        if let Some(state) = shared_state(cx) {
            crate::places::popout::open_board(state, cx);
        }
    });
}

fn shared_state(cx: &App) -> Option<Entity<AppState>> {
    cx.try_global::<Shared>()?.state.as_ref()?.upgrade()
}

/// The app's state, for code that runs outside its views (the right-click
/// menu's Send to Agent, the browser's links).
pub fn app_state(cx: &App) -> Option<Entity<AppState>> {
    shared_state(cx)
}

/// What the focused tab of the main window's Tabs place shows (the
/// place drawn last), if it has one.
pub fn active_kind(cx: &App) -> Option<TabKind> {
    let g = cx.try_global::<Shared>()?;
    let l = g.layouts.get(g.shown.as_ref()?)?;
    l.tab(l.active_tab()?).map(|t| t.kind.clone())
}

/// The main window (pop-outs close with it).
pub fn main_window(cx: &App) -> Option<AnyWindowHandle> {
    cx.try_global::<Shared>()?.main
}

/// Show the Tabs place of the active workspace, in worktree `folder`
/// (the one shown last by default), opening `kind` there.
pub fn open_in_tabs(state: &Entity<AppState>, folder: Option<PathBuf>, kind: Option<TabKind>, cx: &mut App) {
    let Some(root) = state.read(cx).ws.as_ref().map(|w| w.root.clone()) else { return };
    cx.default_global::<Shared>().pending.push((root, folder, kind));
    state.update(cx, |s, cx| {
        s.place = Place::Tabs;
        cx.notify();
    });
}

/// The worktree folder `dir` lies in: the deepest of the workspace and its
/// git worktrees holding it.
pub fn worktree_of(root: &Path, dir: &Path) -> PathBuf {
    cosmo_core::worktrees::list(root)
        .into_iter()
        .map(|w| w.path)
        .chain(std::iter::once(root.to_path_buf()))
        .filter(|p| cosmo_core::git::inside(dir, p))
        .max_by_key(|p| p.components().count())
        .unwrap_or_else(|| root.to_path_buf())
}

/// A tab being dragged, and what the drag shows under the pointer.
#[derive(Clone)]
pub struct DraggedTab {
    tab: String,
    label: SharedString,
    icon: IconName,
}

impl Render for DraggedTab {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = pal(cx);
        row()
            .h(px(28.))
            .px(px(10.))
            .gap(px(6.))
            .rounded(px(6.))
            .bg(p.raised)
            .shadow(p.pop_shadow())
            .text_size(px(12.))
            .text_color(p.fg)
            .font_family(crate::fonts::UI)
            .child(ico(self.icon, 13., p.fg3))
            .child(self.label.clone())
    }
}

/// A divider between groups being dragged (as in the Terminal place).
struct DividerDrag {
    path: Vec<usize>,
    index: usize,
    axis: Axis,
    start: Point<Pixels>,
    from: Pane,
    tree: Pane,
}

enum Menu {
    /// New tab in this group (the strip's +, the header's +).
    New(String),
    /// A tab's right-click menu.
    Tab(String, Point<Pixels>),
    /// The worktree switch.
    Folder,
}

/// One row of an empty group's landing.
#[derive(Clone)]
enum Pick {
    NewTerminal,
    NewAgent,
    Open(TabKind),
}

pub struct TabsPlace {
    state: Entity<AppState>,
    root: PathBuf,
    folder: PathBuf,
    store: Option<Store>,
    /// A window of its own (pop-out): asked-for tabs go to the main one.
    popout: bool,
    focus: FocusHandle,
    /// Terminal views by shell id, or `run:<id>` for an agent's terminal.
    terms: HashMap<String, (Entity<TerminalView>, Vec<Subscription>)>,
    agents: HashMap<String, Entity<AgentsView>>,
    code: HashMap<String, (Entity<CodeViewer>, Subscription)>,
    /// Browser panes by tab id.
    browsers: HashMap<String, (Entity<BrowserView>, Subscription)>,
    /// The group and drop zone a dragged tab is over.
    hover: Option<(String, Zone)>,
    boxes: Rc<RefCell<HashMap<Vec<usize>, Bounds<Pixels>>>>,
    divider: Option<DividerDrag>,
    /// Each empty group's landing: its search and the picked row.
    landing: HashMap<String, (String, usize)>,
    /// "/" asks a group's landing search for the keys (a counter).
    landing_focus: HashMap<String, u64>,
    files: Option<Arc<Vec<String>>>,
    files_loading: bool,
    /// Ctrl+Tab: the tabs most recently used first, and the one picked.
    switcher: Option<(Vec<String>, usize)>,
    menu: Option<Menu>,
    /// The tab being renamed, and which rename it is (the field's key).
    renaming: Option<(String, u64)>,
    rename_n: u64,
    /// Give the focused group's content the keys at the next frame.
    want_focus: bool,
    /// A new agent session asked for from a group: (group, runs before, since).
    waiting_agent: Option<(String, HashSet<String>, Instant)>,
    worktrees: Vec<PathBuf>,
    /// A terminal tab's shell is being started (it starts off the window's
    /// thread): looked for more often than the app's tick, and the keys go
    /// to its view once it runs.
    starting: bool,
    polling: bool,
    _subs: Vec<Subscription>,
}

impl TabsPlace {
    /// The tabs of workspace `root`, worktree `folder` (`popout`: in a
    /// window of their own).
    pub fn new(state: Entity<AppState>, root: PathBuf, folder: PathBuf, popout: bool, cx: &mut Context<Self>) -> Self {
        if !cx.has_global::<Shared>() {
            cx.set_global(Shared::default());
        }
        let subs = vec![
            cx.observe(&state, |this, _, cx| {
                this.drain(cx);
                this.prune(cx);
                cx.notify();
            }),
            cx.observe_global::<Shared>(|_, cx| cx.notify()),
        ];
        let store = state.read(cx).open_list().iter().find(|w| same(w.root(), &root)).map(|w| w.ws.store.clone());
        let mut this = Self {
            state,
            root,
            folder,
            store,
            popout,
            focus: cx.focus_handle(),
            terms: HashMap::new(),
            agents: HashMap::new(),
            code: HashMap::new(),
            browsers: HashMap::new(),
            hover: None,
            boxes: Rc::default(),
            divider: None,
            landing: HashMap::new(),
            landing_focus: HashMap::new(),
            files: None,
            files_loading: false,
            switcher: None,
            menu: None,
            renaming: None,
            rename_n: 0,
            want_focus: true,
            waiting_agent: None,
            worktrees: vec![],
            starting: false,
            polling: false,
            _subs: subs,
        };
        this.ensure_loaded(cx);
        this.drain(cx);
        this
    }

    fn key(&self) -> String {
        layout_key(&self.root, &self.folder)
    }

    /// While a terminal tab's shell starts, look for it every few frames
    /// rather than at the app's tick, so the tab fills as soon as it runs.
    fn watch_starting(&mut self, cx: &mut Context<Self>) {
        if self.polling {
            return;
        }
        self.polling = true;
        let root = self.root.clone();
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(std::time::Duration::from_millis(30)).await;
                let more = this.update(cx, |this, cx| {
                    let more = this.state.update(cx, |s, cx| {
                        let Some(shells) = s.shells_at(&root) else { return false };
                        let came = shells.poll_started();
                        let more = shells.any_starting();
                        if came {
                            s.revision += 1;
                            cx.notify();
                        }
                        more
                    });
                    this.polling = more;
                    more
                });
                if !more.unwrap_or(false) {
                    break;
                }
            }
        })
        .detach();
    }

    fn ensure_loaded(&mut self, cx: &mut App) {
        let key = self.key();
        if cx.default_global::<Shared>().layouts.contains_key(&key) {
            return;
        }
        let l = self.store.as_ref().map(|s| tabs::load(s, &self.folder)).unwrap_or_default();
        cx.default_global::<Shared>().layouts.insert(key, l);
    }

    /// The worktree's layout now.
    pub fn layout(&self, cx: &App) -> TabLayout {
        cx.try_global::<Shared>().and_then(|g| g.layouts.get(&self.key())).cloned().unwrap_or_default()
    }

    /// Change the layout: kept on disk, every window showing it redraws.
    fn edit<R>(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&mut TabLayout) -> R) -> R {
        let mut l = self.layout(cx);
        let r = f(&mut l);
        if let Some(store) = &self.store {
            tabs::save(store, &self.folder, &l);
        }
        let key = self.key();
        cx.update_global::<Shared, _>(|g, _| {
            g.layouts.insert(key, l);
        });
        cx.notify();
        r
    }

    /// Show another worktree's tabs (the whole pane tree swaps).
    fn switch_folder(&mut self, folder: PathBuf, cx: &mut Context<Self>) {
        if same(&folder, &self.folder) {
            return;
        }
        self.folder = folder;
        self.files = None;
        self.landing.clear();
        self.switcher = None;
        self.ensure_loaded(cx);
        self.want_focus = true;
        cx.notify();
    }

    /// Tabs other places asked to open (the main window's tabs only).
    fn drain(&mut self, cx: &mut Context<Self>) {
        if self.popout {
            return;
        }
        let root = self.root.clone();
        let mine: Vec<(Option<PathBuf>, Option<TabKind>)> = {
            let Some(g) = cx.try_global::<Shared>() else { return };
            if !g.pending.iter().any(|(r, _, _)| same(r, &root)) {
                return;
            }
            let g = cx.default_global::<Shared>();
            let (mine, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut g.pending).into_iter().partition(|(r, _, _)| same(r, &root));
            g.pending = rest;
            mine.into_iter().map(|(_, f, k)| (f, k)).collect()
        };
        for (folder, kind) in mine {
            if let Some(f) = folder {
                self.switch_folder(f, cx);
            }
            match kind {
                // A new browser tab, also beside an empty one.
                Some(kind @ TabKind::Browser { .. }) if kind == (TabKind::Browser { url: String::new() }) => {
                    self.edit(cx, |l| l.open_new(kind, None));
                }
                Some(kind) => {
                    self.edit(cx, |l| l.open(kind, None));
                }
                None => {}
            }
            self.want_focus = true;
        }
    }

    /// Tabs whose terminal or session is gone close; a session asked for
    /// from a group opens there once it appears.
    fn prune(&mut self, cx: &mut Context<Self>) {
        let (shells, runs) = {
            let s = self.state.read(cx);
            let Some(w) = s.open_list().into_iter().find(|w| same(w.root(), &self.root)) else { return };
            let shells: Option<HashSet<String>> = w.shells.map(|x| x.list().iter().map(|s| s.id().to_string()).collect());
            let runs: Vec<(String, PathBuf)> = w.runs.iter().map(|r| (r.id.clone(), r.cwd.clone())).collect();
            (shells, runs)
        };
        let run_ids: HashSet<String> = runs.iter().map(|(id, _)| id.clone()).collect();
        let dead = |k: &TabKind| match k {
            TabKind::Terminal { shell } => shells.as_ref().is_some_and(|s| !s.contains(shell)),
            TabKind::Agent { run } => !run_ids.contains(run),
            _ => false,
        };
        if self.layout(cx).tabs().iter().any(|t| dead(&t.kind)) {
            self.edit(cx, |l| l.retain(|k| !dead(k)));
        }
        if let Some(s) = &shells {
            self.terms.retain(|id, _| id.starts_with("run:") || s.contains(id));
        }
        self.terms.retain(|id, _| id.strip_prefix("run:").is_none_or(|r| run_ids.contains(r)));
        self.agents.retain(|id, _| run_ids.contains(id));
        if let Some((group, before, since)) = self.waiting_agent.clone() {
            let new = runs.iter().find(|(id, cwd)| !before.contains(id) && (cosmo_core::git::inside(cwd, &self.folder) || same(cwd, &self.folder)));
            if let Some((id, _)) = new {
                let kind = TabKind::Agent { run: id.clone() };
                self.waiting_agent = None;
                self.edit(cx, |l| l.open(kind, Some(&group)));
                self.want_focus = true;
            } else if since.elapsed() > AGENT_WAIT {
                self.waiting_agent = None;
            }
        }
    }

    // ---- actions --------------------------------------------------------------

    fn activate(&mut self, tab: &str, cx: &mut Context<Self>) {
        let tab = tab.to_string();
        self.edit(cx, |l| l.activate(&tab));
        self.want_focus = true;
    }

    /// A new terminal in the worktree, as a tab of `group` (the focused one).
    fn new_terminal(&mut self, group: Option<String>, cx: &mut Context<Self>) {
        self.menu = None;
        let (root, cwd) = (self.root.clone(), self.folder.clone());
        let opened = self.state.update(cx, |s, cx| {
            let res = s.shells_at(&root).map(|sh| sh.open(&cwd));
            let id = match res {
                Some(Ok(id)) => Some(id),
                Some(Err(e)) => {
                    s.toast(format!("{e:#}"), true);
                    None
                }
                None => None,
            };
            s.changed();
            cx.notify();
            id
        });
        if let Some(id) = opened {
            self.edit(cx, |l| l.open(TabKind::Terminal { shell: id }, group.as_deref()));
            self.want_focus = true;
        }
    }

    /// The launcher for a new agent session in this worktree; the session
    /// opens as a tab of `group` once it starts.
    fn new_agent(&mut self, group: Option<String>, cx: &mut Context<Self>) {
        self.menu = None;
        let group = group.unwrap_or_else(|| self.layout(cx).focused);
        let before: HashSet<String> = {
            let s = self.state.read(cx);
            s.open_list().into_iter().find(|w| same(w.root(), &self.root)).map(|w| w.runs.iter().map(|r| r.id.clone()).collect()).unwrap_or_default()
        };
        self.waiting_agent = Some((group, before, Instant::now()));
        let cwd = self.folder.clone();
        self.state.update(cx, |s, cx| {
            s.request(UiRequest::Launch(LaunchOpts { session: true, cwd: Some(cwd), ..Default::default() }));
            cx.notify();
        });
    }

    fn open_kind(&mut self, kind: TabKind, group: Option<String>, cx: &mut Context<Self>) {
        self.menu = None;
        self.edit(cx, |l| l.open(kind, group.as_deref()));
        self.want_focus = true;
    }

    /// Close a tab; a terminal tab closes its terminal.
    fn close_tab(&mut self, tab: &str, cx: &mut Context<Self>) {
        self.menu = None;
        let kind = self.layout(cx).tab(tab).map(|t| t.kind.clone());
        let tab = tab.to_string();
        self.edit(cx, |l| l.close(&tab));
        self.code.remove(&tab);
        self.browsers.remove(&tab);
        if let Some(TabKind::Terminal { shell }) = kind {
            let root = self.root.clone();
            self.terms.remove(&shell);
            self.state.update(cx, |s, cx| {
                if let Some(sh) = s.shells_at(&root) {
                    sh.close(&shell);
                }
                if s.selected_shell.as_deref() == Some(shell.as_str()) {
                    s.selected_shell = None;
                }
                s.changed();
                cx.notify();
            });
        }
        self.want_focus = true;
    }

    fn close_others(&mut self, tab: &str, cx: &mut Context<Self>) {
        let l = self.layout(cx);
        let Some(g) = l.group_of(tab).and_then(|g| l.group(g)) else { return };
        let others: Vec<String> = g.tabs.iter().filter(|t| t.id != tab).map(|t| t.id.clone()).collect();
        for t in others {
            self.close_tab(&t, cx);
        }
    }

    fn close_active(&mut self, cx: &mut Context<Self>) {
        if let Some(t) = self.layout(cx).active_tab().map(str::to_string) {
            self.close_tab(&t, cx);
        }
    }

    /// "Close all editor tabs" (Mod+Alt+W).
    fn close_file_tabs(&mut self, cx: &mut Context<Self>) {
        let files: Vec<String> = self.layout(cx).tabs().iter().filter(|t| t.kind.is_file()).map(|t| t.id.clone()).collect();
        for t in files {
            self.close_tab(&t, cx);
        }
    }

    /// Split the focused group: a terminal tab's split opens a new terminal
    /// beside it ("Split terminal right / down"); otherwise the new
    /// group starts empty, on its landing.
    fn split(&mut self, axis: Axis, cx: &mut Context<Self>) {
        let l = self.layout(cx);
        let terminal = l.active_tab().and_then(|t| l.tab(t)).is_some_and(|t| matches!(t.kind, TabKind::Terminal { .. }));
        let focused = l.focused.clone();
        let new = self.edit(cx, |l| l.split(&focused, axis, false));
        if terminal && new.is_some() {
            self.new_terminal(new, cx);
        }
        self.want_focus = true;
    }

    fn cycle(&mut self, forward: bool, same_type: bool, cx: &mut Context<Self>) {
        if let Some(t) = self.layout(cx).cycle(forward, same_type) {
            self.activate(&t, cx);
        }
    }

    /// Ctrl+Tab: open the switcher on the previous tab, or move on in it.
    fn recent(&mut self, forward: bool, cx: &mut Context<Self>) {
        match &mut self.switcher {
            Some((list, at)) => {
                let n = list.len().max(1);
                *at = if forward { (*at + 1) % n } else { (*at + n - 1) % n };
            }
            None => {
                let list = self.layout(cx).recent_tabs();
                if list.len() < 2 {
                    return;
                }
                let at = if forward { 1 } else { list.len() - 1 };
                self.switcher = Some((list, at));
            }
        }
        cx.notify();
    }

    fn commit_switcher(&mut self, cx: &mut Context<Self>) {
        if let Some((list, at)) = self.switcher.take()
            && let Some(t) = list.get(at)
        {
            self.activate(&t.clone(), cx);
        }
        cx.notify();
    }

    fn drop_tab(&mut self, tab: &str, group: &str, zone: Zone, cx: &mut Context<Self>) {
        self.hover = None;
        let (tab, group) = (tab.to_string(), group.to_string());
        self.edit(cx, |l| l.drop_tab(&tab, &group, zone));
        self.want_focus = true;
    }

    fn drop_before(&mut self, tab: &str, group: &str, index: usize, cx: &mut Context<Self>) {
        self.hover = None;
        let (tab, group) = (tab.to_string(), group.to_string());
        self.edit(cx, |l| l.move_tab(&tab, &group, Some(index)));
        self.want_focus = true;
    }

    fn start_rename(&mut self, tab: String, _window: &mut Window, cx: &mut Context<Self>) {
        self.menu = None;
        self.rename_n += 1;
        self.renaming = Some((tab, self.rename_n));
        cx.notify();
    }

    /// Keep the tab's name (`None`: cancelled; an empty name goes back to
    /// the default).
    fn finish_rename(&mut self, name: Option<String>, cx: &mut Context<Self>) {
        let Some((id, _)) = self.renaming.take() else { return };
        if let Some(name) = name {
            self.edit(cx, |l| l.rename(&id, Some(&name)));
        }
        self.want_focus = true;
        cx.notify();
    }

    fn pop_out(&mut self, cx: &mut Context<Self>) {
        crate::places::popout::open_tabs(self.state.clone(), self.root.clone(), self.folder.clone(), cx);
    }

    // ---- what a tab shows -----------------------------------------------------

    fn title(&self, tab: &Tab, cx: &App) -> (String, IconName) {
        if let Some(l) = &tab.label {
            return (l.clone(), kind_icon(&tab.kind));
        }
        let s = self.state.read(cx);
        let ws = s.open_list().into_iter().find(|w| same(w.root(), &self.root));
        let name = match &tab.kind {
            TabKind::Terminal { shell } => ws.as_ref().and_then(|w| w.shells?.get(shell)).map(|x| crate::places::terminal::shell_name(&x.entry)).unwrap_or_else(|| t("term.name")),
            TabKind::Agent { run } => ws.as_ref().and_then(|w| w.run(run)).map(|r| r.title.clone()).unwrap_or_else(|| t("tabs.agent")),
            TabKind::File { path } => file_name(path),
            TabKind::Diff { path } => tf("tabs.diff_title", &[("name", &file_name(path))]),
            TabKind::Pr { number } => format!("#{number}"),
            TabKind::Browser { url } => match self.browsers.get(&tab.id) {
                Some((v, _)) => v.read(cx).tab_title(),
                None => crate::ui::browser::tab_title("", url),
            },
        };
        (name, kind_icon(&tab.kind))
    }

    fn terminal_view(&mut self, key: String, session: Arc<cosmo_core::term::TermSession>, cwd: PathBuf, live: bool, window: &mut Window, cx: &mut Context<Self>) -> Entity<TerminalView> {
        // A terminal whose session started over (its background core went
        // away) gets a new view.
        if let Some((v, _)) = self.terms.get(&key)
            && v.read(cx).shows(&session)
        {
            return v.clone();
        }
        let view = cx.new(|cx| {
            let mut v = TerminalView::new(session, live, window, cx);
            v.set_cwd(cwd);
            v
        });
        // Only what the tab shows of the view redraws it, not every frame
        // of the terminal's output.
        let changed = cx.subscribe(&view, |_, _, ev: &crate::ui::terminal::TerminalEvent, cx| {
            if matches!(ev, crate::ui::terminal::TerminalEvent::Changed) {
                cx.notify();
            }
        });
        self.terms.insert(key, (view.clone(), vec![changed]));
        view
    }

    /// The active tab's content for the script, and the handle that takes
    /// the keys there. Views live here; the script places them by key.
    fn content(&mut self, tab: &Tab, window: &mut Window, cx: &mut Context<Self>) -> (Content, Option<FocusHandle>) {
        let me = cx.entity_id().as_u64();
        match tab.kind.clone() {
            TabKind::Terminal { shell } => {
                let found = {
                    let s = self.state.read(cx);
                    let w = s.open_list().into_iter().find(|w| same(w.root(), &self.root));
                    w.and_then(|w| w.shells).and_then(|sh| sh.get(&shell).map(|x| (x.session.clone(), x.entry.cwd.clone(), x.error.clone(), sh.starting(&shell))))
                };
                match found {
                    Some((None, _, _, true)) => {
                        // Its workspace, in the background since startup,
                        // has not started it yet: shown here, it starts.
                        let root = self.root.clone();
                        self.state.update(cx, |s, _| s.shells_at(&root).is_some_and(|x| x.wake(&shell)));
                        self.starting = true;
                        (Content::Starting, None)
                    }
                    Some((Some(session), cwd, _, _)) => {
                        let view = self.terminal_view(shell.clone(), session, cwd, true, window, cx);
                        let key = format!("tabs-{me}-term-{shell}");
                        crate::ui::terminal::put(key.clone(), &view);
                        (Content::Terminal { key }, Some(view.read(cx).focus_handle(cx)))
                    }
                    Some((None, _, err, _)) => (Content::Failed { error: err.unwrap_or_default() }, None),
                    None => (Content::Missing, None),
                }
            }
            TabKind::Agent { run } => {
                let active = self.state.read(cx).is_active(&self.root) && self.state.read(cx).run(&run).is_some();
                if active {
                    let state = self.state.clone();
                    let view = match self.agents.get(&run) {
                        Some(v) => v.clone(),
                        None => {
                            let r = run.clone();
                            let v = cx.new(|cx| AgentsView::pinned(state, r, window, cx));
                            self.agents.insert(run.clone(), v.clone());
                            v
                        }
                    };
                    let key = format!("tabs-{me}-agent-{run}");
                    crate::overlays::task_natives::put_view(key.clone(), view.clone().into());
                    return (Content::View { key }, Some(view.read(cx).focus_handle(cx)));
                }
                // A workspace in the background (a pop-out window): the
                // agent's own terminal.
                let root = self.root.clone();
                let found = self.state.update(cx, |s, _| {
                    let live = s.open_list().into_iter().find(|w| same(w.root(), &root)).and_then(|w| w.run(&run).map(|r| (r.state.is_live(), r.cwd.clone())));
                    let session = s.orch_at(&root).and_then(|o| o.terminal(&run));
                    live.zip(session)
                });
                match found {
                    Some(((live, cwd), session)) => {
                        let view = self.terminal_view(format!("run:{run}"), session, cwd, live, window, cx);
                        let key = format!("tabs-{me}-run-{run}");
                        crate::ui::terminal::put(key.clone(), &view);
                        (Content::Terminal { key }, Some(view.read(cx).focus_handle(cx)))
                    }
                    None => (Content::Missing, None),
                }
            }
            TabKind::File { path } | TabKind::Diff { path } => {
                let diff = matches!(tab.kind, TabKind::Diff { .. });
                let view = match self.code.get(&tab.id) {
                    Some((v, _)) => v.clone(),
                    None => {
                        let (state, root) = (self.state.clone(), self.folder.clone());
                        let v = cx.new(|cx| {
                            let mut v = CodeViewer::new(state, None, root, None, window, cx);
                            v.set_bare(true);
                            v.open(path, diff, cx);
                            v
                        });
                        let id = tab.id.clone();
                        let sub = cx.subscribe(&v, move |this, _, ev: &CodeEvent, cx| {
                            if matches!(ev, CodeEvent::Close) {
                                this.close_tab(&id, cx);
                            }
                        });
                        self.code.insert(tab.id.clone(), (v.clone(), sub));
                        v
                    }
                };
                let key = format!("tabs-{me}-code-{}", tab.id);
                crate::overlays::task_natives::put_view(key.clone(), view.clone().into());
                (Content::View { key }, Some(view.read(cx).focus_handle(cx)))
            }
            TabKind::Pr { number } => (Content::Pr { number }, None),
            TabKind::Browser { url } => {
                let view = match self.browsers.get(&tab.id) {
                    Some((v, _)) => v.clone(),
                    None => {
                        let v = cx.new(|cx| BrowserView::new(url, window, cx));
                        let id = tab.id.clone();
                        // The tab keeps the page's address (it opens there
                        // next time) and its name follows the page's title.
                        let sub = cx.subscribe(&v, move |this, _, ev: &BrowserEvent, cx| match ev {
                            BrowserEvent::Navigated(url) => {
                                let url = url.clone();
                                this.edit(cx, |l| l.set_url(&id, &url));
                            }
                            BrowserEvent::Changed => cx.notify(),
                        });
                        self.browsers.insert(tab.id.clone(), (v.clone(), sub));
                        v
                    }
                };
                let key = format!("tabs-{me}-web-{}", tab.id);
                crate::overlays::task_natives::put_view(key.clone(), view.clone().into());
                (Content::View { key }, Some(view.read(cx).focus_handle(cx)))
            }
        }
    }

    // ---- landing --------------------------------------------------------------

    fn want_files(&mut self, cx: &mut Context<Self>) {
        if self.files.is_some() || self.files_loading {
            return;
        }
        self.files_loading = true;
        let folder = self.folder.clone();
        let task = blocking(cx, move || cosmo_core::files::list(&folder).into_iter().filter(|e| !e.dir).map(|e| e.path).collect::<Vec<_>>());
        cx.spawn(async move |this, cx| {
            let files = task.await.unwrap_or_default();
            let _ = this.update(cx, |this, cx| {
                this.files = Some(Arc::new(files));
                this.files_loading = false;
                cx.notify();
            });
        })
        .detach();
    }

    /// The landing's rows for `query`: new terminal and new agent, then the
    /// worktree's sessions and terminals, then files (split-pane
    /// landing searches agents and files).
    fn picks(&self, query: &str, cx: &App) -> Vec<(Pick, String, String, IconName)> {
        let q = query.trim().to_lowercase();
        let hit = |text: &str| q.is_empty() || text.to_lowercase().contains(&q);
        let mut out = vec![];
        if hit(&t("tabs.new_terminal")) {
            out.push((Pick::NewTerminal, t("tabs.new_terminal"), shortcut_hint("tab.newTerminal"), IconName::SquareTerminal));
        }
        if hit(&t("tabs.new_agent")) {
            out.push((Pick::NewAgent, t("tabs.new_agent"), String::new(), IconName::Bot));
        }
        let s = self.state.read(cx);
        if let Some(w) = s.open_list().into_iter().find(|w| same(w.root(), &self.root)) {
            for r in w.runs.iter().filter(|r| cosmo_core::git::inside(&r.cwd, &self.folder) || same(&r.cwd, &self.folder)) {
                if hit(&r.title) {
                    out.push((Pick::Open(TabKind::Agent { run: r.id.clone() }), r.title.clone(), crate::agents::agent_line(r), IconName::Bot));
                }
            }
            for sh in w.shells.map(|x| x.list()).unwrap_or_default() {
                let name = crate::places::terminal::shell_name(&sh.entry);
                if (cosmo_core::git::inside(&sh.entry.cwd, &self.folder) || same(&sh.entry.cwd, &self.folder)) && hit(&name) {
                    out.push((Pick::Open(TabKind::Terminal { shell: sh.id().to_string() }), name, sh.entry.cwd.display().to_string(), IconName::SquareTerminal));
                }
            }
        }
        if !q.is_empty()
            && let Some(files) = &self.files
        {
            let mut found: Vec<(usize, &String)> = files.iter().filter_map(|f| file_score(f, &q).map(|s| (s, f))).collect();
            found.sort_by_key(|(s, f)| (*s, f.len()));
            for (_, f) in found.into_iter().take(30) {
                out.push((Pick::Open(TabKind::File { path: f.clone() }), file_name(f), f.clone(), IconName::File));
            }
        }
        out
    }

    fn pick(&mut self, group: &str, index: usize, cx: &mut Context<Self>) {
        let query = self.landing.get(group).map(|(q, _)| q.clone()).unwrap_or_default();
        let Some((pick, ..)) = self.picks(&query, cx).into_iter().nth(index) else { return };
        let g = Some(group.to_string());
        self.landing.remove(group);
        match pick {
            Pick::NewTerminal => self.new_terminal(g, cx),
            Pick::NewAgent => self.new_agent(g, cx),
            Pick::Open(kind) => self.open_kind(kind, g, cx),
        }
    }

    // ---- divider drags --------------------------------------------------------

    fn start_divider(&mut self, path: Vec<usize>, index: usize, axis: Axis, at: Point<Pixels>, cx: &mut Context<Self>) {
        let tree = self.layout(cx).tree;
        self.divider = Some(DividerDrag { path, index, axis, start: at, from: tree.clone(), tree });
        cx.notify();
    }

    fn divider_to(&mut self, at: Point<Pixels>, cx: &mut Context<Self>) {
        let boxes = self.boxes.clone();
        let Some(d) = self.divider.as_mut() else { return };
        let Some(b) = boxes.borrow().get(&d.path).copied() else { return };
        let (moved, len) = match d.axis {
            Axis::Row => (at.x - d.start.x, b.size.width),
            Axis::Column => (at.y - d.start.y, b.size.height),
        };
        if len <= px(0.) {
            return;
        }
        let mut tree = d.from.clone();
        tree.resize(&d.path, d.index, f32::from(moved) / f32::from(len));
        d.tree = tree;
        cx.notify();
    }

    fn end_divider(&mut self, cx: &mut Context<Self>) {
        let Some(d) = self.divider.take() else { return };
        self.edit(cx, |l| l.tree = d.tree);
    }

    /// The tree as shown: the layout's, or the one a divider drag made.
    fn shown_tree(&self, cx: &App) -> Pane {
        match &self.divider {
            Some(d) => d.tree.clone(),
            None => self.layout(cx).tree,
        }
    }

    // ---- what the script draws ------------------------------------------------

    fn tree_props(pane: &Pane, path: Vec<usize>) -> Tree {
        match &pane.node {
            Node::Terminal(gid) => Tree::Group { group: gid.clone() },
            Node::Split { axis, children } => Tree::Split {
                axis: if *axis == Axis::Row { "row" } else { "column" },
                children: children
                    .iter()
                    .enumerate()
                    .map(|(i, c)| {
                        let mut p = path.clone();
                        p.push(i);
                        Self::tree_props(c, p)
                    })
                    .collect(),
                path,
            },
        }
    }

    /// Everything the script shows, and the handle that should take the
    /// keys (the focused group's content).
    fn props(&mut self, window: &mut Window, cx: &mut Context<Self>) -> (Props, Option<FocusHandle>) {
        let layout = self.layout(cx);
        let several = layout.groups.len() > 1;
        let mut focus = None;
        let mut groups = Vec::new();
        for gid in layout.group_order() {
            let Some(group) = layout.group(&gid).cloned() else { continue };
            let focused = layout.focused == gid;
            let tabs: Vec<TabProps> = group
                .tabs
                .iter()
                .map(|tab| {
                    let (title, icon) = self.title(tab, cx);
                    let renaming = self.renaming.as_ref().filter(|(r, _)| *r == tab.id).map(|(_, n)| *n);
                    // A browser tab: its page's icon, or a spinner while it loads.
                    let (favicon, loading) = self.browsers.get(&tab.id).map_or((false, false), |(v, _)| (v.read(cx).favicon().is_some(), v.read(cx).loading()));
                    TabProps { id: tab.id.clone(), title, icon: if loading { "loader-circle" } else { icon_name(icon) }, favicon: favicon && !loading, active: group.active.as_deref() == Some(tab.id.as_str()), renaming, label: tab.label.clone().unwrap_or_default() }
                })
                .collect();
            let active = group.active.as_ref().and_then(|a| group.tabs.iter().find(|t| &t.id == a)).cloned();
            let (content, handle) = match &active {
                Some(tab) => self.content(tab, window, cx),
                None => {
                    let (query, sel) = self.landing.get(&gid).cloned().unwrap_or_default();
                    let rows = self.picks(&query, cx);
                    let sel = sel.min(rows.len().saturating_sub(1));
                    let rows = rows.into_iter().map(|(_, label, hint, icon)| PickRow { label, hint, icon: icon_name(icon) }).collect();
                    // The landing waits for "/": the group itself has the keys.
                    (Content::Landing { rows, sel, focus: self.landing_focus.get(&gid).copied().unwrap_or(0) }, None)
                }
            };
            if focused {
                focus = handle;
            }
            groups.push(GroupProps { id: gid.clone(), focused, ring: focused && several, tabs, content, new_menu: matches!(&self.menu, Some(Menu::New(g)) if *g == gid) });
        }
        let menu = match &self.menu {
            Some(Menu::Tab(tab, at)) => Some(MenuProps { kind: "tab", tab: tab.clone(), x: f32::from(at.x), y: f32::from(at.y), folders: vec![] }),
            Some(Menu::Folder) => {
                let mut all = vec![self.root.clone()];
                all.extend(self.worktrees.iter().filter(|w| !same(w, &self.root)).cloned());
                let folders = all
                    .iter()
                    .enumerate()
                    .map(|(i, f)| FolderRow { name: if i == 0 { t("tabs.main_checkout") } else { f.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default() }, main: i == 0, on: same(f, &self.folder) })
                    .collect();
                Some(MenuProps { kind: "folder", tab: String::new(), x: 0., y: 0., folders })
            }
            Some(Menu::New(g)) if g == "header" => Some(MenuProps { kind: "new", tab: String::new(), x: 0., y: 0., folders: vec![] }),
            _ => None,
        };
        let switcher = self.switcher.clone().map(|(list, at)| Switcher {
            rows: list.iter().filter_map(|id| layout.tab(id)).map(|tab| {
                let (title, icon) = self.title(tab, cx);
                PickRow { label: title, hint: String::new(), icon: icon_name(icon) }
            }).collect(),
            at,
        });
        let folder = if same(&self.folder, &self.root) { t("tabs.main_checkout") } else { self.folder.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default() };
        let ws = self.root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let props = Props {
            closed: false,
            title: format!("{} \u{b7} {ws}", t("tabs.title")),
            folder,
            path: self.folder.display().to_string(),
            popout: self.popout,
            tree: Self::tree_props(&self.shown_tree(cx), Vec::new()),
            groups,
            menu,
            switcher,
        };
        (props, focus)
    }

    /// What the script asked for (`emit("do", { op, ... })`).
    fn handle(&mut self, m: Msg, window: &mut Window, cx: &mut Context<Self>) {
        match m {
            Msg::Activate { tab } => self.activate(&tab, cx),
            Msg::Close { tab } => self.close_tab(&tab, cx),
            Msg::TabMenu { tab, x, y } => self.menu = Some(Menu::Tab(tab, point(px(x), px(y)))),
            Msg::NewMenu { group } => {
                self.menu = if matches!(&self.menu, Some(Menu::New(m)) if *m == group) { None } else { Some(Menu::New(group)) };
            }
            Msg::FolderMenu => {
                if matches!(self.menu, Some(Menu::Folder)) {
                    self.menu = None;
                } else {
                    self.worktrees = cosmo_core::worktrees::list(&self.root).into_iter().filter(|w| !w.prunable).map(|w| w.path).collect();
                    self.menu = Some(Menu::Folder);
                }
            }
            Msg::MenuClose => self.menu = None,
            Msg::Folder { i } => {
                self.menu = None;
                let mut all = vec![self.root.clone()];
                all.extend(self.worktrees.iter().filter(|w| !same(w, &self.root)).cloned());
                if let Some(f) = all.get(i).cloned() {
                    self.switch_folder(f, cx);
                }
            }
            Msg::NewTerminal { group } => {
                let g = self.menu_group(group, cx);
                self.new_terminal(g, cx);
            }
            Msg::NewAgent { group } => {
                let g = self.menu_group(group, cx);
                self.new_agent(g, cx);
            }
            Msg::NewBrowser { group } => {
                let g = self.menu_group(group, cx);
                self.menu = None;
                self.edit(cx, |l| l.open_new(TabKind::Browser { url: String::new() }, g.as_deref()));
                self.want_focus = true;
            }
            Msg::OpenFile { group } => {
                // A new empty group's landing searches files ("/").
                self.menu = None;
                let g = self.menu_group(group, cx).unwrap_or_else(|| self.layout(cx).focused);
                if self.edit(cx, |l| l.split(&g, Axis::Row, false)).is_some() {
                    self.want_focus = true;
                }
            }
            Msg::Rename { tab } => self.start_rename(tab, window, cx),
            Msg::RenameDone { text } => self.finish_rename(Some(text), cx),
            Msg::RenameCancel => self.finish_rename(None, cx),
            Msg::MoveRight { tab } => {
                self.menu = None;
                if let Some(g) = self.layout(cx).group_of(&tab).map(str::to_string) {
                    self.drop_tab(&tab, &g, Zone::Right, cx);
                }
            }
            Msg::MoveDown { tab } => {
                self.menu = None;
                if let Some(g) = self.layout(cx).group_of(&tab).map(str::to_string) {
                    self.drop_tab(&tab, &g, Zone::Down, cx);
                }
            }
            Msg::CopyId { tab } => {
                self.menu = None;
                cx.write_to_clipboard(ClipboardItem::new_string(format!("cosmoTabId: {tab}")));
            }
            Msg::CloseOthers { tab } => {
                self.menu = None;
                self.close_others(&tab, cx);
            }
            Msg::Split { down } => self.split(if down { Axis::Column } else { Axis::Row }, cx),
            Msg::PopOut => self.pop_out(cx),
            Msg::Query { group, text } => {
                self.landing.insert(group, (text, 0));
                self.want_files(cx);
            }
            Msg::Move { group, by } => {
                let (query, sel) = self.landing.get(&group).cloned().unwrap_or_default();
                let n = self.picks(&query, cx).len();
                let sel = (sel as isize + by).clamp(0, n.saturating_sub(1) as isize) as usize;
                self.landing.insert(group, (query, sel));
            }
            Msg::Pick { group, i } => {
                let i = i.unwrap_or_else(|| self.landing.get(&group).map(|(_, s)| *s).unwrap_or(0));
                self.pick(&group, i, cx);
            }
            Msg::SwitchTo { i } => {
                if let Some((list, _)) = self.switcher.take()
                    && let Some(t) = list.get(i)
                {
                    self.activate(&t.clone(), cx);
                }
            }
            Msg::PrOpen => self.state.update(cx, |s, cx| {
                s.place = Place::Git(crate::state::GitView::Pulls);
                cx.notify();
            }),
            Msg::FocusGroup { group } => {
                if self.layout(cx).focused != group {
                    self.edit(cx, |l| l.focus_group(&group));
                }
            }
        }
        cx.notify();
    }

    /// The group a menu acts on: its own, the header's (the focused one).
    fn menu_group(&mut self, group: String, cx: &App) -> Option<String> {
        self.menu = None;
        if group == "header" { Some(self.layout(cx).focused) } else { Some(group) }
    }
}

/// A group tree node for the script.
#[derive(Serialize)]
#[serde(untagged)]
enum Tree {
    Group { group: String },
    Split { axis: &'static str, path: Vec<usize>, children: Vec<Tree> },
}

/// What a group shows under its strip.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Content {
    /// A terminal (the `terminal` native's key).
    Terminal { key: String },
    /// A Rust view (a session, a file): `task_view`'s key.
    View { key: String },
    Pr { number: u64 },
    /// A terminal whose shell is being started.
    Starting,
    Failed { error: String },
    Missing,
    /// An empty group: new terminal / new agent, then the search.
    Landing { rows: Vec<PickRow>, sel: usize, focus: u64 },
}

#[derive(Serialize)]
struct PickRow {
    label: String,
    hint: String,
    icon: &'static str,
}

#[derive(Serialize)]
struct TabProps {
    id: String,
    title: String,
    icon: &'static str,
    /// A browser tab with its page's icon (`tab_favicon` draws it).
    favicon: bool,
    active: bool,
    /// A rename under way (its number: the field's key).
    renaming: Option<u64>,
    /// The name the user gave (the rename starts from it).
    label: String,
}

#[derive(Serialize)]
struct GroupProps {
    id: String,
    focused: bool,
    /// The accent ring of the focused group (several groups).
    ring: bool,
    tabs: Vec<TabProps>,
    content: Content,
    new_menu: bool,
}

#[derive(Serialize)]
struct FolderRow {
    name: String,
    main: bool,
    on: bool,
}

#[derive(Serialize)]
struct MenuProps {
    kind: &'static str,
    tab: String,
    x: f32,
    y: f32,
    folders: Vec<FolderRow>,
}

#[derive(Serialize)]
struct Switcher {
    rows: Vec<PickRow>,
    at: usize,
}

#[derive(Serialize)]
struct Props {
    closed: bool,
    title: String,
    folder: String,
    path: String,
    popout: bool,
    tree: Tree,
    groups: Vec<GroupProps>,
    menu: Option<MenuProps>,
    switcher: Option<Switcher>,
}

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    Activate { tab: String },
    Close { tab: String },
    TabMenu { tab: String, x: f32, y: f32 },
    NewMenu { group: String },
    FolderMenu,
    MenuClose,
    Folder { i: usize },
    NewTerminal { group: String },
    NewAgent { group: String },
    NewBrowser { group: String },
    OpenFile { group: String },
    Rename { tab: String },
    RenameDone { text: String },
    RenameCancel,
    MoveRight { tab: String },
    MoveDown { tab: String },
    CopyId { tab: String },
    CloseOthers { tab: String },
    Split { down: bool },
    PopOut,
    Query { group: String, text: String },
    Move { group: String, by: isize },
    Pick { group: String, i: Option<usize> },
    SwitchTo { i: usize },
    PrOpen,
    FocusGroup { group: String },
}

fn kind_icon(k: &TabKind) -> IconName {
    match k {
        TabKind::Terminal { .. } => IconName::SquareTerminal,
        TabKind::Agent { .. } => IconName::Bot,
        TabKind::File { .. } => IconName::FileCode,
        TabKind::Diff { .. } => IconName::FileDiff,
        TabKind::Pr { .. } => IconName::GitPullRequest,
        TabKind::Browser { .. } => IconName::Globe,
    }
}

/// An icon's file name (what scripts draw).
fn icon_name(i: IconName) -> &'static str {
    match i {
        IconName::SquareTerminal => "square-terminal",
        IconName::Bot => "bot",
        IconName::FileCode => "file-code",
        IconName::FileDiff => "file-diff",
        IconName::GitPullRequest => "git-pull-request",
        IconName::Globe => "globe",
        _ => "file",
    }
}

fn file_name(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

/// How well file `path` matches `q` (lower first): its name holding it,
/// then its path, then its letters in order.
fn file_score(path: &str, q: &str) -> Option<usize> {
    let lower = path.to_lowercase();
    let name = file_name(&lower);
    if name.contains(q) {
        return Some(0);
    }
    if lower.contains(q) {
        return Some(1);
    }
    let mut it = lower.chars();
    q.chars().all(|c| it.any(|x| x == c)).then_some(2)
}

/// The keys of a remappable shortcut, as shown.
fn shortcut_hint(id: &str) -> String {
    crate::keymap::entries().into_iter().find(|e| e.id == id).map(|e| crate::keymap::shown(&crate::keymap::effective(&e))).unwrap_or_default()
}

impl Render for TabsPlace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let me = cx.entity().downgrade();
        register_natives(&me, cx);
        if self.store.is_none() || !self.state.read(cx).is_open(&self.root) {
            return crate::jsui::surface("tabs", SharedString::from(format!("tabs-surface-{}", cx.entity_id().as_u64())))
                .props(serde_json::json!({ "closed": true, "owner": cx.entity_id().as_u64() }))
                .into_any_element();
        }
        if !cx.has_active_drag() && self.hover.is_some() {
            self.hover = None;
        }
        // Only when it changes: writing the global redraws its observers
        // (this place among them), every frame otherwise.
        if !self.popout {
            let key = self.key();
            if cx.try_global::<Shared>().is_some_and(|g| g.shown.as_deref() != Some(key.as_str())) {
                cx.default_global::<Shared>().shown = Some(key);
            }
        }
        self.starting = false;
        let (props, focus) = self.props(window, cx);
        if self.want_focus && self.renaming.is_none() {
            // A shell still starting: the keys go to its view once it runs.
            self.want_focus = self.starting && focus.is_none();
            let h = focus.unwrap_or_else(|| self.focus.clone());
            window.focus(&h, cx);
        }
        if self.starting {
            self.watch_starting(cx);
        }
        let owner = cx.entity_id().as_u64();
        let mut v = serde_json::to_value(props).unwrap_or_default();
        v["owner"] = owner.into();
        crate::jsui::surface("tabs", SharedString::from(format!("tabs-surface-{owner}")))
            .props(v)
            .on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
                Ok(m) => {
                    let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
                }
                Err(e) => cosmo_core::store::log_warn(&format!("tabs: {e}")),
            })
            .into_any_element()
    }
}

// ---- natives ------------------------------------------------------------------------
//
// What the Tabs script (`ui/surfaces/tabs.js`) places but Rust draws:
// `tabs_frame` (the place's keys, actions, the Ctrl+Tab switcher's keys, the
// pointer while a divider drags), `tab_split` (a split of groups with its
// dividers, sized from the live layout), `tab_drag` (a tab that drags and
// takes a tab dropped before it), `tab_end` (the strip's empty end) and
// `tab_group` (a press makes a group the focused one), `tab_body` (a group's content taking a dropped tab, with the zone shown).
// A tab's content is the shared `terminal` native or `task_view`.

struct Natives;
impl Global for Natives {}

thread_local! {
    static PLACES: RefCell<HashMap<u64, WeakEntity<TabsPlace>>> = RefCell::new(HashMap::new());
}

fn owner(p: &gpui_shell::HostValue) -> Option<Entity<TabsPlace>> {
    let id = p.get("owner").and_then(|v| v.as_number())? as u64;
    PLACES.with(|m| m.borrow().get(&id).and_then(|w| w.upgrade()))
}

fn prop(p: &gpui_shell::HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

fn register_natives(me: &WeakEntity<TabsPlace>, cx: &mut App) {
    let id = me.entity_id().as_u64();
    PLACES.with(|m| {
        let mut m = m.borrow_mut();
        m.retain(|_, w| w.upgrade().is_some());
        m.insert(id, me.clone());
    });
    if cx.has_global::<Natives>() {
        return;
    }
    cx.set_global(Natives);
    crate::ui::terminal::register_native(cx);
    crate::overlays::task_natives::register(cx);

    crate::jsui::bridge::native(cx, "tabs_frame", |p, children, _, cx| {
        let Some(this) = owner(p) else { return div().size_full().children(children).into_any_element() };
        let me = this.downgrade();
        let (focus, dragging) = {
            let t = this.read(cx);
            (t.focus.clone(), t.divider.is_some())
        };
        macro_rules! on {
            ($d:expr, $a:ty, |$t:ident, $c:ident| $body:expr) => {{
                let me = me.clone();
                $d.on_action(move |_: &$a, _: &mut Window, cx: &mut App| {
                    let _ = me.update(cx, |$t, $c| $body);
                })
            }};
        }
        let mut d = div().id("tabs").debug_selector(|| "tabs-view".into()).key_context(CONTEXT).track_focus(&focus).size_full().relative().flex().flex_col();
        d = on!(d, RecentTab, |t, c| t.recent(true, c));
        d = on!(d, RecentTabBack, |t, c| t.recent(false, c));
        d = on!(d, NextTabAll, |t, c| t.cycle(true, false, c));
        d = on!(d, PreviousTabAll, |t, c| t.cycle(false, false, c));
        d = on!(d, NextTabSameType, |t, c| t.cycle(true, true, c));
        d = on!(d, PreviousTabSameType, |t, c| t.cycle(false, true, c));
        d = on!(d, NewTerminalTab, |t, c| t.new_terminal(None, c));
        d = on!(d, CloseActiveTab, |t, c| t.close_active(c));
        d = on!(d, CloseFileTabs, |t, c| t.close_file_tabs(c));
        d = on!(d, SplitGroupRight, |t, c| t.split(Axis::Row, c));
        d = on!(d, SplitGroupDown, |t, c| t.split(Axis::Column, c));
        let (m1, m2) = (me.clone(), me.clone());
        d = d
            .on_modifiers_changed(move |ev: &ModifiersChangedEvent, _, cx| {
                let _ = m1.update(cx, |this, cx| {
                    if this.switcher.is_some() && !ev.modifiers.control {
                        this.commit_switcher(cx);
                    }
                });
            })
            .capture_key_down(move |ev: &KeyDownEvent, window, cx| {
                let _ = m2.update(cx, |this, cx| {
                    if this.switcher.is_some() {
                        match ev.keystroke.key.as_str() {
                            "enter" => {
                                this.commit_switcher(cx);
                                cx.stop_propagation();
                            }
                            "escape" => {
                                this.switcher = None;
                                cx.stop_propagation();
                                cx.notify();
                            }
                            _ => {}
                        }
                        return;
                    }
                    // "/" in an empty pane searches agents and files.
                    if ev.keystroke.key == "/" && this.focus.is_focused(window) {
                        let g = this.layout(cx).focused;
                        if this.layout(cx).group(&g).is_some_and(|g| g.active.is_none()) {
                            *this.landing_focus.entry(g).or_default() += 1;
                            cx.stop_propagation();
                            cx.notify();
                        }
                    }
                });
            });
        // While a divider drags, the pointer is followed anywhere in the window.
        let follow = dragging.then(|| {
            let (m2, m3) = (me.clone(), me.clone());
            canvas(
                |_, _, _| {},
                move |_, _, window, _| {
                    let m2 = m2.clone();
                    window.on_mouse_event(move |ev: &MouseMoveEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture {
                            let _ = m2.update(cx, |this, cx| {
                                if ev.pressed_button == Some(MouseButton::Left) {
                                    this.divider_to(ev.position, cx);
                                } else {
                                    this.end_divider(cx);
                                }
                            });
                        }
                    });
                    let m3 = m3.clone();
                    window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture {
                            let _ = m3.update(cx, |this, cx| this.end_divider(cx));
                        }
                    });
                },
            )
            .absolute()
            .size_full()
        });
        d.children(children).children(follow).into_any_element()
    });

    crate::jsui::bridge::native(cx, "tab_split", |p, children, _, cx| {
        let Some(this) = owner(p) else { return div().children(children).into_any_element() };
        let path: Vec<usize> = p.get("path").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_number()).map(|n| n as usize).collect()).unwrap_or_default();
        let axis = if prop(p, "axis") == "column" { Axis::Column } else { Axis::Row };
        let (weights, dragging, boxes) = {
            let t = this.read(cx);
            let tree = t.shown_tree(cx);
            let mut node = &tree;
            for i in &path {
                match &node.node {
                    Node::Split { children, .. } if *i < children.len() => node = &children[*i],
                    _ => break,
                }
            }
            let weights: Vec<f32> = match &node.node {
                Node::Split { children, .. } => children.iter().map(|c| c.weight).collect(),
                _ => vec![],
            };
            (weights, t.divider.as_ref().filter(|d| d.path == path).map(|d| d.index), t.boxes.clone())
        };
        let pl = pal(cx);
        let key = path.clone();
        let mut el = div().relative().size_full().min_w_0().min_h_0().flex().when(axis == Axis::Column, |d| d.flex_col()).child(
            canvas(
                move |b, _, _| {
                    boxes.borrow_mut().insert(key.clone(), b);
                },
                |_, _, _, _| {},
            )
            .absolute()
            .size_full(),
        );
        let me = this.downgrade();
        for (i, child) in children.into_iter().enumerate() {
            if i > 0 {
                let (split_path, me) = (path.clone(), me.clone());
                let name = format!("tab-divider-{}-{}", path.iter().map(|x| x.to_string()).collect::<Vec<_>>().join("."), i - 1);
                el = el.child(
                    div()
                        .id(SharedString::from(name.clone()))
                        .debug_selector(move || name.clone())
                        .relative()
                        .flex_none()
                        .flex()
                        .items_center()
                        .justify_center()
                        .map(|d| match axis {
                            Axis::Row => d.w(px(6.)).h_full().cursor_col_resize(),
                            Axis::Column => d.h(px(6.)).w_full().cursor_row_resize(),
                        })
                        .when(dragging == Some(i - 1), |d| d.child(div().absolute().size_full().rounded(px(3.)).bg(pl.accent).opacity(0.25)))
                        .on_mouse_down(MouseButton::Left, move |ev: &MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            let _ = me.update(cx, |this, cx| this.start_divider(split_path.clone(), i - 1, axis, ev.position, cx));
                        }),
                );
            }
            let w = weights.get(i).copied().unwrap_or(1.).max(0.01);
            el = el.child(div().flex().flex_basis(px(0.)).flex_grow(w).min_w_0().min_h_0().child(child));
        }
        el.into_any_element()
    });

    // A browser tab's page icon.
    crate::jsui::bridge::native(cx, "tab_favicon", |p, _, _, cx| {
        let image = owner(p).and_then(|this| this.read(cx).browsers.get(&prop(p, "tab")).and_then(|(v, _)| v.read(cx).favicon()));
        match image {
            Some(image) => img(image).size(px(13.)).flex_none().into_any_element(),
            None => ico(IconName::Globe, 13., pal(cx).fg3).into_any_element(),
        }
    });

    crate::jsui::bridge::native(cx, "tab_drag", |p, children, _, cx| {
        let Some(this) = owner(p) else { return div().children(children).into_any_element() };
        let (tab, group) = (prop(p, "tab"), prop(p, "group"));
        let index = p.get("index").and_then(|v| v.as_number()).unwrap_or(0.) as usize;
        let icon = match prop(p, "icon").as_str() {
            "square-terminal" => IconName::SquareTerminal,
            "bot" => IconName::Bot,
            "file-diff" => IconName::FileDiff,
            "git-pull-request" => IconName::GitPullRequest,
            "globe" | "loader-circle" => IconName::Globe,
            _ => IconName::FileCode,
        };
        let drag = DraggedTab { tab: tab.clone(), label: prop(p, "label").into(), icon };
        let accent = pal(cx).accent;
        let me = this.downgrade();
        let own = tab.clone();
        div()
            .id(SharedString::from(format!("tab-drag-{tab}")))
            .h_full()
            .flex_none()
            .max_w(px(220.))
            .flex()
            .on_drag(drag, |d, _, _, cx| cx.new(|_| d.clone()))
            .drag_over::<DraggedTab>(move |s, _, _, _| s.border_l_2().border_color(accent))
            .on_drop(move |d: &DraggedTab, _, cx| {
                cx.stop_propagation();
                if d.tab != own {
                    let _ = me.update(cx, |this, cx| this.drop_before(&d.tab, &group, index, cx));
                }
            })
            .children(children)
            .into_any_element()
    });

    // A group: a press anywhere in it (before its content sees it) makes it
    // the focused group.
    crate::jsui::bridge::native(cx, "tab_group", |p, children, _, _| {
        let Some(this) = owner(p) else { return div().children(children).into_any_element() };
        let gid = prop(p, "group");
        let me = this.downgrade();
        div()
            .size_full()
            .min_w_0()
            .min_h_0()
            .flex()
            .flex_col()
            .capture_any_mouse_down(move |_, _, cx| {
                let _ = me.update(cx, |this, cx| {
                    if this.layout(cx).focused != gid {
                        let g = gid.clone();
                        this.edit(cx, |l| l.focus_group(&g));
                    }
                });
            })
            .children(children)
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "tab_end", |p, _, _, cx| {
        let Some(this) = owner(p) else { return div().flex_1().into_any_element() };
        let group = prop(p, "group");
        let end = p.get("end").and_then(|v| v.as_number()).unwrap_or(0.) as usize;
        let accent = pal(cx).accent;
        let me = this.downgrade();
        div()
            .id(SharedString::from(format!("tab-strip-end-{group}")))
            .flex_1()
            .h_full()
            .drag_over::<DraggedTab>(move |s, _, _, _| s.bg(accent.opacity(0.12)))
            .on_drop(move |d: &DraggedTab, _, cx| {
                cx.stop_propagation();
                let _ = me.update(cx, |this, cx| this.drop_before(&d.tab, &group, end, cx));
            })
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "tab_body", |p, children, _, cx| {
        let Some(this) = owner(p) else { return div().children(children).into_any_element() };
        let gid = prop(p, "group");
        let zone = this.read(cx).hover.as_ref().filter(|(g, _)| *g == gid).map(|(_, z)| *z).filter(|_| cx.has_active_drag());
        let accent = pal(cx).accent;
        let highlight = zone.map(|z| {
            let base = div().absolute().bg(accent.opacity(0.14)).border_2().border_color(accent.opacity(0.6)).rounded(px(6.));
            match z {
                Zone::Center => base.inset_0(),
                Zone::Left => base.top_0().bottom_0().left_0().w(relative(0.5)),
                Zone::Right => base.top_0().bottom_0().right_0().w(relative(0.5)),
                Zone::Up => base.left_0().right_0().top_0().h(relative(0.5)),
                Zone::Down => base.left_0().right_0().bottom_0().h(relative(0.5)),
            }
        });
        let (m1, m2) = (this.downgrade(), this.downgrade());
        let (g3, g4) = (gid.clone(), gid.clone());
        div()
            .id(SharedString::from(format!("tab-body-{gid}")))
            .relative()
            .flex_1()
            .min_h_0()
            .flex()
            .children(children)
            .on_drag_move(move |ev: &DragMoveEvent<DraggedTab>, _, cx| {
                if !ev.bounds.contains(&ev.event.position) {
                    return;
                }
                let b = ev.bounds;
                let r = Rect { x: f32::from(b.origin.x), y: f32::from(b.origin.y), w: f32::from(b.size.width), h: f32::from(b.size.height) };
                let zone = tabs::zone_at(r, f32::from(ev.event.position.x), f32::from(ev.event.position.y));
                let _ = m1.update(cx, |this, cx| {
                    if this.hover.as_ref() != Some(&(g3.clone(), zone)) {
                        this.hover = Some((g3.clone(), zone));
                        cx.notify();
                    }
                });
            })
            .on_drop(move |d: &DraggedTab, _, cx| {
                cx.stop_propagation();
                let _ = m2.update(cx, |this, cx| {
                    let zone = this.hover.as_ref().filter(|(g, _)| *g == g4).map(|(_, z)| *z).unwrap_or(Zone::Center);
                    this.drop_tab(&d.tab, &g4, zone, cx);
                });
            })
            .children(highlight)
            .into_any_element()
    });
}

#[cfg(test)]
mod tests {
    use super::{file_name, file_score};

    #[test]
    fn files_rank_by_name_then_path_then_letters() {
        assert_eq!(file_score("src/main.rs", "main"), Some(0));
        assert_eq!(file_score("src/main.rs", "src/m"), Some(1));
        assert_eq!(file_score("src/main.rs", "smr"), Some(2));
        assert_eq!(file_score("src/main.rs", "zz"), None);
        assert_eq!(file_name("a/b\\c.rs"), "c.rs");
    }
}
