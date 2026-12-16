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
use super::diffview::{self, DiffOpts, Laid, LineClick, Notes};
use crate::agents::natives::{num, text};
use crate::jsui::bridge;
use cosmo_core::git::DiffLine;
use gpui_kit::component::scroll::ScrollableElement as _;
use gpui_kit::*;
use gpui_shell::HostValue;
use std::collections::HashMap;
use std::rc::Rc;

/// The selected file's diff as `ch_diff` draws it: its rows laid out, its
/// review notes and the AI marks of its lines. Made again only when the
/// diff, the notes, the attribution, the options or the selected file
/// change, not on every draw (each was a pass over the whole diff, and the
/// diff shows the whole file unless Collapse is on), and shared with the
/// list, which builds the rows on screen from it.
pub(super) struct DrawnDiff {
    key: (u64, u64, DiffOpts, Option<String>),
    pub lines: Rc<[DiffLine]>,
    pub notes: Rc<[(u32, String, bool)]>,
    pub ai: Rc<[Option<String>]>,
    pub laid: Laid,
}

impl ChangesPanel {
    /// The diff as drawn now (see [`DrawnDiff`]). Made again, the list
    /// starts over: at the top for another file, where it was for the same
    /// file (an agent's edit reloads its diff).
    pub(super) fn drawn_diff(&mut self) -> Rc<DrawnDiff> {
        let key = (self.notes_rev, self.ai_rev, self.opts, self.selected.clone());
        // `lines` holds the diff it was made from, so the same address is
        // the same diff.
        if let Some(d) = self.drawn.as_ref().filter(|d| d.key == key && Rc::ptr_eq(&d.lines, &self.diff)) {
            return d.clone();
        }
        let notes: Rc<[(u32, String, bool)]> = self.note_rows().into();
        let ai: Rc<[Option<String>]> = self.ai_marks().into();
        let laid = diffview::lay_out(&self.diff, self.opts.split, &notes);
        let same_file = self.drawn.as_ref().is_some_and(|d| d.key.3 == key.3);
        let top = self.diff_list.logical_scroll_top();
        self.diff_list.reset(laid.rows.len());
        if same_file {
            self.diff_list.scroll_to(top);
        }
        let d = Rc::new(DrawnDiff { key, lines: self.diff.clone(), notes, ai, laid });
        self.drawn = Some(d.clone());
        d
    }
}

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
        let which = text(p, "which");
        let this = view.read(cx);
        match which.as_str() {
            "image" => {
                return match &this.image {
                    Some(pair) => diffview::image_diff(pair, this.image_mode, this.image_amount, cx),
                    None => div().into_any_element(),
                };
            }
            "pr" => return div().pt(px(8.)).children(diffview::render(&this.pr.file_diff, this.opts, None, cx)).into_any_element(),
            "pr_side" => return div().id("pr-file-diff").flex_1().min_w_0().h_full().overflow_y_scrollbar().py(px(8.)).children(diffview::render(&this.pr.file_diff, this.opts, None, cx)).into_any_element(),
            _ => {}
        }
        let (opts, label, rows) = (this.opts, this.selected.clone(), this.diff_list.clone());
        let d = view.update(cx, |this, _| this.drawn_diff());
        let me = view.downgrade();
        // Only the rows on screen are built (a list), each from the diff as
        // laid out once (see `DrawnDiff`).
        let lines = list(rows, move |ix, _, cx| {
            let Some(&r) = d.laid.rows.get(ix) else { return div().into_any_element() };
            let me = me.clone();
            let on_line = move |line: u32, text: String| -> LineClick {
                let me = me.clone();
                Box::new(move |_: &ClickEvent, window: &mut Window, cx: &mut App| {
                    let _ = me.update(cx, |this, cx| this.start_note(line, text.clone(), window, cx));
                })
            };
            let hooks = Notes { notes: &d.notes, on_line: Some(&on_line), ai: &d.ai };
            // Full width: a tinted line reaches the edge.
            div().w_full().child(diffview::draw_row(r, &d.lines, opts, Some(&hooks), cx)).into_any_element()
        })
        .flex_1()
        .min_h_0()
        .py(px(8.));
        // Right-click on selected lines: Cosmo's menu (Copy, Send to Agent / Crew).
        div()
            .id("ch-diff")
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .on_mouse_down(MouseButton::Right, move |ev, window, cx| crate::ui::context_menu::selection_menu(ev.position, label.clone(), window, cx))
            .child(lines)
            .into_any_element()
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
