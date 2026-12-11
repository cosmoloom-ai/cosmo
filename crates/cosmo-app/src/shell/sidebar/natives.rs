//! The sidebar's natives: what the script places but Rust draws.
//!
//! * `side_frame` — the sidebar's box: its width (live while the edge is
//!   dragged), the resize edge, and the zero-size element the keyboard goes
//!   back to when a field closes;
//! * `side_drag` — a workspace row that drags (reorder) and takes drops;
//! * `side_float` — a menu in a layer over the window: at a point (a
//!   right-click) or just under what precedes it;
//! * `side_layer` — a full-window layer (the sheets);
//! * `side_input` — the text fields (filter, inline rename, linked work),
//!   Rust inputs: they take the keyboard when they open;
//! * `side_chevron`, `side_spin`, `side_logo` — a fold chevron that turns,
//!   a spinner, a repository's logo file;
//! * `side_tip` — a hover label around script children.

use super::{DragGhost, SideResize, Sidebar, WsDrag};
use crate::jsui::bridge;
use crate::shell::side_prefs::{self, SidebarPrefs};
use crate::theme::pal;
use crate::ui::{ico, is_focused, motion, text_field};
use cosmo_core::git::same_path;
use gpui_kit::assets::IconName;
use gpui_kit::*;
use gpui_shell::HostValue;
use std::path::PathBuf;
use std::time::{Duration, Instant};

fn num(p: &HostValue, key: &str) -> Option<f32> {
    p.get(key).and_then(|v| v.as_number()).map(|n| n as f32)
}

fn text(p: &HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

fn flag(p: &HostValue, key: &str) -> bool {
    p.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
}

/// A fold chevron's last state and when it changed (its turn plays then).
struct Turn {
    open: bool,
    n: u64,
    at: Option<Instant>,
}

pub(super) fn register(me: &WeakEntity<Sidebar>, cx: &mut App) {
    let m = me.clone();
    bridge::native(cx, "side_frame", move |_, children, _, cx| {
        let Some(this) = m.upgrade() else { return div().children(children).into_any_element() };
        let (width, focus) = {
            let s = this.read(cx);
            (s.width(cx), s.focus.clone())
        };
        let (m2, m3) = (m.clone(), m.clone());
        // Drag the sidebar's edge to resize it (remembered); a double-click
        // goes back to the default width.
        let edge = div()
            .id("side-resize")
            .absolute()
            .top_0()
            .bottom_0()
            .right(px(-4.))
            .w(px(8.))
            .cursor_col_resize()
            .on_drag(SideResize, |_, _, _, cx| cx.new(|_| DragGhost(String::new())))
            .on_click(move |ev: &ClickEvent, _, cx| {
                if ev.click_count() > 1 {
                    let _ = m3.update(cx, |this, cx| this.set_prefs(cx, |p| p.width = side_prefs::DEFAULT_WIDTH));
                }
            });
        div()
            .id("sidebar")
            .relative()
            .w(px(width))
            .h_full()
            .flex_none()
            .flex()
            .flex_col()
            .on_drag_move(move |ev: &DragMoveEvent<SideResize>, window, cx| {
                let w = SidebarPrefs::clamp_width(f32::from(ev.event.position.x - ev.bounds.left()));
                let _ = m2.update(cx, |this, cx| {
                    this.state.update(cx, |s, _| s.prefs.sidebar.width = w);
                    this.width_dirty = true;
                });
                window.refresh();
            })
            .child(div().absolute().size_0().track_focus(&focus))
            .children(children)
            .child(edge)
            .into_any_element()
    });

    let m = me.clone();
    bridge::native(cx, "side_drag", move |p, children, _, _| {
        let root = PathBuf::from(text(p, "root"));
        let drag = WsDrag { root: root.clone(), name: text(p, "name") };
        let m = m.clone();
        div()
            .id(SharedString::from(format!("ws-drag-{}", root.display())))
            .w_full()
            .on_drag(drag, |d, _, _, cx| cx.new(|_| DragGhost(d.name.clone())))
            // The drop line shows where it goes.
            .drag_over::<WsDrag>(|s, _, _, cx| s.border_t_2().border_color(pal(cx).accent))
            .on_drop(move |d: &WsDrag, _, cx| {
                let from = d.root.clone();
                let _ = m.update(cx, |this, cx| {
                    let to = this.state.read(cx).order.iter().position(|r| same_path(r, &root)).unwrap_or(0);
                    this.state.update(cx, |s, cx| {
                        s.move_workspace(&from, to);
                        cx.notify();
                    });
                });
            })
            .children(children)
            .into_any_element()
    });

    bridge::native(cx, "side_float", |p, children, _, _| {
        // Web views under a menu make room for it.
        crate::ui::webview::note_cover();
        let place = anchored().snap_to_window_with_margin(px(8.));
        let body = div().children(children);
        match (num(p, "x"), num(p, "y")) {
            (Some(x), Some(y)) => deferred(place.position(point(px(x), px(y))).child(body)).with_priority(2).into_any_element(),
            // Under what precedes it in a column (a zero-height line there).
            _ => div().w_full().h_0().child(deferred(place.child(body)).with_priority(2)).into_any_element(),
        }
    });

    bridge::native(cx, "side_layer", |_, children, window, _| {
        crate::ui::webview::note_cover();
        let size = window.viewport_size();
        deferred(anchored().position(point(px(0.), px(0.))).child(div().w(size.width).h(size.height).children(children))).with_priority(3).into_any_element()
    });

    let m = me.clone();
    bridge::native(cx, "side_input", move |p, _, window, cx| {
        let Some(this) = m.upgrade() else { return Empty.into_any_element() };
        let field = text(p, "field");
        let input = {
            let s = this.read(cx);
            match field.as_str() {
                "filter" => Some(s.filter.clone()),
                "rename" => s.rename.as_ref().map(|(_, i)| i.clone()),
                "link" => s.links.as_ref().map(|l| l.2.clone()),
                _ => None,
            }
        };
        let Some(input) = input else { return Empty.into_any_element() };
        let focused = is_focused(&input, window, cx);
        let m = m.clone();
        div()
            .w_full()
            // Escape closes the field (a rename keeps the old name).
            .on_key_down(move |ev: &KeyDownEvent, window, cx| {
                if ev.keystroke.key != "escape" {
                    return;
                }
                cx.stop_propagation();
                let _ = m.update(cx, |this, cx| match field.as_str() {
                    "filter" => this.set_filtering(false, window, cx),
                    "rename" => this.cancel_rename(window, cx),
                    _ => this.close_links(window, cx),
                });
            })
            .child(text_field(&input, focused, cx).h(px(num(p, "h").unwrap_or(28.))))
            .into_any_element()
    });

    bridge::native(cx, "side_chevron", |p, _, window, cx| {
        let key = text(p, "key");
        let open = flag(p, "open");
        let state = window.use_keyed_state(SharedString::from(format!("side-chev-{key}")), cx, |_, _| Turn { open, n: 0, at: None });
        if state.read(cx).open != open {
            state.update(cx, |t, _| {
                t.open = open;
                t.n += 1;
                t.at = Some(Instant::now());
            });
        }
        let (n, at) = {
            let t = state.read(cx);
            (t.n, t.at)
        };
        let quarter = std::f32::consts::FRAC_PI_2;
        let icon = ico(IconName::ChevronRight, 12., pal(cx).fg4);
        // It turns with the rows while a fold plays.
        if at.is_some_and(|a| a.elapsed() < Duration::from_millis(motion::SLOW + 40)) {
            let id = ElementId::NamedInteger(SharedString::from(format!("chev-{key}")), n);
            return icon.with_animation(id, motion::animation(motion::SLOW), move |i, v| i.rotate(radians(quarter * if open { v } else { 1. - v }))).into_any_element();
        }
        icon.rotate(radians(if open { quarter } else { 0. })).into_any_element()
    });

    bridge::native(cx, "side_spin", |p, _, _, cx| {
        let key = text(p, "key");
        ico(IconName::LoaderCircle, num(p, "size").unwrap_or(14.), pal(cx).accent_text)
            .with_animation(SharedString::from(format!("spin-{key}")), Animation::new(Duration::from_millis(900)).repeat(), |i, v| i.rotate(percentage(v)))
            .into_any_element()
    });

    // A hover label (the app's tooltip) around script children: script
    // `tooltip()` needs the runtime's own window root, which Cosmo's window
    // does not have. `mode`: "grow" (a name filling its row), "shrink" (a
    // name that gives way), "full" (a line of a column), else its children's
    // size.
    bridge::native(cx, "side_tip", |p, children, _, _| {
        let tip = SharedString::from(text(p, "text"));
        let d = div().id(SharedString::from(format!("tip-{}", text(p, "key")))).flex();
        let d = match text(p, "mode").as_str() {
            "grow" => d.flex_row().items_center().flex_1().min_w_0(),
            "shrink" => d.flex_row().items_center().flex_shrink_1().min_w(px(24.)),
            // A whole line of a column (a menu row, a path).
            "full" => d.flex_col().w_full().min_w_0(),
            _ => d.flex_row().items_center().flex_none(),
        };
        d.tooltip(move |window, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(window, cx)).children(children).into_any_element()
    });

    bridge::native(cx, "side_logo", |p, _, _, _| img(PathBuf::from(text(p, "path"))).size(px(num(p, "size").unwrap_or(16.))).into_any_element());
}
