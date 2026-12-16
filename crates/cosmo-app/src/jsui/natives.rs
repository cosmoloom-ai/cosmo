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
    /// The menus drawn with an Escape (`menu_esc`); a menu's entry lives
    /// while the menu is drawn.
    static ESC_MENUS: std::cell::RefCell<Vec<WeakEntity<EscMenu>>> = const { std::cell::RefCell::new(Vec::new()) };
    /// Counts the open menus' paints: the last painted is the topmost.
    static ESC_PAINTS: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

/// An open menu that Escape closes (kit.js `escapes`): which surface drew
/// it, its index in that surface's `escMenus`, its window, and when it was
/// last painted. Element state of the `menu_esc` native, so it is released
/// with the first frame that no longer draws the menu.
struct EscMenu {
    sid: u64,
    n: u64,
    window: AnyWindowHandle,
    painted: u64,
}

/// Escape closes the topmost open menu of the window it is pressed in,
/// wherever the keyboard is: a page's menus open while the focus stays at
/// the app root, so no key handler of the menu's own would hear it. Runs
/// before the key reaches the focused element; with no menu open, Escape
/// goes on as before (dialogs, the composer, terminals).
fn close_menu_on_escape(cx: &mut App) {
    cx.intercept_keystrokes(|ev, window, cx| {
        let k = &ev.keystroke;
        if k.key != "escape" || k.modifiers.modified() {
            return;
        }
        let here = window.window_handle();
        let top = ESC_MENUS.with(|l| {
            let mut l = l.borrow_mut();
            l.retain(|m| m.upgrade().is_some());
            l.iter().filter_map(WeakEntity::upgrade).map(|m| m.read(cx)).filter(|m| m.window == here).max_by_key(|m| m.painted).map(|m| (m.sid, m.n))
        });
        if let Some((sid, n)) = top {
            bridge::post(cx, sid, super::values::to_host(&serde_json::json!({ "kind": "menu_escape", "n": n })));
            cx.stop_propagation();
        }
    })
    .detach();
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
    close_menu_on_escape(cx);
    // A menu Escape closes (kit.js `escapes`): `{ sid, n }`, the surface
    // that drew it and the menu's index in its last render.
    bridge::native(cx, "menu_esc", |p, _, window, cx| {
        let int = |k: &str| p.get(k).and_then(|v| v.as_number()).unwrap_or(0.) as u64;
        let (sid, n) = (int("sid"), int("n"));
        let here = window.window_handle();
        let menu = window.use_keyed_state(SharedString::from(format!("menu-esc-{sid}-{n}")), cx, move |_, _| EscMenu { sid, n, window: here, painted: 0 });
        menu.update(cx, |m, _| (m.sid, m.n) = (sid, n));
        let id = menu.entity_id();
        ESC_MENUS.with(|l| {
            let mut l = l.borrow_mut();
            if !l.iter().any(|m| m.entity_id() == id) {
                // Menus no longer drawn go first: Escape alone pruned them,
                // and a menu closed by a click is never followed by one.
                l.retain(|m| m.upgrade().is_some());
                l.push(menu.downgrade());
            }
        });
        let weak = menu.downgrade();
        canvas(
            |_, _, _| {},
            move |_, _, _, cx| {
                let at = ESC_PAINTS.with(|c| {
                    c.set(c.get() + 1);
                    c.get()
                });
                let _ = weak.update(cx, |m, _| m.painted = at);
            },
        )
        .absolute()
        .size_0()
        .into_any_element()
    });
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
                    let el = here.get();
                    let view = gpui_kit::component::tooltip::Tooltip::element(move |_, _| div().debug_selector(|| "jsui-tooltip".into()).child(tip.clone())).build(window, cx);
                    crate::ui::webview::clear_tip(view, el, window, cx)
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
        let body = div().relative().children(children).child(canvas(|bounds, _, _| crate::ui::webview::note_menu(bounds), |_, _, _, _| {}).absolute().inset_0()).into_any_element();
        match (opt(p, "x"), opt(p, "y")) {
            // At a point (a right-click): under it, or over it when only that fits.
            (Some(x), Some(y)) => deferred(DropMenu { body, at: Some(point(px(x), px(y))), above: px(0.) }).with_priority(priority).into_any_element(),
            // A zero-height line in the column places it.
            _ if flag(p, "up") => div().w_full().h_0().child(deferred(place.anchor(Anchor::BottomLeft).child(body)).with_priority(priority)).into_any_element(),
            // Under its trigger, or over it (`above`: the trigger's height)
            // when it does not fit under it and does over it.
            _ => div().w_full().h_0().child(deferred(DropMenu { body, at: None, above: px(num(p, "above", 32.)) }).with_priority(priority)).into_any_element(),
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

/// A menu under the line it is drawn at (or under a point), kept inside the
/// window: when it does not fit below and fits above its trigger (`above`
/// px over the line, and a 4 px gap), it opens upwards; when it fits on
/// neither side it takes the side with more room and moves into the window.
/// (`anchored`'s snapping moved a long menu over its own trigger.)
struct DropMenu {
    body: AnyElement,
    at: Option<Point<Pixels>>,
    above: Pixels,
}

impl Element for DropMenu {
    type RequestLayoutState = LayoutId;
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, window: &mut Window, cx: &mut App) -> (LayoutId, LayoutId) {
        let child = self.body.request_layout(window, cx);
        let style = Style { position: Position::Absolute, display: Display::Flex, ..Style::default() };
        (window.request_layout(style, [child], cx), child)
    }

    fn prepaint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, bounds: Bounds<Pixels>, child: &mut LayoutId, window: &mut Window, cx: &mut App) {
        let size = window.layout_bounds(*child).size;
        let view = window.viewport_size();
        let margin = px(8.);
        let origin = self.at.unwrap_or(bounds.origin);
        let x = drop_axis(origin.x, size.width, view.width, margin, None);
        let y = drop_axis(origin.y, size.height, view.height, margin, Some(origin.y - self.above - px(4.)));
        let offset = point(x - bounds.origin.x, y - bounds.origin.y);
        window.with_element_offset(point(offset.x.round(), offset.y.round()), |window| self.body.prepaint(window, cx));
    }

    fn paint(&mut self, _: Option<&GlobalElementId>, _: Option<&InspectorElementId>, _: Bounds<Pixels>, _: &mut LayoutId, _: &mut (), window: &mut Window, cx: &mut App) {
        self.body.paint(window, cx);
    }
}

/// Where a box of `len` starts along one axis of a window `room` long: at
/// `from` when it fits; else ending at `back` (the other side of the
/// trigger) when given and it fits there; else on the side with more room,
/// moved inside the window.
fn drop_axis(from: Pixels, len: Pixels, room: Pixels, margin: Pixels, back: Option<Pixels>) -> Pixels {
    if from + len <= room - margin {
        return from;
    }
    let Some(back) = back else { return (room - margin - len).max(margin) };
    if back - len >= margin {
        return back - len;
    }
    if back - margin > room - margin - from { margin } else { (room - margin - len).max(margin) }
}

#[cfg(test)]
mod tests {
    use super::drop_axis;
    use gpui_kit::px;

    #[test]
    fn a_menu_without_room_below_opens_over_its_trigger() {
        let m = px(8.);
        // Fits under the trigger: stays there.
        assert_eq!(drop_axis(px(100.), px(200.), px(680.), m, Some(px(64.))), px(100.));
        // No room under it, room over the trigger: ends 4 px over it.
        assert_eq!(drop_axis(px(600.), px(360.), px(680.), m, Some(px(564.))), px(204.));
        // Room on neither side: the larger side, inside the window.
        assert_eq!(drop_axis(px(400.), px(600.), px(680.), m, Some(px(364.))), px(8.));
        assert_eq!(drop_axis(px(200.), px(600.), px(680.), m, Some(px(164.))), px(72.));
        // Across: moved inside the window.
        assert_eq!(drop_axis(px(900.), px(220.), px(1000.), m, None), px(772.));
    }
}
