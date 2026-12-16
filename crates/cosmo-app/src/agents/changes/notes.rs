//! Review notes on the checkout's diff: click a line number in the diff (or Ctrl+Shift+A on the current change)
//! to leave a note; the shelf lists every note of the worktree — open one,
//! Resolve to collapse it, remove, clear the resolved — and **Send to
//! agent** opens "Send notes to" with the worktree's agents or a New
//! agent. Unresolved notes go again with the next Send. Notes follow their
//! line's text across edits (`cosmo_core::review_notes`).

use super::ChangesPanel;
use crate::ui::*;
use cosmo_core::git::LineKind;
use cosmo_core::review_notes::{self, Note};
use gpui_kit::*;

impl ChangesPanel {
    pub(super) fn load_notes(&mut self, cx: &mut Context<Self>) {
        let (Some(cwd), Some(ws)) = (self.cwd.clone(), self.state.read(cx).ws.clone()) else { return };
        self.notes = review_notes::list(&ws.store, &cwd);
        self.notes_rev += 1;
    }

    pub(super) fn with_notes(&mut self, cx: &mut Context<Self>, f: impl FnOnce(&cosmo_core::store::Store, &std::path::Path) -> anyhow::Result<()>) {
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
        let _ = window;
        self.note_draft = Some((path, line, text));
        self.note_text.clear();
        self.note_rev += 1;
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

    pub(super) fn save_note(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some((path, line, anchor)) = self.note_draft.take() else { return };
        let _ = window;
        let body = self.note_text.trim().to_string();
        self.note_text.clear();
        self.note_rev += 1;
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
        for l in self.diff.iter() {
            if let Some(n) = l.new_no.filter(|n| *n >= 1) {
                text[n as usize - 1] = l.text.as_str();
            }
        }
        self.notes.iter().filter(|n| n.path == sel).map(|n| (review_notes::relocate(n, &text), n.body.clone(), n.resolved)).collect()
    }

    /// Send the unresolved notes to an agent of this worktree, or a new one.
    pub(super) fn send_notes(&mut self, run: Option<String>, cx: &mut Context<Self>) {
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
}
