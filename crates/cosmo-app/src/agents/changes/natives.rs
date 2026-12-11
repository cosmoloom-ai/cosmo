//! What the Changes script places but Rust draws:
//!
//! * `ch_diff` — the selected file's diff (`which: "main"`: unified or
//!   split with the viewer's options, review notes under their lines, a
//!   click on a line number leaves a note, AI marks in the gutter, F7
//!   scrolls between changes) or its image comparison (`"image"`); a pull
//!   request file's diff (`"pr"` inside the page, `"pr_side"` beside it);
//! * `ch_keys` — the diff column: a press takes the keyboard, F7 /
//!   Shift+F7 move between changes, Ctrl+Shift+A writes a review note.

use super::ChangesPanel;
use super::diffview::{self, LineClick, Notes};
use crate::agents::natives::{num, text};
use crate::jsui::bridge;
use gpui_kit::component::scroll::ScrollableElement as _;
use gpui_kit::*;
use gpui_shell::HostValue;
use std::collections::HashMap;

/// The Changes panels alive now, by the number their script knows them by.
#[derive(Default)]
struct Panels(HashMap<u64, WeakEntity<ChangesPanel>>);

impl Global for Panels {}

pub(super) fn add_panel(cx: &mut App, p: u64, me: WeakEntity<ChangesPanel>) {
    let all = &mut cx.default_global::<Panels>().0;
    all.retain(|_, w| w.upgrade().is_some());
    all.insert(p, me);
}

fn panel(cx: &App, p: &HostValue) -> Option<Entity<ChangesPanel>> {
    let id = num(p, "p")? as u64;
    cx.try_global::<Panels>()?.0.get(&id)?.upgrade()
}

pub(super) fn register(cx: &mut App) {
    if cx.has_global::<Panels>() {
        return;
    }
    cx.set_global(Panels::default());

    bridge::native(cx, "ch_diff", |p, _, _, cx| {
        let Some(view) = panel(cx, p) else { return div().into_any_element() };
        let me = view.downgrade();
        let this = view.read(cx);
        match text(p, "which").as_str() {
            "image" => match &this.image {
                Some(pair) => diffview::image_diff(pair, this.image_mode, this.image_amount, cx),
                None => div().into_any_element(),
            },
            "pr" => div().pt(px(8.)).children(diffview::render(&this.pr.file_diff, this.opts, None, cx).rows).into_any_element(),
            "pr_side" => div().id("pr-file-diff").flex_1().min_w_0().h_full().overflow_y_scrollbar().py(px(8.)).children(diffview::render(&this.pr.file_diff, this.opts, None, cx).rows).into_any_element(),
            _ => {
                let rows = this.note_rows();
                let on_line = |line: u32, text: String| -> LineClick {
                    let me = me.clone();
                    Box::new(move |_: &ClickEvent, window: &mut Window, cx: &mut App| {
                        let _ = me.update(cx, |this, cx| this.start_note(line, text.clone(), window, cx));
                    })
                };
                let marks = this.ai_marks();
                let hooks = Notes { notes: &rows, on_line: Some(&on_line), ai: &marks };
                let r = diffview::render(&this.diff, this.opts, Some(&hooks), cx);
                // Right-click on selected lines: Cosmo's menu (Copy, Send to Agent / Crew).
                let label = this.selected.clone();
                div()
                    .id("ch-diff")
                    .flex_1()
                    .min_h_0()
                    .overflow_y_scroll()
                    .track_scroll(&this.diff_scroll)
                    .py(px(8.))
                    .on_mouse_down(MouseButton::Right, move |ev, window, cx| crate::ui::context_menu::selection_menu(ev.position, label.clone(), window, cx))
                    .children(r.rows)
                    .into_any_element()
            }
        }
    });

    bridge::native(cx, "ch_keys", |p, children, _, cx| {
        let Some(view) = panel(cx, p) else { return div().children(children).into_any_element() };
        let focus = view.read(cx).focus.clone();
        let (m1, f1) = (view.downgrade(), focus.clone());
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .track_focus(&focus)
            .on_mouse_down(MouseButton::Left, move |_, window, cx| window.focus(&f1, cx))
            .on_key_down(move |ev: &KeyDownEvent, window, cx| {
                let k = &ev.keystroke;
                if k.key == "f7" {
                    let _ = m1.update(cx, |this, cx| this.jump_change(k.modifiers.shift, cx));
                    cx.stop_propagation();
                } else if k.key == "a" && k.modifiers.shift && (k.modifiers.control || k.modifiers.platform) {
                    // Add Review Note.
                    let _ = m1.update(cx, |this, cx| this.note_at_change(window, cx));
                    cx.stop_propagation();
                }
            })
            .children(children)
            .into_any_element()
    });
}
