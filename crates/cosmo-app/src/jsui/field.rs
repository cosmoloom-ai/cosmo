//! The `field` native: a text field a script places (kit.js `field`).
//!
//! Scripts cannot focus a text input of their own, so the field is a Rust
//! input (one line or several) that lives while the script draws it under
//! the same key. What the user does comes back to the script as events
//! (`change`, `enter`, `escape`, `focus`, `blur`, with the text); what the
//! script wants comes in as props:
//!
//! * `value` — the text a new field starts with, and the text it is set to
//!   whenever `rev` changes (clear after a submit, a picked suggestion);
//! * `autofocus`, `select_all` — when the field appears;
//! * `focus` — any value: the field takes the keyboard whenever it changes;
//! * `placeholder`, `masked` (both follow the script: a language change
//!   relabels a field on screen), `h` (one line's height), `multiline` with
//!   `rows`/`max_rows` (it grows between them) and `submit_on_enter`;
//! * `escape` — the script handles Escape: it goes no further;
//! * `look` "bare" — text only (`size` "large" / "small", or `text_size`
//!   and `weight` for a title; several lines also take `line_height`: a
//!   document-like editor, the Plan's intent); `prefix` — a leading icon in
//!   the framed look ("search", "pencil"); `look` "code" with `multiline`
//!   — the code viewer's editor (line numbers, Markdown colours, the mono
//!   font), filling its box;
//! * `share` — a name the host reads the field's selection by
//!   ([`selection`]); `send` — the right-click menu also sends the selected
//!   text to an agent or a crew.

use super::bridge;
use super::values::{to_host, to_json};
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Editor, EditorState, InputEvent, InputState, Textarea, TextareaState};
use gpui_kit::*;
use gpui_shell::HostValue;
use serde_json::{Value, json};

fn num(p: &HostValue, key: &str) -> Option<f32> {
    p.get(key).and_then(|v| v.as_number()).map(|n| n as f32)
}

fn text(p: &HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

fn flag(p: &HostValue, key: &str) -> bool {
    p.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
}

fn prop(p: &HostValue, key: &str) -> Value {
    p.get(key).map(to_json).unwrap_or(Value::Null)
}

thread_local! {
    /// The fields drawn with a `share` name.
    static SHARED: std::cell::RefCell<std::collections::HashMap<String, WeakEntity<Field>>> = Default::default();
}

/// The text selected in the field shared as `name` (empty: nothing is).
pub fn selection(name: &str, cx: &App) -> Option<String> {
    let field = SHARED.with(|m| m.borrow().get(name).and_then(|w| w.upgrade()))?;
    let text = match &field.read(cx).edit {
        Edit::Line(s) => s.read(cx).selected_value().to_string(),
        Edit::Area(s) => s.read(cx).selected_value().to_string(),
        Edit::Code(s) => s.read(cx).selected_value().to_string(),
    };
    Some(text)
}

/// The rows a `send` field's right-click menu adds: send the selection.
fn send_rows(selected: String, cx: &App) -> (Vec<crate::ui::context_menu::Entry>, Vec<crate::ui::context_menu::Entry>) {
    let Some(state) = crate::places::tabs::app_state(cx).filter(|_| !selected.trim().is_empty()) else { return (vec![], vec![]) };
    (crate::ui::context_menu::send_text_entries(&state, selected, cx), vec![])
}

/// The input behind a field: one line or several.
#[derive(Clone)]
enum Edit {
    Line(Entity<InputState>),
    Area(Entity<TextareaState>),
    /// The code viewer's editor (`look` "code").
    Code(Entity<EditorState>),
}

impl Edit {
    fn focus_handle(&self, cx: &App) -> FocusHandle {
        match self {
            Edit::Line(s) => s.read(cx).focus_handle(cx),
            Edit::Area(s) => s.read(cx).focus_handle(cx),
            Edit::Code(s) => s.read(cx).focus_handle(cx),
        }
    }

    fn focus(&self, select_all: bool, window: &mut Window, cx: &mut App) {
        match self {
            Edit::Line(s) => s.update(cx, |s, cx| {
                s.focus(window, cx);
                if select_all {
                    s.select_all(window, cx);
                }
            }),
            Edit::Area(s) => s.update(cx, |s, cx| {
                s.focus(window, cx);
                if select_all {
                    s.select_all(window, cx);
                }
            }),
            Edit::Code(s) => s.update(cx, |s, cx| {
                s.focus(window, cx);
                if select_all {
                    s.select_all(window, cx);
                }
            }),
        }
    }

    fn set_value(&self, value: String, window: &mut Window, cx: &mut App) {
        match self {
            Edit::Line(s) => s.update(cx, |s, cx| s.set_value(value, window, cx)),
            Edit::Area(s) => s.update(cx, |s, cx| s.set_value(value, window, cx)),
            Edit::Code(s) => s.update(cx, |s, cx| s.set_value(value, window, cx)),
        }
    }

    fn set_placeholder(&self, text: String, window: &mut Window, cx: &mut App) {
        match self {
            Edit::Line(s) => s.update(cx, |s, cx| s.set_placeholder(text, window, cx)),
            Edit::Area(s) => s.update(cx, |s, cx| s.set_placeholder(text, window, cx)),
            Edit::Code(s) => s.update(cx, |s, cx| s.set_placeholder(text, window, cx)),
        }
    }

    #[cfg(test)]
    fn placeholder(&self, cx: &App) -> String {
        match self {
            Edit::Line(s) => s.read(cx).presentation().placeholder().to_string(),
            Edit::Area(s) => s.read(cx).presentation().placeholder().to_string(),
            Edit::Code(s) => s.read(cx).presentation().placeholder().to_string(),
        }
    }
}

/// A field's retained state (keyed by surface and key).
struct Field {
    edit: Edit,
    /// The last `rev`, `focus`, `placeholder` and `masked` props seen (a
    /// change applies them: a placeholder follows the language).
    rev: Value,
    focus: Value,
    placeholder: String,
    masked: bool,
    /// The text the script last heard, and an Enter being delivered.
    last: String,
    entering: bool,
    _sub: Subscription,
}

impl Field {
    fn new(p: &HostValue, sid: u64, key: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let key0 = key.clone();
        let placeholder = text(p, "placeholder");
        let value = text(p, "value");
        let edit = if flag(p, "multiline") && text(p, "look") == "code" {
            let colors = crate::editor::highlighter::Colors::of(&crate::theme::pal(cx));
            Edit::Code(cx.new(|cx| {
                let mut s = EditorState::new(window, cx).folding(false).soft_wrap(true).line_number(true).placeholder(placeholder).default_value(value);
                s.set_highlighter_factory(crate::editor::highlighter::factory(colors), cx);
                s.set_highlighter("md", cx);
                s
            }))
        } else if flag(p, "multiline") {
            let rows = num(p, "rows").unwrap_or(3.).max(1.) as usize;
            let max = (num(p, "max_rows").unwrap_or(rows as f32) as usize).max(rows);
            let submit = flag(p, "submit_on_enter");
            Edit::Area(cx.new(|cx| {
                let mut s = TextareaState::new(window, cx).auto_grow(rows, max).placeholder(placeholder).default_value(value);
                if submit {
                    s.set_submit_on_enter(true, cx);
                }
                s
            }))
        } else {
            let masked = flag(p, "masked");
            // Set rather than a default: the caret starts at the end.
            Edit::Line(cx.new(|cx| {
                let mut s = InputState::new(window, cx).placeholder(placeholder).masked(masked);
                s.set_value(value, window, cx);
                s
            }))
        };
        let _sub = match &edit {
            Edit::Line(s) => cx.subscribe(s, move |this, s, ev: &InputEvent, cx| {
                let value = s.read(cx).value().to_string();
                this.send(cx, sid, &key, ev, value);
            }),
            Edit::Area(s) => cx.subscribe(s, move |this, s, ev: &InputEvent, cx| {
                let value = s.read(cx).value().to_string();
                this.send(cx, sid, &key, ev, value);
            }),
            Edit::Code(s) => cx.subscribe(s, move |this, s, ev: &InputEvent, cx| {
                let value = s.read(cx).value().to_string();
                this.send(cx, sid, &key, ev, value);
            }),
        };
        // A new field (the key was drawn again after a gap): the script's
        // copy of its text starts over.
        bridge::post(cx, sid, to_host(&json!({ "kind": "field", "key": key0, "type": "mount", "value": text(p, "value") })));
        if flag(p, "autofocus") {
            let (edit, all) = (edit.clone(), flag(p, "select_all"));
            window.defer(cx, move |window, cx| edit.focus(all, window, cx));
        }
        let last = text(p, "value");
        Field { edit, rev: prop(p, "rev"), focus: prop(p, "focus"), placeholder: text(p, "placeholder"), masked: flag(p, "masked"), last, entering: false, _sub }
    }

    /// Tell the script. One Enter reaches the input twice (its action
    /// propagates, as a dialog's Enter must, and comes back) and is followed
    /// by a change that changed nothing: the script hears one `enter` per key
    /// and a `change` only when the text changed.
    fn send(&mut self, cx: &mut Context<Self>, sid: u64, key: &str, ev: &InputEvent, value: String) {
        let (kind, secondary, shift) = match ev {
            InputEvent::Change => {
                if value == self.last {
                    return;
                }
                self.last = value.clone();
                ("change", false, false)
            }
            InputEvent::PressEnter { secondary, shift } => {
                if self.entering {
                    return;
                }
                self.entering = true;
                let me = cx.weak_entity();
                cx.defer(move |cx| {
                    let _ = me.update(cx, |this, _| this.entering = false);
                });
                ("enter", *secondary, *shift)
            }
            InputEvent::Focus => ("focus", false, false),
            InputEvent::Blur => ("blur", false, false),
        };
        bridge::post(cx, sid, to_host(&json!({ "kind": "field", "key": key, "type": kind, "value": value, "secondary": secondary, "shift": shift })));
    }
}

/// A text area's right-click menu: the edit rows, and with `send` the
/// send rows for its selection.
fn area_menu(s: &Entity<TextareaState>, send: bool) -> impl Fn(gpui_kit::component::native_menu::NativeMenu, &mut Window, &mut App) -> gpui_kit::component::native_menu::NativeMenu + 'static {
    let weak = s.downgrade();
    crate::ui::context_menu::text_menu_with(s, move |_, cx| {
        let selected = weak.upgrade().filter(|_| send).map(|s| s.read(cx).selected_value().to_string()).unwrap_or_default();
        send_rows(selected, cx)
    })
}

/// The code look's right-click menu (as [`area_menu`]).
fn code_menu(s: &Entity<EditorState>, send: bool) -> impl Fn(gpui_kit::component::native_menu::NativeMenu, &mut Window, &mut App) -> gpui_kit::component::native_menu::NativeMenu + 'static {
    let weak = s.downgrade();
    crate::ui::context_menu::text_menu_with(s, move |_, cx| {
        let selected = weak.upgrade().filter(|_| send).map(|s| s.read(cx).selected_value().to_string()).unwrap_or_default();
        send_rows(selected, cx)
    })
}

/// The icons a field may lead with (`prefix`).
fn icon_named(name: &str) -> Option<gpui_kit::assets::IconName> {
    use gpui_kit::assets::IconName as I;
    Some(match name {
        "search" => I::Search,
        "pencil" => I::Pencil,
        _ => return None,
    })
}

/// `{ kind: "field", sid, key, ... }` (see the module docs).
pub(super) fn field(p: &HostValue, window: &mut Window, cx: &mut App) -> AnyElement {
    let sid = num(p, "sid").unwrap_or(0.) as u64;
    let key = text(p, "key");
    let id = SharedString::from(format!("jsui-field-{sid}-{key}"));
    let state = window.use_keyed_state(id, cx, |window, cx| Field::new(p, sid, key.clone(), window, cx));
    let (rev, focus) = (prop(p, "rev"), prop(p, "focus"));
    let (placeholder, masked) = (text(p, "placeholder"), flag(p, "masked"));
    #[cfg(test)]
    tests::note(&key, &state);
    let share = text(p, "share");
    if !share.is_empty() {
        SHARED.with(|m| m.borrow_mut().insert(share, state.downgrade()));
    }
    let send = flag(p, "send");
    let (edit, set, refocus, relabel, remask) = state.update(cx, |f, _| {
        // The text is read only when it is to be set: `value` may be a whole
        // document (a note's body), copied for nothing on every frame.
        let set = (f.rev != rev).then(|| text(p, "value"));
        let refocus = f.focus != focus;
        let relabel = f.placeholder != placeholder;
        let remask = f.masked != masked;
        if let Some(value) = &set {
            // The script knows the text it sets.
            f.last = value.clone();
        }
        f.rev = rev;
        f.focus = focus;
        f.placeholder = placeholder.clone();
        f.masked = masked;
        (f.edit.clone(), set, refocus, relabel, remask)
    });
    if let Some(value) = set {
        let edit = edit.clone();
        window.defer(cx, move |window, cx| edit.set_value(value, window, cx));
    }
    // The placeholder is the script's text of the moment: it follows a
    // change of language (or of what the field is for).
    if relabel {
        let edit = edit.clone();
        window.defer(cx, move |window, cx| edit.set_placeholder(placeholder, window, cx));
    }
    if remask && let Edit::Line(s) = &edit {
        let s = s.clone();
        window.defer(cx, move |window, cx| s.update(cx, |s, cx| s.set_masked(masked, window, cx)));
    }
    if refocus {
        let edit = edit.clone();
        window.defer(cx, move |window, cx| edit.focus(false, window, cx));
    }
    let focused = edit.focus_handle(cx).is_focused(window);
    let pal = crate::theme::pal(cx);
    let body = match &edit {
        // Text only (a dialog's title line, the palette's query): `size`
        // "large" for a dialog's query; `text_size`, `weight` for a title.
        Edit::Line(s) if text(p, "look") == "bare" => {
            let input = gpui_kit::component::input::Input::new(s).appearance(false).context_menu(crate::ui::context_menu::text_menu(s));
            let input = match text(p, "size").as_str() {
                "large" => input.large(),
                "small" => input.small(),
                _ => input,
            };
            // The text style around a native does not reach into it: say it.
            let d = div().w_full().min_w_0();
            let d = match num(p, "text_size") {
                Some(n) if n > 0. => d.text_size(px(n)),
                _ => d,
            };
            let d = match num(p, "weight") {
                Some(w) if w > 0. => d.font_weight(FontWeight(w)),
                _ => d,
            };
            d.child(input)
        }
        Edit::Line(s) => {
            let h = px(num(p, "h").unwrap_or(32.));
            match icon_named(&text(p, "prefix")) {
                // A leading icon (a search field), brighter with the keyboard.
                Some(n) => div()
                    .h(h)
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(6.))
                    .px(px(8.))
                    .rounded(px(6.))
                    .bg(if pal.dark { pal.bg_sunk } else { pal.sheet })
                    .shadow(if focused { pal.focus_ring() } else { pal.ring(pal.line_strong) })
                    .child(crate::ui::ico(n, 13., if focused { pal.fg2 } else { pal.fg3 }))
                    .child(div().flex_1().min_w_0().child(gpui_kit::component::input::Input::new(s).appearance(false).small().context_menu(crate::ui::context_menu::text_menu(s)))),
                None => crate::ui::text_field(s, focused, cx).h(h),
            }
        }
        // The code viewer's editor, filling the field's box.
        Edit::Code(s) => div().size_full().min_h_0().child(
            Editor::new(s)
                .bordered(false)
                .font_family(crate::fonts::MONO)
                .text_size(px(12.5))
                .size_full()
                .context_menu(code_menu(s, send)),
        ),
        // Several lines, text only: `text_size` (13) and `line_height` (20).
        Edit::Area(s) if text(p, "look") == "bare" => {
            let size = px(num(p, "text_size").filter(|n| *n > 0.).unwrap_or(13.));
            let line = px(num(p, "line_height").filter(|n| *n > 0.).unwrap_or(20.));
            div().w_full().min_w_0().text_size(size).line_height(line).child(Textarea::new(s).appearance(false).text_size(size).context_menu(area_menu(s, send)))
        }
        Edit::Area(s) => div()
            .flex()
            .flex_col()
            .px(px(8.))
            .py(px(6.))
            .rounded(px(6.))
            .bg(if pal.dark { pal.bg_sunk } else { pal.sheet })
            .shadow(if focused { pal.focus_ring() } else { pal.ring(pal.line_strong) })
            .child(Textarea::new(s).appearance(false).text_size(px(13.)).context_menu(area_menu(s, send))),
    };
    let stop = flag(p, "escape");
    let fill = matches!(edit, Edit::Code(_));
    let outer = if fill { div().w_full().h_full().min_h_0() } else { div().w_full() };
    outer
        .on_key_down(move |ev: &KeyDownEvent, _, cx| {
            if ev.keystroke.key != "escape" {
                return;
            }
            let value = match &edit {
                Edit::Line(s) => s.read(cx).value().to_string(),
                Edit::Area(s) => s.read(cx).value().to_string(),
                Edit::Code(s) => s.read(cx).value().to_string(),
            };
            bridge::post(cx, sid, to_host(&json!({ "kind": "field", "key": key, "type": "escape", "value": value })));
            if stop {
                cx.stop_propagation();
            }
        })
        .child(body)
        .into_any_element()
}

/// What the tests read of a field: its input's placeholder, by key.
#[cfg(test)]
pub(super) mod tests {
    use super::Field;
    use gpui_kit::{App, Entity, WeakEntity};
    use std::cell::RefCell;
    use std::collections::HashMap;

    thread_local! {
        static FIELDS: RefCell<HashMap<String, WeakEntity<Field>>> = RefCell::default();
    }

    pub(super) fn note(key: &str, field: &Entity<Field>) {
        FIELDS.with(|m| m.borrow_mut().insert(key.to_string(), field.downgrade()));
    }

    /// The placeholder the field `key` shows now.
    pub(in crate::jsui) fn placeholder(key: &str, cx: &App) -> Option<String> {
        let f = FIELDS.with(|m| m.borrow().get(key).and_then(|w| w.upgrade()))?;
        Some(f.read(cx).edit.placeholder(cx))
    }
}
