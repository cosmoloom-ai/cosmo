//! What the Settings script places but Rust draws:
//!
//! * `set_frame` — the dialog's box: its size (live while an edge is
//!   dragged, remembered when the drag ends), the right, bottom and corner
//!   resize handles (a double-click on the corner: the default size),
//!   Escape, and the keyboard while no field has it (a field that goes
//!   away, a pane that changes, leaves it to the dialog);
//! * `set_view` — a Rust view inside a pane (the default agent picker,
//!   Workspace Cleanup);
//! * `set_float` — a menu in a layer over the window, under its trigger;
//! * `set_busy` — the working dots and a label.

use super::{Edge, NoGhost, SettingsModal, SettingsResize, dragged_size, fit_size, DEFAULT_SIZE};
use crate::jsui::bridge;
use crate::ui::{busy, hit, modal};
use gpui_kit::*;
use gpui_shell::HostValue;
use std::collections::HashMap;

fn text(p: &HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

/// The Rust views panes place by name (held weakly: their pane owns them).
#[derive(Default)]
struct Views(HashMap<String, AnyWeakView>);

impl Global for Views {}

/// Name a Rust view for the script (`set_view` with `view: key`).
pub fn view(cx: &mut App, key: impl Into<String>, v: AnyView) {
    cx.default_global::<Views>().0.insert(key.into(), v.downgrade());
}

fn find_view(cx: &App, key: &str) -> Option<AnyView> {
    cx.try_global::<Views>()?.0.get(key)?.upgrade()
}

pub(super) fn register(me: &WeakEntity<SettingsModal>, cx: &mut App) {
    let m = me.clone();
    bridge::native(cx, "set_frame", move |_, children, window, cx| {
        let Some(this) = m.upgrade() else { return div().children(children).into_any_element() };
        // A drag that ended: the size is saved once.
        if this.read(cx).size_dirty && !cx.has_active_drag() {
            this.update(cx, |s, cx| {
                s.size_dirty = false;
                s.state.read(cx).save_prefs();
            });
        }
        let viewport = window.viewport_size();
        let viewport = (f32::from(viewport.width), f32::from(viewport.height));
        let (w, h) = fit_size(this.read(cx).state.read(cx).prefs.settings_size.unwrap_or(DEFAULT_SIZE), viewport);
        let handle = |id: &'static str, edge: Edge| {
            let m = m.clone();
            hit(id)
                .absolute()
                .on_mouse_down(MouseButton::Left, move |ev: &MouseDownEvent, _, cx| {
                    let from = (f32::from(ev.position.x), f32::from(ev.position.y));
                    let _ = m.update(cx, |s, _| s.resize_from = Some((from, (w, h))));
                })
                .on_drag(SettingsResize(edge), |_, _, _, cx| cx.new(|_| NoGhost))
        };
        let reset = m.clone();
        let handles = [
            handle("settings-resize-right", Edge::Right).top_0().bottom(px(14.)).right_0().w(px(5.)).cursor(CursorStyle::ResizeColumn),
            handle("settings-resize-bottom", Edge::Bottom).left_0().right(px(14.)).bottom_0().h(px(5.)).cursor(CursorStyle::ResizeRow),
            handle("settings-resize-corner", Edge::Corner).right_0().bottom_0().size(px(14.)).cursor(CursorStyle::ResizeUpLeftDownRight).on_click(move |ev: &ClickEvent, _, cx| {
                if ev.click_count() > 1 {
                    let _ = reset.update(cx, |s, cx| {
                        s.state.update(cx, |st, _| {
                            st.prefs.settings_size = None;
                            st.save_prefs();
                        });
                        cx.notify();
                    });
                }
            }),
        ];
        let (drag, keys) = (m.clone(), m.clone());
        // The keyboard stays in the dialog when what had it went away.
        let focus = this.read(cx).focus.clone();
        if window.focused(cx).is_none() {
            window.focus(&focus, cx);
        }
        modal(cx)
            .id("settings")
            .track_focus(&focus)
            .relative()
            .w(px(w))
            .h(px(h))
            .flex_row()
            .on_drag_move(move |ev: &DragMoveEvent<SettingsResize>, window, cx| {
                let edge = ev.drag(cx).0;
                let _ = drag.update(cx, |this, cx| {
                    let Some((from, start)) = this.resize_from else { return };
                    let pointer = (f32::from(ev.event.position.x), f32::from(ev.event.position.y));
                    let size = fit_size(dragged_size(edge, start, from, pointer), viewport);
                    this.state.update(cx, |s, _| s.prefs.settings_size = Some(size));
                    this.size_dirty = true;
                });
                window.refresh();
            })
            .on_key_down(move |ev: &KeyDownEvent, _, cx| {
                if ev.keystroke.key == "escape" {
                    let _ = keys.update(cx, |_, cx| cx.emit(super::SettingsEvent::Close));
                }
            })
            .children(children)
            .children(handles)
            .into_any_element()
    });

    register_common(cx);
}

/// The natives that need no dialog (the sign-in panel uses them too).
pub(crate) fn register_common(cx: &mut App) {
    bridge::native(cx, "set_view", |p, _, _, cx| match find_view(cx, &text(p, "view")) {
        Some(v) => div().w_full().child(v).into_any_element(),
        None => Empty.into_any_element(),
    });

    bridge::native(cx, "set_float", |_, children, _, _| {
        // Web views under a menu make room for it.
        crate::ui::webview::note_cover();
        let place = anchored().snap_to_window_with_margin(px(8.));
        // Under what precedes it in a column (a zero-height line there).
        div().w_full().h_0().child(deferred(place.child(div().children(children))).with_priority(2)).into_any_element()
    });

    bridge::native(cx, "set_busy", |p, _, _, cx| busy(text(p, "label"), cx).into_any_element());
}
