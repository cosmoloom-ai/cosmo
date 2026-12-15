//! Cosmo's own right-click menu for text: the code and notebook editors,
//! every text field and the composer, the conversation, diffs and the
//! Markdown preview. Drawn like the app's other menus (`menu_at`), so it
//! follows the theme, instead of the operating system's menu.
//!
//! The component kit's text inputs show a native OS menu on right-click
//! (`NativeMenu`); a custom builder replaces it. [`text_menu`] is that
//! builder: it opens this menu and hands the kit back an empty native menu,
//! which the kit does not show. Views without a kit input (selectable text,
//! diffs) open it from their own right-click ([`selection_menu`]).
//!
//! One menu is open at a time, app-wide, in the window it was opened in;
//! each window's root draws it ([`render`]). It takes the keyboard while
//! open (Escape closes it, the arrows and Enter pick) and gives it back to
//! where it was. A row may open a list of its own in place ("Send to
//! Agent…" lists the sessions), with a row back to the first list.

use crate::i18n::{t, tf};
use crate::state::{AppState, UiRequest};
use crate::theme::pal;
use crate::ui::{agent_glyph, crew_badge, crew_glyph, ico, menu_at_with, menu_label, menu_row, menu_sep};
use cosmo_core::orchestrator::RunSpec;
use cosmo_core::providers::AgentKind;
use cosmo_core::tasks::Placement;
use gpui_kit::assets::IconName;
use gpui_kit::base::input::InputContextMenuCapabilities;
use gpui_kit::component::input::{Copy, Cut, EditorState, InputState, Paste, SelectAll, TextareaState};
use gpui_kit::component::native_menu::NativeMenu;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use std::rc::Rc;

type Run = Rc<dyn Fn(&mut Window, &mut App)>;
/// Where a send row's pick goes.
type Send = Rc<dyn Fn(Target, &mut Window, &mut App)>;

/// What a row shows before its label.
#[derive(Clone)]
pub enum Lead {
    Icon(IconName),
    Agent(AgentKind),
    Crew(String),
}

/// A row of the menu.
#[derive(Clone)]
pub struct Item {
    id: SharedString,
    lead: Option<Lead>,
    label: SharedString,
    /// The shortcut shown on the right (`Cmd C`).
    keys: Option<String>,
    enabled: bool,
    act: Act,
}

#[derive(Clone)]
enum Act {
    Run(Run),
    /// A list of its own, shown in place of this one.
    Open(Rc<Vec<Entry>>),
}

#[derive(Clone)]
pub enum Entry {
    Item(Item),
    Sep,
    /// A section title.
    Label(SharedString),
    /// Text in place of an empty list.
    Note(SharedString),
}

impl Entry {
    /// A row that runs `run` (the menu closes first).
    pub fn item(id: impl Into<SharedString>, lead: Lead, label: impl Into<SharedString>, run: impl Fn(&mut Window, &mut App) + 'static) -> Self {
        Entry::Item(Item { id: id.into(), lead: Some(lead), label: label.into(), keys: None, enabled: true, act: Act::Run(Rc::new(run)) })
    }

    /// A row that shows `entries` in place of the menu's list.
    pub fn list(id: impl Into<SharedString>, lead: Lead, label: impl Into<SharedString>, entries: Vec<Entry>) -> Self {
        Entry::Item(Item { id: id.into(), lead: Some(lead), label: label.into(), keys: None, enabled: true, act: Act::Open(Rc::new(entries)) })
    }

    /// The shortcut shown on the right.
    pub fn keys(mut self, keys: impl Into<String>) -> Self {
        if let Entry::Item(i) = &mut self {
            i.keys = Some(keys.into());
        }
        self
    }

    /// Dimmed and inert when `false` (Copy with nothing selected).
    pub fn enabled(mut self, on: bool) -> Self {
        if let Entry::Item(i) = &mut self {
            i.enabled = on;
        }
        self
    }
}

/// `Cmd C` on macOS, `Ctrl C` elsewhere (as the palette shows keys).
pub fn keys(key: &str) -> String {
    format!("{} {key}", crate::keymap::modifier())
}

struct Open {
    window: WindowId,
    at: Point<Pixels>,
    /// The lists shown, the first at the bottom: (title, rows).
    stack: Vec<(SharedString, Rc<Vec<Entry>>)>,
    /// The keyboard's row in the list on top.
    cursor: Option<usize>,
    focus: FocusHandle,
    /// Where the keyboard was when the menu opened.
    back_to: Option<FocusHandle>,
}

#[derive(Default)]
struct Menu {
    open: Option<Open>,
}

impl Global for Menu {}

/// Open the menu at `at` (window coordinates: where the right-click was).
/// An empty list opens nothing.
pub fn open(at: Point<Pixels>, entries: Vec<Entry>, window: &mut Window, cx: &mut App) {
    if !entries.iter().any(|e| matches!(e, Entry::Item(_))) {
        return;
    }
    let back_to = window.focused(cx);
    let focus = cx.focus_handle();
    window.focus(&focus, cx);
    cx.default_global::<Menu>().open = Some(Open { window: window.window_handle().window_id(), at, stack: vec![(SharedString::default(), Rc::new(trim(entries)))], cursor: None, focus, back_to });
    window.refresh();
}

/// Close the menu, giving the keyboard back.
pub fn close(window: &mut Window, cx: &mut App) {
    let Some(open) = cx.default_global::<Menu>().open.take() else { return };
    if let Some(h) = open.back_to {
        window.focus(&h, cx);
    }
    window.refresh();
}

/// Whether the menu is open (the UI tests ask).
#[cfg(test)]
pub fn is_open(cx: &App) -> bool {
    cx.try_global::<Menu>().is_some_and(|m| m.open.is_some())
}

/// No separator first, last or twice in a row.
fn trim(entries: Vec<Entry>) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::with_capacity(entries.len());
    for e in entries {
        if matches!(e, Entry::Sep) && (out.is_empty() || matches!(out.last(), Some(Entry::Sep))) {
            continue;
        }
        out.push(e);
    }
    while matches!(out.last(), Some(Entry::Sep)) {
        out.pop();
    }
    out
}

/// Run row `ix` of the list on top: close and run it, or show its list.
fn pick(ix: usize, window: &mut Window, cx: &mut App) {
    let Some(open) = cx.default_global::<Menu>().open.as_mut() else { return };
    let Some((_, list)) = open.stack.last() else { return };
    let Some(Entry::Item(item)) = list.get(ix).cloned() else { return };
    if !item.enabled {
        return;
    }
    match item.act {
        Act::Open(entries) => {
            open.stack.push((item.label.clone(), Rc::new(trim(entries.as_ref().clone()))));
            open.cursor = None;
            window.refresh();
        }
        Act::Run(run) => {
            close(window, cx);
            run(window, cx);
        }
    }
}

/// Back to the list before (the row at the top of a list of its own).
fn back(window: &mut Window, cx: &mut App) {
    if let Some(open) = cx.default_global::<Menu>().open.as_mut()
        && open.stack.len() > 1
    {
        open.stack.pop();
        open.cursor = None;
        window.refresh();
    }
}

/// Escape closes (or goes back a list), the arrows move the keyboard's
/// row over the rows that can be picked, Enter picks it.
fn key(ev: &KeyDownEvent, window: &mut Window, cx: &mut App) {
    enum Do {
        Back,
        Close,
        Move(usize),
        Pick(usize),
    }
    let Some(open) = cx.default_global::<Menu>().open.as_mut() else { return };
    let Some((_, list)) = open.stack.last() else { return };
    let rows: Vec<usize> = list.iter().enumerate().filter(|(_, e)| matches!(e, Entry::Item(i) if i.enabled)).map(|(i, _)| i).collect();
    let deeper = open.stack.len() > 1;
    let at = open.cursor.and_then(|c| rows.iter().position(|r| *r == c));
    let n = rows.len();
    let todo = match ev.keystroke.key.as_str() {
        "escape" | "left" if deeper => Do::Back,
        "escape" => Do::Close,
        "down" if n > 0 => Do::Move(rows[at.map_or(0, |i| (i + 1) % n)]),
        "up" if n > 0 => Do::Move(rows[at.map_or(n - 1, |i| (i + n - 1) % n)]),
        "enter" | "right" | "space" => match open.cursor {
            Some(c) => Do::Pick(c),
            None => return,
        },
        _ => return,
    };
    match todo {
        Do::Back => back(window, cx),
        Do::Close => close(window, cx),
        Do::Move(row) => {
            open.cursor = Some(row);
            window.refresh();
        }
        Do::Pick(row) => pick(row, window, cx),
    }
    cx.stop_propagation();
}

/// The open menu, if it belongs to `window`: each window's root draws it
/// last.
pub fn render(window: &Window, cx: &App) -> Option<AnyElement> {
    let open = cx.try_global::<Menu>()?.open.as_ref()?;
    if open.window != window.window_handle().window_id() {
        return None;
    }
    let p = pal(cx);
    let (title, list) = open.stack.last()?;
    let mut rows: Vec<AnyElement> = Vec::with_capacity(list.len() + 1);
    if open.stack.len() > 1 {
        rows.push(
            menu_row("ctx-back", Some(ico(IconName::ChevronLeft, 14., p.fg3).into_any_element()), title.clone(), None, false, cx)
                .text_color(p.fg2)
                .on_click(|_, window, cx| back(window, cx))
                .into_any_element(),
        );
        rows.push(menu_sep(cx));
    }
    for (ix, e) in list.iter().enumerate() {
        rows.push(match e {
            Entry::Sep => menu_sep(cx),
            Entry::Label(text) => menu_label(text.clone(), cx),
            Entry::Note(text) => div().px(px(12.)).py(px(6.)).text_size(px(12.)).text_color(p.fg3).child(text.clone()).into_any_element(),
            Entry::Item(item) => {
                let lead = item.lead.as_ref().map(|l| match l {
                    Lead::Icon(i) => ico(*i, 14., p.fg3).into_any_element(),
                    Lead::Agent(k) => agent_glyph(*k, 14., cx),
                    Lead::Crew(id) => crew_glyph(crew_badge(id), 14., cx),
                });
                let trail = match (&item.act, &item.keys) {
                    (Act::Open(_), _) => Some(ico(IconName::ChevronRight, 13., p.fg3).into_any_element()),
                    (_, Some(k)) => Some(div().flex_none().text_size(px(11.)).text_color(p.fg3).child(k.clone()).into_any_element()),
                    _ => None,
                };
                let row = menu_row(item.id.clone(), lead, item.label.clone(), trail, false, cx).when(open.cursor == Some(ix), |d| d.bg(p.hover));
                if item.enabled {
                    row.on_click(move |_, window, cx| pick(ix, window, cx)).into_any_element()
                } else {
                    // Inert: dimmed, no pointer, no click.
                    row.cursor_default().opacity(0.45).into_any_element()
                }
            }
        });
    }
    let focus = open.focus.clone();
    Some(
        menu_at_with(open.at, rows, 220., |_, window, cx| close(window, cx), move |d| d.track_focus(&focus).on_key_down(key), cx)
            .into_any_element(),
    )
}

// ---- text -----------------------------------------------------------------

/// The kit's text states whose right-click this menu takes.
pub trait TextState: Focusable + 'static {
    fn menu_caps(&self) -> InputContextMenuCapabilities;
}

impl TextState for InputState {
    fn menu_caps(&self) -> InputContextMenuCapabilities {
        self.context_menu_capabilities()
    }
}

impl TextState for TextareaState {
    fn menu_caps(&self) -> InputContextMenuCapabilities {
        self.context_menu_capabilities()
    }
}

impl TextState for EditorState {
    fn menu_caps(&self) -> InputContextMenuCapabilities {
        self.context_menu_capabilities()
    }
}

/// Cut, Copy, Paste and Select All for the text input behind `focus`. A
/// read-only text has no Cut or Paste; Cut and Copy are dimmed with nothing
/// selected. The actions go to the input, as its keys would.
pub fn edit_entries(focus: &FocusHandle, caps: InputContextMenuCapabilities) -> Vec<Entry> {
    if caps.is_disabled() {
        return vec![];
    }
    let editable = caps.is_editable();
    let copyable = caps.is_copyable();
    let send = |action: Box<dyn Action>| {
        let focus = focus.clone();
        move |window: &mut Window, cx: &mut App| {
            window.focus(&focus, cx);
            focus.dispatch_action(action.as_ref(), window, cx);
        }
    };
    let mut out = vec![];
    if editable {
        out.push(Entry::item("ctx-cut", Lead::Icon(IconName::Scissors), t("ctx.cut"), send(Box::new(Cut))).keys(keys("X")).enabled(copyable));
    }
    out.push(Entry::item("ctx-copy", Lead::Icon(IconName::Copy), t("ctx.copy"), send(Box::new(Copy))).keys(keys("C")).enabled(copyable));
    if editable {
        out.push(Entry::item("ctx-paste", Lead::Icon(IconName::ClipboardPaste), t("ctx.paste"), send(Box::new(Paste))).keys(keys("V")));
    }
    out.push(Entry::Sep);
    out.push(Entry::item("ctx-select-all", Lead::Icon(IconName::ScanText), t("ctx.select_all"), send(Box::new(SelectAll))).keys(keys("A")));
    out
}

/// The builder a kit input takes (`Input::context_menu`, `Editor::…`,
/// `Textarea::…`): this menu with the edit rows instead of the system's.
pub fn text_menu<T: TextState>(state: &Entity<T>) -> impl Fn(NativeMenu, &mut Window, &mut App) -> NativeMenu + 'static {
    text_menu_with(state, |_, _| (vec![], vec![]))
}

/// [`text_menu`] with rows of the view's own before and after the edit
/// rows (`extra` is asked when the menu opens, with the input's selection
/// as the right-click left it).
pub fn text_menu_with<T: TextState>(state: &Entity<T>, extra: impl Fn(&mut Window, &mut App) -> (Vec<Entry>, Vec<Entry>) + 'static) -> impl Fn(NativeMenu, &mut Window, &mut App) -> NativeMenu + 'static {
    let state = state.downgrade();
    move |native, window, cx| {
        if let Some(state) = state.upgrade() {
            let (caps, focus) = {
                let s = state.read(cx);
                (s.menu_caps(), s.focus_handle(cx))
            };
            let (mut entries, after) = extra(window, cx);
            entries.push(Entry::Sep);
            entries.extend(edit_entries(&focus, caps));
            entries.push(Entry::Sep);
            entries.extend(after);
            open(window.mouse_position(), entries, window, cx);
        }
        // Empty: the kit shows no system menu.
        native
    }
}

/// The right-click menu of selectable text (the window's text selection:
/// diffs, the Markdown preview): Copy and the send rows, when something is
/// selected. `label` names where the text comes from in what is sent (a
/// file's path).
pub fn selection_menu(at: Point<Pixels>, label: Option<String>, window: &mut Window, cx: &mut App) {
    let text = gpui_kit::base::TextSelection::selected_text(window, cx);
    if text.trim().is_empty() {
        return;
    }
    let copy = text.clone();
    let mut entries = vec![Entry::item("ctx-copy", Lead::Icon(IconName::Copy), t("ctx.copy"), move |_, cx| cx.write_to_clipboard(ClipboardItem::new_string(copy.clone()))).keys(keys("C"))];
    entries.extend(browse_entry(&text));
    if let Some(state) = crate::places::tabs::app_state(cx) {
        entries.push(Entry::Sep);
        entries.extend(send_text_entries(&state, fenced(label.as_deref(), &text), cx));
    }
    open(at, entries, window, cx);
}

/// "Open in Cosmo's browser" when `text` is one web address.
pub fn browse_entry(text: &str) -> Option<Entry> {
    let url = text.trim();
    if url.contains(char::is_whitespace) || !crate::ui::webview::web_page(url) {
        return None;
    }
    let url = url.to_string();
    Some(Entry::item("ctx-browse", Lead::Icon(IconName::Globe), t("ctx.open_in_browser"), move |_, cx| crate::ui::browser::open(&url, cx)))
}

// ---- sending --------------------------------------------------------------

/// Where text from a menu goes.
#[derive(Clone, Debug)]
pub enum Target {
    Run(String),
    Crew(String),
    NewTask,
}

/// "Send to Agent…" (the live sessions, then New task) and "Send to
/// Crew…" (the workspace's crews): each opens its list in place. `send`
/// gets the pick. Nothing without a workspace.
pub fn send_entries(state: &Entity<AppState>, send: impl Fn(Target, &mut Window, &mut App) + 'static, cx: &App) -> Vec<Entry> {
    let Some((agents, crews)) = send_lists(state, send, cx) else { return vec![] };
    vec![
        Entry::list("ctx-send-agent", Lead::Icon(IconName::Send), t("ctx.send_to_agent"), agents),
        Entry::list("ctx-send-crew", Lead::Icon(IconName::Users), t("ctx.send_to_crew"), crews),
    ]
}

/// Whether there is somewhere to send text: a workspace is open.
pub fn can_send(cx: &App) -> bool {
    crate::places::tabs::app_state(cx).is_some_and(|s| s.read(cx).ws.is_some())
}

/// Open the sessions (`crew` false) or the crews to send `text` to, as a
/// menu of their own at `at` (the terminal's menu hands over to it).
pub fn open_send(at: Point<Pixels>, text: String, crew: bool, window: &mut Window, cx: &mut App) {
    let Some(state) = crate::places::tabs::app_state(cx) else { return };
    let state = &state;
    let st = state.downgrade();
    let Some((agents, crews)) = send_lists(
        state,
        move |target, _, cx| {
            if let Some(state) = st.upgrade() {
                send_text(&state, target, &text, cx);
            }
        },
        cx,
    ) else {
        return;
    };
    let mut entries = vec![Entry::Label(t(if crew { "ctx.send_to_crew" } else { "ctx.send_to_agent" }).into())];
    entries.extend(if crew { crews } else { agents });
    open(at, entries, window, cx);
}

/// The rows of the two send lists: the live sessions then New task, and
/// the crews.
fn send_lists(state: &Entity<AppState>, send: impl Fn(Target, &mut Window, &mut App) + 'static, cx: &App) -> Option<(Vec<Entry>, Vec<Entry>)> {
    let s = state.read(cx);
    let ws = s.ws.as_ref()?;
    let send: Send = Rc::new(send);
    let to = |target: Target| {
        let send = send.clone();
        move |window: &mut Window, cx: &mut App| send(target.clone(), window, cx)
    };
    let mut agents: Vec<Entry> = s
        .runs
        .iter()
        .filter(|r| r.state.is_live())
        .map(|r| Entry::item(format!("ctx-to-{}", r.id), Lead::Agent(r.agent), r.title.clone(), to(Target::Run(r.id.clone()))))
        .collect();
    agents.push(Entry::Sep);
    agents.push(Entry::item("ctx-to-new", Lead::Icon(IconName::Plus), t("task.new"), to(Target::NewTask)));
    let crews = cosmo_core::crew::load(&ws.store);
    crate::ui::note_crews(&crews);
    let crew_rows: Vec<Entry> = if crews.is_empty() {
        vec![Entry::Note(t("ctx.no_crews").into())]
    } else {
        crews.iter().map(|c| Entry::item(format!("ctx-to-crew-{}", c.id), Lead::Crew(c.id.clone()), c.name.clone(), to(Target::Crew(c.id.clone())))).collect()
    };
    Some((agents, crew_rows))
}

/// [`send_entries`] for a ready message.
pub fn send_text_entries(state: &Entity<AppState>, text: String, cx: &App) -> Vec<Entry> {
    let st = state.downgrade();
    send_entries(
        state,
        move |target, _, cx| {
            if let Some(state) = st.upgrade() {
                send_text(&state, target, &text, cx);
            }
        },
        cx,
    )
}

/// `text` in a fenced block, after the line naming where it is from.
pub fn fenced(label: Option<&str>, text: &str) -> String {
    let body = format!("```\n{}\n```\n", text.trim_end_matches('\n'));
    match label.map(str::trim).filter(|l| !l.is_empty()) {
        Some(l) => format!("{l}:\n{body}"),
        None => body,
    }
}

/// Send `text` to a session, to every session of a crew (a crew without
/// sessions starts with it as its task) or into the New task launcher.
pub fn send_text(state: &Entity<AppState>, target: Target, text: &str, cx: &mut App) {
    match target {
        Target::Run(id) => state.update(cx, |s, cx| {
            match s.send_to_run(&id, text) {
                Ok(()) => s.toast(t("code.sent"), false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            cx.notify();
        }),
        Target::Crew(id) => {
            let has_sessions = state.read(cx).runs.iter().any(|r| r.crew_id.as_deref() == Some(id.as_str()));
            if has_sessions {
                state.update(cx, |s, cx| {
                    match s.send_to_crew(&id, text) {
                        Ok(n) => s.toast(tf("code.sent_crew", &[("n", &n.to_string())]), false),
                        Err(e) => s.toast(format!("{e}"), true),
                    }
                    cx.notify();
                });
                return;
            }
            let Some(ws) = state.read(cx).ws.clone() else { return };
            let Some(crew) = cosmo_core::crew::load(&ws.store).into_iter().find(|c| c.id == id) else { return };
            let placement = if state.read(cx).prefs.new_worktree { Placement::Worktree } else { Placement::Main };
            let title = title_of(text);
            state.update(cx, |s, cx| {
                s.start_run(RunSpec { title, prompt: text.to_string(), seat: crew.leader.clone(), crew_id: Some(crew.id.clone()), task_id: None, placement, cwd: None, parent: None, is_leader: true, plain: false });
                cx.notify();
            });
        }
        Target::NewTask => state.update(cx, |s, cx| {
            s.request(UiRequest::NewTask(text.to_string()));
            cx.notify();
        }),
    }
}

/// A session title from a message: its first line with words, shortened.
fn title_of(text: &str) -> String {
    let line = text.lines().map(|l| l.trim().trim_matches('`').trim_end_matches(':')).find(|l| !l.is_empty()).unwrap_or_default();
    let mut s: String = line.chars().take(80).collect();
    if line.chars().count() > 80 {
        s.push('\u{2026}');
    }
    s
}

#[cfg(test)]
mod tests {
    use super::{Entry, Lead, fenced, title_of, trim};
    use gpui_kit::assets::IconName;

    #[test]
    fn separators_never_lead_trail_or_double() {
        let e = |id: &'static str| Entry::item(id, Lead::Icon(IconName::Copy), id, |_, _| {});
        let ids = |v: &[Entry]| v.iter().map(|e| match e {
            Entry::Item(i) => i.id.to_string(),
            Entry::Sep => "-".into(),
            _ => "?".into(),
        }).collect::<Vec<_>>().join(" ");
        let v = trim(vec![Entry::Sep, e("a"), Entry::Sep, Entry::Sep, e("b"), Entry::Sep]);
        assert_eq!(ids(&v), "a - b");
        assert!(trim(vec![Entry::Sep]).is_empty());
    }

    #[test]
    fn sent_text_is_fenced_under_its_source() {
        assert_eq!(fenced(None, "ls -la\n"), "```\nls -la\n```\n");
        assert_eq!(fenced(Some("src/main.rs"), "fn main() {}"), "src/main.rs:\n```\nfn main() {}\n```\n");
        assert_eq!(title_of("src/main.rs:\n```\nfn main() {}\n```\n"), "src/main.rs");
        assert_eq!(title_of(&"x".repeat(90)).chars().count(), 81);
    }
}
