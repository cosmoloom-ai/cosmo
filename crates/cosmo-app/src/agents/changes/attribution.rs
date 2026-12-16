//! AI line attribution in the Changes panel:
//! the lines agents wrote in this checkout, read from the chats of its
//! sessions (`cosmo_core::attribution`), marked in the diff gutter; the
//! diff toolbar's menu exports them as JSON (to the clipboard: attribution
//! stays local and is never committed).

use super::ChangesPanel;
use crate::ui::*;
use cosmo_core::attribution::{AgentLines, export_json};
use cosmo_core::git::{self, FileChange};
use cosmo_core::session::ChatEntry;
use gpui_kit::*;
use std::sync::Arc;

impl ChangesPanel {
    /// What the sessions working in this checkout wrote (their chats'
    /// edits). Read again only when one of those chats moved; the chats
    /// come from core (the app's cache keeps only the few chats looked at
    /// lately, and every session of the checkout would push the others
    /// out), and their edits are gathered off the UI thread.
    pub(super) fn refresh_ai(&mut self, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else {
            self.ai_gen += 1;
            if !self.ai.is_empty() {
                self.ai = AgentLines::default();
                self.ai_rev += 1;
            }
            self.ai_from.clear();
            return;
        };
        let s = self.state.read(cx);
        let Some(o) = s.orch.as_ref() else { return };
        let runs: Vec<(String, u64)> = s.runs.iter().filter(|r| git::same_path(&r.cwd, &cwd) || r.cwd.starts_with(&cwd)).map(|r| (r.id.clone(), o.chat_revision(&r.id))).collect();
        if runs == self.ai_from {
            return;
        }
        let chats: Vec<(String, Arc<[ChatEntry]>)> = runs.iter().filter_map(|(id, _)| Some((s.run(id)?.agent.label().to_string(), o.chat(id)?.entries))).collect();
        self.ai_from = runs;
        self.ai_gen += 1;
        let job = blocking(cx, move || {
            let mut lines = AgentLines::default();
            for (agent, entries) in &chats {
                lines.add_chat(&cwd, agent, entries);
            }
            lines
        });
        // A later refresh (or another checkout) wins over this one.
        let round = self.ai_gen;
        cx.spawn(async move |this, cx| {
            if let Some(lines) = job.await {
                let _ = this.update(cx, |this, cx| {
                    if this.ai_gen == round && this.ai != lines {
                        this.ai = lines;
                        this.ai_rev += 1;
                        cx.notify();
                    }
                });
            }
        })
        .detach();
    }

    /// The agent of each line of the diff on screen.
    pub(super) fn ai_marks(&self) -> Vec<Option<String>> {
        match &self.selected {
            Some(path) if !self.ai.is_empty() => self.ai.mark(path, &self.diff),
            _ => vec![],
        }
    }

    /// Export the attribution of every changed file ("export the diff
    /// metadata from the diff toolbar"), as JSON on the clipboard.
    pub(super) fn export_ai(&mut self, cx: &mut Context<Self>) {
        let Some(cwd) = self.cwd.clone() else { return };
        let measure = self.measure();
        let agents = self.ai.clone();
        let mut changes: Vec<FileChange> = self.files.iter().map(|f| f.change.clone()).collect();
        for c in &self.status {
            if !changes.iter().any(|x| x.path == c.path) {
                changes.push(c.clone());
            }
        }
        let job = blocking(cx, move || {
            let files: Vec<(String, Vec<git::DiffLine>)> = changes.iter().filter(|c| agents.file(&c.path).is_some()).map(|c| (c.path.clone(), git::diff_since_ctx(&cwd, measure.as_deref(), c, 0).unwrap_or_default())).collect();
            let json = export_json(measure.as_deref(), &files, &agents);
            let count = serde_json::from_str::<serde_json::Value>(&json).ok().and_then(|v| v["files"].as_array().map(Vec::len)).unwrap_or(0);
            (json, count)
        });
        cx.spawn(async move |this, cx| {
            if let Some((json, count)) = job.await {
                let _ = this.update(cx, |this, cx| {
                    cx.write_to_clipboard(ClipboardItem::new_string(json));
                    this.toast(tf("diff.ai_exported", &[("n", &count.to_string())]), false, cx);
                });
            }
        })
        .detach();
        self.diff_menu = false;
        cx.notify();
    }
}
