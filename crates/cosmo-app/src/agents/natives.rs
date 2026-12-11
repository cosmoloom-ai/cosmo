//! What the session and Changes scripts place but Rust draws:
//!
//! * `ses_view` — a Rust view the session owns: the agent's terminal, the
//!   code viewer, the Changes panel (painting and keys unchanged);
//! * `ses_composer` — the message box: the composer's text area with its
//!   keys (Enter sends or picks, Shift+Enter a new line, Ctrl+Enter steers,
//!   Shift+Tab the access mode, Up / Down recall and the picker, Tab picks,
//!   Escape closes) and Ctrl+V of images and files;
//! * `ses_keys` — the chat column: its keyboard (Y / N, number keys, Esc
//!   interrupts, Ctrl+F) under the `Chat` key context; `ses_focus` — the
//!   conversation, a press in it takes that keyboard;
//! * `sel_text` — text the mouse selects (one run of the window's text
//!   selection), with find matches and `code` spans tinted;
//! * `ses_scroll` — a scrolling box with a scrollbar the app can move to a
//!   child (the picker's chosen row, a conflict);
//! * `ses_float` (a menu over the window: under or over what precedes it,
//!   or at a point), `ses_layer` (a full-window layer);
//! * `ses_dots` (working dots), `ses_ring` (the context ring), `ses_img` (a
//!   picture from a file), `ses_diagram` (a drawn Mermaid block), `ses_diff`
//!   (a chat diff card's lines), `annotate_canvas` (the picture being
//!   annotated, its pins and boxes, and the mouse that places them).

use super::AgentsView;
use super::chat::{ComposerDown, ComposerEnter, ComposerEscape, ComposerTab, ComposerUp, CycleAccess, FindInChat};
use crate::jsui::bridge;
use crate::theme::{alpha, pal};
use crate::ui::*;
use cosmo_core::git::{DiffLine, LineKind};
use gpui_kit::component::input::Textarea;
use gpui_kit::component::scroll::ScrollableElement as _;
use gpui_kit::*;
use gpui_shell::HostValue;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

pub(crate) fn num(p: &HostValue, key: &str) -> Option<f32> {
    p.get(key).and_then(|v| v.as_number()).map(|n| n as f32)
}

pub(crate) fn text(p: &HostValue, key: &str) -> String {
    p.get(key).and_then(|v| v.as_str()).unwrap_or_default().to_string()
}

pub(crate) fn flag(p: &HostValue, key: &str) -> bool {
    p.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
}

/// The session views alive now, by the number their script knows them by.
#[derive(Default)]
struct Sessions(HashMap<u64, WeakEntity<AgentsView>>);

impl Global for Sessions {}

static NEXT: AtomicU64 = AtomicU64::new(1);

/// A number for a new session view (or Changes panel) and its script.
pub(crate) fn next_id() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}

pub(super) fn add_session(cx: &mut App, v: u64, me: WeakEntity<AgentsView>) {
    let all = &mut cx.default_global::<Sessions>().0;
    all.retain(|_, w| w.upgrade().is_some());
    all.insert(v, me);
}

fn session(cx: &App, p: &HostValue) -> Option<Entity<AgentsView>> {
    let v = num(p, "v")? as u64;
    cx.try_global::<Sessions>()?.0.get(&v)?.upgrade()
}

/// Scroll positions of `ses_scroll` boxes, by key, and the last move asked.
#[derive(Default)]
struct Scrolls(HashMap<String, (ScrollHandle, f64)>);

impl Global for Scrolls {}

/// The find-match tint and the inline-code tint of chat text.
fn find_ranges(text: &str, needle: &str) -> Vec<std::ops::Range<usize>> {
    if needle.is_empty() {
        return vec![];
    }
    let lower = text.to_lowercase();
    if lower.len() != text.len() {
        return vec![];
    }
    lower.match_indices(needle).map(|(i, m)| i..i + m.len()).collect()
}

/// `text` with backticks taken out, the `code` spans tinted, and find
/// matches (which win over code tints).
fn selectable_text(id: SharedString, text: &str, needle: &str, code: bool, cx: &App) -> AnyElement {
    let p = pal(cx);
    let mark = HighlightStyle { background_color: Some(alpha(p.st_wait, 0.45)), ..Default::default() };
    if !code {
        let hl = find_ranges(text, needle).into_iter().map(|r| (r, mark)).collect::<Vec<_>>();
        return selectable(id, text.to_string(), cx).highlights(hl).into_any_element();
    }
    let mut out = String::new();
    let mut highlights = Vec::new();
    let mut in_code = false;
    for (i, part) in text.split('`').enumerate() {
        if i > 0 {
            in_code = !in_code;
        }
        let start = out.len();
        out.push_str(part);
        if in_code && !part.is_empty() {
            highlights.push((start..out.len(), HighlightStyle { background_color: Some(p.bubble), color: Some(p.fg), ..Default::default() }));
        }
    }
    let marks = find_ranges(&out, needle);
    if !marks.is_empty() {
        highlights.retain(|(r, _)| !marks.iter().any(|m| m.start < r.end && r.start < m.end));
        highlights.extend(marks.into_iter().map(|r| (r, mark)));
        highlights.sort_by_key(|(r, _)| r.start);
    }
    selectable(id, out, cx).highlights(highlights).into_any_element()
}

/// Three accent dots that loop (the working row, busy labels).
fn dots(p: &HostValue, cx: &App) -> AnyElement {
    let label = text(p, "label");
    if label.is_empty() { working_dots(cx).into_any_element() } else { busy(label, cx).into_any_element() }
}

/// The context ring: how much of the window the conversation uses.
fn ring(f: f32, cx: &App) -> AnyElement {
    let p = pal(cx);
    let color = if f >= 0.9 { p.st_err } else if f >= 0.75 { p.st_wait } else { p.accent };
    let track = alpha(p.fg4, 0.35);
    canvas(
        |_, _, _| {},
        move |bounds, _, window, _| {
            let c = bounds.center();
            let r = bounds.size.width.min(bounds.size.height) / 2. - px(1.5);
            let arc = |from: f32, to: f32, color: Hsla, window: &mut Window| {
                let steps = ((to - from) * 48.).ceil().max(1.) as usize;
                let mut pb = PathBuilder::stroke(px(2.));
                for k in 0..=steps {
                    let a = (from + (to - from) * k as f32 / steps as f32) * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
                    let pt = point(c.x + r * a.cos(), c.y + r * a.sin());
                    if k == 0 {
                        pb.move_to(pt);
                    } else {
                        pb.line_to(pt);
                    }
                }
                if let Ok(path) = pb.build() {
                    window.paint_path(path, color);
                }
            };
            arc(0., 1., track, window);
            if f > 0. {
                arc(0., f.max(0.02), color, window);
            }
        },
    )
    .size(px(14.))
    .into_any_element()
}

/// A chat diff card's lines: `[kind, number, text]` each (`kind`: `+`, `-`,
/// `@` for a hunk header, ` ` for context).
fn chat_diff(p: &HostValue, cx: &App) -> AnyElement {
    let lines: Vec<DiffLine> = p
        .get("lines")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|l| {
                    let l = l.as_array()?;
                    let kind = match l.first()?.as_str()? {
                        "+" => LineKind::Added,
                        "-" => LineKind::Removed,
                        "@" => LineKind::Hunk,
                        _ => LineKind::Context,
                    };
                    let no = l.get(1).and_then(|n| n.as_number()).map(|n| n as u32);
                    let text = l.get(2).and_then(|t| t.as_str()).unwrap_or_default().to_string();
                    Some(DiffLine { kind, old_no: None, new_no: no, text })
                })
                .collect()
        })
        .unwrap_or_default();
    div().py(px(4.)).children(super::chat::diff_rows(&lines, cx)).into_any_element()
}

pub(super) fn register(cx: &mut App) {
    if cx.has_global::<Sessions>() {
        return;
    }
    cx.set_global(Sessions::default());
    cx.set_global(Scrolls::default());

    bridge::native(cx, "ses_view", |p, _, _, cx| {
        let Some(view) = session(cx, p) else { return div().into_any_element() };
        let run = text(p, "run");
        let el: Option<AnyElement> = {
            let v = view.read(cx);
            match text(p, "view").as_str() {
                "terminal" => v.terminals.get(&run).map(|t| t.clone().into_any_element()),
                "code" => v.code.clone().map(|c| c.into_any_element()),
                "changes" => Some(v.changes.clone().into_any_element()),
                _ => None,
            }
        };
        match el {
            // The Changes panel beside the session keeps its own width.
            Some(el) if text(p, "view") == "changes" => div().h_full().flex_none().flex().child(el).into_any_element(),
            Some(el) => div().size_full().min_w_0().min_h_0().flex().child(el).into_any_element(),
            None => div().into_any_element(),
        }
    });

    bridge::native(cx, "ses_composer", |p, _, _, cx| {
        let Some(view) = session(cx, p) else { return div().into_any_element() };
        let fs = num(p, "fs").unwrap_or(13.);
        let (composer, run) = {
            let v = view.read(cx);
            (v.composer.clone(), v.run(cx))
        };
        let me = view.downgrade();
        let (m1, m2, m3, m4, m5, m6, m7) = (me.clone(), me.clone(), me.clone(), me.clone(), me.clone(), me.clone(), me.clone());
        let access = run.map(|r| (r.id.clone(), r.permission, r.agent));
        hit("composer")
            .min_h(px(fs + 27.))
            .child(Textarea::new(&composer).appearance(false).text_size(px(fs)).line_height(px(fs + 7.)).on_paste(move |item, window, cx| m1.update(cx, |this, cx| this.paste_into_composer(item, window, cx)).unwrap_or(false)))
            .on_action(move |_: &ComposerUp, window, cx| {
                if !m2.update(cx, |this, cx| this.composer_arrow(true, window, cx)).unwrap_or(false) {
                    cx.propagate();
                }
            })
            .on_action(move |_: &ComposerDown, window, cx| {
                if !m3.update(cx, |this, cx| this.composer_arrow(false, window, cx)).unwrap_or(false) {
                    cx.propagate();
                }
            })
            .on_action(move |_: &ComposerTab, window, cx| {
                let picked = m4.update(cx, |this, cx| {
                    let open = this.picker.is_some();
                    if open {
                        this.pick(None, window, cx);
                    }
                    open
                });
                if !picked.unwrap_or(false) {
                    cx.propagate();
                }
            })
            // Enter: the picker's row, or the field's own Enter (it sends).
            .on_action(move |_: &ComposerEnter, window, cx| {
                let picked = m5.update(cx, |this, cx| {
                    let open = this.picker.is_some();
                    if open {
                        this.pick(None, window, cx);
                    }
                    open
                });
                if !picked.unwrap_or(false) {
                    cx.propagate();
                }
            })
            .on_action(move |_: &ComposerEscape, window, cx| {
                if !m6.update(cx, |this, cx| this.composer_escape(window, cx)).unwrap_or(false) {
                    cx.propagate();
                }
            })
            // Shift+Tab cycles the access mode, as in the agent's own
            // terminal; an agent without a cycle leaves the key to the field.
            .on_action(move |_: &CycleAccess, _, cx| {
                let Some((id, current, agent)) = access.clone() else { return cx.propagate() };
                match super::chat::next_access(agent, current) {
                    Some(next) => {
                        let _ = m7.update(cx, |this, cx| this.change_session(&id, super::chat::SessionChange::Access(next), cx));
                    }
                    None => cx.propagate(),
                }
            })
            .into_any_element()
    });

    bridge::native(cx, "ses_keys", |p, children, _, cx| {
        let Some(view) = session(cx, p) else { return div().children(children).into_any_element() };
        let focus = view.read(cx).focus.clone();
        let (m1, m2) = (view.downgrade(), view.downgrade());
        div()
            .id("chat")
            .relative()
            .flex()
            .flex_col()
            .flex_1()
            .size_full()
            .min_w_0()
            .track_focus(&focus)
            .key_context("Chat")
            .on_key_down(move |ev: &KeyDownEvent, _, cx| {
                let _ = m1.update(cx, |this, cx| {
                    if let Some(r) = this.run(cx) {
                        this.chat_key(&r, ev, cx);
                    }
                });
            })
            .on_action(move |_: &FindInChat, window, cx| {
                let _ = m2.update(cx, |this, cx| this.open_find(window, cx));
            })
            .children(children)
            .into_any_element()
    });

    bridge::native(cx, "ses_focus", |p, children, _, cx| {
        let Some(view) = session(cx, p) else { return div().children(children).into_any_element() };
        let focus = view.read(cx).focus.clone();
        // A press in the conversation takes the keyboard (Y / N / Esc); not
        // on the whole column, or a press in the composer would lose the
        // focus its field just took.
        div()
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .relative()
            .on_mouse_down(MouseButton::Left, move |_, window, cx| window.focus(&focus, cx))
            .children(children)
            .into_any_element()
    });

    bridge::native(cx, "sel_text", |p, _, _, cx| {
        let id = SharedString::from(text(p, "id"));
        selectable_text(id, &text(p, "text"), &text(p, "needle"), flag(p, "code"), cx)
    });

    bridge::native(cx, "ses_scroll", |p, children, _, cx| {
        let key = text(p, "key");
        let to = p.get("to").and_then(|v| v.as_array()).and_then(|a| Some((a.first()?.as_number()?, a.get(1)?.as_number()?)));
        let handle = {
            let all = &mut cx.global_mut::<Scrolls>().0;
            let entry = all.entry(key.clone()).or_insert_with(|| (ScrollHandle::new(), 0.));
            if let Some((n, ix)) = to
                && n != entry.1
            {
                entry.1 = n;
                entry.0.scroll_to_item(ix.max(0.) as usize);
            }
            entry.0.clone()
        };
        let mut d = div().id(SharedString::from(key)).flex().flex_col().overflow_y_scroll().track_scroll(&handle);
        if let Some(h) = num(p, "max_h") {
            d = d.max_h(px(h));
        }
        if flag(p, "fill") {
            d = d.flex_1().min_h_0();
        }
        if let Some(pad) = num(p, "pad") {
            d = d.p(px(pad));
        }
        if let Some(gap) = num(p, "gap") {
            d = d.gap(px(gap));
        }
        d.children(children).vertical_scrollbar(&handle).into_any_element()
    });

    bridge::native(cx, "ses_float", |p, children, _, _| {
        crate::ui::webview::note_cover();
        let mut place = anchored().snap_to_window_with_margin(px(8.));
        if flag(p, "up") {
            place = place.anchor(Anchor::BottomLeft);
        }
        let body = div().children(children);
        match (num(p, "x"), num(p, "y")) {
            (Some(x), Some(y)) => deferred(place.position(point(px(x), px(y))).child(body)).with_priority(2).into_any_element(),
            _ => div().w_full().h_0().child(deferred(place.child(body)).with_priority(2)).into_any_element(),
        }
    });

    bridge::native(cx, "ses_layer", |_, children, window, _| {
        crate::ui::webview::note_cover();
        let size = window.viewport_size();
        deferred(anchored().position(point(px(0.), px(0.))).child(div().w(size.width).h(size.height).children(children))).with_priority(3).into_any_element()
    });

    bridge::native(cx, "ses_dots", |p, _, _, cx| dots(p, cx));

    // A chat row that just arrived fades in, rising 8 px (once per key).
    bridge::native(cx, "ses_arrive", |p, children, _, _| {
        crate::ui::motion::enter(div().w_full().children(children), SharedString::from(text(p, "key")), 0., 8., crate::ui::motion::BASE).into_any_element()
    });

    bridge::native(cx, "ses_ring", |p, _, _, cx| ring(num(p, "f").unwrap_or(0.), cx));

    bridge::native(cx, "ses_img", |p, _, _, _| {
        let path = std::path::PathBuf::from(text(p, "path"));
        let fit = match text(p, "fit").as_str() {
            "contain" => ObjectFit::Contain,
            "scale_down" => ObjectFit::ScaleDown,
            _ => ObjectFit::Cover,
        };
        let size = num(p, "size").unwrap_or(40.);
        img(path).size(px(size)).rounded(px(num(p, "radius").unwrap_or(0.))).object_fit(fit).flex_none().into_any_element()
    });

    bridge::native(cx, "ses_diagram", |p, _, _, cx| {
        let Some(view) = session(cx, p) else { return div().into_any_element() };
        let key = text(p, "key");
        let Some((image, (w, _))) = view.read(cx).extras.picture(&key) else { return div().into_any_element() };
        img(image).max_w(px(w as f32)).size_full().object_fit(ObjectFit::ScaleDown).into_any_element()
    });

    bridge::native(cx, "ses_diff", |p, _, _, cx| chat_diff(p, cx));

    bridge::native(cx, "annotate_canvas", |p, _, _, cx| {
        let Some(view) = session(cx, p) else { return div().into_any_element() };
        view.update(cx, |this, cx| this.annotate_canvas(cx))
    });
}
