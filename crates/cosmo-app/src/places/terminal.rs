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
use gpui_kit::component::input::{InputEvent, InputState};
use gpui_kit::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::PathBuf;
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
    /// The pane being renamed and its field.
    renaming: Option<(String, Entity<InputState>)>,
    menu: Option<HeaderMenu>,
    /// A pane being dragged is over this pane and drop zone (pane
    /// drag: the middle swaps, an edge docks beside).
    pane_hover: Option<(String, Zone)>,
    _subs: Vec<Subscription>,
}

impl TerminalPlace {
    pub fn new(state: Entity<AppState>, cx: &mut Context<Self>) -> Self {
        let sub = cx.observe(&state, |this, state, cx| {
            // Views of closed terminals go.
            let alive: Vec<String> = state.read(cx).shells.as_ref().map(|s| s.list().iter().map(|x| x.id().to_string()).collect()).unwrap_or_default();
            this.views.retain(|id, _| alive.contains(id));
            if this.zoomed.as_ref().is_some_and(|z| !alive.contains(z)) {
                this.zoomed = None;
            }
            if this.previous.as_ref().is_some_and(|z| !alive.contains(z)) {
                this.previous = None;
            }
            cx.notify();
        });
        Self { state, views: HashMap::new(), focused: None, previous: None, zoomed: None, boxes: Rc::default(), drag: None, renaming: None, menu: None, pane_hover: None, _subs: vec![sub] }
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
        let Some(file) = self.views.get(id).and_then(|(v, _)| v.read(cx).dump_scrollback()) else { return };
        let cmd = editor_command(&file);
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

    fn start_rename(&mut self, id: String, window: &mut Window, cx: &mut Context<Self>) {
        let current = self.state.read(cx).shells.as_ref().and_then(|s| s.get(&id)).and_then(|s| s.entry.name.clone()).unwrap_or_default();
        let input = cx.new(|cx| InputState::new(window, cx).default_value(current).placeholder(t("term.rename_placeholder")));
        let pane = id.clone();
        let sub = cx.subscribe_in(&input, window, move |this, input, ev: &InputEvent, window, cx| match ev {
            InputEvent::PressEnter { .. } => {
                let name = input.read(cx).value().to_string();
                this.finish_rename(&pane, Some(name), window, cx);
            }
            InputEvent::Blur => {
                let name = input.read(cx).value().to_string();
                this.finish_rename(&pane, Some(name), window, cx);
            }
            _ => {}
        });
        self._subs.push(sub);
        let h = input.read(cx).focus_handle(cx).clone();
        window.focus(&h, cx);
        self.renaming = Some((id, input));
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
            let session = self.state.read(cx).shells.as_ref().and_then(|s| s.get(&id)).and_then(|s| s.session.clone());
            if let Some(session) = session {
                if q.enter {
                    session.send_message(&q.command);
                } else {
                    session.paste(&q.command);
                }
            }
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
        let focus_sub = cx.on_focus(&handle, window, move |this, _, cx| {
            this.note_focus(&pane);
            this.select(pane.clone(), cx);
        });
        let pane = id.to_string();
        let event_sub = cx.subscribe_in(&view, window, move |this, _, ev: &TerminalEvent, window, cx| match ev {
            TerminalEvent::Pane(action) => this.pane_action(pane.clone(), *action, window, cx),
        });
        let notify_sub = cx.observe(&view, |_, _, cx| cx.notify());
        self.views.insert(id.to_string(), (view.clone(), vec![focus_sub, event_sub, notify_sub]));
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

    // ---- rendering ------------------------------------------------------------

    fn render_pane(&mut self, pane: &Pane, path: Vec<usize>, selected: &str, several: bool, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        match &pane.node {
            Node::Terminal(id) => self.render_terminal(id, selected, several, window, cx),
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
                        let (anchor, split_path) = (selected.to_string(), path.clone());
                        let dragging = self.drag.as_ref().is_some_and(|d| d.path == path && d.index == i - 1);
                        let name = format!("pane-divider-{}-{}", path.iter().map(|x| x.to_string()).collect::<Vec<_>>().join("."), i - 1);
                        let handle = div()
                            .id(SharedString::from(name.clone()))
                            .debug_selector(move || name.clone())
                            .flex_none()
                            .flex()
                            .items_center()
                            .justify_center()
                            .map(|d| match axis {
                                Axis::Row => d.w(px(8.)).h_full().cursor_col_resize(),
                                Axis::Column => d.h(px(8.)).w_full().cursor_row_resize(),
                            })
                            .child(div().map(|d| match axis {
                                Axis::Row => d.w(px(2.)).h_full(),
                                Axis::Column => d.h(px(2.)).w_full(),
                            }))
                            .when(dragging, |d| d.child(div().absolute().size_full().bg(p.accent).opacity(0.25)))
                            .on_mouse_down(
                                MouseButton::Left,
                                cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                                    cx.stop_propagation();
                                    this.start_drag(&anchor, split_path.clone(), i - 1, axis, ev.position, cx);
                                }),
                            );
                        el = el.child(handle);
                    }
                    let mut child_path = path.clone();
                    child_path.push(i);
                    let inner = self.render_pane(child, child_path, selected, several, window, cx);
                    el = el.child(div().flex().flex_basis(px(0.)).flex_grow(child.weight.max(0.01)).min_w_0().min_h_0().child(inner));
                }
                el.into_any_element()
            }
        }
    }

    fn render_terminal(&mut self, id: &str, selected: &str, several: bool, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let shell = self.state.read(cx).shells.as_ref().and_then(|s| s.get(id)).map(|s| s.error.clone());
        let view = self.view(id, window, cx);
        let focused = id == selected;
        let body: AnyElement = match view {
            Some(view) => div().flex_1().min_h_0().flex().child(view).into_any_element(),
            None => {
                let error = shell.flatten().unwrap_or_default();
                let pane = id.to_string();
                div()
                    .id(SharedString::from(format!("shell-failed-{id}")))
                    .flex_1()
                    .on_click(cx.listener(move |this, _, _, cx| this.select(pane.clone(), cx)))
                    .child(empty(IconName::SquareTerminal, t("term.failed"), error, cx))
                    .into_any_element()
            }
        };
        // Veil: the panes without the keys fade a little.
        let veil = (several && !focused && term_settings::get().pane_veil).then(|| div().absolute().inset_0().bg(p.sheet).opacity(0.22));
        // Pane grip: drag it onto another pane to swap, or near
        // its edge to dock beside it.
        let label: SharedString = self.state.read(cx).shells.as_ref().and_then(|s| s.get(id)).map(|s| shell_name(&s.entry)).unwrap_or_default().into();
        let grip = several.then(|| {
            let drag = DraggedPane { id: id.to_string(), label };
            let gname = format!("pane-grip-{id}");
            div().absolute().top(px(2.)).left_0().right_0().flex().justify_center().child(
                div()
                    .id(SharedString::from(gname.clone()))
                    .debug_selector(move || gname.clone())
                    .w(px(44.))
                    .h(px(12.))
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(px(4.))
                    .cursor_grab()
                    .opacity(0.4)
                    .hover(|s| s.opacity(1.).bg(p.hover))
                    .tooltip(|window, cx| gpui_kit::component::tooltip::Tooltip::new(t("term.drag_pane")).build(window, cx))
                    .child(ico(IconName::GripHorizontal, 12., p.fg3))
                    .on_drag(drag, |d, _, _, cx| cx.new(|_| d.clone())),
            )
        });
        let zone = self.pane_hover.as_ref().filter(|(h, _)| h == id).map(|(_, z)| *z).filter(|_| cx.has_active_drag());
        let accent = p.accent;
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
        let (over, onto) = (id.to_string(), id.to_string());
        let name = format!("shell-pane-{id}");
        col()
            .id(SharedString::from(name.clone()))
            .debug_selector(move || name.clone())
            .relative()
            .flex_1()
            .min_w_0()
            .min_h_0()
            .rounded(px(10.))
            .bg(p.term_bg)
            .border_1()
            .border_color(if focused { p.accent } else { p.card_line })
            .overflow_hidden()
            .child(body)
            .children(veil)
            .children(grip)
            .children(highlight)
            .on_drag_move(cx.listener(move |this, ev: &DragMoveEvent<DraggedPane>, _, cx| {
                if !ev.bounds.contains(&ev.event.position) {
                    return;
                }
                let b = ev.bounds;
                let r = Rect { x: f32::from(b.origin.x), y: f32::from(b.origin.y), w: f32::from(b.size.width), h: f32::from(b.size.height) };
                let zone = cosmo_core::tabs::zone_at(r, f32::from(ev.event.position.x), f32::from(ev.event.position.y));
                if this.pane_hover.as_ref() != Some(&(over.clone(), zone)) {
                    this.pane_hover = Some((over.clone(), zone));
                    cx.notify();
                }
            }))
            .on_drop(cx.listener(move |this, d: &DraggedPane, window, cx| {
                cx.stop_propagation();
                let zone = this.pane_hover.as_ref().filter(|(h, _)| *h == onto).map(|(_, z)| *z).unwrap_or(Zone::Center);
                this.drop_pane(&d.id.clone(), &onto, zone, window, cx);
            }))
            .into_any_element()
    }

    fn render_header_menu(&mut self, id: &str, cx: &mut Context<Self>) -> Option<AnyElement> {
        let menu = self.menu.as_ref()?;
        let p = pal(cx);
        let close = cx.listener(|this, _, _, cx| {
            this.menu = None;
            cx.notify();
        });
        let mut items: Vec<AnyElement> = Vec::new();
        match menu {
            HeaderMenu::Pane(at) => {
                let at = *at;
                let entries: [(&'static str, IconName, &'static str, PaneAction); 8] = [
                    ("hm-split-right", IconName::SquareSplitHorizontal, "term.split_right", PaneAction::SplitRight),
                    ("hm-split-down", IconName::SquareSplitVertical, "term.split_down", PaneAction::SplitDown),
                    ("hm-rename", IconName::Pencil, "term.rename", PaneAction::Rename),
                    ("hm-zoom", IconName::Maximize2, "term.zoom", PaneAction::Zoom),
                    ("hm-equalize", IconName::Columns3, "term.equalize", PaneAction::Equalize),
                    ("hm-last", IconName::Undo2, "term.last_pane", PaneAction::LastPane),
                    ("hm-edit-scrollback", IconName::FilePen, "term.edit_scrollback", PaneAction::EditScrollback),
                    ("hm-close", IconName::X, "term.close_pane", PaneAction::Close),
                ];
                for (key, icon, label, action) in entries {
                    let pane = id.to_string();
                    items.push(
                        menu_row(key, Some(ico(icon, 14., p.fg3).into_any_element()), t(label), None, false, cx)
                            .on_click(cx.listener(move |this, _, window, cx| this.pane_action(pane.clone(), action, window, cx)))
                            .into_any_element(),
                    );
                }
                items.push(menu_sep(cx));
                for (key, icon, label, dir) in [("hm-swap-left", IconName::ArrowLeft, "term.swap_left", Dir::Left), ("hm-swap-right", IconName::ArrowRight, "term.swap_right", Dir::Right)] {
                    items.push(
                        menu_row(key, Some(ico(icon, 14., p.fg3).into_any_element()), t(label), None, false, cx)
                            .on_click(cx.listener(move |this, _, window, cx| {
                                this.menu = None;
                                this.swap(dir, window, cx);
                            }))
                            .into_any_element(),
                    );
                }
                for (key, icon, label, by) in [("hm-move-up", IconName::ArrowUp, "term.move_up", -1isize), ("hm-move-down", IconName::ArrowDown, "term.move_down", 1)] {
                    items.push(
                        menu_row(key, Some(ico(icon, 14., p.fg3).into_any_element()), t(label), None, false, cx)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.menu = None;
                                this.move_tab(by, cx);
                            }))
                            .into_any_element(),
                    );
                }
                // `pane move`: into another tab, out to a new one, to
                // another workspace (the shell keeps running).
                // (first pane, name) of the other layouts; (root, name) of the other workspaces.
                type Named<T> = Vec<(T, String)>;
                let (layouts, several, others): (Named<String>, bool, Named<PathBuf>) = {
                    let s = self.state.read(cx);
                    let shells = s.shells.as_ref();
                    let mine = shells.and_then(|x| x.layout(id)).cloned();
                    let layouts = shells
                        .map(|x| {
                            x.layouts()
                                .iter()
                                .filter(|l| !l.contains(id))
                                .filter_map(|l| {
                                    let first = l.terminals().first()?.to_string();
                                    let name = x.get(&first).map(|t| shell_name(&t.entry))?;
                                    Some((first, name))
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    let others = s.open_list().into_iter().filter(|w| !w.active).map(|w| (w.root().to_path_buf(), w.ws.name())).collect();
                    (layouts, mine.is_some_and(|l| l.terminals().len() > 1), others)
                };
                items.push(menu_sep(cx));
                {
                    let pane = id.to_string();
                    items.push(
                        menu_row("hm-open-tabs", Some(ico(IconName::PanelsTopLeft, 14., p.fg3).into_any_element()), t("term.open_in_tabs"), None, false, cx)
                            .on_click(cx.listener(move |this, _, _, cx| this.open_in_tabs(pane.clone(), cx)))
                            .into_any_element(),
                    );
                }
                if several {
                    let pane = id.to_string();
                    items.push(
                        menu_row("hm-move-new-tab", Some(ico(IconName::SquareArrowOutUpRight, 14., p.fg3).into_any_element()), t("term.move_new_tab"), None, false, cx)
                            .on_click(cx.listener(move |this, _, _, cx| this.move_pane(pane.clone(), None, cx)))
                            .into_any_element(),
                    );
                }
                for (i, (target, name)) in layouts.into_iter().take(9).enumerate() {
                    let pane = id.to_string();
                    items.push(
                        menu_row(("hm-move-into", i), Some(ico(IconName::ArrowRightLeft, 14., p.fg3).into_any_element()), tf("term.move_into", &[("name", &name)]), None, false, cx)
                            .on_click(cx.listener(move |this, _, _, cx| this.move_pane(pane.clone(), Some((target.clone(), Axis::Row, false)), cx)))
                            .into_any_element(),
                    );
                }
                for (i, (root, name)) in others.into_iter().take(9).enumerate() {
                    let pane = id.to_string();
                    items.push(
                        menu_row(("hm-move-ws", i), Some(ico(IconName::FolderGit2, 14., p.fg3).into_any_element()), tf("term.move_workspace", &[("name", &name)]), None, false, cx)
                            .on_click(cx.listener(move |this, _, _, cx| this.move_to_workspace(pane.clone(), root.clone(), cx)))
                            .into_any_element(),
                    );
                }
                Some(menu_at(at, items, 230., close, cx).into_any_element())
            }
            HeaderMenu::New => {
                items.push(
                    menu_row("nm-default", Some(ico(IconName::SquareTerminal, 14., p.fg3).into_any_element()), t("term.new"), None, false, cx)
                        .on_click(cx.listener(|this, _, window, cx| this.new_terminal(None, None, window, cx)))
                        .into_any_element(),
                );
                let shells: Vec<ShellChoice> = cosmo_core::shells::shell_choices().into_iter().filter(|(c, ok)| *ok == Some(true) && *c != ShellChoice::System && (*c != ShellChoice::Custom || !term_settings::get().custom_shell.trim().is_empty())).map(|(c, _)| c).collect();
                if !shells.is_empty() {
                    items.push(menu_label(t("term.new_in_shell"), cx));
                    for (i, c) in shells.into_iter().enumerate() {
                        items.push(
                            menu_row(("nm-shell", i), Some(ico(IconName::Terminal, 14., p.fg3).into_any_element()), shell_choice_label(c), None, false, cx)
                                .on_click(cx.listener(move |this, _, window, cx| this.new_terminal(Some(c), None, window, cx)))
                                .into_any_element(),
                        );
                    }
                }
                let quick = self.quick_commands(cx);
                items.push(menu_label(t("term.quick_commands"), cx));
                if quick.is_empty() {
                    items.push(div().px(px(12.)).py(px(6.)).max_w(px(260.)).text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("term.quick_commands_empty")).into_any_element());
                }
                for (i, q) in quick.into_iter().enumerate() {
                    let label = if q.label.trim().is_empty() { q.command.clone() } else { q.label.clone() };
                    items.push(
                        menu_row(("nm-quick", i), Some(ico(IconName::Zap, 14., p.fg3).into_any_element()), label, Some(div().text_size(px(11.)).text_color(p.fg4).max_w(px(120.)).truncate().child(q.command.clone()).into_any_element()), false, cx)
                            .on_click(cx.listener(move |this, _, window, cx| this.new_terminal(None, Some(q.clone()), window, cx)))
                            .into_any_element(),
                    );
                }
                Some(menu_w(items, 260., close, cx).into_any_element())
            }
        }
    }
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
        let p = pal(cx);
        let s = self.state.read(cx);
        let Some(id) = s.selected_shell.clone() else { return div().size_full().into_any_element() };
        let Some(shell) = s.shells.as_ref().and_then(|x| x.get(&id)) else { return div().size_full().into_any_element() };
        let entry = shell.entry.clone();
        // An agent started by hand here (foreground detection): its
        // name and state under the title, as a session's header shows them.
        let agent_line = s.shells.as_ref().and_then(|x| Some((x.agents.get(&id)?.clone(), x.agents.level(&id)?))).map(|(a, l)| {
            let status = Status::of_level(l);
            let name = a.kind.map(|k| k.label().to_string()).unwrap_or(a.label);
            let mut text = format!("{name} \u{b7} {}", t(status.key()));
            if let Some(m) = a.message {
                text.push_str(&format!(" \u{b7} {m}"));
            }
            (status, text)
        });
        let layout = self.layout(&id, cx);
        if self.zoomed.as_ref().is_some_and(|z| !layout.contains(z)) {
            self.zoomed = None;
        }
        let several = layout.terminals().len() > 1;
        // The selected terminal gets the keyboard when it comes on screen
        // (opened, split, picked in the sidebar).
        if self.focused.as_deref() != Some(id.as_str())
            && self.renaming.is_none()
            && let Some(view) = self.view(&id, window, cx)
        {
            self.note_focus(&id);
            let h = view.read(cx).focus_handle(cx);
            window.focus(&h, cx);
        }
        let close_id = id.clone();
        let tabs_id = id.clone();
        let zoomed = self.zoomed.is_some();
        let images: Vec<PathBuf> = self.views.get(&id).map(|(v, _)| v.read(cx).images().to_vec()).unwrap_or_default();
        let title: AnyElement = match &self.renaming {
            Some((rid, input)) if *rid == id => {
                let focused = is_focused(input, window, cx);
                let rid = rid.clone();
                div()
                    .w(px(240.))
                    .on_key_down(cx.listener(move |this, ev: &KeyDownEvent, window, cx| {
                        if ev.keystroke.key == "escape" {
                            this.finish_rename(&rid, None, window, cx);
                            cx.stop_propagation();
                        }
                    }))
                    .child(text_field(input, focused, cx))
                    .into_any_element()
            }
            _ => {
                let rename_id = id.clone();
                div()
                    .id("term-title")
                    .text_size(px(14.))
                    .line_height(px(20.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(p.fg)
                    .truncate()
                    .child(shell_name(&entry))
                    .on_click(cx.listener(move |this, ev: &ClickEvent, window, cx| {
                        if ev.click_count() >= 2 {
                            this.start_rename(rename_id.clone(), window, cx);
                        }
                    }))
                    .into_any_element()
            }
        };
        // Image chips: the four newest images pasted or dropped here.
        let chips = (!images.is_empty()).then(|| {
            row().gap(px(4.)).flex_none().children(images.iter().rev().enumerate().map(|(i, path)| {
                let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                let open = path.clone();
                let tip = path.display().to_string();
                div()
                    .id(("term-image", i))
                    .h(px(24.))
                    .max_w(px(140.))
                    .px(px(8.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(4.))
                    .rounded(px(6.))
                    .bg(p.hover)
                    .cursor_pointer()
                    .text_size(px(11.))
                    .text_color(p.fg2)
                    .child(ico(IconName::Image, 12., p.fg3))
                    .child(div().truncate().child(name))
                    .tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(window, cx))
                    .on_click(move |_, _, cx| crate::ui::system::open(&open, cx))
            }))
        });
        let header_menu = self.render_header_menu(&id, cx);
        let (new_menu, pane_menu) = if matches!(self.menu, Some(HeaderMenu::New)) { (header_menu, None) } else { (None, header_menu) };
        let menu_id = id.clone();
        let header = row()
            .id("term-header")
            .debug_selector(|| "term-header".into())
            .h(px(64.))
            .flex_none()
            .pl(px(16.))
            .pr(px(12.))
            .gap(px(12.))
            .border_b_1()
            .border_color(p.sheet_line)
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                    this.select(menu_id.clone(), cx);
                    this.menu = Some(HeaderMenu::Pane(ev.position));
                    cx.notify();
                }),
            )
            .child(avatar(ico(IconName::SquareTerminal, 18., p.fg2).into_any_element(), None, 36., cx))
            .child(
                col()
                    .min_w_0()
                    .flex_1()
                    .child(title)
                    .child(row().gap(px(4.)).mt(px(1.)).text_size(px(12.)).line_height(px(18.)).text_color(p.fg3).whitespace_nowrap().child(ico(IconName::Folder, 12., p.fg3)).child(div().truncate().child(entry.cwd.display().to_string())))
                    .children(agent_line.map(|(status, text)| row().id("term-agent").gap(px(4.)).text_size(px(12.)).line_height(px(18.)).text_color(status.text_color(&p)).whitespace_nowrap().child(status_dot(status, cx)).child(div().truncate().child(text)))),
            )
            .children(chips)
            .child(
                row()
                    .gap(px(2.))
                    .child(
                        col()
                            .child(icon_button_sized("term-new", IconName::Plus, t("term.new_menu"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| {
                                this.menu = if matches!(this.menu, Some(HeaderMenu::New)) { None } else { Some(HeaderMenu::New) };
                                cx.notify();
                            })))
                            .children(new_menu),
                    )
                    .child(icon_button_sized("term-split-right", IconName::SquareSplitHorizontal, t("term.split_right"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.split(Axis::Row, cx))))
                    .child(icon_button_sized("term-split-down", IconName::SquareSplitVertical, t("term.split_down"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.split(Axis::Column, cx))))
                    .when(several, |d| {
                        d.child(
                            icon_button_sized("term-zoom", if zoomed { IconName::Minimize2 } else { IconName::Maximize2 }, t(if zoomed { "term.unzoom" } else { "term.zoom" }), 28., 14., cx)
                                .on_click(cx.listener(|this, _, _, cx| this.toggle_zoom(cx))),
                        )
                    })
                    .child(icon_button_sized("term-open-tabs", IconName::PanelsTopLeft, t("term.open_in_tabs"), 28., 14., cx).on_click(cx.listener(move |this, _, _, cx| this.open_in_tabs(tabs_id.clone(), cx))))
                    .child(icon_button_sized("term-close", IconName::X, t("term.close"), 28., 14., cx).on_click(cx.listener(move |this, _, _, cx| this.close(close_id.clone(), cx)))),
            );
        let body = match self.zoomed.clone() {
            Some(z) => self.render_terminal(&z, &id, false, window, cx),
            None => self.render_pane(&layout, Vec::new(), &id, several, window, cx),
        };
        // While a divider drags, the pointer is followed anywhere in the window.
        let drag_listener = self.drag.is_some().then(|| {
            let e = cx.entity();
            canvas(
                |_, _, _| {},
                move |_, _, window, _| {
                    let e2 = e.clone();
                    window.on_mouse_event(move |ev: &MouseMoveEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture {
                            e2.update(cx, |this, cx| {
                                if ev.pressed_button == Some(MouseButton::Left) {
                                    this.drag_to(ev.position, cx);
                                } else {
                                    this.end_drag(cx);
                                }
                            });
                        }
                    });
                    let e3 = e.clone();
                    window.on_mouse_event(move |_: &MouseUpEvent, phase, _, cx| {
                        if phase == DispatchPhase::Capture {
                            e3.update(cx, |this, cx| this.end_drag(cx));
                        }
                    });
                },
            )
            .absolute()
            .size_full()
        });
        col()
            .id("shell")
            .debug_selector(move || format!("shell-view-{id}"))
            .key_context(CONTEXT)
            .on_action(cx.listener(|this, _: &SplitRight, _, cx| this.split(Axis::Row, cx)))
            .on_action(cx.listener(|this, _: &SplitDown, _, cx| this.split(Axis::Column, cx)))
            .on_action(cx.listener(|this, _: &ClosePane, _, cx| {
                if let Some(id) = this.selected(cx) {
                    this.close(id, cx);
                }
            }))
            .on_action(cx.listener(|this, _: &ZoomPane, _, cx| this.toggle_zoom(cx)))
            .on_action(cx.listener(|this, _: &FocusPaneLeft, window, cx| this.go(Dir::Left, window, cx)))
            .on_action(cx.listener(|this, _: &FocusPaneRight, window, cx| this.go(Dir::Right, window, cx)))
            .on_action(cx.listener(|this, _: &FocusPaneUp, window, cx| this.go(Dir::Up, window, cx)))
            .on_action(cx.listener(|this, _: &FocusPaneDown, window, cx| this.go(Dir::Down, window, cx)))
            .on_action(cx.listener(|this, _: &SwapPaneLeft, window, cx| this.swap(Dir::Left, window, cx)))
            .on_action(cx.listener(|this, _: &SwapPaneRight, window, cx| this.swap(Dir::Right, window, cx)))
            .on_action(cx.listener(|this, _: &SwapPaneUp, window, cx| this.swap(Dir::Up, window, cx)))
            .on_action(cx.listener(|this, _: &SwapPaneDown, window, cx| this.swap(Dir::Down, window, cx)))
            .on_action(cx.listener(|this, _: &ResizePaneLeft, _, cx| this.resize(Dir::Left, cx)))
            .on_action(cx.listener(|this, _: &ResizePaneRight, _, cx| this.resize(Dir::Right, cx)))
            .on_action(cx.listener(|this, _: &ResizePaneUp, _, cx| this.resize(Dir::Up, cx)))
            .on_action(cx.listener(|this, _: &ResizePaneDown, _, cx| this.resize(Dir::Down, cx)))
            .on_action(cx.listener(|this, _: &NextPane, window, cx| this.cycle(true, window, cx)))
            .on_action(cx.listener(|this, _: &PreviousPane, window, cx| this.cycle(false, window, cx)))
            .on_action(cx.listener(|this, _: &NextTab, window, cx| this.tab(1, window, cx)))
            .on_action(cx.listener(|this, _: &PreviousTab, window, cx| this.tab(-1, window, cx)))
            .on_action(cx.listener(|this, _: &CloseTab, _, cx| this.close_tab(cx)))
            .on_action(cx.listener(|this, _: &RenamePane, window, cx| {
                if let Some(id) = this.selected(cx) {
                    this.start_rename(id, window, cx);
                }
            }))
            .size_full()
            .relative()
            .child(header)
            .child(div().flex_1().min_h_0().p(px(12.)).bg(p.sheet).flex().child(body))
            .children(drag_listener)
            .children(pane_menu)
            .into_any_element()
    }
}
