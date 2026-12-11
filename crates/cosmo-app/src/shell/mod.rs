//! The v2 shell: a full-height sidebar on the backdrop, a 40 px strip
//! (breadcrumb, Inbox with its count, window controls) and the content as
//! an inset sheet. There is no separate title bar.

pub mod side_prefs;
pub mod sidebar;

use crate::theme::pal;
use crate::ui::*;
use gpui_kit::assets::IconName;
use gpui_kit::*;

actions!(
    cosmo,
    [
        /// Worktree Jump Palette (Ctrl+Shift+J, Cmd+J on macOS).
        ToggleJump,
        /// Ctrl+Shift+Backspace: delete the worktree under the pointer (asks first).
        DeleteHoveredWorktree
    ]
);

/// The Cosmo mark (ink + teal layers, so it follows the theme), drawn from
/// vectors cropped to the mark: `size` is the mark's own height.
pub fn logo(size: f32, cx: &App) -> impl IntoElement {
    let p = pal(cx);
    div()
        .relative()
        .size(px(size))
        .flex_none()
        .child(svg().path("brand/mark-ink-tight.svg").absolute().inset_0().size(px(size)).text_color(p.fg))
        .child(svg().path("brand/mark-accent-tight.svg").absolute().inset_0().size(px(size)).text_color(p.accent))
}

/// Minimise / maximise / close, drawn by us (the window has no title bar).
/// On Windows the OS handles the clicks through the control areas.
pub fn window_controls(window: &Window, cx: &App) -> AnyElement {
    if cfg!(target_os = "macos") {
        return div().into_any_element();
    }
    let p = pal(cx);
    let linux = cfg!(target_os = "linux");
    let button = |id: &'static str, name: IconName, area: WindowControlArea, close: bool| {
        div()
            .id(id)
            .w(px(46.))
            .h_full()
            .flex()
            .items_center()
            .justify_center()
            .text_color(p.fg2)
            .when(close, |d| d.hover(|s| s.bg(crate::theme::hex(0xc42b36)).text_color(crate::theme::hex(0xffffff))))
            .when(!close, |d| d.hover(|s| s.bg(p.hover).text_color(p.fg)))
            .window_control_area(area)
            .when(linux, |d| {
                d.on_click(move |_, window, cx| {
                    cx.stop_propagation();
                    match area {
                        WindowControlArea::Min => window.minimize_window(),
                        WindowControlArea::Max => window.zoom_window(),
                        // Asks first while agents or terminals run (the app's handler).
                        _ => window.dispatch_action(Box::new(crate::CloseWindow), cx),
                    }
                })
            })
            .child(icon(name).size(px(14.)))
    };
    let max_icon = if window.is_maximized() { IconName::WindowRestore } else { IconName::WindowMaximize };
    row()
        .h(px(40.))
        .flex_none()
        .ml(px(4.))
        .mr(px(-8.))
        .child(button("win-min", IconName::WindowMinimize, WindowControlArea::Min, false))
        .child(button("win-max", max_icon, WindowControlArea::Max, false))
        .child(button("win-close", IconName::WindowClose, WindowControlArea::Close, true))
        .into_any_element()
}

/// Breadcrumb in the strip: earlier parts in fg-3, the last in fg-2.
pub fn breadcrumb(parts: Vec<String>, cx: &App) -> Div {
    let p = pal(cx);
    let n = parts.len();
    let mut d = row().gap(px(8.)).pl(px(8.)).text_size(px(13.)).text_color(p.fg3).whitespace_nowrap().min_w_0().overflow_hidden();
    for (i, part) in parts.into_iter().enumerate() {
        if i > 0 {
            d = d.child(ico(IconName::ChevronRight, 12., p.fg3));
        }
        d = if i + 1 == n { d.child(div().text_color(p.fg2).font_weight(FontWeight::MEDIUM).truncate().child(part)) } else { d.child(div().flex_none().child(part)) };
    }
    d
}

/// The Inbox icon with its count badge.
pub fn inbox_button(count: usize, on: bool, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    div()
        .id("inbox-btn")
        .relative()
        .size(px(28.))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(6.))
        .cursor_pointer()
        .text_color(if on { p.fg } else { p.fg2 })
        .when(on, |d| d.bg(p.active))
        .hover(|s| s.bg(p.hover).text_color(p.fg))
        .tooltip(|w, cx| gpui_kit::component::tooltip::Tooltip::new(format!("{} · Ctrl I", t("nav.inbox"))).build(w, cx))
        .child(icon(IconName::Inbox).size(px(16.)))
        .when(count > 0, |d| {
            d.child(
                div()
                    .absolute()
                    .top(px(2.))
                    .right(px(1.))
                    .min_w(px(15.))
                    .h(px(15.))
                    .px(px(4.))
                    .rounded(px(8.))
                    .bg(p.count_bg)
                    .text_color(p.count_fg)
                    .text_size(px(10.))
                    .line_height(px(15.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .flex()
                    .items_center()
                    .justify_center()
                    .shadow(p.ring(p.backdrop))
                    .child(if count > 99 { "99+".to_string() } else { count.to_string() }),
            )
        })
}
