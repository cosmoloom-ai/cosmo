//! Natives the places' and Project pages' scripts place (Agents, Plan,
//! Git, the Project pages): what a script cannot draw itself.
//!
//! * `place_view` — a Rust view a controller registered under a key
//!   ([`put_view`]): a page inside a page (Project's Code, Git's Changes,
//!   a tab of the Agents page), or a heavy native view;
//! * `place_text` — selectable text (`{ key, text }`): prompts and notes
//!   the user may copy a part of;
//! * `place_image` — a picture file (`{ path, w, h }`, covering);
//! * `place_person` — someone's initials (`{ name, size }`);
//! * `place_focus` — a zero-size element tracking a controller's focus
//!   handle ([`put_focus`]): where the keyboard goes back to when a dialog
//!   or a field of the page closes (the app's shortcuts keep working);
//! * `place_tabs` — a page's tabs as a segmented strip that scrolls
//!   sideways when the page is narrow (`{ key, to }`: the chosen tab's
//!   index, moved into sight when it or the strip's width changes, so it
//!   is never cut off).
//!
//! Menus, dialogs, working dots, text fields and tooltips are the shared
//! `float`, `layer`, `dots`, `field` and `tip` natives (`jsui`).

use crate::jsui::bridge;
use gpui_kit::*;
use gpui_shell::HostValue;
use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    static VIEWS: RefCell<HashMap<String, AnyWeakView>> = RefCell::new(HashMap::new());
    static FOCUS: RefCell<HashMap<String, WeakFocusHandle>> = RefCell::new(HashMap::new());
    /// `place_tabs` strips by key.
    static STRIPS: RefCell<HashMap<String, Strip>> = RefCell::new(HashMap::new());
}

/// A `place_tabs` strip: its scroll, the tab last moved into sight and the
/// strip's width then.
type Strip = (ScrollHandle, Option<usize>, Pixels);

struct Registered;
impl Global for Registered {}

pub(crate) fn num(p: &HostValue, key: &str) -> Option<f32> {
    p.get(key).and_then(|v| v.as_number()).map(|n| n as f32)
}

pub(crate) fn text(p: &HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

/// Register `view` under `key` (placed with `place_view`). A key names one
/// view at a time; the newest wins.
pub fn put_view(key: impl Into<String>, view: impl Into<AnyView>) {
    let view: AnyView = view.into();
    VIEWS.with(|m| {
        let mut m = m.borrow_mut();
        if m.len() > 64 {
            m.retain(|_, v| v.upgrade().is_some());
        }
        m.insert(key.into(), view.downgrade());
    });
}

/// Register `focus` under `key` (placed with `place_focus`).
pub fn put_focus(key: impl Into<String>, focus: &FocusHandle) {
    FOCUS.with(|m| {
        let mut m = m.borrow_mut();
        if m.len() > 64 {
            m.retain(|_, f| f.upgrade().is_some());
        }
        m.insert(key.into(), focus.downgrade());
    });
}

fn view(key: &str) -> Option<AnyView> {
    VIEWS.with(|m| m.borrow().get(key).and_then(|v| v.upgrade()))
}

/// Register the natives (once per app; every place controller calls it).
pub fn ensure(cx: &mut App) {
    if cx.has_global::<Registered>() {
        return;
    }
    cx.set_global(Registered);

    bridge::native(cx, "place_view", |p, _, _, _| match view(&text(p, "key")) {
        Some(v) => div().size_full().min_w_0().min_h_0().flex().flex_col().child(v).into_any_element(),
        None => Empty.into_any_element(),
    });

    bridge::native(cx, "place_text", |p, _, _, cx| {
        let key = text(p, "key");
        crate::ui::selectable(SharedString::from(format!("place-text-{key}")), text(p, "text"), cx).into_any_element()
    });

    bridge::native(cx, "place_focus", |p, _, _, _| match FOCUS.with(|m| m.borrow().get(&text(p, "key")).and_then(|f| f.upgrade())) {
        Some(f) => div().absolute().size_0().track_focus(&f).into_any_element(),
        None => Empty.into_any_element(),
    });

    // A picture file (a screen's preview), covering `{ w, h }`.
    bridge::native(cx, "place_image", |p, _, _, _| {
        img(std::path::PathBuf::from(text(p, "path"))).w(px(num(p, "w").unwrap_or(100.))).h(px(num(p, "h").unwrap_or(100.))).object_fit(ObjectFit::Cover).into_any_element()
    });

    // Someone's initials in a coloured disc (a commit's or a comment's author).
    bridge::native(cx, "place_tabs", |p, children, _, cx| {
        let key = text(p, "key");
        let to = num(p, "to").map(|n| n.max(0.) as usize);
        let handle = STRIPS.with(|m| {
            let mut m = m.borrow_mut();
            let entry = m.entry(key.clone()).or_insert_with(|| (ScrollHandle::new(), None, px(0.)));
            // Another tab, or the strip got narrower or wider (the window
            // was resized): the chosen tab is moved into sight.
            let width = entry.0.bounds().size.width;
            if to.is_some() && (to != entry.1 || width != entry.2) {
                entry.1 = to;
                entry.2 = width;
                if let Some(ix) = to {
                    entry.0.scroll_to_item(ix);
                }
            }
            entry.0.clone()
        });
        let pal = crate::theme::pal(cx);
        // It fills the rest of its row; `segmented` in the kit: the same
        // box, its tabs scrolling inside it when it is narrower than them.
        let strip = div()
            .id(SharedString::from(key))
            .flex()
            .flex_row()
            .items_center()
            .flex_shrink(1.)
            .min_w_0()
            .p(px(2.))
            .gap(px(2.))
            .rounded(px(8.))
            .bg(pal.bg_sunk)
            .border_1()
            .border_color(pal.line)
            .overflow_x_scroll()
            .track_scroll(&handle)
            .children(children.into_iter().map(|c| div().flex_none().child(c)));
        div().flex_1().min_w_0().flex().flex_row().items_center().child(strip).into_any_element()
    });
    bridge::native(cx, "place_person", |p, _, _, cx| crate::ui::person(&text(p, "name"), num(p, "size").unwrap_or(18.), cx).into_any_element());

}

/// A surface callback that runs `f` on the controller `me` with the payload
/// deserialized (`.on(event, natives::on(&me, |this, p: P, window, cx| …))`).
/// A payload that does not fit is logged, not run.
pub fn on<E: 'static, P: serde::de::DeserializeOwned + 'static>(me: &WeakEntity<E>, f: impl Fn(&mut E, P, &mut Window, &mut Context<E>) + 'static) -> impl Fn(serde_json::Value, &mut Window, &mut App) + 'static {
    let me = me.clone();
    move |v, window, cx| match serde_json::from_value::<P>(v) {
        Ok(p) => {
            let _ = me.update(cx, |this, cx| f(this, p, window, cx));
        }
        Err(e) => cosmo_core::store::log_warn(&format!("ui script callback: {e}")),
    }
}

/// How an agent stands, by the kit's `statusDot` names.
pub fn status_key(s: crate::ui::Status) -> &'static str {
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
