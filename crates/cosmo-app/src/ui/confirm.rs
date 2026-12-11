//! In-app confirmation: a small modal over the whole window (never an OS
//! dialog). The caller keeps the "asking" state and draws this while it is
//! set; a click on the scrim, Cancel or Escape cancels. Drawn by the UI script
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

thread_local! {
    /// The confirmations' keyboard focus (one dialog asks at a time) and
    /// where the keyboard was before the dialog came.
    static FOCUS: std::cell::RefCell<Option<(FocusHandle, Option<FocusHandle>)>> = const { std::cell::RefCell::new(None) };
}

/// The keyboard goes back where it was before the dialog came (when it is
/// still on the dialog: an answer that moved it elsewhere keeps that).
fn give_back(window: &mut Window, cx: &mut App) {
    let Some((me, prev)) = FOCUS.with(|f| f.borrow().clone()) else { return };
    if me.is_focused(window)
        && let Some(prev) = prev
    {
        window.focus(&prev, cx);
    }
}

/// The dialog. `cancel` and `ok` run on their buttons (the scrim and
/// Escape cancel too). The dialog takes the keyboard while it asks and
/// gives it back when answered.
pub fn confirm_dialog(
    c: Confirm,
    cancel: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    ok: impl Fn(&ClickEvent, &mut Window, &mut App) + 'static,
    window: &Window,
    cx: &App,
) -> impl IntoElement {
    let size = window.viewport_size();
    let me = FOCUS.with(|f| f.borrow_mut().get_or_insert_with(|| (cx.focus_handle(), None)).0.clone());
    let cancel = std::rc::Rc::new(cancel);
    let on_key = cancel.clone();
    let surface = crate::jsui::surface("confirm", "confirm-surface")
        .props(Props { title: &c.title, body: &c.body, action: &c.action, danger: c.danger })
        // Drawn for the first time: the keyboard comes to the dialog.
        .on("shown", |_, window, cx| {
            FOCUS.with(|f| {
                if let Some((me, prev)) = f.borrow_mut().as_mut() {
                    let now = window.focused(cx);
                    if now.as_ref() != Some(me) {
                        *prev = now;
                    }
                    window.focus(me, cx);
                }
            });
        })
        .on("cancel", move |_, w, cx| {
            (*cancel)(&ClickEvent::default(), w, cx);
            give_back(w, cx);
        })
        .on("ok", move |_, w, cx| {
            ok(&ClickEvent::default(), w, cx);
            give_back(w, cx);
        });
    deferred(
        anchored().position(point(px(0.), px(0.))).child(
            div()
                .w(size.width)
                .h(size.height)
                .track_focus(&me)
                .on_key_down(move |ev: &KeyDownEvent, w, cx| {
                    if ev.keystroke.key == "escape" {
                        cx.stop_propagation();
                        (*on_key)(&ClickEvent::default(), w, cx);
                        give_back(w, cx);
                    }
                })
                .child(surface),
        ),
    )
    .with_priority(3)
}
