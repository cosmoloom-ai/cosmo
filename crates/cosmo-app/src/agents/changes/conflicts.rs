//! Conflict review: opened from the
//! conflict row's Review conflicts (or a conflicted file), over the whole
//! window. On the left the conflicted files of the snapshot taken when it
//! opened, each with its kind (Both modified, Deleted by them…); on the
//! right the selected file's banner (Unresolved conflict · kind, n / total
//! with previous / next) and its conflict blocks as a three-way view —
//! the current change, the common ancestor (diff3 style) and the incoming
//! change side by side — each with Accept Current / Accept Incoming /
//! Accept Both, resolved in place. Open in editor edits the file inline in
//! the code viewer; Mark resolved stages it (`git add`, or `git rm` for an
//! accepted deletion). With every file resolved it says so and offers
//! Source Control and Dismiss. Refresh retakes the snapshot.

use gpui_kit::component::scroll::ScrollableElement as _;
use super::{ChangesEvent, ChangesPanel};
use crate::theme::{alpha, pal};
use crate::ui::*;
use cosmo_core::git_ops;
use cosmo_core::merge_conflicts::{self as mc, Choice, ConflictKind};
use gpui_kit::assets::IconName;
use gpui_kit::*;
use std::time::Instant;

/// The open review.
pub(super) struct Review {
    /// The snapshot: conflicted paths and their status codes when it was taken.
    files: Vec<(String, String)>,
    taken: Instant,
    selected: Option<String>,
    /// The selected file's text (`None`: loading or no file on disk).
    text: Option<String>,
    loaded_for: Option<String>,
    /// The block the navigation is on.
    at: Option<usize>,
    /// Mark resolved was pressed with markers left: a second press stages.
    armed: bool,
    scroll: ScrollHandle,
}

impl ChangesPanel {
    /// Live conflict code of a path (`None`: no longer unmerged).
    fn live_conflict(&self, path: &str) -> Option<String> {
        self.status.iter().find(|c| c.path == path && git_ops::is_conflict(&c.code)).map(|c| c.code.clone())
    }

    /// Open the review (on `path`, else the first unresolved file).
    pub(super) fn open_conflicts(&mut self, path: Option<String>, cx: &mut Context<Self>) {
        let files: Vec<(String, String)> = self.status.iter().filter(|c| git_ops::is_conflict(&c.code)).map(|c| (c.path.clone(), c.code.clone())).collect();
        let selected = path.filter(|p| files.iter().any(|(f, _)| f == p)).or_else(|| files.first().map(|(f, _)| f.clone()));
        self.conflicts = Some(Review { files, taken: Instant::now(), selected: None, text: None, loaded_for: None, at: None, armed: false, scroll: ScrollHandle::new() });
        if let Some(p) = selected {
            self.select_conflict(p, cx);
        }
        cx.notify();
    }

    fn select_conflict(&mut self, path: String, cx: &mut Context<Self>) {
        let Some(r) = self.conflicts.as_mut() else { return };
        r.selected = Some(path);
        r.at = None;
        r.armed = false;
        self.load_conflict(cx);
    }

    /// Read the selected file again (after a resolution or a refresh).
    fn load_conflict(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(path)) = (self.cwd.clone(), self.conflicts.as_ref().and_then(|r| r.selected.clone())) else { return };
        let file = cwd.join(&path);
        let job = blocking(cx, move || std::fs::read_to_string(file).ok());
        cx.spawn(async move |this, cx| {
            let text = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                if let Some(r) = this.conflicts.as_mut()
                    && r.selected.as_deref() == Some(path.as_str())
                {
                    let total = text.as_deref().map(|t| mc::blocks(t).len()).unwrap_or(0);
                    r.at = r.at.filter(|a| *a < total).or((total > 0).then_some(0));
                    r.text = text;
                    r.loaded_for = Some(path);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Accept a side for one block (`None`: every block of the file).
    fn accept(&mut self, block: Option<usize>, choice: Choice, cx: &mut Context<Self>) {
        let (Some(cwd), Some(path)) = (self.cwd.clone(), self.conflicts.as_ref().and_then(|r| r.selected.clone())) else { return };
        let file = cwd.join(&path);
        let job = blocking(cx, move || -> anyhow::Result<()> {
            let text = std::fs::read_to_string(&file)?;
            let next = match block {
                Some(i) => mc::resolve(&text, i, choice).ok_or_else(|| anyhow::anyhow!("conflict #{} is gone", i + 1))?,
                None => mc::resolve_all(&text, choice),
            };
            std::fs::write(&file, next)?;
            Ok(())
        });
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                if let Err(e) = res {
                    this.toast(format!("{e:#}"), true, cx);
                }
                this.load_conflict(cx);
                this.reload(cx);
            });
        })
        .detach();
    }

    /// Stage the selected file as resolved (asks once more while markers remain).
    fn mark_conflict_resolved(&mut self, cx: &mut Context<Self>) {
        let Some(r) = self.conflicts.as_mut() else { return };
        let (Some(cwd), Some(path)) = (self.cwd.clone(), r.selected.clone()) else { return };
        let markers = r.text.as_deref().is_some_and(mc::has_markers);
        if markers && !r.armed {
            r.armed = true;
            cx.notify();
            return;
        }
        r.armed = false;
        let p2 = path.clone();
        let job = blocking(cx, move || mc::mark_resolved(&cwd, &p2));
        cx.spawn(async move |this, cx| {
            let res = job.await.unwrap_or_else(|| Err(anyhow::anyhow!("interrupted")));
            let _ = this.update(cx, |this, cx| {
                match res {
                    Ok(()) => {
                        this.toast(tf("conflict.resolved_toast", &[("path", &path)]), false, cx);
                        // On to the next unresolved file of the snapshot.
                        let next = this.conflicts.as_ref().and_then(|r| r.files.iter().map(|(f, _)| f.clone()).find(|f| *f != path && this.live_conflict(f).is_some()));
                        if let Some(n) = next {
                            this.select_conflict(n, cx);
                        }
                    }
                    Err(e) => this.toast(format!("{e:#}"), true, cx),
                }
                this.reload(cx);
                this.state.update(cx, |s, cx| {
                    s.files_changed();
                    cx.notify();
                });
            });
        })
        .detach();
    }

    fn jump_conflict(&mut self, back: bool, cx: &mut Context<Self>) {
        let Some(r) = self.conflicts.as_mut() else { return };
        let total = r.text.as_deref().map(|t| mc::blocks(t).len()).unwrap_or(0);
        r.at = mc::next_index(r.at, back, total);
        if let Some(a) = r.at {
            r.scroll.scroll_to_item(a);
        }
        cx.notify();
    }

    fn close_conflicts(&mut self, cx: &mut Context<Self>) {
        self.conflicts = None;
        cx.notify();
    }

    /// The review over the window, when open.
    pub(super) fn conflicts_view(&self, window: &Window, cx: &mut Context<Self>) -> Option<AnyElement> {
        let r = self.conflicts.as_ref()?;
        let p = pal(cx);
        let size = window.viewport_size();
        let unresolved = r.files.iter().filter(|(f, _)| self.live_conflict(f).is_some()).count();
        let body: AnyElement = if !r.files.is_empty() && unresolved == 0 {
            col()
                .flex_1()
                .items_center()
                .justify_center()
                .gap(px(10.))
                .child(ico(IconName::CircleCheck, 28., p.st_done))
                .child(div().text_size(px(14.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("conflict.all_resolved")))
                .child(muted(t("conflict.all_resolved_hint"), cx))
                .child(
                    row()
                        .gap(px(8.))
                        .child(btn_icon("cf-sc", IconName::GitMerge, t("conflict.source_control"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| this.close_conflicts(cx))))
                        .child(btn_icon("cf-dismiss", IconName::X, t("conflict.dismiss"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.close_conflicts(cx)))),
                )
                .into_any_element()
        } else {
            row().flex_1().min_h_0().items_start().child(self.conflict_tree(r, cx)).child(self.conflict_file(r, cx)).into_any_element()
        };
        let mins = r.taken.elapsed().as_secs() / 60;
        let header = row()
            .h(px(52.))
            .flex_none()
            .pl(px(20.))
            .pr(px(12.))
            .gap(px(10.))
            .border_b_1()
            .border_color(p.line)
            .child(ico(IconName::GitMerge, 16., p.st_wait_text))
            .child(div().text_size(px(15.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(if unresolved == 1 { t("conflict.unresolved_one") } else { tf("conflict.unresolved_n", &[("n", &unresolved.to_string())]) }))
            .child(div().text_size(px(12.)).text_color(p.fg3).child(if mins == 0 { t("conflict.snapshot_now") } else { tf("conflict.snapshot_ago", &[("m", &mins.to_string())]) }))
            .child(div().flex_1())
            .child(btn_icon("cf-refresh", IconName::RefreshCw, t("common.refresh"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                let keep = this.conflicts.as_ref().and_then(|r| r.selected.clone());
                this.reload(cx);
                this.open_conflicts(keep, cx);
            })))
            .child(icon_button_sized("cf-close", IconName::X, t("common.close"), 28., 14., cx).on_click(cx.listener(|this, _, _, cx| this.close_conflicts(cx))));
        let w = (size.width - px(80.)).max(px(640.));
        let h = (size.height - px(80.)).max(px(420.));
        crate::ui::webview::note_cover();
        Some(
            deferred(
                anchored().position(point(px(0.), px(0.))).child(crate::ui::motion::fade_in(
                    div()
                        .w(size.width)
                        .h(size.height)
                        .bg(p.scrim)
                        .flex()
                        .items_center()
                        .justify_center()
                        .occlude()
                        .child(div().id("cf-scrim").absolute().inset_0().on_click(cx.listener(|this, _, _, cx| this.close_conflicts(cx))))
                        .child(crate::ui::motion::enter(modal(cx).id("conflict-review").w(w).h(h).child(header).child(body), "conflict-review-in", 0., 8., crate::ui::motion::SLOW)),
                    "conflict-scrim-in",
                    crate::ui::motion::QUICK,
                )),
            )
            .with_priority(2)
            .into_any_element(),
        )
    }

    /// The snapshot's files with their kinds; resolved ones checked.
    fn conflict_tree(&self, r: &Review, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut list = col().p(px(8.)).gap(px(1.));
        for (i, (path, code)) in r.files.iter().enumerate() {
            let live = self.live_conflict(path);
            let kind = ConflictKind::from_code(live.as_deref().unwrap_or(code));
            let sel = r.selected.as_deref() == Some(path.as_str());
            let pth = path.clone();
            list = list.child(
                clickable(("cf-file", i), sel, cx)
                    .px(px(8.))
                    .py(px(5.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(8.))
                    .child(if live.is_some() { ico(IconName::TriangleAlert, 13., p.st_err) } else { ico(IconName::CircleCheck, 13., p.st_done) })
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .child(path_label(path, cx).text_size(px(12.)))
                            .child(div().text_size(px(11.)).text_color(p.fg3).child(match (live.is_some(), kind) {
                                (false, _) => t("conflict.resolved"),
                                (true, Some(k)) => t(k.label_key()),
                                (true, None) => t("sc.op_conflicts"),
                            })),
                    )
                    .on_click(cx.listener(move |this, _, _, cx| this.select_conflict(pth.clone(), cx))),
            );
        }
        div().id("cf-tree").w(px(260.)).h_full().flex_none().overflow_y_scrollbar().border_r_1().border_color(p.line).bg(p.bg_sunk).child(list).into_any_element()
    }

    /// The selected file: banner, actions, and its blocks three-way.
    fn conflict_file(&self, r: &Review, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let Some(path) = r.selected.clone() else {
            return div().flex_1().h_full().child(empty(IconName::GitMerge, t("conflict.pick"), "", cx)).into_any_element();
        };
        let code = self.live_conflict(&path).or_else(|| r.files.iter().find(|(f, _)| *f == path).map(|(_, c)| c.clone())).unwrap_or_default();
        let unresolved = self.live_conflict(&path).is_some();
        let kind = ConflictKind::from_code(&code);
        let kind_label = kind.map(|k| t(k.label_key())).unwrap_or_default();
        let loading = r.loaded_for.as_deref() != Some(path.as_str());
        let blocks = r.text.as_deref().filter(|_| !loading).map(mc::blocks).unwrap_or_default();
        let total = blocks.len();
        let banner_line = if unresolved { tf("conflict.banner_unresolved", &[("kind", &kind_label)]) } else { tf("conflict.banner_resolved", &[("kind", &kind_label)]) };
        let tone = if unresolved { p.st_err } else { p.st_done };
        let banner = row()
            .flex_none()
            .px(px(16.))
            .py(px(8.))
            .gap(px(8.))
            .bg(alpha(tone, 0.06))
            .border_b_1()
            .border_color(alpha(tone, 0.2))
            .child(ico(if unresolved { IconName::TriangleAlert } else { IconName::CircleCheck }, 14., tone))
            .child(div().min_w_0().truncate().text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(p.fg).child(banner_line))
            .when(total > 0, |d| d.child(div().text_size(px(11.)).text_color(p.fg3).child(format!("{} / {total}", r.at.unwrap_or(0) + 1))))
            .when(total > 0, |d| {
                d.child(icon_button_sized("cf-prev", IconName::ChevronUp, t("conflict.prev"), 24., 13., cx).on_click(cx.listener(|this, _, _, cx| this.jump_conflict(true, cx))))
                    .child(icon_button_sized("cf-next", IconName::ChevronDown, t("conflict.next"), 24., 13., cx).on_click(cx.listener(|this, _, _, cx| this.jump_conflict(false, cx))))
            })
            .child(div().flex_1())
            .when(total > 1, |d| {
                d.child(btn("cf-all-cur", t("conflict.accept_all_current"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.accept(None, Choice::Current, cx))))
                    .child(btn("cf-all-inc", t("conflict.accept_all_incoming"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.accept(None, Choice::Incoming, cx))))
            })
            .when(r.text.is_some(), |d| {
                let open = path.clone();
                d.child(btn_icon("cf-edit", IconName::SquarePen, t("conflict.open_editor"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                    this.conflicts = None;
                    this.select(open.clone(), cx);
                    cx.emit(ChangesEvent::Open(open.clone()));
                })))
            })
            .when(unresolved, |d| {
                let label = if r.armed { t("conflict.mark_resolved_anyway") } else { t("sc.mark_resolved") };
                d.child(btn_icon("cf-resolved", IconName::Check, label, if r.armed { Btn::Danger } else { Btn::Primary }, true, cx).on_click(cx.listener(|this, _, _, cx| this.mark_conflict_resolved(cx))))
            });
        let body: AnyElement = if loading {
            div().flex_1().child(empty(IconName::Loader, t("conflict.loading"), "", cx)).into_any_element()
        } else if r.text.is_none() {
            // No working-tree file (a deletion conflict): placeholder.
            let hint = kind.map(|k| t(k.hint_key())).unwrap_or_default();
            div().flex_1().child(empty(IconName::FileX, kind_label.clone(), format!("{} {hint}", t("conflict.no_file")), cx)).into_any_element()
        } else if blocks.is_empty() {
            let hint = if unresolved { t("conflict.no_markers") } else { t("conflict.resolved_locally") };
            div().flex_1().child(empty(IconName::CircleCheck, hint, kind.map(|k| t(k.hint_key())).unwrap_or_default(), cx)).into_any_element()
        } else {
            let text = r.text.clone().unwrap_or_default();
            let cards: Vec<AnyElement> = blocks.iter().enumerate().map(|(i, b)| self.block_card(i, b, &mc::sections(&text, b), r.at == Some(i), cx)).collect();
            div().id("cf-blocks").flex_1().min_h_0().overflow_y_scroll().track_scroll(&r.scroll).child(col().p(px(16.)).gap(px(14.)).children(cards)).into_any_element()
        };
        col().flex_1().min_w_0().h_full().child(row().h(px(36.)).flex_none().px(px(16.)).gap(px(6.)).border_b_1().border_color(p.line).child(path_label(&path, cx).text_size(px(13.)))).child(banner).child(body).into_any_element()
    }

    /// One conflict: its actions and the three versions side by side.
    fn block_card(&self, i: usize, b: &mc::Block, s: &mc::Sections, current: bool, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let pane = |title: String, lines: &[String], tint: Hsla| {
            let mut c = col().flex_1().min_w_0().rounded(px(6.)).border_1().border_color(alpha(tint, 0.35)).overflow_hidden();
            c = c.child(row().h(px(24.)).px(px(8.)).bg(alpha(tint, 0.12)).text_size(px(11.)).font_weight(FontWeight::MEDIUM).text_color(p.fg2).child(div().truncate().child(title)));
            let mut code = col().py(px(4.)).bg(alpha(tint, 0.05)).font_family(crate::fonts::MONO).font_features(FontFeatures::disable_ligatures()).text_size(px(12.)).line_height(px(19.)).text_color(p.fg);
            if lines.is_empty() {
                code = code.child(div().px(px(8.)).text_color(p.fg4).child(t("conflict.empty_side")));
            }
            for l in lines {
                code = code.child(div().px(px(8.)).whitespace_nowrap().overflow_hidden().child(if l.is_empty() { " ".to_string() } else { l.clone() }));
            }
            c.child(code)
        };
        let cur_title = if b.current_label.is_empty() { t("conflict.current") } else { format!("{} ({})", t("conflict.current"), b.current_label) };
        let inc_title = if b.incoming_label.is_empty() { t("conflict.incoming") } else { format!("{} ({})", t("conflict.incoming"), b.incoming_label) };
        let mut panes = row().items_start().gap(px(8.)).child(pane(cur_title, &s.current, p.add));
        if let Some(base) = &s.base {
            panes = panes.child(pane(t("conflict.base"), base, p.fg3));
        }
        panes = panes.child(pane(inc_title, &s.incoming, p.t_blue));
        col()
            .p(px(10.))
            .gap(px(8.))
            .rounded(px(8.))
            .border_1()
            .border_color(if current { p.accent } else { p.card_line })
            .bg(p.card)
            .child(
                row()
                    .gap(px(6.))
                    .child(div().text_size(px(12.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(tf("conflict.block_n", &[("n", &(i + 1).to_string()), ("line", &(b.start + 1).to_string())])))
                    .child(div().flex_1())
                    .child(btn(("cf-cur", i), t("conflict.accept_current"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.accept(Some(i), Choice::Current, cx))))
                    .child(btn(("cf-inc", i), t("conflict.accept_incoming"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.accept(Some(i), Choice::Incoming, cx))))
                    .child(btn(("cf-both", i), t("conflict.accept_both"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.accept(Some(i), Choice::Both, cx)))),
            )
            .child(panes)
            .into_any_element()
    }
}
