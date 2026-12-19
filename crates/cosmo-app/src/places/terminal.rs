//! A plain shell terminal (pane): the user's shell in the workspace
//! or a worktree, drawn by the same Ghostty view as the agents' terminals.
//! A 64 px header (name, folder, image chips, new terminal and Quick
//! Commands, split, close) above the framed terminal.
//!
//! Terminals split (panes, "Split terminal right / down"):
//! a split opens a new shell beside the focused one (in its folder, or as
//! the new-terminal folder setting says), and the terminals split together
//! show side by side or stacked (`cosmo_core::panes`). The focused pane has
//! the accent frame and is the one the header and the sidebar name; the
//! others fade a little (veil, a setting); dividers drag.
//! Right-clicking the header opens the pane menu; the terminal's own
//! menu has the same pane items. A pane can be renamed (F2, tab and
//! pane rename). Each split layout is one sidebar entry: and
//! Tab keys step through them. Keys, as ship
//! them (Cmd+D / Cmd+Shift+D too):
//!
//! | Action              | Windows / Linux                  | macOS                     |
//! | ------------------- | -------------------------------- | ------------------------- |
//! | Split right         | Ctrl+Shift+O                     | Cmd+D                     |
//! | Split down          | Ctrl+Shift+E                     | Cmd+Shift+D               |
//! | Close pane          | Ctrl+Shift+X                     | Cmd+Shift+W               |
//! | Zoom pane           | Ctrl+Shift+Z                     | Cmd+Shift+Enter           |
//! | Focus left/right    | Alt+H / Alt+L, Alt+←/→           | Cmd+Option+←/→            |
//! | Focus up/down       | Alt+K / Alt+J                    | Cmd+Option+↑/↓            |
//! | Swap with neighbour | Alt+Shift+H/J/K/L                | Cmd+Option+Shift+arrows   |
//! | Resize              | Ctrl+Alt+arrows                  | Cmd+Ctrl+arrows           |
//! | Next / prev pane    | Ctrl+Alt+] / Ctrl+Alt+[          | Cmd+Ctrl+] / Cmd+Ctrl+[   |
//! | Next / prev tab     | Ctrl+Tab, Ctrl+PgDn, Ctrl+Shift+] | Ctrl+Tab, Cmd+Shift+]    |
//! | Close tab           | Ctrl+Shift+W                     | Cmd+W                     |
//! | Rename pane         | F2                               | F2                        |

use crate::state::AppState;
use crate::theme::pal;
use crate::ui::terminal::{PaneAction, TerminalEvent, TerminalView};
use crate::ui::*;
use cosmo_core::panes::{Axis, Dir, Node, Pane, Rect};
use cosmo_core::tabs::{TabKind, Zone};
use cosmo_core::shells::ShellEntry;
use cosmo_core::term_settings::{self, QuickCommand, ShellChoice};
use gpui_kit::assets::IconName;
use serde::Serialize;
use gpui_kit::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;

actions!(
    terminal_panes,
    [
        SplitRight,
        SplitDown,
        ClosePane,
        ZoomPane,
        FocusPaneLeft,
        FocusPaneRight,
        FocusPaneUp,
        FocusPaneDown,
        SwapPaneLeft,
        SwapPaneRight,
        SwapPaneUp,
        SwapPaneDown,
        ResizePaneLeft,
        ResizePaneRight,
        ResizePaneUp,
        ResizePaneDown,
        NextPane,
        PreviousPane,
        NextTab,
        PreviousTab,
        CloseTab,
        RenamePane
    ]
);

/// The key context of the terminal place: its keys work only there.
const CONTEXT: &str = "TerminalPanes";

/// How far a resize key moves a divider (default step).
const RESIZE_STEP: f32 = 0.05;

/// The split-pane keys (see the module docs), and the floating terminal's.
pub fn bind_keys(cx: &mut App) {
    let c = Some(CONTEXT);
    if cfg!(target_os = "macos") {
        cx.bind_keys([
            KeyBinding::new("cmd-d", SplitRight, c),
            KeyBinding::new("cmd-shift-d", SplitDown, c),
            KeyBinding::new("cmd-shift-w", ClosePane, c),
            KeyBinding::new("cmd-shift-enter", ZoomPane, c),
            KeyBinding::new("cmd-alt-left", FocusPaneLeft, c),
            KeyBinding::new("cmd-alt-right", FocusPaneRight, c),
            KeyBinding::new("cmd-alt-up", FocusPaneUp, c),
            KeyBinding::new("cmd-alt-down", FocusPaneDown, c),
            KeyBinding::new("cmd-alt-shift-left", SwapPaneLeft, c),
            KeyBinding::new("cmd-alt-shift-right", SwapPaneRight, c),
            KeyBinding::new("cmd-alt-shift-up", SwapPaneUp, c),
            KeyBinding::new("cmd-alt-shift-down", SwapPaneDown, c),
            KeyBinding::new("cmd-ctrl-left", ResizePaneLeft, c),
            KeyBinding::new("cmd-ctrl-right", ResizePaneRight, c),
            KeyBinding::new("cmd-ctrl-up", ResizePaneUp, c),
            KeyBinding::new("cmd-ctrl-down", ResizePaneDown, c),
            KeyBinding::new("cmd-ctrl-]", NextPane, c),
            KeyBinding::new("cmd-ctrl-[", PreviousPane, c),
            KeyBinding::new("ctrl-tab", NextTab, c),
            KeyBinding::new("ctrl-shift-tab", PreviousTab, c),
            KeyBinding::new("cmd-shift-]", NextTab, c),
            KeyBinding::new("cmd-shift-[", PreviousTab, c),
            KeyBinding::new("cmd-w", CloseTab, c),
            KeyBinding::new("f2", RenamePane, c),
        ]);
    } else {
        cx.bind_keys([
            KeyBinding::new("ctrl-shift-o", SplitRight, c),
            KeyBinding::new("ctrl-shift-e", SplitDown, c),
            KeyBinding::new("ctrl-shift-x", ClosePane, c),
            KeyBinding::new("ctrl-shift-z", ZoomPane, c),
            KeyBinding::new("alt-h", FocusPaneLeft, c),
            KeyBinding::new("alt-l", FocusPaneRight, c),
            KeyBinding::new("alt-k", FocusPaneUp, c),
            KeyBinding::new("alt-j", FocusPaneDown, c),
            KeyBinding::new("alt-left", FocusPaneLeft, c),
            KeyBinding::new("alt-right", FocusPaneRight, c),
            KeyBinding::new("alt-shift-h", SwapPaneLeft, c),
            KeyBinding::new("alt-shift-l", SwapPaneRight, c),
            KeyBinding::new("alt-shift-k", SwapPaneUp, c),
            KeyBinding::new("alt-shift-j", SwapPaneDown, c),
            KeyBinding::new("ctrl-alt-left", ResizePaneLeft, c),
            KeyBinding::new("ctrl-alt-right", ResizePaneRight, c),
            KeyBinding::new("ctrl-alt-up", ResizePaneUp, c),
            KeyBinding::new("ctrl-alt-down", ResizePaneDown, c),
            KeyBinding::new("ctrl-alt-]", NextPane, c),
            KeyBinding::new("ctrl-alt-[", PreviousPane, c),
            KeyBinding::new("ctrl-tab", NextTab, c),
            KeyBinding::new("ctrl-shift-tab", PreviousTab, c),
            KeyBinding::new("ctrl-pagedown", NextTab, c),
            KeyBinding::new("ctrl-pageup", PreviousTab, c),
            KeyBinding::new("ctrl-shift-]", NextTab, c),
            KeyBinding::new("ctrl-shift-[", PreviousTab, c),
            KeyBinding::new("ctrl-shift-w", CloseTab, c),
            KeyBinding::new("f2", RenamePane, c),
        ]);
    }
    crate::ui::floating_terminal::bind_keys(cx);
}

/// "Terminal", "Terminal 2", …
pub fn shell_label(n: u32) -> String {
    if n <= 1 { t("term.name") } else { format!("{} {n}", t("term.name")) }
}

/// A terminal's name: the one the user gave it, else "Terminal N".
pub fn shell_name(entry: &ShellEntry) -> String {
    entry.name.clone().unwrap_or_else(|| shell_label(entry.n))
}

/// The editor the scrollback opens in: `$VISUAL`, `$EDITOR`, else
/// Notepad on Windows and `vi` elsewhere.
fn editor_command(file: &std::path::Path) -> (String, Vec<String>) {
    let env = std::env::var("VISUAL").ok().or_else(|| std::env::var("EDITOR").ok()).filter(|e| !e.trim().is_empty());
    let mut parts: Vec<String> = match env {
        Some(e) => e.split_whitespace().map(str::to_string).collect(),
        None => vec![if cfg!(windows) { "notepad.exe".to_string() } else { "vi".to_string() }],
    };
    let program = parts.remove(0);
    parts.push(file.display().to_string());
    (program, parts)
}

/// A divider being dragged: the split (by its path in the layout of
/// `anchor`), the divider after child `index`, where the drag started and
/// the layout then; `layout` is the layout as dragged so far (saved on
/// release).
struct Drag {
    anchor: String,
    path: Vec<usize>,
    index: usize,
    axis: Axis,
    start: Point<Pixels>,
    from: Pane,
    layout: Pane,
}

/// A pane being dragged by its grip, and what the drag
/// shows under the pointer.
#[derive(Clone)]
pub struct DraggedPane {
    id: String,
    label: SharedString,
}

impl Render for DraggedPane {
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
            .child(ico(IconName::SquareTerminal, 13., p.fg3))
            .child(self.label.clone())
    }
}

/// What the rows of the open header menu stand for (see `menu_rows`).
#[derive(Default)]
struct MenuRows {
    layouts: Vec<String>,
    others: Vec<PathBuf>,
    shells: Vec<ShellChoice>,
    quick: Vec<QuickCommand>,
}

/// The header's menus.
enum HeaderMenu {
    /// Pane menu (a right-click on the header).
    Pane(Point<Pixels>),
    /// New terminal: one-off shells ("+" submenu) and Quick Commands.
    New,
}

pub struct TerminalPlace {
    state: Entity<AppState>,
    views: HashMap<String, (Entity<TerminalView>, Vec<Subscription>)>,
    /// The terminal that got the focus last (when it came on screen, was
    /// clicked or moved to).
    focused: Option<String>,
    /// The one before it (last pane).
    previous: Option<String>,
    /// The pane shown alone over its layout (zoom, expand).
    zoomed: Option<String>,
    /// Each split's bounds at the last paint, by its path: what a divider
    /// drag measures against.
    boxes: Rc<RefCell<HashMap<Vec<usize>, Bounds<Pixels>>>>,
    drag: Option<Drag>,
    /// The pane being renamed, and which rename it is (the field's key).
    renaming: Option<(String, u64)>,
    rename_n: u64,
    menu: Option<HeaderMenu>,
    /// What the open menu's rows stand for, as last drawn (rows are picked
    /// by index): other layouts' first panes, other workspaces, shells,
    /// Quick Commands.
    menu_rows: MenuRows,
    /// A pane being dragged is over this pane and drop zone (pane
    /// drag: the middle swaps, an edge docks beside).
    pane_hover: Option<(String, Zone)>,
    /// Has the keys while the selected pane's shell starts (it has no view
    /// yet): what is typed waits for the shell ([`Self::starting_key`]).
    starting_focus: FocusHandle,
    /// Starting shells are being looked for more often than the app's tick.
    polling: bool,
    _subs: Vec<Subscription>,
}

impl TerminalPlace {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |this, state, cx| {
            // Views of closed terminals go, and those of a terminal whose
            // shell starts over (its background core went away).
            let shells = state.read(cx).shells.as_ref();
            let alive: Vec<String> = shells.map(|s| s.list().iter().map(|x| x.id().to_string()).collect()).unwrap_or_default();
            let current = |id: &str, view: &Entity<TerminalView>| !shells.is_some_and(|s| s.starting(id)) && shells.and_then(|s| s.get(id)?.session.as_ref()).is_none_or(|t| view.read(cx).shows(t));
            this.views.retain(|id, (view, _)| alive.contains(id) && current(id, view));
            if this.zoomed.as_ref().is_some_and(|z| !alive.contains(z)) {
                this.zoomed = None;
            }
            if this.previous.as_ref().is_some_and(|z| !alive.contains(z)) {
                this.previous = None;
            }
            cx.notify();
        });
        Self {
            state,
            views: HashMap::new(),
            focused: None,
            previous: None,
            zoomed: None,
            boxes: Rc::default(),
            drag: None,
            renaming: None,
            rename_n: 0,
            menu: None,
            menu_rows: MenuRows::default(),
            pane_hover: None,
            starting_focus: cx.focus_handle(),
            polling: false,
            _subs: vec![sub],
        }
    }

    fn starting(&self, id: &str, cx: &App) -> bool {
        self.state.read(cx).shells.as_ref().is_some_and(|s| s.starting(id))
    }

    /// While a shell on screen starts, look for it every few frames rather
    /// than at the app's tick, so its pane fills as soon as it runs.
    fn watch_starting(&mut self, cx: &mut Context<Self>) {
        if self.polling {
            return;
        }
        self.polling = true;
        cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor().timer(std::time::Duration::from_millis(30)).await;
                let more = this.update(cx, |this, cx| {
                    let more = this.state.update(cx, |s, cx| {
                        let Some(shells) = s.shells.as_mut() else { return false };
                        if shells.poll_started() {
                            s.revision += 1;
                            cx.notify();
                        }
                        shells.any_starting()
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

    /// A key typed while the selected pane's shell starts: kept as the
    /// terminal would send it, and typed in once the shell runs.
    fn starting_key(&mut self, ev: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if !self.starting_focus.is_focused(window) {
            return;
        }
        let (Some(id), Some(bytes)) = (self.selected(cx), key_bytes(&ev.keystroke)) else { return };
        let queued = self.state.update(cx, |s, _| s.shells.as_mut().is_some_and(|x| x.starting(&id) && x.input(&id, &bytes)));
        if queued {
            cx.stop_propagation();
        }
    }

    fn selected(&self, cx: &App) -> Option<String> {
        self.state.read(cx).selected_shell.clone()
    }

    /// The selected terminal's layout (itself alone if it has none).
    fn layout(&self, id: &str, cx: &App) -> Pane {
        if let Some(d) = self.drag.as_ref().filter(|d| d.layout.contains(id)) {
            return d.layout.clone();
        }
        self.state.read(cx).shells.as_ref().and_then(|s| s.layout(id)).cloned().unwrap_or_else(|| Pane::terminal(id))
    }

    fn select(&mut self, id: String, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if s.selected_shell.as_deref() != Some(id.as_str()) {
                s.selected_shell = Some(id);
                cx.notify();
            }
        });
    }

    /// Focus terminal `id` (its view gets the keys) and select it.
    fn focus_pane(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        if self.zoomed.is_some() && self.zoomed.as_deref() != Some(id.as_str()) {
            let same_layout = self.state.read(cx).shells.as_ref().and_then(|s| s.layout(&id)).is_some_and(|l| self.zoomed.as_deref().is_some_and(|z| l.contains(z)));
            self.zoomed = same_layout.then(|| id.clone());
        }
        if let Some((view, _)) = self.views.get(&id) {
            let h = view.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        } else if self.starting(&id, cx) {
            window.focus(&self.starting_focus, cx);
        }
        self.note_focus(&id);
        self.select(id, cx);
        cx.notify();
    }

    fn note_focus(&mut self, id: &str) {
        if self.focused.as_deref() != Some(id) {
            self.previous = self.focused.take();
            self.focused = Some(id.to_string());
        }
    }

    /// Close terminal `id`; the focus goes to the pane that takes its place
    /// (the one it was split from, else the next).
    fn close(&mut self, id: String, cx: &mut Context<Self>) {
        let layout = self.layout(&id, cx);
        let order = layout.terminals();
        let next = order.iter().position(|t| *t == id).and_then(|i| order.get(i.wrapping_sub(1)).or(order.get(i + 1))).map(|t| t.to_string());
        self.views.remove(&id);
        if self.zoomed.as_deref() == Some(id.as_str()) {
            self.zoomed = None;
        }
        self.state.update(cx, |s, cx| {
            if s.selected_shell.as_deref() == Some(id.as_str())
                && let Some(next) = next
            {
                s.selected_shell = Some(next);
            }
            s.close_shell(&id);
            cx.notify();
        });
    }

    /// Close every pane of the selected terminal's layout (close tab).
    fn close_tab(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        let all: Vec<String> = self.layout(&id, cx).terminals().into_iter().map(str::to_string).collect();
        for t in all {
            self.close(t, cx);
        }
    }

    /// The folder a new terminal next to `id` starts in (new_cwd:
    /// `follow` = the shell's own folder as it reported it).
    fn start_dir(&self, id: &str, cx: &App) -> Option<PathBuf> {
        let s = self.state.read(cx);
        let root = s.ws.as_ref().map(|w| w.root.clone())?;
        let own = self.views.get(id).and_then(|(v, _)| v.read(cx).folder()).or_else(|| s.shells.as_ref()?.get(id).map(|x| x.entry.cwd.clone())).unwrap_or(root.clone());
        Some(term_settings::get().start_dir(&own, &root))
    }

    fn split(&mut self, axis: Axis, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        self.zoomed = None;
        let cwd = self.start_dir(&id, cx);
        self.state.update(cx, |s, cx| {
            let Some(shells) = s.shells.as_mut() else { return };
            match shells.split_in(&id, axis, cwd.as_deref(), None) {
                Ok(new) => s.selected_shell = Some(new),
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            cx.notify();
        });
    }

    fn go(&mut self, dir: Dir, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        let Some(to) = self.layout(&id, cx).neighbor(&id, dir) else { return };
        self.focus_pane(to, window, cx);
    }

    /// Swap the focused pane with its neighbour that way; it keeps the keys
    /// (`pane.swap`).
    fn swap(&mut self, dir: Dir, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        let Some(other) = self.layout(&id, cx).neighbor(&id, dir) else { return };
        self.state.update(cx, |s, cx| {
            if let Some(shells) = s.shells.as_mut() {
                if let Some(l) = shells.layout_mut(&id) {
                    l.swap(&id, &other);
                }
                shells.save();
            }
            cx.notify();
        });
        self.focus_pane(id, window, cx);
    }

    /// Move the focused pane's divider that way (resize keys).
    fn resize(&mut self, dir: Dir, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        self.state.update(cx, |s, cx| {
            if let Some(shells) = s.shells.as_mut()
                && shells.layout_mut(&id).is_some_and(|l| l.resize_toward(&id, dir, RESIZE_STEP))
            {
                shells.save();
                cx.notify();
            }
        });
    }

    fn equalize(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        self.state.update(cx, |s, cx| {
            if let Some(shells) = s.shells.as_mut() {
                if let Some(l) = shells.layout_mut(&id) {
                    l.equalize_all();
                }
                shells.save();
            }
            cx.notify();
        });
    }

    /// The next or previous pane in layout order, wrapping (cycle).
    fn cycle(&mut self, forward: bool, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        if let Some(to) = self.layout(&id, cx).cycle(&id, forward) {
            self.focus_pane(to, window, cx);
        }
    }

    /// The pane focused before this one (last pane).
    fn last_pane(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(prev) = self.previous.clone().filter(|p| self.state.read(cx).shells.as_ref().is_some_and(|s| s.get(p).is_some())) {
            self.focus_pane(prev, window, cx);
        }
    }

    /// The next or previous layout of the workspace (and the tab
    /// keys): its last focused pane, else its first.
    fn tab(&mut self, by: isize, window: &mut Window, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        let target = {
            let s = self.state.read(cx);
            let Some(shells) = s.shells.as_ref() else { return };
            let layouts = shells.layouts();
            let Some(i) = layouts.iter().position(|l| l.contains(&id)) else { return };
            let n = layouts.len() as isize;
            if n < 2 {
                return;
            }
            let next = &layouts[(i as isize + by).rem_euclid(n) as usize];
            let back = self.previous.as_deref().filter(|p| next.contains(p));
            back.map(str::to_string).or_else(|| next.terminals().first().map(|t| t.to_string()))
        };
        if let Some(to) = target {
            self.zoomed = None;
            self.focus_pane(to, window, cx);
        }
    }

    /// Move the selected layout up or down the sidebar (move tab).
    fn move_tab(&mut self, by: isize, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        self.state.update(cx, |s, cx| {
            if let Some(shells) = s.shells.as_mut() {
                shells.move_layout(&id, by);
            }
            s.changed();
            cx.notify();
        });
    }

    fn toggle_zoom(&mut self, cx: &mut Context<Self>) {
        let Some(id) = self.selected(cx) else { return };
        self.zoomed = if self.zoomed.is_some() || self.layout(&id, cx).terminals().len() < 2 { None } else { Some(id) };
        cx.notify();
    }

    /// Edit scrollback: the history in a temporary file, opened in
    /// `$EDITOR` in a temporary zoomed pane that goes when the editor ends.
    fn edit_scrollback(&mut self, id: &str, cx: &mut Context<Self>) {
        let Some(dump) = self.views.get(id).map(|(v, _)| v.read(cx).dump_scrollback(cx)) else { return };
        let id = id.to_string();
        cx.spawn(async move |this, cx| {
            if let Some(file) = dump.await {
                let _ = this.update(cx, |this, cx| this.open_scrollback(&id, &file, cx));
            }
        })
        .detach();
    }

    /// The dumped history `file` in `$EDITOR`, in a temporary zoomed pane
    /// beside terminal `id`.
    fn open_scrollback(&mut self, id: &str, file: &Path, cx: &mut Context<Self>) {
        let cmd = editor_command(file);
        let cwd = file.parent().map(|p| p.to_path_buf());
        let id = id.to_string();
        let mut opened = None;
        self.state.update(cx, |s, cx| {
            let Some(shells) = s.shells.as_mut() else { return };
            match shells.split_in(&id, Axis::Row, cwd.as_deref(), Some(cmd)) {
                Ok(new) => {
                    s.selected_shell = Some(new.clone());
                    opened = Some(new);
                }
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            cx.notify();
        });
        if opened.is_some() {
            self.zoomed = opened;
        }
    }

    /// Rename the pane in place: the header's title becomes a field (the
    /// script's), which takes the keyboard.
    fn start_rename(&mut self, id: String, _window: &mut Window, cx: &mut Context<Self>) {
        self.rename_n += 1;
        self.renaming = Some((id, self.rename_n));
        self.menu = None;
        cx.notify();
    }

    /// Keep the name (`None`: cancelled); an empty name clears it.
    fn finish_rename(&mut self, id: &str, name: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        if self.renaming.as_ref().is_none_or(|(r, _)| r != id) {
            return;
        }
        self.renaming = None;
        if let Some(name) = name {
            let id = id.to_string();
            self.state.update(cx, |s, cx| {
                if let Some(shells) = s.shells.as_mut() {
                    shells.rename(&id, Some(&name));
                }
                s.changed();
                cx.notify();
            });
        }
        if let Some((v, _)) = self.views.get(id) {
            let h = v.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        }
        cx.notify();
    }

    fn pane_action(&mut self, id: String, action: PaneAction, window: &mut Window, cx: &mut Context<Self>) {
        self.menu = None;
        self.select(id.clone(), cx);
        match action {
            PaneAction::SplitRight => self.split(Axis::Row, cx),
            PaneAction::SplitDown => self.split(Axis::Column, cx),
            PaneAction::Rename => self.start_rename(id, window, cx),
            PaneAction::Zoom => self.toggle_zoom(cx),
            PaneAction::Equalize => self.equalize(cx),
            PaneAction::LastPane => self.last_pane(window, cx),
            PaneAction::EditScrollback => self.edit_scrollback(&id, cx),
            PaneAction::Close => self.close(id, cx),
        }
        cx.notify();
    }

    /// A new terminal (its own sidebar entry) in the focused one's folder,
    /// running `shell` ("+" submenu) and then `command` (Quick
    /// Commands run in a new tab).
    fn new_terminal(&mut self, shell: Option<ShellChoice>, command: Option<QuickCommand>, window: &mut Window, cx: &mut Context<Self>) {
        self.menu = None;
        let Some(cwd) = self.selected(cx).and_then(|id| self.start_dir(&id, cx)).or_else(|| self.state.read(cx).ws.as_ref().map(|w| w.root.clone())) else { return };
        let mut opened = None;
        self.state.update(cx, |s, cx| {
            let Some(shells) = s.shells.as_mut() else { return };
            let res = match shell {
                Some(choice) => shells.open_shell(&cwd, choice),
                None => shells.open(&cwd),
            };
            match res {
                Ok(id) => {
                    s.selected_shell = Some(id.clone());
                    opened = Some(id);
                }
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            s.changed();
            cx.notify();
        });
        if let (Some(id), Some(q)) = (opened.clone(), command) {
            // Typed once its shell runs (it starts off this thread).
            self.state.update(cx, |s, _| {
                if let Some(shells) = s.shells.as_mut() {
                    if q.enter {
                        shells.send_message(&id, &q.command);
                    } else {
                        shells.paste(&id, &q.command);
                    }
                }
            });
        }
        if let Some(id) = opened {
            self.zoomed = None;
            let _ = window;
            self.note_focus(&id);
        }
    }

    fn quick_commands(&self, cx: &App) -> Vec<QuickCommand> {
        let mut list = term_settings::get().quick_commands;
        if let Some(dir) = self.state.read(cx).ws.as_ref().map(|w| w.store.root().to_path_buf()) {
            list.extend(term_settings::project_commands(&dir));
        }
        list.retain(|q| !q.command.trim().is_empty());
        list
    }

    /// `pane move`: terminal `id` into another layout beside
    /// `target` (`(pane, axis, before)`), or with `None` out to a layout of
    /// its own; the shell keeps running.
    fn move_pane(&mut self, id: String, target: Option<(String, Axis, bool)>, cx: &mut Context<Self>) {
        self.menu = None;
        self.zoomed = None;
        self.state.update(cx, |s, cx| {
            if let Some(shells) = s.shells.as_mut() {
                shells.move_pane(&id, target.as_ref().map(|(t, a, b)| (t.as_str(), *a, *b)));
            }
            s.selected_shell = Some(id.clone());
            s.changed();
            cx.notify();
        });
    }

    /// Move to another workspace: the terminal goes over to open
    /// workspace `root` with its shell running.
    fn move_to_workspace(&mut self, id: String, root: PathBuf, cx: &mut Context<Self>) {
        self.menu = None;
        self.views.remove(&id);
        self.state.update(cx, |s, cx| {
            let Some(shell) = s.shells.as_mut().and_then(|x| x.take(&id)) else { return };
            match s.shells_at(&root) {
                Some(other) => {
                    other.adopt(shell);
                }
                None => {
                    if let Some(x) = s.shells.as_mut() {
                        x.adopt(shell);
                    }
                }
            }
            if s.selected_shell.as_deref() == Some(id.as_str()) {
                s.selected_shell = s.shells.as_ref().and_then(|x| x.list().first()).map(|x| x.id().to_string());
                if s.selected_shell.is_none() {
                    s.place = crate::state::Place::Agents;
                }
            }
            s.changed();
            cx.notify();
        });
    }

    /// Show terminal `id` as a tab of its worktree's tabs.
    fn open_in_tabs(&mut self, id: String, cx: &mut Context<Self>) {
        self.menu = None;
        let found = {
            let s = self.state.read(cx);
            s.ws.as_ref().map(|w| w.root.clone()).zip(s.shells.as_ref().and_then(|x| x.get(&id)).map(|x| x.entry.cwd.clone()))
        };
        let Some((root, cwd)) = found else { return };
        let folder = crate::places::tabs::worktree_of(&root, &cwd);
        crate::places::tabs::open_in_tabs(&self.state, Some(folder), Some(TabKind::Terminal { shell: id }), cx);
    }

    /// Pane drag: dropped on the middle of another pane the two
    /// swap; on an edge it docks beside that pane.
    fn drop_pane(&mut self, dragged: &str, target: &str, zone: Zone, window: &mut Window, cx: &mut Context<Self>) {
        self.pane_hover = None;
        if dragged == target {
            cx.notify();
            return;
        }
        let (a, b) = (dragged.to_string(), target.to_string());
        let dock = match zone {
            Zone::Center => None,
            Zone::Left => Some((Axis::Row, true)),
            Zone::Right => Some((Axis::Row, false)),
            Zone::Up => Some((Axis::Column, true)),
            Zone::Down => Some((Axis::Column, false)),
        };
        match dock {
            None => self.state.update(cx, |s, cx| {
                if let Some(shells) = s.shells.as_mut() {
                    if let Some(l) = shells.layout_mut(&a) {
                        l.swap(&a, &b);
                    }
                    shells.save();
                }
                cx.notify();
            }),
            Some((axis, before)) => self.move_pane(a.clone(), Some((b, axis, before)), cx),
        }
        self.focus_pane(a, window, cx);
    }

    /// The view of terminal `id`, made on first use; focusing it (a click)
    /// makes it the selected terminal.
    fn view(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) -> Option<Entity<TerminalView>> {
        if let Some((v, _)) = self.views.get(id) {
            return Some(v.clone());
        }
        let (session, cwd, cosmo) = {
            let s = self.state.read(cx);
            let shell = s.shells.as_ref()?.get(id)?;
            (shell.session.clone()?, shell.entry.cwd.clone(), s.ws.as_ref().map(|w| w.store.root().to_path_buf()))
        };
        let view = cx.new(|cx| {
            let mut v = TerminalView::new(session, true, window, cx);
            v.set_cwd(cwd);
            v.set_pane_menu(true, cosmo);
            v
        });
        let handle = view.read(cx).focus_handle(cx);
        let pane = id.to_string();
        let focus_sub = cx.on_focus(&handle, window, move |this, window, cx| {
            this.note_focus(&pane);
            // Focus listeners run while the window draws, and a change made
            // then neither asks for a frame nor wakes observers: the accent
            // frame and the sidebar would wait for an unrelated frame
            // (seconds with a steady cursor). Select once the draw is over.
            let pane = pane.clone();
            cx.defer_in(window, move |this, _, cx| this.select(pane, cx));
        });
        let pane = id.to_string();
        // Only what the place shows of the view (its image chips) redraws
        // the place, not every frame of the terminal's output.
        let event_sub = cx.subscribe_in(&view, window, move |this, _, ev: &TerminalEvent, window, cx| match ev {
            TerminalEvent::Pane(action) => this.pane_action(pane.clone(), *action, window, cx),
            TerminalEvent::Changed => cx.notify(),
        });
        self.views.insert(id.to_string(), (view.clone(), vec![focus_sub, event_sub]));
        Some(view)
    }

    // ---- divider drags --------------------------------------------------------

    fn start_drag(&mut self, anchor: &str, path: Vec<usize>, index: usize, axis: Axis, at: Point<Pixels>, cx: &mut Context<Self>) {
        let layout = self.layout(anchor, cx);
        self.drag = Some(Drag { anchor: anchor.to_string(), path, index, axis, start: at, from: layout.clone(), layout });
        cx.notify();
    }

    fn drag_to(&mut self, at: Point<Pixels>, cx: &mut Context<Self>) {
        let boxes = self.boxes.clone();
        let Some(d) = self.drag.as_mut() else { return };
        let Some(b) = boxes.borrow().get(&d.path).copied() else { return };
        let (moved, len) = match d.axis {
            Axis::Row => (at.x - d.start.x, b.size.width),
            Axis::Column => (at.y - d.start.y, b.size.height),
        };
        if len <= px(0.) {
            return;
        }
        let mut layout = d.from.clone();
        layout.resize(&d.path, d.index, f32::from(moved) / f32::from(len));
        d.layout = layout;
        cx.notify();
    }

    fn end_drag(&mut self, cx: &mut Context<Self>) {
        let Some(d) = self.drag.take() else { return };
        self.state.update(cx, |s, cx| {
            if let Some(shells) = s.shells.as_mut() {
                if let Some(l) = shells.layout_mut(&d.anchor) {
                    *l = d.layout;
                }
                shells.save();
            }
            cx.notify();
        });
    }

    // ---- what the script draws -------------------------------------------------

    /// The pane tree as the script lays it out (the zoomed pane alone).
    fn tree(pane: &Pane, path: Vec<usize>) -> Tree {
        match &pane.node {
            Node::Terminal(id) => Tree::Pane { pane: id.clone() },
            Node::Split { axis, children } => Tree::Split {
                axis: if *axis == Axis::Row { "row" } else { "column" },
                children: children
                    .iter()
                    .enumerate()
                    .map(|(i, c)| {
                        let mut p = path.clone();
                        p.push(i);
                        Self::tree(c, p)
                    })
                    .collect(),
                path,
            },
        }
    }

    /// The open menu's rows (and what they stand for, kept for the pick).
    fn menu_props(&mut self, id: &str, cx: &App) -> Option<MenuProps> {
        let menu = self.menu.as_ref()?;
        Some(match menu {
            HeaderMenu::Pane(at) => {
                let s = self.state.read(cx);
                let shells = s.shells.as_ref();
                let mine = shells.and_then(|x| x.layout(id)).cloned();
                let layouts: Vec<(String, String)> = shells
                    .map(|x| {
                        x.layouts()
                            .iter()
                            .filter(|l| !l.contains(id))
                            .filter_map(|l| {
                                let first = l.terminals().first()?.to_string();
                                let name = x.get(&first).map(|t| shell_name(&t.entry))?;
                                Some((first, name))
                            })
                            .take(9)
                            .collect()
                    })
                    .unwrap_or_default();
                let others: Vec<(PathBuf, String)> = s.open_list().into_iter().filter(|w| !w.active).map(|w| (w.root().to_path_buf(), w.ws.name())).take(9).collect();
                let several = mine.is_some_and(|l| l.terminals().len() > 1);
                let props = MenuProps {
                    kind: "pane",
                    x: f32::from(at.x),
                    y: f32::from(at.y),
                    several,
                    layouts: layouts.iter().map(|(_, n)| tf("term.move_into", &[("name", n)])).collect(),
                    others: others.iter().map(|(_, n)| tf("term.move_workspace", &[("name", n)])).collect(),
                    shells: vec![],
                    quick: vec![],
                };
                self.menu_rows.layouts = layouts.into_iter().map(|(t, _)| t).collect();
                self.menu_rows.others = others.into_iter().map(|(r, _)| r).collect();
                props
            }
            HeaderMenu::New => {
                let shells: Vec<ShellChoice> = cosmo_core::shells::shell_choices().into_iter().filter(|(c, ok)| *ok == Some(true) && *c != ShellChoice::System && (*c != ShellChoice::Custom || !term_settings::get().custom_shell.trim().is_empty())).map(|(c, _)| c).collect();
                let quick = self.quick_commands(cx);
                let props = MenuProps {
                    kind: "new",
                    x: 0.,
                    y: 0.,
                    several: false,
                    layouts: vec![],
                    others: vec![],
                    shells: shells.iter().map(|c| shell_choice_label(*c)).collect(),
                    quick: quick.iter().map(|q| QuickRow { label: if q.label.trim().is_empty() { q.command.clone() } else { q.label.clone() }, command: q.command.clone() }).collect(),
                };
                self.menu_rows.shells = shells;
                self.menu_rows.quick = quick;
                props
            }
        })
    }

    /// What the script asked for (`emit("do", { op, ... })`).
    fn handle(&mut self, m: Msg, window: &mut Window, cx: &mut Context<Self>) {
        let selected = self.selected(cx);
        match m {
            Msg::NewMenu => {
                self.menu = if matches!(self.menu, Some(HeaderMenu::New)) { None } else { Some(HeaderMenu::New) };
            }
            Msg::PaneMenu { x, y } => {
                self.menu = Some(HeaderMenu::Pane(point(px(x), px(y))));
            }
            Msg::MenuClose => self.menu = None,
            Msg::Pane { action } => {
                let action = match action.as_str() {
                    "split_right" => PaneAction::SplitRight,
                    "split_down" => PaneAction::SplitDown,
                    "rename" => PaneAction::Rename,
                    "zoom" => PaneAction::Zoom,
                    "equalize" => PaneAction::Equalize,
                    "last" => PaneAction::LastPane,
                    "edit_scrollback" => PaneAction::EditScrollback,
                    _ => PaneAction::Close,
                };
                if let Some(id) = selected {
                    self.pane_action(id, action, window, cx);
                }
            }
            Msg::Swap { left } => {
                self.menu = None;
                self.swap(if left { Dir::Left } else { Dir::Right }, window, cx);
            }
            Msg::MoveTab { by } => {
                self.menu = None;
                self.move_tab(by, cx);
            }
            Msg::OpenTabs => {
                if let Some(id) = selected {
                    self.open_in_tabs(id, cx);
                }
            }
            Msg::MoveNewTab => {
                if let Some(id) = selected {
                    self.move_pane(id, None, cx);
                }
            }
            Msg::MoveInto { i } => {
                if let (Some(id), Some(target)) = (selected, self.menu_rows.layouts.get(i).cloned()) {
                    self.move_pane(id, Some((target, Axis::Row, false)), cx);
                }
            }
            Msg::MoveWs { i } => {
                if let (Some(id), Some(root)) = (selected, self.menu_rows.others.get(i).cloned()) {
                    self.move_to_workspace(id, root, cx);
                }
            }
            Msg::NewTerminal { shell, quick } => {
                let shell = shell.and_then(|i| self.menu_rows.shells.get(i).copied());
                let quick = quick.and_then(|i| self.menu_rows.quick.get(i).cloned());
                self.new_terminal(shell, quick, window, cx);
            }
            Msg::Split { down } => self.split(if down { Axis::Column } else { Axis::Row }, cx),
            Msg::Zoom => self.toggle_zoom(cx),
            Msg::Close => {
                if let Some(id) = selected {
                    self.close(id, cx);
                }
            }
            Msg::Select { id } => self.select(id, cx),
            Msg::Rename => {
                if let Some(id) = selected {
                    self.start_rename(id, window, cx);
                }
            }
            Msg::RenameDone { text } => {
                if let Some((id, _)) = self.renaming.clone() {
                    self.finish_rename(&id, Some(text), window, cx);
                }
            }
            Msg::RenameCancel => {
                if let Some((id, _)) = self.renaming.clone() {
                    self.finish_rename(&id, None, window, cx);
                }
            }
            Msg::OpenImage { path } => crate::ui::system::open(std::path::Path::new(&path), cx),
        }
        cx.notify();
    }

    fn props(&mut self, id: &str, window: &mut Window, cx: &mut Context<Self>) -> Props {
        let layout = self.layout(id, cx);
        let several = layout.terminals().len() > 1;
        let zoomed = self.zoomed.clone();
        let shown: Vec<String> = match &zoomed {
            Some(z) => vec![z.clone()],
            None => layout.terminals().iter().map(|t| t.to_string()).collect(),
        };
        let veil = term_settings::get().pane_veil;
        let mut panes = Vec::new();
        for t in &shown {
            let view = self.view(t, window, cx);
            if let Some(v) = &view {
                crate::ui::terminal::put(format!("shell-{t}"), v);
            }
            let (name, error) = self.state.read(cx).shells.as_ref().and_then(|s| s.get(t)).map(|s| (shell_name(&s.entry), s.error.clone())).unwrap_or_default();
            let starting = self.starting(t, cx);
            let alone = zoomed.is_some() || !several;
            panes.push(PaneProps { id: t.clone(), name, starting, failed: view.is_none() && !starting, error: error.unwrap_or_default(), focused: t == id, grip: !alone, veil: !alone && veil && t != id });
        }
        let s = self.state.read(cx);
        let entry = s.shells.as_ref().and_then(|x| x.get(id)).map(|x| x.entry.clone());
        // An agent started by hand here (foreground detection): its
        // name and state under the title, as a session's header shows them.
        let agent = s.shells.as_ref().and_then(|x| Some((x.agents.get(id)?.clone(), x.agents.level(id)?))).map(|(a, l)| {
            let status = Status::of_level(l);
            let name = a.kind.map(|k| k.label().to_string()).unwrap_or(a.label);
            let mut text = format!("{name} \u{b7} {}", t(status.key()));
            if let Some(m) = a.message {
                text.push_str(&format!(" \u{b7} {m}"));
            }
            AgentLine { status: crate::overlays::task_natives::status_name(status), text }
        });
        let images: Vec<Chip> = self.views.get(id).map(|(v, _)| v.read(cx).images().iter().rev().map(|p| Chip { name: p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), path: p.display().to_string() }).collect()).unwrap_or_default();
        let tree = match &zoomed {
            Some(z) => Tree::Pane { pane: z.clone() },
            None => Self::tree(&layout, Vec::new()),
        };
        let renaming = self.renaming.as_ref().filter(|(r, _)| r == id).map(|(_, n)| *n);
        let menu = self.menu_props(id, cx);
        Props {
            owner: cx.entity_id().as_u64(),
            id: id.to_string(),
            name: entry.as_ref().map(shell_name).unwrap_or_default(),
            raw_name: entry.as_ref().and_then(|e| e.name.clone()).unwrap_or_default(),
            cwd: entry.map(|e| e.cwd.display().to_string()).unwrap_or_default(),
            agent,
            renaming,
            images,
            several,
            zoomed: zoomed.is_some(),
            tree,
            panes,
            menu,
        }
    }
}

/// A pane tree node for the script.
#[derive(Serialize)]
#[serde(untagged)]
enum Tree {
    Pane { pane: String },
    Split { axis: &'static str, path: Vec<usize>, children: Vec<Tree> },
}

#[derive(Serialize)]
struct PaneProps {
    id: String,
    name: String,
    /// The shell is being started (the pane is empty until it runs).
    starting: bool,
    /// The shell could not start (its error is shown).
    failed: bool,
    error: String,
    focused: bool,
    /// The drag grip (several panes, not zoomed).
    grip: bool,
    /// Faded a little (a pane without the keys).
    veil: bool,
}

#[derive(Serialize)]
struct AgentLine {
    status: &'static str,
    text: String,
}

#[derive(Serialize)]
struct Chip {
    name: String,
    path: String,
}

#[derive(Serialize)]
struct QuickRow {
    label: String,
    command: String,
}

#[derive(Serialize)]
struct MenuProps {
    kind: &'static str,
    x: f32,
    y: f32,
    several: bool,
    layouts: Vec<String>,
    others: Vec<String>,
    shells: Vec<String>,
    quick: Vec<QuickRow>,
}

#[derive(Serialize)]
struct Props {
    owner: u64,
    id: String,
    name: String,
    /// The name the user gave (the rename field starts from it).
    raw_name: String,
    cwd: String,
    agent: Option<AgentLine>,
    /// The rename under way (its number: the field's key).
    renaming: Option<u64>,
    images: Vec<Chip>,
    several: bool,
    zoomed: bool,
    tree: Tree,
    panes: Vec<PaneProps>,
    menu: Option<MenuProps>,
}

/// What the script asks for.
#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Msg {
    NewMenu,
    PaneMenu { x: f32, y: f32 },
    MenuClose,
    Pane { action: String },
    Swap { left: bool },
    MoveTab { by: isize },
    OpenTabs,
    MoveNewTab,
    MoveInto { i: usize },
    MoveWs { i: usize },
    NewTerminal { shell: Option<usize>, quick: Option<usize> },
    Split { down: bool },
    Zoom,
    Close,
    Select { id: String },
    Rename,
    RenameDone { text: String },
    RenameCancel,
    OpenImage { path: String },
}

/// The bytes a shell that just started gets for key `k` (the keyboard
/// modes a new terminal has); `None` for the app's own shortcuts (Cmd on
/// macOS) and keys that type nothing.
fn key_bytes(k: &Keystroke) -> Option<Vec<u8>> {
    let m = k.modifiers;
    if cfg!(target_os = "macos") && m.platform {
        return None;
    }
    let key = k.key.as_str();
    let text = k.key_char.as_deref().filter(|t| !t.is_empty() && !t.chars().any(char::is_control));
    let named = key.chars().count() > 1 && key != "space";
    let bytes = if named || m.control || m.alt {
        let mods = cosmo_core::vt::Mods { shift: m.shift, ctrl: m.control, alt: m.alt, super_key: m.platform };
        cosmo_core::vt::Vt::new(80, 24).encode_key(key, text, mods)
    } else {
        text.map(|t| t.as_bytes().to_vec()).unwrap_or_default()
    };
    (!bytes.is_empty()).then_some(bytes)
}

/// A shell's name in menus and settings.
pub fn shell_choice_label(c: ShellChoice) -> String {
    t(match c {
        ShellChoice::System => "term.shell_system",
        ShellChoice::PowerShell => "term.shell_powershell",
        ShellChoice::Cmd => "term.shell_cmd",
        ShellChoice::Wsl => "term.shell_wsl",
        ShellChoice::Custom => "term.shell_custom",
    })
}

impl Render for TerminalPlace {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        register_natives(&cx.entity().downgrade(), cx);
        let Some(id) = self.selected(cx).filter(|id| self.state.read(cx).shells.as_ref().is_some_and(|x| x.get(id).is_some())) else { return div().size_full().into_any_element() };
        if self.zoomed.as_ref().is_some_and(|z| !self.layout(&id, cx).contains(z)) {
            self.zoomed = None;
        }
        // The selected terminal gets the keyboard when it comes on screen
        // (opened, split, picked in the sidebar). While its shell starts
        // the keys are kept for it, and the view takes them once it runs.
        if self.renaming.is_none() {
            let fresh = self.focused.as_deref() != Some(id.as_str());
            if let Some(view) = self.view(&id, window, cx) {
                if fresh || self.starting_focus.is_focused(window) {
                    self.note_focus(&id);
                    let h = view.read(cx).focus_handle(cx);
                    window.focus(&h, cx);
                }
            } else if self.starting(&id, cx) && (fresh || window.focused(cx).is_none()) {
                self.note_focus(&id);
                window.focus(&self.starting_focus, cx);
            }
        }
        if self.state.read(cx).shells.as_ref().is_some_and(|s| s.any_starting()) {
            self.watch_starting(cx);
        }
        let props = self.props(&id, window, cx);
        let me = cx.entity().downgrade();
        crate::jsui::surface("terminal_place", "terminal-place")
            .props(props)
            .on("do", move |v, window, cx| match serde_json::from_value::<Msg>(v) {
                Ok(m) => {
                    let _ = me.update(cx, |this, cx| this.handle(m, window, cx));
                }
                Err(e) => cosmo_core::store::log_warn(&format!("terminal place: {e}")),
            })
            .into_any_element()
    }
}

// ---- natives ------------------------------------------------------------------------
//
// What the place's script (`ui/surfaces/terminal_place.js`) places but Rust
// draws: `term_frame` (the place's keys, its actions and the pointer while a
// divider drags), `term_split` (a split's children with the dividers between
// them, sized from the live layout), `term_drop` (a pane taking a dragged
// pane, with the drop zone shown) and `term_grip` (what drags a pane). The
// terminals are the shared `terminal` native (`ui::terminal`).

struct Natives;
impl Global for Natives {}

thread_local! {
    static PLACE: RefCell<Option<WeakEntity<TerminalPlace>>> = const { RefCell::new(None) };
}

fn place(cx: &App) -> Option<Entity<TerminalPlace>> {
    let _ = cx;
    PLACE.with(|p| p.borrow().as_ref().and_then(|w| w.upgrade()))
}

fn prop_text(p: &gpui_shell::HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

fn prop_path(p: &gpui_shell::HostValue) -> Vec<usize> {
    p.get("path").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_number()).map(|n| n as usize).collect()).unwrap_or_default()
}

fn register_natives(me: &WeakEntity<TerminalPlace>, cx: &mut App) {
    PLACE.with(|p| *p.borrow_mut() = Some(me.clone()));
    if cx.has_global::<Natives>() {
        return;
    }
    cx.set_global(Natives);
    crate::ui::terminal::register_native(cx);
    crate::overlays::task_natives::register(cx);

    crate::jsui::bridge::native(cx, "term_frame", |p, children, _, cx| {
        let Some(this) = place(cx) else { return div().children(children).into_any_element() };
        let id = prop_text(p, "id");
        let me = this.downgrade();
        let dragging = this.read(cx).drag.is_some();
        // What has the keys while the selected pane's shell starts: no
        // size, so a click never lands on it; the place's keys still work.
        let waiting = {
            let me = me.clone();
            div().absolute().size_0().track_focus(&this.read(cx).starting_focus).on_key_down(move |ev: &KeyDownEvent, window, cx| {
                let _ = me.update(cx, |this, cx| this.starting_key(ev, window, cx));
            })
        };
        macro_rules! on {
            ($d:expr, $a:ty, |$t:ident, $w:ident, $c:ident| $body:expr) => {{
                let me = me.clone();
                $d.on_action(move |_: &$a, $w: &mut Window, cx: &mut App| {
                    let _ = me.update(cx, |$t, $c| {
                        let _ = &$w;
                        $body
                    });
                })
            }};
        }
        let mut d = div().id("shell").debug_selector(move || format!("shell-view-{id}")).key_context(CONTEXT).size_full().relative().flex().flex_col();
        d = on!(d, SplitRight, |t, w, c| t.split(Axis::Row, c));
        d = on!(d, SplitDown, |t, w, c| t.split(Axis::Column, c));
        d = on!(d, ClosePane, |t, w, c| if let Some(id) = t.selected(c) {
            t.close(id, c)
        });
        d = on!(d, ZoomPane, |t, w, c| t.toggle_zoom(c));
        d = on!(d, FocusPaneLeft, |t, w, c| t.go(Dir::Left, w, c));
        d = on!(d, FocusPaneRight, |t, w, c| t.go(Dir::Right, w, c));
        d = on!(d, FocusPaneUp, |t, w, c| t.go(Dir::Up, w, c));
        d = on!(d, FocusPaneDown, |t, w, c| t.go(Dir::Down, w, c));
        d = on!(d, SwapPaneLeft, |t, w, c| t.swap(Dir::Left, w, c));
        d = on!(d, SwapPaneRight, |t, w, c| t.swap(Dir::Right, w, c));
        d = on!(d, SwapPaneUp, |t, w, c| t.swap(Dir::Up, w, c));
        d = on!(d, SwapPaneDown, |t, w, c| t.swap(Dir::Down, w, c));
        d = on!(d, ResizePaneLeft, |t, w, c| t.resize(Dir::Left, c));
        d = on!(d, ResizePaneRight, |t, w, c| t.resize(Dir::Right, c));
        d = on!(d, ResizePaneUp, |t, w, c| t.resize(Dir::Up, c));
        d = on!(d, ResizePaneDown, |t, w, c| t.resize(Dir::Down, c));
        d = on!(d, NextPane, |t, w, c| t.cycle(true, w, c));
        d = on!(d, PreviousPane, |t, w, c| t.cycle(false, w, c));
        d = on!(d, NextTab, |t, w, c| t.tab(1, w, c));
        d = on!(d, PreviousTab, |t, w, c| t.tab(-1, w, c));
        d = on!(d, CloseTab, |t, w, c| t.close_tab(c));
        d = on!(d, RenamePane, |t, w, c| if let Some(id) = t.selected(c) {
            t.start_rename(id, w, c)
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
                                    this.drag_to(ev.position, cx);
                                } else {
                                    this.end_drag(cx);
                                }
                            });
                        }
                    });
                    let m3 = m3.clone();
                    window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture {
                            let _ = m3.update(cx, |this, cx| this.end_drag(cx));
                        }
                    });
                },
            )
            .absolute()
            .size_full()
        });
        d.children(children).children(follow).child(waiting).into_any_element()
    });

    crate::jsui::bridge::native(cx, "term_split", |p, children, _, cx| {
        let Some(this) = place(cx) else { return div().children(children).into_any_element() };
        let anchor = prop_text(p, "anchor");
        let path = prop_path(p);
        let axis = if prop_text(p, "axis") == "column" { Axis::Column } else { Axis::Row };
        let (weights, dragging, boxes) = {
            let t = this.read(cx);
            let layout = t.layout(&anchor, cx);
            let mut node = &layout;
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
            (weights, t.drag.as_ref().filter(|d| d.path == path).map(|d| d.index), t.boxes.clone())
        };
        let accent = pal(cx).accent;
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
                let (anchor, split_path, me) = (anchor.clone(), path.clone(), me.clone());
                let name = format!("pane-divider-{}-{}", path.iter().map(|x| x.to_string()).collect::<Vec<_>>().join("."), i - 1);
                el = el.child(
                    div()
                        .id(SharedString::from(name.clone()))
                        .debug_selector(move || name.clone())
                        .relative()
                        .flex_none()
                        .map(|d| match axis {
                            Axis::Row => d.w(px(8.)).h_full().cursor_col_resize(),
                            Axis::Column => d.h(px(8.)).w_full().cursor_row_resize(),
                        })
                        .when(dragging == Some(i - 1), |d| d.child(div().absolute().size_full().rounded(px(4.)).bg(accent).opacity(0.25)))
                        .on_mouse_down(MouseButton::Left, move |ev: &MouseDownEvent, _, cx| {
                            cx.stop_propagation();
                            let _ = me.update(cx, |this, cx| this.start_drag(&anchor, split_path.clone(), i - 1, axis, ev.position, cx));
                        }),
                );
            }
            let w = weights.get(i).copied().unwrap_or(1.).max(0.01);
            el = el.child(div().flex().flex_basis(px(0.)).flex_grow(w).min_w_0().min_h_0().child(child));
        }
        el.into_any_element()
    });

    crate::jsui::bridge::native(cx, "term_drop", |p, children, _, cx| {
        let Some(this) = place(cx) else { return div().children(children).into_any_element() };
        let id = prop_text(p, "id");
        let zone = this.read(cx).pane_hover.as_ref().filter(|(h, _)| *h == id).map(|(_, z)| *z).filter(|_| cx.has_active_drag());
        let accent = pal(cx).accent;
        let highlight = zone.map(|z| {
            let base = div().absolute().bg(accent.opacity(0.14)).border_2().border_color(accent.opacity(0.6)).rounded(px(8.));
            match z {
                Zone::Center => base.inset_0(),
                Zone::Left => base.top_0().bottom_0().left_0().w(relative(0.5)),
                Zone::Right => base.top_0().bottom_0().right_0().w(relative(0.5)),
                Zone::Up => base.left_0().right_0().top_0().h(relative(0.5)),
                Zone::Down => base.left_0().right_0().bottom_0().h(relative(0.5)),
            }
        });
        let (m1, m2) = (this.downgrade(), this.downgrade());
        let (over, onto) = (id.clone(), id.clone());
        div()
            .id(SharedString::from(format!("term-drop-{id}")))
            .relative()
            .size_full()
            .min_w_0()
            .min_h_0()
            .flex()
            .flex_col()
            .children(children)
            .children(highlight)
            .on_drag_move(move |ev: &DragMoveEvent<DraggedPane>, _, cx| {
                if !ev.bounds.contains(&ev.event.position) {
                    return;
                }
                let b = ev.bounds;
                let r = Rect { x: f32::from(b.origin.x), y: f32::from(b.origin.y), w: f32::from(b.size.width), h: f32::from(b.size.height) };
                let zone = cosmo_core::tabs::zone_at(r, f32::from(ev.event.position.x), f32::from(ev.event.position.y));
                let _ = m1.update(cx, |this, cx| {
                    if this.pane_hover.as_ref() != Some(&(over.clone(), zone)) {
                        this.pane_hover = Some((over.clone(), zone));
                        cx.notify();
                    }
                });
            })
            .on_drop(move |d: &DraggedPane, window, cx| {
                cx.stop_propagation();
                let _ = m2.update(cx, |this, cx| {
                    let zone = this.pane_hover.as_ref().filter(|(h, _)| *h == onto).map(|(_, z)| *z).unwrap_or(Zone::Center);
                    this.drop_pane(&d.id.clone(), &onto, zone, window, cx);
                });
            })
            .into_any_element()
    });

    crate::jsui::bridge::native(cx, "term_grip", |p, children, _, _| {
        let id = prop_text(p, "id");
        let drag = DraggedPane { id: id.clone(), label: prop_text(p, "label").into() };
        let name = format!("pane-grip-{id}");
        div().id(SharedString::from(name.clone())).debug_selector(move || name.clone()).cursor_grab().on_drag(drag, |d, _, _, cx| cx.new(|_| d.clone())).children(children).into_any_element()
    });
}

#[cfg(test)]
mod tests {
    // Not `super::*`: GPUI's `test` macro would shadow Rust's `#[test]`.
    use super::key_bytes;
    use gpui_kit::Keystroke;

    fn stroke(s: &'static str, text: Option<&str>) -> Keystroke {
        let mut k = Keystroke::parse(s).unwrap();
        k.key_char = text.map(str::to_string);
        k
    }

    /// Keys typed while a shell starts are kept as a new terminal sends
    /// them; the app's own shortcuts are not typed.
    #[test]
    fn keys_for_a_starting_shell() {
        assert_eq!(key_bytes(&stroke("a", Some("a"))), Some(b"a".to_vec()));
        assert_eq!(key_bytes(&stroke("shift-a", Some("A"))), Some(b"A".to_vec()));
        assert_eq!(key_bytes(&stroke("space", Some(" "))), Some(b" ".to_vec()));
        assert_eq!(key_bytes(&stroke("enter", None)), Some(b"\r".to_vec()));
        assert_eq!(key_bytes(&stroke("ctrl-c", None)), Some(vec![3]));
        assert_eq!(key_bytes(&stroke("up", None)), Some(b"\x1b[A".to_vec()));
        assert_eq!(key_bytes(&stroke("shift", None)), None, "a bare modifier types nothing");
        if cfg!(target_os = "macos") {
            assert_eq!(key_bytes(&stroke("cmd-d", None)), None, "split right is the app's");
        }
    }
}
