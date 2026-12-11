//! Natives the task overlays' scripts place (New task, New worktree, the
//! crew editor, the board, the Resource Manager, onboarding, the palette,
//! Quick Open and the agent picker): what a script cannot do itself.
//!
//! * `task_input` — a text field whose state a Rust controller owns, so the
//!   controller can focus it when its dialog opens and read it when it acts
//!   (scripts cannot move the keyboard into a field). `{ field, look, h, size, prefix }`;
//!   `look`: `"field"` (the app's framed field), `"bare"` (text only),
//!   `"area"` (a multi-line field).
//! * `task_focus` — a zero-size element tracking a controller's focus handle
//!   (dialogs without a field still take the keyboard: Escape closes them).
//! * `task_view` — a view a controller registered (a pane another dialog
//!   shows too: Settings' Workspace Cleanup in the Resource Manager).
//! * `task_float` — a layer over the window for menus and pickers: just under
//!   what precedes it in a column (`up`: just over it), or at a point.
//! * `task_tip` — the app's hover label around script children (script
//!   tooltips need the runtime's own window root, which Cosmo's window lacks).
//!
//! Controllers register their fields with [`put`] / [`put_area`] /
//! [`put_focus`] under a key unique to the dialog (`"launcher"`,
//! `"wt-search"`, ...).

use crate::jsui::bridge;
use crate::theme::pal;
use crate::ui::{ico, is_focused};
use gpui_kit::assets::IconName;
use gpui_kit::component::Sizable as _;
use gpui_kit::component::input::{Input, InputState, Textarea, TextareaState};
use gpui_kit::*;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_shell::HostValue;
use std::cell::RefCell;
use std::collections::HashMap;

enum Field {
    Input(WeakEntity<InputState>),
    Area(WeakEntity<TextareaState>),
    Focus(WeakFocusHandle),
    View(AnyWeakView),
}

impl Field {
    fn alive(&self) -> bool {
        match self {
            Field::Input(e) => e.upgrade().is_some(),
            Field::Area(e) => e.upgrade().is_some(),
            Field::Focus(f) => f.upgrade().is_some(),
            Field::View(v) => v.upgrade().is_some(),
        }
    }
}

thread_local! {
    static FIELDS: RefCell<HashMap<String, Field>> = RefCell::new(HashMap::new());
}

fn insert(key: String, f: Field) {
    FIELDS.with(|m| {
        let mut m = m.borrow_mut();
        // Fields of closed dialogs go once there are many.
        if m.len() > 64 {
            m.retain(|_, f| f.alive());
        }
        m.insert(key, f);
    });
}

/// Register a one-line field under `key`.
pub fn put(key: impl Into<String>, input: &Entity<InputState>) {
    insert(key.into(), Field::Input(input.downgrade()));
}

/// Register a multi-line field under `key`.
pub fn put_area(key: impl Into<String>, area: &Entity<TextareaState>) {
    insert(key.into(), Field::Area(area.downgrade()));
}

/// Register a focus handle under `key` (placed with `task_focus`).
pub fn put_focus(key: impl Into<String>, focus: &FocusHandle) {
    insert(key.into(), Field::Focus(focus.downgrade()));
}

/// Register a view under `key` (placed with `task_view`: a Rust view, or
/// another surface's controller, inside a script).
pub fn put_view(key: impl Into<String>, view: AnyView) {
    insert(key.into(), Field::View(view.downgrade()));
}

fn view(key: &str) -> Option<AnyView> {
    FIELDS.with(|m| match m.borrow().get(key) {
        Some(Field::View(v)) => v.upgrade(),
        _ => None,
    })
}

fn input(key: &str) -> Option<Entity<InputState>> {
    FIELDS.with(|m| match m.borrow().get(key) {
        Some(Field::Input(e)) => e.upgrade(),
        _ => None,
    })
}

fn area(key: &str) -> Option<Entity<TextareaState>> {
    FIELDS.with(|m| match m.borrow().get(key) {
        Some(Field::Area(e)) => e.upgrade(),
        _ => None,
    })
}

fn focus(key: &str) -> Option<FocusHandle> {
    FIELDS.with(|m| match m.borrow().get(key) {
        Some(Field::Focus(f)) => f.upgrade(),
        _ => None,
    })
}

pub(crate) fn num(p: &HostValue, key: &str) -> Option<f32> {
    p.get(key).and_then(|v| v.as_number()).map(|n| n as f32)
}

pub(crate) fn text(p: &HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

pub(crate) fn flag(p: &HostValue, key: &str) -> bool {
    p.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
}

/// The icons a field may lead with.
fn prefix_icon(name: &str) -> Option<IconName> {
    Some(match name {
        "search" => IconName::Search,
        "pencil" => IconName::Pencil,
        "git-branch" => IconName::GitBranch,
        _ => return None,
    })
}

struct Registered;
impl Global for Registered {}

/// Register the natives (once).
pub fn register(cx: &mut App) {
    if cx.has_global::<Registered>() {
        return;
    }
    cx.set_global(Registered);

    bridge::native(cx, "task_input", |p, _, window, cx| {
        let key = text(p, "field");
        let look = text(p, "look");
        if look == "area" {
            let Some(a) = area(&key) else { return Empty.into_any_element() };
            return div().w_full().child(Textarea::new(&a)).into_any_element();
        }
        let Some(input) = input(&key) else { return Empty.into_any_element() };
        let size = text(p, "size");
        let field = Input::new(&input).appearance(false);
        let field = match size.as_str() {
            "large" => field.large(),
            "medium" => field,
            _ => field.small(),
        };
        if look == "bare" {
            // The text style is the script's (a title, a role).
            let d = div().w_full().min_w_0();
            let d = match num(p, "text_size") {
                Some(n) => d.text_size(px(n)),
                None => d,
            };
            let d = match num(p, "weight") {
                Some(w) => d.font_weight(FontWeight(w)),
                None => d,
            };
            return d.child(field).into_any_element();
        }
        // The app's text field: an inset edge, teal with the keyboard.
        let c = pal(cx);
        let focused = is_focused(&input, window, cx);
        let lead = prefix_icon(&text(p, "prefix"));
        div()
            .w_full()
            .h(px(num(p, "h").unwrap_or(32.)))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(6.))
            .px(px(if lead.is_some() { 8. } else { 4. }))
            .rounded(px(6.))
            .bg(if c.dark { c.bg_sunk } else { c.sheet })
            .shadow(if focused { c.focus_ring() } else { c.ring(c.line_strong) })
            .when_some(lead, |d, n| d.child(ico(n, 13., if focused { c.fg2 } else { c.fg3 })))
            .child(div().flex_1().min_w_0().child(field))
            .into_any_element()
    });

    bridge::native(cx, "task_focus", |p, _, _, _| match focus(&text(p, "field")) {
        Some(f) => div().absolute().size_0().track_focus(&f).into_any_element(),
        None => Empty.into_any_element(),
    });

    bridge::native(cx, "task_view", |p, _, _, _| match view(&text(p, "field")) {
        Some(v) => div().size_full().min_h_0().child(v).into_any_element(),
        None => Empty.into_any_element(),
    });

    bridge::native(cx, "task_float", |p, children, _, _| {
        // Web views under the layer make room for it.
        crate::ui::webview::note_cover();
        let priority = num(p, "priority").unwrap_or(3.) as usize;
        let place = anchored().snap_to_window_with_margin(px(8.));
        let body = div().children(children);
        match (num(p, "x"), num(p, "y")) {
            (Some(x), Some(y)) => deferred(place.position(point(px(x), px(y))).child(body)).with_priority(priority).into_any_element(),
            // Just over what precedes it in a column (a zero-height line there).
            _ if flag(p, "up") => div().w_full().h_0().child(deferred(place.anchor(Anchor::BottomLeft).child(body)).with_priority(priority)).into_any_element(),
            // Just under it.
            _ => div().w_full().h_0().child(deferred(place.child(body)).with_priority(priority)).into_any_element(),
        }
    });

    // `mode`: "grow" (fills its row), "shrink" (gives way), "full" (a whole
    // line of a column), else its children's size.
    bridge::native(cx, "task_tip", |p, children, _, _| {
        let tip = SharedString::from(text(p, "text"));
        let d = div().id(SharedString::from(format!("task-tip-{}", text(p, "key")))).flex();
        let d = match text(p, "mode").as_str() {
            "grow" => d.flex_row().items_center().flex_1().min_w_0(),
            "shrink" => d.flex_row().items_center().flex_shrink_1().min_w(px(24.)),
            "full" => d.flex_col().w_full().min_w_0(),
            _ => d.flex_row().items_center().flex_none(),
        };
        if tip.is_empty() {
            return d.children(children).into_any_element();
        }
        d.tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(window, cx)).children(children).into_any_element()
    });
}

/// A colour as `#rrggbbaa` (what scripts take).
pub fn hex(c: Hsla) -> String {
    let c = c.to_rgb();
    let b = |v: f32| (v.clamp(0., 1.) * 255.).round() as u8;
    format!("#{:02x}{:02x}{:02x}{:02x}", b(c.r), b(c.g), b(c.b), b(c.a))
}

/// A status as the script's `statusDot` names it.
pub fn status_name(s: crate::ui::Status) -> &'static str {
    use crate::ui::Status;
    match s {
        Status::Working => "working",
        Status::Waiting => "waiting",
        Status::Done => "done",
        Status::Unseen => "unseen",
        Status::Idle => "idle",
        Status::Error => "error",
    }
}
