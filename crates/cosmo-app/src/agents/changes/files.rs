//! The changed files as the Source Control lists them — Merge Changes
//! (conflicts), Staged Changes, Changes, and Committed (since the branch
//! point) — as a list or a folder tree, with per-file Stage / Unstage /
//! Discard, Stage all / Unstage all, and a right-click menu (Copy Path,
//! Copy Relative Path); and the selected file's diff with the viewer's
//! toolbar (previous / next change, compare against a ref, options).

use gpui_kit::component::scroll::ScrollableElement as _;
use super::diffview::{self, ImageMode};
use super::{Ask, ChangesEvent, ChangesPanel, status_color, status_letter};
use crate::theme::pal;
use crate::ui::confirm::{Confirm, confirm_dialog};
use crate::ui::*;
use cosmo_core::git_ops;
use gpui_kit::assets::IconName;
use gpui_kit::*;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Area {
    Conflict,
    Staged,
    Unstaged,
    Committed,
}

#[derive(Clone)]
pub(super) struct Row {
    pub path: String,
    pub letter: char,
    pub added: u32,
    pub removed: u32,
}

/// Folder of a path ("" at the top).
fn dir_of(path: &str) -> &str {
    path.rsplit_once('/').map(|(d, _)| d).unwrap_or("")
}

fn file_of(path: &str) -> &str {
    path.rsplit_once('/').map(|(_, f)| f).unwrap_or(path)
}

impl ChangesPanel {
    /// The sections with their rows (empty sections left out).
    pub(super) fn sections(&self) -> Vec<(Area, Vec<Row>)> {
        let count = |p: &str| self.files.iter().find(|f| f.change.path == p).map(|f| (f.added, f.removed)).unwrap_or((0, 0));
        let mut conflict = Vec::new();
        let mut staged = Vec::new();
        let mut unstaged = Vec::new();
        for c in &self.status {
            let (added, removed) = count(&c.path);
            if git_ops::is_conflict(&c.code) {
                conflict.push(Row { path: c.path.clone(), letter: '!', added, removed });
                continue;
            }
            let b = c.code.as_bytes();
            if git_ops::in_index(c) {
                let l = match b[0] {
                    b'?' => 'A',
                    x => x as char,
                };
                staged.push(Row { path: c.path.clone(), letter: l, added, removed });
            }
            if git_ops::in_worktree(c) {
                let l = match b[1] {
                    b'?' => 'A',
                    x => x as char,
                };
                unstaged.push(Row { path: c.path.clone(), letter: l, added, removed });
            }
        }
        // Committed on the branch (since its point, or the compared ref) and not changed since.
        let committed: Vec<Row> = if self.since.is_some() || self.compare.is_some() {
            self.files.iter().filter(|f| !self.status.iter().any(|c| c.path == f.change.path)).map(|f| Row { path: f.change.path.clone(), letter: status_letter(&f.change), added: f.added, removed: f.removed }).collect()
        } else {
            vec![]
        };
        [(Area::Conflict, conflict), (Area::Staged, staged), (Area::Unstaged, unstaged), (Area::Committed, committed)].into_iter().filter(|(_, v)| !v.is_empty()).collect()
    }

    // ---- writes -------------------------------------------------------------------

    fn stage_paths(&mut self, paths: Vec<String>, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.staging", move |cwd, _| git_ops::stage(cwd, &paths), |_, _, _| {}, window, cx);
    }

    fn unstage_paths(&mut self, paths: Vec<String>, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.unstaging", move |cwd, _| git_ops::unstage(cwd, &paths), |_, _, _| {}, window, cx);
    }

    pub(super) fn stage_all_files(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.staging", |cwd, _| git_ops::stage_all(cwd), |_, _, _| {}, window, cx);
    }

    fn unstage_all_files(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.unstaging", |cwd, _| git_ops::unstage_all(cwd), |_, _, _| {}, window, cx);
    }

    fn discard_path(&mut self, path: String, window: &mut Window, cx: &mut Context<Self>) {
        self.file_step("sc.discarding", move |cwd, _| git_ops::discard(cwd, &path), |this, _, cx| this.toast(t("sc.discarded"), false, cx), window, cx);
    }

    // ---- the list -----------------------------------------------------------------

    pub(super) fn files_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut c = col().p(px(8.)).gap(px(1.));
        let mut n = 0usize;
        for (area, rows) in self.sections() {
            let (label, actions): (String, Vec<AnyElement>) = match area {
                Area::Conflict => (t("sc.merge_changes"), vec![]),
                Area::Staged => (
                    t("sc.staged_changes"),
                    vec![icon_button_sized("sc-unstage-all", IconName::Minus, t("sc.unstage_all"), 22., 13., cx).on_click(cx.listener(|this, _, window, cx| this.unstage_all_files(window, cx))).into_any_element()],
                ),
                Area::Unstaged => (
                    t("sc.changes"),
                    vec![icon_button_sized("sc-stage-all", IconName::Plus, t("sc.stage_all"), 22., 13., cx).on_click(cx.listener(|this, _, window, cx| this.stage_all_files(window, cx))).into_any_element()],
                ),
                Area::Committed => (t("sc.committed"), vec![]),
            };
            c = c.child(
                row()
                    .h(px(26.))
                    .px(px(8.))
                    .gap(px(6.))
                    .child(div().flex_1().child(section_label(format!("{label} \u{b7} {}", rows.len()), cx)))
                    .children(actions),
            );
            let mut last_dir: Option<String> = None;
            for r in rows {
                let dir = dir_of(&r.path).to_string();
                if self.tree && last_dir.as_deref() != Some(dir.as_str()) {
                    if !dir.is_empty() {
                        c = c.child(row().h(px(24.)).px(px(8.)).gap(px(6.)).text_size(px(12.)).text_color(p.fg3).child(ico(IconName::Folder, 13., p.fg4)).child(div().min_w_0().truncate().child(dir.clone())));
                    }
                    last_dir = Some(dir.clone());
                }
                c = c.child(self.file_row(n, area, r, cx));
                n += 1;
            }
        }
        c.into_any_element()
    }

    fn file_row(&self, i: usize, area: Area, r: Row, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let sel = self.selected.as_deref() == Some(r.path.as_str());
        let group = SharedString::from(format!("chf{i}"));
        let (path, path2, path3) = (r.path.clone(), r.path.clone(), r.path.clone());
        let mut actions: Vec<AnyElement> = Vec::new();
        let action = |id: &'static str, icon: IconName, tip: String, cx: &mut Context<Self>| icon_button_sized((id, i), icon, tip, 22., 13., cx).opacity(0.).group_hover(group.clone(), |s| s.opacity(1.));
        match area {
            Area::Staged => {
                let pth = r.path.clone();
                actions.push(action("sc-unstage", IconName::Minus, t("sc.unstage"), cx).on_click(cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.unstage_paths(vec![pth.clone()], window, cx);
                })).into_any_element());
            }
            Area::Unstaged => {
                let (d, s) = (r.path.clone(), r.path.clone());
                actions.push(action("sc-discard", IconName::Undo2, t("sc.discard"), cx).on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.ask = Some(Ask::Discard(d.clone()));
                    cx.notify();
                })).into_any_element());
                actions.push(action("sc-stage", IconName::Plus, t("sc.stage"), cx).on_click(cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.stage_paths(vec![s.clone()], window, cx);
                })).into_any_element());
            }
            Area::Conflict => {
                let s = r.path.clone();
                let review = r.path.clone();
                actions.push(action("sc-review", IconName::GitMerge, t("sc.review_conflicts"), cx).on_click(cx.listener(move |this, _, _, cx| {
                    cx.stop_propagation();
                    this.open_conflicts(Some(review.clone()), cx);
                })).into_any_element());
                actions.push(action("sc-resolved", IconName::Check, t("sc.mark_resolved"), cx).on_click(cx.listener(move |this, _, window, cx| {
                    cx.stop_propagation();
                    this.stage_paths(vec![s.clone()], window, cx);
                })).into_any_element());
            }
            Area::Committed => {}
        }
        let label = if self.tree { div().min_w_0().truncate().pl(px(14.)).text_color(p.fg).child(file_of(&r.path).to_string()) } else { path_label(&r.path, cx) };
        div()
            .id(("ch-file", i))
            .group(group.clone())
            .h(px(28.))
            .px(px(8.))
            .flex()
            .flex_row()
            .items_center()
            .gap(px(8.))
            .rounded(px(6.))
            .cursor_pointer()
            .when(sel, |d| d.bg(p.sel))
            .when(!sel, |d| d.hover(|s| s.bg(p.hover)))
            .child(div().w(px(14.)).flex_none().text_center().font_family(crate::fonts::MONO).text_size(px(11.)).font_weight(FontWeight::SEMIBOLD).text_color(status_color(r.letter, cx)).child(r.letter.to_string()))
            .child(label.flex_1().text_size(px(13.)))
            .children(actions)
            .child(nums(r.added, r.removed, cx))
            .on_click(cx.listener(move |this, ev: &ClickEvent, _, cx| {
                if ev.click_count() > 1 {
                    cx.emit(ChangesEvent::Open(path2.clone()));
                } else {
                    this.select(path.clone(), cx);
                }
            }))
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(move |this, ev: &MouseDownEvent, _, cx| {
                    this.ctx = Some((ev.position, path3.clone()));
                    cx.notify();
                }),
            )
            .into_any_element()
    }

    /// Right-click on a file: Copy Path, Copy Relative Path, Open.
    pub(super) fn ctx_menu(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (at, path) = self.ctx.clone()?;
        let cwd = self.cwd.clone()?;
        let abs = cwd.join(&path).to_string_lossy().to_string();
        let rel = path.clone();
        let open = path.clone();
        let p = pal(cx);
        let items = vec![
            menu_row("sc-copy-path", Some(ico(IconName::Copy, 14., p.fg3).into_any_element()), t("sc.copy_path"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.write_to_clipboard(ClipboardItem::new_string(abs.clone()));
                    this.ctx = None;
                    cx.notify();
                }))
                .into_any_element(),
            menu_row("sc-copy-rel", Some(ico(IconName::Copy, 14., p.fg3).into_any_element()), t("sc.copy_rel_path"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    cx.write_to_clipboard(ClipboardItem::new_string(rel.clone()));
                    this.ctx = None;
                    cx.notify();
                }))
                .into_any_element(),
            menu_sep(cx),
            menu_row("sc-open-file", Some(ico(IconName::FileText, 14., p.fg3).into_any_element()), t("sc.open_file"), None, false, cx)
                .on_click(cx.listener(move |this, _, _, cx| {
                    this.ctx = None;
                    cx.emit(ChangesEvent::Open(open.clone()));
                    cx.notify();
                }))
                .into_any_element(),
        ];
        Some(
            menu_at(at, items, 200., cx.listener(|this, _, _, cx| {
                this.ctx = None;
                cx.notify();
            }), cx)
            .into_any_element(),
        )
    }

    /// The confirmation the panel is asking, if any.
    pub(super) fn ask_view(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let ask = self.ask.as_ref()?;
        let c = match ask {
            Ask::Discard(path) => Confirm { title: t("sc.discard_title"), body: tf("sc.discard_body", &[("path", path)]), action: t("sc.discard"), danger: true },
            Ask::AmendPushed => Confirm { title: t("sc.amend_title"), body: t("sc.amend_pushed_body"), action: t("sc.amend"), danger: true },
            Ask::ClosePr(n) => Confirm { title: tf("pr.close_title", &[("n", &n.to_string())]), body: t("pr.close_body"), action: t("pr.close"), danger: true },
        };
        let cancel = cx.listener(|this, _, _, cx| {
            this.ask = None;
            cx.notify();
        });
        let ok = cx.listener(|this, _, window, cx| {
            match this.ask.take() {
                Some(Ask::Discard(path)) => this.discard_path(path, window, cx),
                Some(Ask::AmendPushed) => this.amend(true, window, cx),
                Some(Ask::ClosePr(n)) => this.pr_close(n, cx),
                None => {}
            }
            cx.notify();
        });
        Some(confirm_dialog(c, cancel, ok, window, cx).into_any_element())
    }

    // ---- the diff -----------------------------------------------------------------

    /// Next (or previous) change (F7 / Shift+F7).
    fn jump_change(&mut self, back: bool, cx: &mut Context<Self>) {
        let rows = self.note_rows();
        let starts = diffview::render(&self.diff, self.opts, Some(&diffview::Notes { notes: &rows, on_line: None, ai: &[] }), cx).changes;
        if starts.is_empty() {
            return;
        }
        let n = starts.len();
        self.change_ix = if back { (self.change_ix + n - 1) % n } else { (self.change_ix + 1) % n };
        self.diff_scroll.scroll_to_item(starts[self.change_ix]);
        cx.notify();
    }

    fn set_opts(&mut self, f: impl FnOnce(&mut diffview::DiffOpts), cx: &mut Context<Self>) {
        let before = self.opts.context();
        f(&mut self.opts);
        self.opts.save();
        self.diff_menu = false;
        if self.opts.context() != before {
            self.reselect(cx);
        }
        cx.notify();
    }

    fn set_compare(&mut self, r: Option<String>, cx: &mut Context<Self>) {
        self.compare = r;
        self.compare_menu = false;
        self.selected = None;
        self.reload(cx);
        cx.notify();
    }

    fn open_compare_menu(&mut self, cx: &mut Context<Self>) {
        self.compare_menu = !self.compare_menu;
        self.diff_menu = false;
        if self.compare_menu
            && let Some(cwd) = self.cwd.clone()
        {
            let job = blocking(cx, move || git_ops::compare_refs(&cwd));
            cx.spawn(async move |this, cx| {
                if let Some(refs) = job.await {
                    let _ = this.update(cx, |this, cx| {
                        this.compare_refs = refs;
                        cx.notify();
                    });
                }
            })
            .detach();
        }
        cx.notify();
    }

    fn diff_toolbar(&self, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let o = self.opts;
        let toggle = |id: &'static str, label: String, on: bool, cx: &mut Context<Self>| menu_item(id, label, on, cx);
        let items = vec![
            toggle("dv-split", t("diff.split"), o.split, cx).on_click(cx.listener(|this, _, _, cx| this.set_opts(|o| o.split = !o.split, cx))).into_any_element(),
            toggle("dv-nums", t("diff.line_numbers"), o.line_numbers, cx).on_click(cx.listener(|this, _, _, cx| this.set_opts(|o| o.line_numbers = !o.line_numbers, cx))).into_any_element(),
            toggle("dv-ws", t("diff.whitespace"), o.whitespace, cx).on_click(cx.listener(|this, _, _, cx| this.set_opts(|o| o.whitespace = !o.whitespace, cx))).into_any_element(),
            toggle("dv-wrap", t("diff.wrap"), o.wrap, cx).on_click(cx.listener(|this, _, _, cx| this.set_opts(|o| o.wrap = !o.wrap, cx))).into_any_element(),
            toggle("dv-collapse", t("diff.collapse"), o.collapse, cx).on_click(cx.listener(|this, _, _, cx| this.set_opts(|o| o.collapse = !o.collapse, cx))).into_any_element(),
            menu_sep(cx),
            // AI attribution (exportable from the diff toolbar).
            menu_row("dv-export-ai", Some(ico(IconName::Sparkles, 14., p.fg3).into_any_element()), t("diff.export_ai"), None, false, cx).on_click(cx.listener(|this, _, _, cx| this.export_ai(cx))).into_any_element(),
        ];
        let options = col().child(icon_button_sized("dv-more", IconName::Ellipsis, t("diff.options"), 24., 13., cx).on_click(cx.listener(|this, _, _, cx| {
            this.diff_menu = !this.diff_menu;
            this.compare_menu = false;
            cx.notify();
        }))).when(self.diff_menu, |d| {
            d.child(menu_w(items, 220., cx.listener(|this, _, _, cx| {
                this.diff_menu = false;
                cx.notify();
            }), cx))
        });
        let mut refs = vec![menu_item("dv-cmp-default", t("diff.compare_default"), self.compare.is_none(), cx).on_click(cx.listener(|this, _, _, cx| this.set_compare(None, cx))).into_any_element()];
        for (i, r) in self.compare_refs.iter().take(60).enumerate() {
            let r2 = r.clone();
            refs.push(menu_item(("dv-cmp", i), r.clone(), self.compare.as_deref() == Some(r.as_str()), cx).on_click(cx.listener(move |this, _, _, cx| this.set_compare(Some(r2.clone()), cx))).into_any_element());
        }
        let label = match &self.compare {
            Some(r) => tf("diff.compare_with", &[("ref", r)]),
            None => t("diff.compare_default"),
        };
        let compare = col().child(chip("dv-compare", label, Some(IconName::GitCompare), ChipKind::Ghost, cx).child(ico(IconName::ChevronDown, 12., p.fg4)).on_click(cx.listener(|this, _, _, cx| this.open_compare_menu(cx)))).when(self.compare_menu, |d| {
            d.child(menu_w(refs, 240., cx.listener(|this, _, _, cx| {
                this.compare_menu = false;
                cx.notify();
            }), cx))
        });
        let name = self.selected.clone().map(|s| file_of(&s).to_string()).unwrap_or_default();
        row()
            .h(px(34.))
            .flex_none()
            .px(px(10.))
            .gap(px(4.))
            .border_b_1()
            .border_color(p.sheet_line)
            .child(div().flex_1().min_w_0().truncate().text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(name))
            .child(compare)
            .child(icon_button_sized("dv-prev", IconName::ChevronUp, format!("{} \u{b7} Shift+F7", t("diff.prev_change")), 24., 13., cx).on_click(cx.listener(|this, _, _, cx| this.jump_change(true, cx))))
            .child(icon_button_sized("dv-next", IconName::ChevronDown, format!("{} \u{b7} F7", t("diff.next_change")), 24., 13., cx).on_click(cx.listener(|this, _, _, cx| this.jump_change(false, cx))))
            .child(options)
            .into_any_element()
    }

    fn image_toolbar(&self, cx: &mut Context<Self>) -> AnyElement {
        let mode = self.image_mode;
        let set = |m: ImageMode| move |this: &mut Self, _: &ClickEvent, _: &mut Window, cx: &mut Context<Self>| {
            this.image_mode = m;
            cx.notify();
        };
        let step = |d: f32| move |this: &mut Self, _: &ClickEvent, _: &mut Window, cx: &mut Context<Self>| {
            this.image_amount = (this.image_amount + d).clamp(0.0, 1.0);
            cx.notify();
        };
        row()
            .px(px(12.))
            .pt(px(10.))
            .gap(px(6.))
            .child(
                segmented(cx)
                    .child(seg("img-side", t("diff.side_by_side"), mode == ImageMode::SideBySide, cx).on_click(cx.listener(set(ImageMode::SideBySide))))
                    .child(seg("img-swipe", t("diff.swipe"), mode == ImageMode::Swipe, cx).on_click(cx.listener(set(ImageMode::Swipe))))
                    .child(seg("img-onion", t("diff.onion"), mode == ImageMode::Onion, cx).on_click(cx.listener(set(ImageMode::Onion)))),
            )
            .when(mode != ImageMode::SideBySide, |d| {
                d.child(icon_button_sized("img-less", IconName::Minus, t("diff.less"), 24., 13., cx).on_click(cx.listener(step(-0.1))))
                    .child(icon_button_sized("img-more", IconName::Plus, t("diff.more"), 24., 13., cx).on_click(cx.listener(step(0.1))))
            })
            .into_any_element()
    }

    /// The selected file's diff (or image comparison) under its toolbar.
    pub(super) fn diff_view(&self, cx: &mut Context<Self>) -> AnyElement {
        let toolbar = self.diff_toolbar(cx);
        let body: AnyElement = match &self.image {
            Some(pair) => div().id("ch-image").flex_1().min_h_0().overflow_y_scrollbar().child(self.image_toolbar(cx)).child(diffview::image_diff(pair, self.image_mode, self.image_amount, cx)).into_any_element(),
            None => {
                let rows = self.note_rows();
                let on_line = |line: u32, text: String| -> diffview::LineClick { Box::new(cx.listener(move |this, _: &ClickEvent, window, cx| this.start_note(line, text.clone(), window, cx))) };
                let marks = self.ai_marks();
                let hooks = diffview::Notes { notes: &rows, on_line: Some(&on_line), ai: &marks };
                let r = diffview::render(&self.diff, self.opts, Some(&hooks), cx);
                div().id("ch-diff").flex_1().min_h_0().overflow_y_scroll().track_scroll(&self.diff_scroll).py(px(8.)).children(r.rows).into_any_element()
            }
        };
        let note_box = self.note_box(cx);
        col()
            .flex_1()
            .min_h_0()
            .min_w_0()
            .track_focus(&self.focus)
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, window, cx| {
                    let h = this.focus.clone();
                    window.focus(&h, cx);
                }),
            )
            .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                let k = &ev.keystroke;
                if k.key == "f7" {
                    this.jump_change(k.modifiers.shift, cx);
                    cx.stop_propagation();
                } else if k.key == "a" && k.modifiers.shift && (k.modifiers.control || k.modifiers.platform) {
                    // Add Review Note.
                    this.note_at_change(window, cx);
                    cx.stop_propagation();
                }
            }))
            .child(toolbar)
            .children(note_box)
            .child(body)
            .into_any_element()
    }
}
