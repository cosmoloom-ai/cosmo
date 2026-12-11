//! Natives the task overlays' scripts place (New task, New worktree, the
//! crew editor, the board, the Resource Manager, onboarding, the palette,
//! Quick Open and the agent picker): what a script cannot do itself.
//!
//! * `task_focus` — a zero-size element tracking a controller's focus handle:
//!   what the app focuses when a dialog opens (its text field, kit `field`,
//!   takes over once drawn), and where the keyboard goes when a field goes
//!   (Escape still closes the dialog).
//! * `task_view` — a view a controller registered (a pane another dialog
//!   shows too: Settings' Workspace Cleanup in the Resource Manager).
//! * `task_float` — a layer over the window for menus and pickers: just under
//!   what precedes it in a column (`up`: just over it), or at a point.
//!
//! Controllers register their handles and views with [`put_focus`] /
//! [`put_view`] under a key unique to the dialog (`"launcher"`, ...).

use crate::jsui::bridge;
use gpui_kit::*;
use gpui_shell::HostValue;
use std::cell::RefCell;
use std::collections::HashMap;

enum Field {
    Focus(WeakFocusHandle),
    View(AnyWeakView),
}

impl Field {
    fn alive(&self) -> bool {
        match self {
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

struct Registered;
impl Global for Registered {}

/// Register the natives (once).
pub fn register(cx: &mut App) {
    if cx.has_global::<Registered>() {
        return;
    }
    cx.set_global(Registered);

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
