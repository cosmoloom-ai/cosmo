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
use crate::ui::terminal::TerminalView;
use crate::ui::*;
use cosmo_core::panes::{Axis, Node, Pane, Rect};
use cosmo_core::store::Store;
use cosmo_core::tabs::{self, Tab, TabKind, TabLayout, Zone};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{InputEvent, InputState};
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
    /// The group and drop zone a dragged tab is over.
    hover: Option<(String, Zone)>,
    boxes: Rc<RefCell<HashMap<Vec<usize>, Bounds<Pixels>>>>,
    divider: Option<DividerDrag>,
    landing: HashMap<String, (Entity<InputState>, usize, Subscription)>,
    files: Option<Arc<Vec<String>>>,
    files_loading: bool,
    /// Ctrl+Tab: the tabs most recently used first, and the one picked.
    switcher: Option<(Vec<String>, usize)>,
    menu: Option<Menu>,
    renaming: Option<(String, Entity<InputState>, Subscription)>,
    /// Give the focused group's content the keys at the next frame.
    want_focus: bool,
    /// A new agent session asked for from a group: (group, runs before, since).
    waiting_agent: Option<(String, HashSet<String>, Instant)>,
    worktrees: Vec<PathBuf>,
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
            hover: None,
            boxes: Rc::default(),
            divider: None,
            landing: HashMap::new(),
            files: None,
            files_loading: false,
            switcher: None,
            menu: None,
            renaming: None,
            want_focus: true,
            waiting_agent: None,
            worktrees: vec![],
            _subs: subs,
        };
        this.ensure_loaded(cx);
        this.drain(cx);
        this
    }

    fn key(&self) -> String {
        layout_key(&self.root, &self.folder)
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
            if let Some(kind) = kind {
                self.edit(cx, |l| l.open(kind, None));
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

    fn start_rename(&mut self, tab: String, window: &mut Window, cx: &mut Context<Self>) {
        self.menu = None;
        let current = self.layout(cx).tab(&tab).and_then(|t| t.label.clone()).unwrap_or_default();
        let input = cx.new(|cx| InputState::new(window, cx).default_value(current).placeholder(t("tabs.rename_placeholder")));
        let id = tab.clone();
        let sub = cx.subscribe_in(&input, window, move |this, input, ev: &InputEvent, _, cx| {
            if matches!(ev, InputEvent::PressEnter { .. } | InputEvent::Blur) && this.renaming.as_ref().is_some_and(|(r, _, _)| *r == id) {
                let name = input.read(cx).value().to_string();
                this.renaming = None;
                let id = id.clone();
                this.edit(cx, |l| l.rename(&id, Some(&name)));
                this.want_focus = true;
            }
        });
        let h = input.read(cx).focus_handle(cx).clone();
        window.focus(&h, cx);
        self.renaming = Some((tab, input, sub));
        cx.notify();
    }

    fn pop_out(&mut self, cx: &mut Context<Self>) {
        crate::places::popout::open_tabs(self.state.clone(), self.root.clone(), self.folder.clone(), cx);
    }

    // ---- what a tab shows -----------------------------------------------------

    fn title(&self, tab: &Tab, cx: &App) -> (SharedString, IconName) {
        if let Some(l) = &tab.label {
            return (l.clone().into(), kind_icon(&tab.kind));
        }
        let s = self.state.read(cx);
        let ws = s.open_list().into_iter().find(|w| same(w.root(), &self.root));
        let name = match &tab.kind {
            TabKind::Terminal { shell } => ws.as_ref().and_then(|w| w.shells?.get(shell)).map(|x| crate::places::terminal::shell_name(&x.entry)).unwrap_or_else(|| t("term.name")),
            TabKind::Agent { run } => ws.as_ref().and_then(|w| w.run(run)).map(|r| r.title.clone()).unwrap_or_else(|| t("tabs.agent")),
            TabKind::File { path } => file_name(path),
            TabKind::Diff { path } => tf("tabs.diff_title", &[("name", &file_name(path))]),
            TabKind::Pr { number } => format!("#{number}"),
        };
        (name.into(), kind_icon(&tab.kind))
    }

    fn terminal_view(&mut self, key: String, session: Arc<cosmo_core::term::TermSession>, cwd: PathBuf, live: bool, window: &mut Window, cx: &mut Context<Self>) -> Entity<TerminalView> {
        if let Some((v, _)) = self.terms.get(&key) {
            return v.clone();
        }
        let view = cx.new(|cx| {
            let mut v = TerminalView::new(session, live, window, cx);
            v.set_cwd(cwd);
            v
        });
        let notify = cx.observe(&view, |_, _, cx| cx.notify());
        self.terms.insert(key, (view.clone(), vec![notify]));
        view
    }

    /// The active tab's content and the handle that takes the keys there.
    fn content(&mut self, tab: &Tab, window: &mut Window, cx: &mut Context<Self>) -> (AnyElement, Option<FocusHandle>) {
        let p = pal(cx);
        let missing = |cx: &mut Context<Self>| (div().size_full().flex().items_center().justify_center().child(empty(IconName::CircleSlash, t("tabs.gone"), String::new(), cx)).into_any_element(), None);
        match tab.kind.clone() {
            TabKind::Terminal { shell } => {
                let found = {
                    let s = self.state.read(cx);
                    let w = s.open_list().into_iter().find(|w| same(w.root(), &self.root));
                    w.and_then(|w| w.shells?.get(&shell)).map(|x| (x.session.clone(), x.entry.cwd.clone(), x.error.clone()))
                };
                match found {
                    Some((Some(session), cwd, _)) => {
                        let view = self.terminal_view(shell, session, cwd, true, window, cx);
                        let h = view.read(cx).focus_handle(cx);
                        (div().size_full().p(px(6.)).bg(p.term_bg).flex().child(view).into_any_element(), Some(h))
                    }
                    Some((None, _, err)) => (empty(IconName::SquareTerminal, t("term.failed"), err.unwrap_or_default(), cx).into_any_element(), None),
                    None => missing(cx),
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
                    let h = view.read(cx).focus_handle(cx);
                    return (div().size_full().flex().child(view).into_any_element(), Some(h));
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
                        let h = view.read(cx).focus_handle(cx);
                        (div().size_full().p(px(6.)).bg(p.term_bg).flex().child(view).into_any_element(), Some(h))
                    }
                    None => missing(cx),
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
                let h = view.read(cx).focus_handle(cx);
                (div().size_full().flex().child(view).into_any_element(), Some(h))
            }
            TabKind::Pr { number } => {
                let state = self.state.clone();
                let body = col()
                    .size_full()
                    .items_center()
                    .justify_center()
                    .gap(px(12.))
                    .child(empty(IconName::GitPullRequest, format!("#{number}"), t("tabs.pr_hint"), cx))
                    .child(btn("tab-pr-open", t("tabs.pr_open"), Btn::Secondary, true, cx).on_click(move |_, _, cx| {
                        state.update(cx, |s, cx| {
                            s.place = Place::Git(crate::state::GitView::Pulls);
                            cx.notify();
                        })
                    }));
                (body.into_any_element(), None)
            }
        }
    }

    // ---- landing --------------------------------------------------------------

    fn landing_input(&mut self, group: &str, window: &mut Window, cx: &mut Context<Self>) -> (Entity<InputState>, usize) {
        if let Some((i, sel, _)) = self.landing.get(group) {
            return (i.clone(), *sel);
        }
        let input = cx.new(|cx| InputState::new(window, cx).placeholder(t("tabs.landing_search")));
        let g = group.to_string();
        let sub = cx.subscribe_in(&input, window, move |this, _, ev: &InputEvent, _, cx| match ev {
            InputEvent::Change => {
                if let Some(l) = this.landing.get_mut(&g) {
                    l.1 = 0;
                }
                this.want_files(cx);
                cx.notify();
            }
            InputEvent::PressEnter { .. } => {
                let sel = this.landing.get(&g).map(|l| l.1).unwrap_or(0);
                this.pick(&g, sel, cx);
            }
            _ => {}
        });
        self.landing.insert(group.to_string(), (input.clone(), 0, sub));
        (input, 0)
    }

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
        let query = self.landing.get(group).map(|(i, _, _)| i.read(cx).value().to_string()).unwrap_or_default();
        let Some((pick, ..)) = self.picks(&query, cx).into_iter().nth(index) else { return };
        let g = Some(group.to_string());
        self.landing.remove(group);
        match pick {
            Pick::NewTerminal => self.new_terminal(g, cx),
            Pick::NewAgent => self.new_agent(g, cx),
            Pick::Open(kind) => self.open_kind(kind, g, cx),
        }
    }

    fn render_landing(&mut self, group: &str, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (input, sel) = self.landing_input(group, window, cx);
        let query = input.read(cx).value().to_string();
        let rows = self.picks(&query, cx);
        let sel = sel.min(rows.len().saturating_sub(1));
        let focused = is_focused(&input, window, cx);
        let g = group.to_string();
        let n = rows.len();
        let list = rows.into_iter().enumerate().map(|(i, (_, label, hint, icon))| {
            let g = g.clone();
            menu_row(SharedString::from(format!("tab-landing-{i}")), Some(ico(icon, 14., p.fg3).into_any_element()), label, (!hint.is_empty()).then(|| div().max_w(px(260.)).truncate().text_size(px(11.)).text_color(p.fg4).child(hint).into_any_element()), false, cx)
                .when(i == sel, |d| d.bg(p.hover))
                .on_click(cx.listener(move |this, _, _, cx| this.pick(&g.clone(), i, cx)))
                .into_any_element()
        });
        let gk = g.clone();
        col()
            .size_full()
            .items_center()
            .pt(px(48.))
            .gap(px(10.))
            .child(div().text_size(px(13.)).text_color(p.fg3).child(t("tabs.landing_title")))
            .child(
                div()
                    .w(px(420.))
                    .max_w_full()
                    .capture_key_down(cx.listener(move |this, ev: &KeyDownEvent, _, cx| {
                        let by: isize = match ev.keystroke.key.as_str() {
                            "down" => 1,
                            "up" => -1,
                            _ => return,
                        };
                        if let Some(l) = this.landing.get_mut(&gk) {
                            l.1 = (l.1 as isize + by).clamp(0, n.saturating_sub(1) as isize) as usize;
                        }
                        cx.stop_propagation();
                        cx.notify();
                    }))
                    .child(text_field(&input, focused, cx)),
            )
            .child(col().id(SharedString::from(format!("tab-landing-list-{group}"))).w(px(420.)).max_w_full().max_h(px(360.)).overflow_y_scroll().children(list))
            .into_any_element()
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

    // ---- rendering ------------------------------------------------------------

    fn render_node(&mut self, pane: &Pane, path: Vec<usize>, layout: &TabLayout, focus: &mut Option<FocusHandle>, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        match &pane.node {
            Node::Terminal(gid) => self.render_group(gid, layout, focus, window, cx),
            Node::Split { axis, children } => {
                let axis = *axis;
                let p = pal(cx);
                let boxes = self.boxes.clone();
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
                for (i, child) in children.iter().enumerate() {
                    if i > 0 {
                        let split_path = path.clone();
                        let dragging = self.divider.as_ref().is_some_and(|d| d.path == path && d.index == i - 1);
                        let name = format!("tab-divider-{}-{}", path.iter().map(|x| x.to_string()).collect::<Vec<_>>().join("."), i - 1);
                        let handle = div()
                            .id(SharedString::from(name.clone()))
                            .debug_selector(move || name.clone())
                            .flex_none()
                            .flex()
                            .items_center()
                            .justify_center()
                            .map(|d| match axis {
                                Axis::Row => d.w(px(6.)).h_full().cursor_col_resize(),
                                Axis::Column => d.h(px(6.)).w_full().cursor_row_resize(),
                            })
                            .child(div().bg(p.sheet_line).map(|d| match axis {
                                Axis::Row => d.w(px(1.)).h_full(),
                                Axis::Column => d.h(px(1.)).w_full(),
                            }))
                            .when(dragging, |d| d.child(div().absolute().size_full().bg(p.accent).opacity(0.25)))
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                                    cx.stop_propagation();
                                    this.start_divider(split_path.clone(), i - 1, axis, ev.position, cx);
                                }),
                            );
                        el = el.child(handle);
                    }
                    let mut child_path = path.clone();
                    child_path.push(i);
                    let inner = self.render_node(child, child_path, layout, focus, window, cx);
                    el = el.child(div().flex().flex_basis(px(0.)).flex_grow(child.weight.max(0.01)).min_w_0().min_h_0().child(inner));
                }
                el.into_any_element()
            }
        }
    }

    fn render_tab(&mut self, tab: &Tab, gid: &str, index: usize, active: bool, focused_group: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (title, icon) = self.title(tab, cx);
        let id = tab.id.clone();
        if let Some((rid, input, _)) = &self.renaming
            && *rid == id
        {
            let input = input.clone();
            let rid = rid.clone();
            return div()
                .w(px(180.))
                .px(px(4.))
                .on_key_down(cx.listener(move |this, ev: &KeyDownEvent, _, cx| {
                    if ev.keystroke.key == "escape" && this.renaming.as_ref().is_some_and(|(r, _, _)| *r == rid) {
                        this.renaming = None;
                        this.want_focus = true;
                        cx.stop_propagation();
                        cx.notify();
                    }
                }))
                .child(text_field(&input, true, cx))
                .into_any_element();
        }
        let drag = DraggedTab { tab: id.clone(), label: title.clone(), icon };
        let (a, b, c, d, e) = (id.clone(), id.clone(), id.clone(), id.clone(), id.clone());
        let g = gid.to_string();
        let accent = p.accent;
        let tip = title.clone();
        hit(SharedString::from(format!("tab-{id}")))
            .relative()
            .h_full()
            .max_w(px(220.))
            .flex_none()
            .pl(px(10.))
            .pr(px(4.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(6.))
            .border_r_1()
            .border_color(p.sheet_line)
            .cursor_pointer()
            .text_size(px(12.))
            .text_color(if active { p.fg } else { p.fg3 })
            .when(active, |d| d.bg(p.sheet))
            .when(!active, |d| d.hover(|s| s.bg(p.hover)))
            // Active-tab bar marks the focused group.
            .when(active && focused_group, |d| d.child(div().absolute().top_0().left_0().right_0().h(px(2.)).bg(accent)))
            .child(ico(icon, 13., if active { p.fg2 } else { p.fg3 }))
            .child(div().min_w_0().truncate().child(title))
            .child(
                icon_button_sized(SharedString::from(format!("tab-close-{id}")), IconName::X, t("tabs.close"), 18., 11., cx).on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.close_tab(&a, cx);
                })),
            )
            .tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(window, cx))
            .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                if ev.click_count() >= 2 {
                    this.start_rename(b.clone(), window, cx);
                } else {
                    this.activate(&b, cx);
                }
            }))
            .on_mouse_down(
                MouseButton::Middle,
                cx.listener(move |this, _, _, cx| {
                    this.close_tab(&c, cx);
                }),
            )
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                    this.menu = Some(Menu::Tab(d.clone(), ev.position));
                    cx.notify();
                }),
            )
            .on_drag(drag, |d, _, _, cx| cx.new(|_| d.clone()))
            .drag_over::<DraggedTab>(move |s, _, _, _| s.border_l_2().border_color(accent))
            .on_drop(cx.listener(move |this, d: &DraggedTab, _, cx| {
                cx.stop_propagation();
                if d.tab != e {
                    this.drop_before(&d.tab, &g, index, cx);
                }
            }))
            .into_any_element()
    }

    fn render_group(&mut self, gid: &str, layout: &TabLayout, focus: &mut Option<FocusHandle>, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(group) = layout.group(gid).cloned() else { return div().into_any_element() };
        let focused_group = layout.focused == gid;
        let several = layout.groups.len() > 1;
        let tabs: Vec<AnyElement> = group.tabs.iter().enumerate().map(|(i, t)| self.render_tab(t, gid, i, group.active.as_deref() == Some(t.id.as_str()), focused_group, cx)).collect();
        let (g1, g2, g3, g4, g5) = (gid.to_string(), gid.to_string(), gid.to_string(), gid.to_string(), gid.to_string());
        let accent = p.accent;
        let end = group.tabs.len();
        let new_menu = matches!(&self.menu, Some(Menu::New(m)) if m == gid).then(|| self.new_menu(gid, cx));
        let strip = row()
            .id(SharedString::from(format!("tab-strip-{gid}")))
            .h(px(32.))
            .flex_none()
            .border_b_1()
            .border_color(p.sheet_line)
            .bg(p.bg_sunk)
            .children(tabs)
            .child(
                col()
                    .px(px(4.))
                    .child(icon_button_sized(SharedString::from(format!("tab-new-{gid}")), IconName::Plus, t("tabs.new_tab"), 24., 13., cx).on_click(cx.listener(move |this, _, _, cx| {
                        this.menu = if matches!(&this.menu, Some(Menu::New(m)) if *m == g1) { None } else { Some(Menu::New(g1.clone())) };
                        cx.notify();
                    })))
                    .children(new_menu),
            )
            .child(
                div()
                    .id(SharedString::from(format!("tab-strip-end-{gid}")))
                    .flex_1()
                    .h_full()
                    .drag_over::<DraggedTab>(move |s, _, _, _| s.bg(accent.opacity(0.12)))
                    .on_drop(cx.listener(move |this, d: &DraggedTab, _, cx| {
                        cx.stop_propagation();
                        this.drop_before(&d.tab, &g2, end, cx);
                    })),
            );
        let active = group.active.as_ref().and_then(|a| group.tabs.iter().find(|t| &t.id == a)).cloned();
        let (body, handle) = match &active {
            Some(tab) => self.content(tab, window, cx),
            // The landing waits for "/": the group itself has the keys.
            None => (self.render_landing(gid, window, cx), None),
        };
        if focused_group {
            *focus = handle;
        }
        // Drop highlight: the half a new group would take, or all of it.
        let zone = self.hover.as_ref().filter(|(g, _)| g == gid).map(|(_, z)| *z).filter(|_| cx.has_active_drag());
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
        let body = div()
            .id(SharedString::from(format!("tab-body-{gid}")))
            .relative()
            .flex_1()
            .min_h_0()
            .flex()
            .child(body)
            .on_drag_move(cx.listener(move |this, ev: &DragMoveEvent<DraggedTab>, _, cx| {
                if !ev.bounds.contains(&ev.event.position) {
                    return;
                }
                let b = ev.bounds;
                let r = Rect { x: f32::from(b.origin.x), y: f32::from(b.origin.y), w: f32::from(b.size.width), h: f32::from(b.size.height) };
                let zone = tabs::zone_at(r, f32::from(ev.event.position.x), f32::from(ev.event.position.y));
                if this.hover.as_ref() != Some(&(g3.clone(), zone)) {
                    this.hover = Some((g3.clone(), zone));
                    cx.notify();
                }
            }))
            .on_drop(cx.listener(move |this, d: &DraggedTab, _, cx| {
                cx.stop_propagation();
                let zone = this.hover.as_ref().filter(|(g, _)| *g == g4).map(|(_, z)| *z).unwrap_or(Zone::Center);
                this.drop_tab(&d.tab, &g4, zone, cx);
            }))
            .children(highlight);
        let name = format!("tab-group-{gid}");
        col()
            .id(SharedString::from(name.clone()))
            .debug_selector(move || name.clone())
            .size_full()
            .min_w_0()
            .min_h_0()
            .rounded(px(8.))
            .overflow_hidden()
            .border_1()
            .border_color(if focused_group && several { p.accent.opacity(0.5) } else { p.card_line })
            .bg(p.sheet)
            .capture_any_mouse_down(cx.listener(move |this, _, _, cx| {
                if this.layout(cx).focused != g5 {
                    let g = g5.clone();
                    this.edit(cx, |l| l.focus_group(&g));
                }
            }))
            .child(strip)
            .child(body)
            .into_any_element()
    }

    fn new_menu(&mut self, gid: &str, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let close = cx.listener(|this, _, _, cx| {
            this.menu = None;
            cx.notify();
        });
        let (a, b, c) = (gid.to_string(), gid.to_string(), gid.to_string());
        let items = vec![
            menu_row("tm-terminal", Some(ico(IconName::SquareTerminal, 14., p.fg3).into_any_element()), t("tabs.new_terminal"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| this.new_terminal(Some(a.clone()), cx)))
                .into_any_element(),
            menu_row("tm-agent", Some(ico(IconName::Bot, 14., p.fg3).into_any_element()), t("tabs.new_agent"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| this.new_agent(Some(b.clone()), cx)))
                .into_any_element(),
            menu_row("tm-file", Some(ico(IconName::Search, 14., p.fg3).into_any_element()), t("tabs.open_file"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    // A new empty group's landing searches files ("/").
                    this.menu = None;
                    let g = c.clone();
                    let new = this.edit(cx, |l| l.split(&g, Axis::Row, false));
                    if new.is_some() {
                        this.want_focus = true;
                    }
                }))
                .into_any_element(),
        ];
        menu_w(items, 220., close, cx).into_any_element()
    }

    fn tab_menu(&mut self, tab: &str, at: Point<Pixels>, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let close = cx.listener(|this, _, _, cx| {
            this.menu = None;
            cx.notify();
        });
        let row_for = |key: &'static str, icon: IconName, label: &str, cx: &mut Context<Self>| menu_row(key, Some(ico(icon, 14., p.fg3).into_any_element()), t(label), None, false, cx);
        let (a, b, c, d, e, f) = (tab.to_string(), tab.to_string(), tab.to_string(), tab.to_string(), tab.to_string(), tab.to_string());
        let items = vec![
            row_for("tab-m-rename", IconName::Pencil, "tabs.rename", cx).on_click(cx.listener(move |this, _, window, cx| this.start_rename(a.clone(), window, cx))).into_any_element(),
            row_for("tab-m-split-right", IconName::SquareSplitHorizontal, "tabs.move_right", cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.menu = None;
                    if let Some(g) = this.layout(cx).group_of(&b).map(str::to_string) {
                        this.drop_tab(&b, &g, Zone::Right, cx);
                    }
                }))
                .into_any_element(),
            row_for("tab-m-split-down", IconName::SquareSplitVertical, "tabs.move_down", cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.menu = None;
                    if let Some(g) = this.layout(cx).group_of(&c).map(str::to_string) {
                        this.drop_tab(&c, &g, Zone::Down, cx);
                    }
                }))
                .into_any_element(),
            row_for("tab-m-copy-id", IconName::Copy, "tabs.copy_id", cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.menu = None;
                    cx.write_to_clipboard(ClipboardItem::new_string(format!("cosmoTabId: {d}")));
                    cx.notify();
                }))
                .into_any_element(),
            menu_sep(cx),
            row_for("tab-m-close-others", IconName::X, "tabs.close_others", cx).on_click(cx.listener(move |this, _, _, cx| this.close_others(&e, cx))).into_any_element(),
            row_for("tab-m-close", IconName::X, "tabs.close", cx).on_click(cx.listener(move |this, _, _, cx| this.close_tab(&f, cx))).into_any_element(),
        ];
        menu_at(at, items, 220., close, cx).into_any_element()
    }

    fn folder_menu(&mut self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let close = cx.listener(|this, _, _, cx| {
            this.menu = None;
            cx.notify();
        });
        let mut items = vec![menu_label(t("tabs.worktrees"), cx)];
        let mut all = vec![self.root.clone()];
        all.extend(self.worktrees.iter().filter(|w| !same(w, &self.root)).cloned());
        for (i, f) in all.into_iter().enumerate() {
            let name = if i == 0 { t("tabs.main_checkout") } else { f.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default() };
            let on = same(&f, &self.folder);
            items.push(
                menu_row(("tab-folder", i), Some(ico(if i == 0 { IconName::Folder } else { IconName::GitBranch }, 14., p.fg3).into_any_element()), name, None, on, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.menu = None;
                        this.switch_folder(f.clone(), cx);
                    }))
                    .into_any_element(),
            );
        }
        menu_w(items, 260., close, cx).into_any_element()
    }

    fn switcher_view(&mut self, layout: &TabLayout, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (list, at) = self.switcher.clone()?;
        let p = pal(cx);
        let rows: Vec<AnyElement> = list
            .iter()
            .enumerate()
            .filter_map(|(i, id)| {
                let tab = layout.tab(id)?;
                let (title, icon) = self.title(tab, cx);
                let id = id.clone();
                Some(
                    menu_row(SharedString::from(format!("tab-recent-{i}")), Some(ico(icon, 14., p.fg3).into_any_element()), title, None, false, cx)
                        .when(i == at, |d| d.bg(p.sel))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            this.switcher = None;
                            this.activate(&id, cx);
                        }))
                        .into_any_element(),
                )
            })
            .collect();
        Some(
            div()
                .absolute()
                .inset_0()
                .flex()
                .justify_center()
                .pt(px(80.))
                .child(
                    col()
                        .id("tab-switcher")
                        .debug_selector(|| "tab-switcher".into())
                        .w(px(360.))
                        .max_h(px(420.))
                        .py(px(6.))
                        .bg(p.raised)
                        .rounded(px(10.))
                        .shadow(p.pop_shadow())
                        .occlude()
                        .child(div().px(px(12.)).pb(px(4.)).text_size(px(11.)).text_color(p.fg3).child(t("tabs.recent")))
                        .children(rows),
                )
                .into_any_element(),
        )
    }
}

fn kind_icon(k: &TabKind) -> IconName {
    match k {
        TabKind::Terminal { .. } => IconName::SquareTerminal,
        TabKind::Agent { .. } => IconName::Bot,
        TabKind::File { .. } => IconName::FileCode,
        TabKind::Diff { .. } => IconName::FileDiff,
        TabKind::Pr { .. } => IconName::GitPullRequest,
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
        let p = pal(cx);
        if self.store.is_none() || !self.state.read(cx).is_open(&self.root) {
            return div().size_full().flex().items_center().justify_center().child(empty(IconName::FolderX, t("tabs.closed"), String::new(), cx)).into_any_element();
        }
        if !cx.has_active_drag() && self.hover.is_some() {
            self.hover = None;
        }
        let mut layout = self.layout(cx);
        if let Some(d) = &self.divider {
            layout.tree = d.tree.clone();
        }
        let tree = layout.tree.clone();
        let mut focus = None;
        let body = self.render_node(&tree, Vec::new(), &layout, &mut focus, window, cx);
        if self.want_focus && self.renaming.is_none() {
            self.want_focus = false;
            let h = focus.unwrap_or_else(|| self.focus.clone());
            window.focus(&h, cx);
        }
        let folder_name = if same(&self.folder, &self.root) { t("tabs.main_checkout") } else { self.folder.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default() };
        let ws_name = self.root.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let folder_menu = matches!(self.menu, Some(Menu::Folder)).then(|| self.folder_menu(cx));
        let tab_menu = match &self.menu {
            Some(Menu::Tab(tab, at)) => {
                let (tab, at) = (tab.clone(), *at);
                Some(self.tab_menu(&tab, at, cx))
            }
            _ => None,
        };
        let focused = layout.focused.clone();
        let header_new = matches!(&self.menu, Some(Menu::New(g)) if g == "header").then(|| self.new_menu(&focused, cx));
        let header = row()
            .id("tabs-header")
            .h(px(64.))
            .flex_none()
            .pl(px(16.))
            .pr(px(12.))
            .gap(px(12.))
            .border_b_1()
            .border_color(p.sheet_line)
            .child(avatar(ico(IconName::PanelsTopLeft, 18., p.fg2).into_any_element(), None, 36., cx))
            .child(
                col()
                    .min_w_0()
                    .flex_1()
                    .child(div().text_size(px(14.)).line_height(px(20.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).truncate().child(format!("{} \u{b7} {ws_name}", t("tabs.title"))))
                    .child(
                        col().child(
                            hit("tabs-folder")
                                .flex()
                                .flex_row()
                                .items_center()
                                .gap(px(4.))
                                .mt(px(1.))
                                .text_size(px(12.))
                                .line_height(px(18.))
                                .text_color(p.fg3)
                                .cursor_pointer()
                                .hover(|s| s.text_color(p.fg))
                                .child(ico(IconName::GitBranch, 12., p.fg3))
                                .child(div().truncate().child(folder_name))
                                .child(ico(IconName::ChevronDown, 12., p.fg3))
                                .on_click(cx.listener(|this, _, _, cx| {
                                    if matches!(this.menu, Some(Menu::Folder)) {
                                        this.menu = None;
                                    } else {
                                        this.worktrees = cosmo_core::worktrees::list(&this.root).into_iter().filter(|w| !w.prunable).map(|w| w.path).collect();
                                        this.menu = Some(Menu::Folder);
                                    }
                                    cx.notify();
                                }))
                                .children(folder_menu),
                        ),
                    ),
            )
            .child(
                row()
                    .gap(px(2.))
                    .child(
                        col()
                            .child(icon_button_sized("tabs-new", IconName::Plus, t("tabs.new_tab"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                                this.menu = if matches!(&this.menu, Some(Menu::New(g)) if g == "header") { None } else { Some(Menu::New("header".into())) };
                                cx.notify();
                            })))
                            .children(header_new),
                    )
                    .child(icon_button_sized("tabs-split-right", IconName::SquareSplitHorizontal, t("tabs.split_right"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.split(Axis::Row, cx))))
                    .child(icon_button_sized("tabs-split-down", IconName::SquareSplitVertical, t("tabs.split_down"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.split(Axis::Column, cx))))
                    .when(!self.popout, |d| d.child(icon_button_sized("tabs-popout", IconName::SquareArrowOutUpRight, t("tabs.pop_out"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.pop_out(cx))))),
            );
        let switcher = self.switcher_view(&layout, cx);
        // While a divider drags, the pointer is followed anywhere in the window.
        let drag_listener = self.divider.is_some().then(|| {
            let e = cx.entity();
            canvas(
                |_, _, _| {},
                move |_, _, window, _| {
                    let e2 = e.clone();
                    window.on_mouse_event(move |ev: &MouseMoveEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture {
                            e2.update(cx, |this, cx| {
                                if ev.pressed_button == Some(MouseButton::Left) {
                                    this.divider_to(ev.position, cx);
                                } else {
                                    this.end_divider(cx);
                                }
                            });
                        }
                    });
                    let e3 = e.clone();
                    window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture {
                            e3.update(cx, |this, cx| this.end_divider(cx));
                        }
                    });
                },
            )
            .absolute()
            .size_full()
        });
        col()
            .id("tabs")
            .debug_selector(|| "tabs-view".into())
            .key_context(CONTEXT)
            .track_focus(&self.focus)
            .on_action(cx.listener(|this, _: &RecentTab, _, cx| this.recent(true, cx)))
            .on_action(cx.listener(|this, _: &RecentTabBack, _, cx| this.recent(false, cx)))
            .on_action(cx.listener(|this, _: &NextTabAll, _, cx| this.cycle(true, false, cx)))
            .on_action(cx.listener(|this, _: &PreviousTabAll, _, cx| this.cycle(false, false, cx)))
            .on_action(cx.listener(|this, _: &NextTabSameType, _, cx| this.cycle(true, true, cx)))
            .on_action(cx.listener(|this, _: &PreviousTabSameType, _, cx| this.cycle(false, true, cx)))
            .on_action(cx.listener(|this, _: &NewTerminalTab, _, cx| this.new_terminal(None, cx)))
            .on_action(cx.listener(|this, _: &CloseActiveTab, _, cx| this.close_active(cx)))
            .on_action(cx.listener(|this, _: &CloseFileTabs, _, cx| this.close_file_tabs(cx)))
            .on_action(cx.listener(|this, _: &SplitGroupRight, _, cx| this.split(Axis::Row, cx)))
            .on_action(cx.listener(|this, _: &SplitGroupDown, _, cx| this.split(Axis::Column, cx)))
            .on_modifiers_changed(cx.listener(|this, ev: &ModifiersChangedEvent, _, cx| {
                if this.switcher.is_some() && !ev.modifiers.control {
                    this.commit_switcher(cx);
                }
            }))
            .capture_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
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
                    if let Some((input, _, _)) = this.landing.get(&g) {
                        let h = input.read(cx).focus_handle(cx);
                        window.focus(&h, cx);
                        cx.stop_propagation();
                    }
                }
            }))
            .size_full()
            .relative()
            .child(header)
            .child(div().flex_1().min_h_0().p(px(8.)).bg(p.bg_sunk).flex().child(body))
            .children(drag_listener)
            .children(tab_menu)
            .children(switcher)
            .into_any_element()
    }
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
