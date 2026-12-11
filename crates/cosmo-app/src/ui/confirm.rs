//! In-app confirmation: a small modal over the whole window (never an OS
//! dialog). The caller keeps the "asking" state and draws this while it is
//! set; a click on the scrim or on Cancel cancels. Drawn by the UI script
//! `ui/surfaces/confirm.js`; this places it in a full-window layer above
//! everything and hands it the text and the two callbacks.

use super::*;

pub struct Confirm {
    pub title: String,
    pub body: String,
    pub action: String,
    /// A destructive action: the button is drawn as danger.
    pub danger: bool,
}

#[derive(serde::Serialize)]
struct Props<'a> {
    title: &'a str,
    body: &'a str,
    action: &'a str,
    danger: bool,
}

/// The dialog. `cancel` and `ok` run on their buttons (the scrim cancels too).
pub fn confirm_dialog(
    c: Confirm,
    cancel: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    ok: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    window: &Window,
    _cx: &App,
) -> impl IntoElement {
    let size = window.viewport_size();
    let surface = crate::jsui::surface("confirm", "confirm-surface")
        .props(Props { title: &c.title, body: &c.body, action: &c.action, danger: c.danger })
        .on("cancel", move |_, w, cx| cancel(&ClickEvent::default(), w, cx))
        .on("ok", move |_, w, cx| ok(&ClickEvent::default(), w, cx));
    deferred(anchored().position(point(px(0.), px(0.))).child(div().w(size.width).h(size.height).child(surface))).with_priority(3)
}
