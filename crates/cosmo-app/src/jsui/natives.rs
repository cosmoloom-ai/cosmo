//! Rust elements every script may place with `Native.new(id, { kind, ... })`.
//! A heavy view a surface needs (terminal, editor, diff) is registered the
//! same way by the code that owns it ([`super::bridge::native`]).

use super::bridge;
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use gpui_shell::HostValue;

thread_local! {
    /// Presses on elements with a hover label (`tip`): a press cancels a
    /// label still waiting to show.
    static TIP_PRESSES: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

fn num(p: &HostValue, key: &str, default: f32) -> f32 {
    p.get(key).and_then(|v| v.as_number()).map(|n| n as f32).unwrap_or(default)
}

fn opt(p: &HostValue, key: &str) -> Option<f32> {
    p.get(key).and_then(|v| v.as_number()).map(|n| n as f32)
}

fn flag(p: &HostValue, key: &str) -> bool {
    p.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
}

fn text(p: &HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

fn color(p: &HostValue, key: &str) -> Option<Hsla> {
    let s = text(p, key);
    let h = s.strip_prefix('#')?;
    let v = u32::from_str_radix(h, 16).ok()?;
    Some(match h.len() {
        6 => rgb(v).into(),
        8 => rgba(v).into(),
        _ => return None,
    })
}

/// A hover label that shows nothing (one that would cover an open menu).
struct NoTip;

impl Render for NoTip {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        Empty
    }
}

pub fn register(cx: &mut App) {
    // An agent's logo: `{ agent: "<agent id>", size }`.
    bridge::native(cx, "agent_glyph", |p, _, _, cx| match cosmo_core::providers::AgentKind::from_id(&text(p, "agent")) {
        Some(k) => crate::ui::agent_glyph(k, num(p, "size", 18.), cx),
        None => Empty.into_any_element(),
    });
    // A crew's badge: `{ crew: "<crew id>", size }`.
    bridge::native(cx, "crew_glyph", |p, _, _, cx| crate::ui::crew_glyph(crate::ui::crew_badge(&text(p, "crew")), num(p, "size", 18.), cx));
    // Text cut after `lines` lines with an ellipsis:
    // `{ text, lines, size, line_height, color, weight }`.
    bridge::native(cx, "clamp", |p, _, _, cx| {
        let fg = color(p, "color").unwrap_or(crate::theme::pal(cx).fg);
        let lines = num(p, "lines", 2.).max(1.) as usize;
        div()
            .w_full()
            .min_w_0()
            .text_size(px(num(p, "size", 13.)))
            .line_height(px(num(p, "line_height", 19.)))
            .text_color(fg)
            .font_weight(FontWeight(num(p, "weight", 400.)))
            .whitespace_normal()
            .line_clamp(lines)
            .text_ellipsis()
            .child(text(p, "text"))
            .into_any_element()
    });
    // A hover label over its parent: kit.js `withTip`, and what a script's
    // `tooltip(text)` becomes (`ui/lib/surface.js`). The runtime's own
    // tooltip needs its window root, which Cosmo's window does not have; this
    // is the app's tooltip on a box covering the parent, so the parent's own
    // hover handler, hover style and clicks stay as they are.
    // `{ key, text }`.
    bridge::native(cx, "tip", |p, _, _, _| {
        let tip = SharedString::from(text(p, "text"));
        // Where the element is (its label shows only if it is not under an
        // open menu, wherever the pointer went meanwhile), what was over the
        // window and how many presses there were when the pointer came: a
        // label that was still waiting to show when a dialog or menu came up
        // (the click on this element opened it), or when the element was
        // pressed, stays hidden.
        let here: std::rc::Rc<std::cell::Cell<Option<Bounds<Pixels>>>> = Default::default();
        let seen = here.clone();
        let covers = crate::ui::webview::cover_gen();
        let presses = TIP_PRESSES.with(std::cell::Cell::get);
        div()
            .id(SharedString::from(format!("tip-{}", text(p, "key"))))
            .absolute()
            .inset_0()
            .on_any_mouse_down(|_, _, _| TIP_PRESSES.with(|n| n.set(n.get() + 1)))
            .when(!tip.is_empty(), |d| {
                d.child(canvas(move |bounds, _, _| seen.set(Some(bounds)), |_, _, _, _| {}).absolute().inset_0()).tooltip(move |window, cx| {
                    // A menu is open elsewhere (this element's own context
                    // menu, say): the label would cover it. The element's
                    // own place decides, not only the pointer: a label that
                    // was waiting when a right-click opened a menu at the
                    // pointer stays hidden.
                    let at = here.get().map(|b| b.center()).unwrap_or_else(|| window.mouse_position());
                    let covered = crate::ui::webview::outside_menu(at) || crate::ui::webview::outside_menu(window.mouse_position());
                    if covered || crate::ui::webview::cover_gen() != covers || TIP_PRESSES.with(std::cell::Cell::get) != presses {
                        return cx.new(|_| NoTip).into();
                    }
                    let tip = tip.clone();
                    gpui_kit::component::tooltip::Tooltip::element(move |_, _| div().debug_selector(|| "jsui-tooltip".into()).child(tip.clone())).build(window, cx)
                })
            })
            .into_any_element()
    });
    // A text field (a Rust input) the script places: `jsui/field.rs`.
    bridge::native(cx, "field", |p, _, window, cx| super::field::field(p, window, cx));
    // Swallows the mouse over its parent (Rust's `occlude`); kit.js `shield`.
    bridge::native(cx, "shield", |_, _, _, _| div().absolute().inset_0().occlude().into_any_element());
    // Its parent floats over the page: web views under it make room.
    bridge::native(cx, "float_marker", |_, _, _, _| crate::ui::webview::float_marker().into_any_element());
    // A modal is on screen: web views hide while it is.
    bridge::native(cx, "cover", |_, _, _, _| {
        crate::ui::webview::note_cover();
        Empty.into_any_element()
    });
    // Its children in a layer over the window (menus, pickers; kit.js
    // `float`, `floatMenu`): just under what precedes it in a column, just
    // over it with `up`, or at `{ x, y }` in the window (a right-click).
    // `priority` orders layers (2; a picker over a dialog's menu takes 3).
    bridge::native(cx, "float", |p, children, _, _| {
        // Web views under the layer make room for it.
        crate::ui::webview::note_cover();
        let priority = opt(p, "priority").unwrap_or(2.) as usize;
        let place = anchored().snap_to_window_with_margin(px(8.));
        // Where it is: hover labels outside it wait until it closes.
        let body = div().relative().children(children).child(canvas(|bounds, _, _| crate::ui::webview::note_menu(bounds), |_, _, _, _| {}).absolute().inset_0());
        match (opt(p, "x"), opt(p, "y")) {
            (Some(x), Some(y)) => deferred(place.position(point(px(x), px(y))).child(body)).with_priority(priority).into_any_element(),
            // A zero-height line in the column places it.
            _ if flag(p, "up") => div().w_full().h_0().child(deferred(place.anchor(Anchor::BottomLeft).child(body)).with_priority(priority)).into_any_element(),
            _ => div().w_full().h_0().child(deferred(place.child(body)).with_priority(priority)).into_any_element(),
        }
    });
    // Its children over the whole window, sized as it (dialogs; kit.js
    // `layer`, `dialog`). `priority` 3 (over menus), or as given.
    bridge::native(cx, "layer", |p, children, window, _| {
        crate::ui::webview::note_cover();
        let size = window.viewport_size();
        let priority = opt(p, "priority").unwrap_or(3.) as usize;
        deferred(anchored().position(point(px(0.), px(0.))).child(div().w(size.width).h(size.height).children(children))).with_priority(priority).into_any_element()
    });
    // Three working dots (they loop; still with reduced motion), with a
    // label after them when given: `{ label }` (kit.js `dots`).
    bridge::native(cx, "dots", |p, _, _, cx| {
        let label = text(p, "label");
        if label.is_empty() { crate::ui::working_dots(cx).into_any_element() } else { crate::ui::busy(label, cx).into_any_element() }
    });
}
