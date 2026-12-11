//! Review notes on the checkout's diff: click a line number in the diff (or Ctrl+Shift+A on the current change)
//! to leave a note; the shelf lists every note of the worktree — open one,
//! Resolve to collapse it, remove, clear the resolved — and **Send to
//! agent** opens "Send notes to" with the worktree's agents or a New
//! agent. Unresolved notes go again with the next Send. Notes follow their
//! line's text across edits (`cosmo_core::review_notes`).

use super::ChangesPanel;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::git::LineKind;
use cosmo_core::review_notes::{self, Note};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::Textarea;
use gpui_kit::*;

impl ChangesPanel {
    pub(super) fn load_notes(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        self.notes = review_notes::list(&ws.store, &cwd);
    }

    fn with_notes(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&cosmo_core::store::Store, &std::path::Path) -> anyhow::Result<()>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        if let Err(e) = f(&ws.store, &cwd) {
            self.toast(format!("{e:#}"), true, cx);
        }
        self.load_notes(cx);
        cx.notify();
    }

    /// Open the note box on a line of the selected file.
    pub(super) fn start_note(&mut self, line: u32, text: String, window: &mut Window, cx: &mut Context<Self>) {
        let Some(path) = self.selected.clone() else { return };
        self.note_draft = Some((path, line, text));
        self.note_input.update(cx, |s, cx| s.set_value("", window, cx));
        let h = self.note_input.read(cx).focus_handle(cx);
        window.focus(&h, cx);
        cx.notify();
    }

    /// Ctrl+Shift+A: a note on the current change (or the first line).
    pub(super) fn note_at_change(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let starts = super::diffview::change_starts(&self.diff);
        let from = starts.get(self.change_ix).copied().unwrap_or(0);
        let Some(l) = self.diff[from.min(self.diff.len())..].iter().chain(self.diff.iter()).find(|l| l.new_no.is_some() && l.kind != LineKind::Hunk) else { return };
        let (line, text) = (l.new_no.unwrap_or(1), l.text.clone());
        self.start_note(line, text, window, cx);
    }

    fn save_note(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((path, line, anchor)) = self.note_draft.take() else { return };
        let body = self.note_input.read(cx).value().trim().to_string();
        self.note_input.update(cx, |s, cx| s.set_value("", window, cx));
        if body.is_empty() {
            cx.notify();
            return;
        }
        self.with_notes(cx, |store, wt| review_notes::add(store, wt, &path, None, line, &anchor, &body).map(|_| ()));
    }

    /// The notes of the selected file, at their (followed) lines.
    pub(super) fn note_rows(&self) -> Vec<(u32, String, bool)> {
        let Some(sel) = self.selected.as_deref() else { return vec![] };
        let max = self.diff.iter().filter_map(|l| l.new_no).max().unwrap_or(0) as usize;
        let mut text: Vec<&str> = vec![""; max];
        for l in &self.diff {
            if let Some(n) = l.new_no.filter(|n| *n >= 1) {
                text[n as usize - 1] = l.text.as_str();
            }
        }
        self.notes.iter().filter(|n| n.path == sel).map(|n| (review_notes::relocate(n, &text), n.body.clone(), n.resolved)).collect()
    }

    /// The box under the diff toolbar while a note is written.
    pub(super) fn note_box(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let (path, line, _) = self.note_draft.as_ref()?;
        let p = pal(cx);
        Some(
            col()
                .flex_none()
                .m(px(10.))
                .p(px(8.))
                .gap(px(6.))
                .rounded(px(8.))
                .border_1()
                .border_color(p.accent)
                .bg(p.raised)
                .child(div().text_size(px(11.)).text_color(p.fg3).font_family(crate::fonts::MONO).child(format!("{path}:{line}")))
                .child(div().rounded(px(6.)).bg(if p.dark { p.bg_sunk } else { p.sheet }).border_1().border_color(p.line_strong).child(Textarea::new(&self.note_input)))
                .child(
                    row()
                        .gap(px(6.))
                        .child(div().flex_1())
                        .child(btn("note-cancel", t("common.cancel"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.note_draft = None;
                            cx.notify();
                        })))
                        .child(btn("note-save", t("notes.add"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, window, cx| this.save_note(window, cx)))),
                )
                .into_any_element(),
        )
    }

    /// Send the unresolved notes to an agent of this worktree, or a new one.
    fn send_notes(&mut self, run: Option<String>, cx: &mut Context<Self>) {
        self.notes_menu = false;
        let Some(cwd) = self.cwd.clone() else { return };
        let open: Vec<&Note> = self.notes.iter().filter(|n| !n.resolved).collect();
        if open.is_empty() {
            return;
        }
        let ids: Vec<String> = open.iter().map(|n| n.id.clone()).collect();
        let prompt = format!("{}\n\n{}", t("notes.prompt_intro"), review_notes::format_notes(&open));
        let n = ids.len();
        let sent = self.state.update(cx, |s, cx| {
            let res = match run {
                Some(id) => s.send_to_run(&id, &prompt).map(|_| ()),
                None => {
                    let seat = s.config.default_seat("agent");
                    s.start_run(cosmo_core::orchestrator::RunSpec {
                        title: t("notes.agent_title"),
                        prompt: prompt.clone(),
                        seat,
                        crew_id: None,
                        task_id: None,
                        placement: cosmo_core::tasks::Placement::Main,
                        cwd: Some(cwd.clone()),
                        parent: None,
                        is_leader: true,
                        plain: true,
                    });
                    Ok(())
                }
            };
            match &res {
                Ok(()) => s.toast(tf("notes.sent", &[("n", &n.to_string())]), false),
                Err(e) => s.toast(format!("{e:#}"), true),
            }
            cx.notify();
            res.is_ok()
        });
        if sent {
            self.with_notes(cx, |store, wt| review_notes::mark_sent(store, wt, &ids));
        }
    }

    /// The shelf: every note of the worktree, Send to agent.
    pub(super) fn notes_shelf(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        if self.notes.is_empty() {
            return None;
        }
        let p = pal(cx);
        let open = self.notes.iter().filter(|n| !n.resolved).count();
        let resolved = self.notes.len() - open;
        let cwd = self.cwd.clone()?;
        let agents: Vec<(String, String)> = self.state.read(cx).runs.iter().filter(|r| cosmo_core::git::same_path(&r.cwd, &cwd)).map(|r| (r.id.clone(), r.title.clone())).collect();
        let mut items: Vec<AnyElement> = vec![menu_label(t("notes.send_to"), cx)];
        for (i, (id, title)) in agents.into_iter().enumerate() {
            items.push(menu_item(("notes-to", i), title, false, cx).on_click(cx.listener(move |this, _, _, cx| this.send_notes(Some(id.clone()), cx))).into_any_element());
        }
        items.push(menu_row("notes-new-agent", Some(ico(IconName::Plus, 13., p.fg3).into_any_element()), t("notes.new_agent"), None, false, cx).on_click(cx.listener(|this, _, _, cx| this.send_notes(None, cx))).into_any_element());
        let send = col()
            .child(btn_icon("notes-send", IconName::Send, t("notes.send"), Btn::Secondary, true, cx).when(open == 0, |d| d.opacity(0.5)).on_click(cx.listener(move |this, _, _, cx| {
                if open > 0 {
                    this.notes_menu = !this.notes_menu;
                    cx.notify();
                }
            })))
            .when(self.notes_menu, |d| {
                d.child(menu_w(items, 240., cx.listener(|this, _, _, cx| {
                    this.notes_menu = false;
                    cx.notify();
                }), cx))
            });
        let mut c = col().flex_none().px(px(12.)).py(px(6.)).gap(px(4.)).border_b_1().border_color(p.sheet_line).child(
            row()
                .gap(px(6.))
                .child(div().flex_1().child(section_label(tf("notes.title", &[("n", &open.to_string())]), cx)))
                .when(resolved > 0, |d| {
                    d.child(btn("notes-clear", tf("notes.clear_resolved", &[("n", &resolved.to_string())]), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| this.with_notes(cx, |store, wt| review_notes::clear(store, wt, true)))))
                })
                .child(send),
        );
        for (i, n) in self.notes.iter().enumerate() {
            let (id, id2, path) = (n.id.clone(), n.id.clone(), n.path.clone());
            let done = n.resolved;
            let place = format!("{}:{}", n.path.rsplit('/').next().unwrap_or(&n.path), n.line);
            c = c.child(
                row()
                    .id(("note", i))
                    .items_start()
                    .gap(px(6.))
                    .py(px(2.))
                    .cursor_pointer()
                    .when(done, |d| d.opacity(0.55))
                    .child(div().pt(px(2.)).child(ico(if done { IconName::CircleCheck } else { IconName::MessageSquare }, 12., if done { p.st_done } else { p.accent_text })))
                    .child(
                        col()
                            .flex_1()
                            .min_w_0()
                            .child(div().text_size(px(11.)).font_family(crate::fonts::MONO).text_color(p.fg3).child(place))
                            .when(!done, |d| d.child(div().text_size(px(12.)).line_height(px(16.)).text_color(p.fg).whitespace_normal().child(n.body.clone())))
                            .when(n.sent_at.is_some() && !done, |d| d.child(div().text_size(px(10.)).text_color(p.fg4).child(t("notes.sent_once")))),
                    )
                    .child(icon_button_sized(("note-resolve", i), if done { IconName::RotateCcw } else { IconName::Check }, if done { t("notes.reopen") } else { t("notes.resolve") }, 20., 11., cx).on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        let id = id.clone();
                        this.with_notes(cx, |store, wt| review_notes::set_resolved(store, wt, &id, !done));
                    })))
                    .child(icon_button_sized(("note-rm", i), IconName::X, t("notes.remove"), 20., 11., cx).on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        let id = id2.clone();
                        this.with_notes(cx, |store, wt| review_notes::remove(store, wt, &id));
                    })))
                    .on_click(cx.listener(move |this, _, _, cx| this.select(path.clone(), cx))),
            );
        }
        Some(c.into_any_element())
    }
}
