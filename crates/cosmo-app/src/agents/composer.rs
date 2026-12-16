//! The chat composer's logic: the `@` file and `/` command pickers, the
//! queued messages (Steer, Edit, reorder, Delete, Send all, Resume), the
//! reply and edit strips, prompt recall with Up / Down, and the pieces of a
//! message (code blocks with Copy, long messages folded). What the script
//! draws of them is built in [`super::model`].

use super::AgentsView;
use crate::ui::*;
use cosmo_core::session::composer::{self as cmp, SlashItem, Token};
use gpui_kit::*;

/// Rows a picker shows.
pub(super) const PICKER_ROWS: usize = 8;

/// How long the `@` files and `/` rows read for a folder are used before a
/// picker that opens reads them again.
const LISTS_KEPT: std::time::Duration = std::time::Duration::from_secs(10);

/// The picker open over the composer.
pub(crate) enum Picker {
    Mention { token: Token, items: Vec<(String, bool)>, sel: usize, loading: bool },
    Slash { token: Token, items: Vec<SlashItem>, sel: usize },
}

impl Picker {
    pub(super) fn len(&self) -> usize {
        match self {
            Picker::Mention { items, .. } => items.len(),
            Picker::Slash { items, .. } => items.len(),
        }
    }

    fn sel_mut(&mut self) -> &mut usize {
        match self {
            Picker::Mention { sel, .. } | Picker::Slash { sel, .. } => sel,
        }
    }
}

/// What a queued card's control does, to the queued message with this id
/// (`ChatView::queued_ids`): one sent meanwhile is left alone, never the
/// one that took its place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum QueueAction {
    Steer(u64),
    Edit(u64),
    Delete(u64),
    Up(u64),
    Down(u64),
    SendAll,
    Resume,
}

/// A piece of a message: prose, or a fenced code block.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Piece {
    Text(String),
    Code { lang: String, code: String },
}

/// Split Markdown into prose and fenced code blocks (```lang … ```); an
/// unclosed fence runs to the end.
pub(crate) fn pieces(text: &str) -> Vec<Piece> {
    let mut out = Vec::new();
    let mut prose: Vec<&str> = Vec::new();
    let mut code: Option<(String, Vec<&str>)> = None;
    for line in text.lines() {
        let fence = line.trim_start().starts_with("```");
        match (&mut code, fence) {
            (None, true) => {
                if !prose.is_empty() {
                    out.push(Piece::Text(prose.join("\n").trim_matches('\n').to_string()));
                    prose.clear();
                }
                code = Some((line.trim_start().trim_start_matches('`').trim().to_string(), Vec::new()));
            }
            (Some(_), true) => {
                let (lang, lines) = code.take().unwrap_or_default();
                out.push(Piece::Code { lang, code: lines.join("\n") });
            }
            (Some((_, lines)), false) => lines.push(line),
            (None, false) => prose.push(line),
        }
    }
    if let Some((lang, lines)) = code {
        out.push(Piece::Code { lang, code: lines.join("\n") });
    }
    let rest = prose.join("\n");
    if !rest.trim().is_empty() {
        out.push(Piece::Text(rest.trim_matches('\n').to_string()));
    }
    out.retain(|p| !matches!(p, Piece::Text(t) if t.trim().is_empty()));
    out
}

/// Whether `text` ends inside a code fence that is not closed yet (a reply
/// still being written): its last block is not whole.
pub(crate) fn ends_in_open_fence(text: &str) -> bool {
    text.lines().filter(|l| l.trim_start().starts_with("```")).count() % 2 == 1
}

/// A fenced block Cosmo draws as a diagram (```mermaid fences in
/// replies).
pub(crate) fn is_mermaid(lang: &str) -> bool {
    lang.split_whitespace().next().is_some_and(|l| l.eq_ignore_ascii_case("mermaid") || l.eq_ignore_ascii_case("mmd"))
}

/// A message is long when it has many lines or characters (long sent
/// messages fold behind a toggle).
pub(crate) fn is_long(text: &str) -> bool {
    text.lines().count() > 14 || text.len() > 1400
}

/// The first lines of a long message.
pub(crate) fn folded(text: &str) -> String {
    let head: Vec<&str> = text.lines().take(8).collect();
    cosmo_core::session::clip(&head.join("\n"), 700)
}

impl AgentsView {
    /// Put text in the composer (not typing: no picker, no recall reset).
    pub(super) fn set_composer(&mut self, text: String, window: &mut Window, cx: &mut Context<Self>) {
        self.programmatic = Some(text.clone());
        let at = text.len();
        self.composer.update(cx, |s, cx| {
            s.set_value(text, window, cx);
            s.set_selected_range(at..at, cx);
        });
    }

    /// The composer changed: typing ends a recall and opens or filters a picker.
    pub(super) fn composer_changed(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let value = self.composer.read(cx).value().to_string();
        if self.programmatic.take().is_some_and(|p| p == value) {
            self.picker = None;
            cx.notify();
            return;
        }
        self.recall = None;
        self.update_picker(window, cx);
        cx.notify();
    }

    fn update_picker(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(run) = self.run(cx) else { return };
        let (value, cursor) = {
            let c = self.composer.read(cx);
            (c.value().to_string(), c.cursor())
        };
        if let Some(token) = cmp::token_at(&value, cursor, '@') {
            let loading = !self.mention_files.contains_key(&run.cwd);
            // Read on first use, and again when the picker opens on a list
            // read a while ago (that one shows meanwhile).
            let opening = !matches!(self.picker, Some(Picker::Mention { .. }));
            let old = self.mention_files.get(&run.cwd).is_some_and(|(at, _)| at.elapsed() > LISTS_KEPT);
            if loading || (opening && old) {
                self.load_mentions(run.cwd.clone(), window, cx);
            }
            let items = self.mention_files.get(&run.cwd).map(|(_, e)| cmp::rank_mentions(&token.query, e, PICKER_ROWS)).unwrap_or_default();
            self.picker = Some(Picker::Mention { token, items, sel: 0, loading });
            self.picker_follow += 1;
            return;
        }
        if let Some(token) = cmp::token_at(&value, cursor, '/') {
            let key = (run.agent.id().to_string(), run.cwd.clone());
            let opening = !matches!(self.picker, Some(Picker::Slash { .. }));
            if opening && self.slash_rows.get(&key).is_some_and(|(at, _)| at.elapsed() > LISTS_KEPT) {
                self.slash_rows.remove(&key);
            }
            let rows = &self.slash_rows.entry(key).or_insert_with(|| (std::time::Instant::now(), cmp::slash_items(run.agent, &cmp::Places::user(&run.cwd)))).1;
            let items = cmp::filter_slash(rows, &token.query, 40);
            self.picker = (!items.is_empty()).then_some(Picker::Slash { token, items, sel: 0 });
            self.picker_follow += 1;
            return;
        }
        self.picker = None;
    }

    /// The workspace's files for `@`, read off the UI thread. A list read
    /// before stays until the new one comes.
    fn load_mentions(&mut self, cwd: std::path::PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        // Marked read now: the picker asks no second time meanwhile.
        self.mention_files.entry(cwd.clone()).or_insert_with(|| (std::time::Instant::now(), Vec::new())).0 = std::time::Instant::now();
        let dir = cwd.clone();
        let job = blocking(cx, move || cmp::mention_entries(&cosmo_core::git::ls_files(&dir)));
        cx.spawn_in(window, async move |this, cx| {
            let entries = job.await.unwrap_or_default();
            let _ = this.update_in(cx, |this, window, cx| {
                this.mention_files.insert(cwd, (std::time::Instant::now(), entries));
                if matches!(this.picker, Some(Picker::Mention { .. })) {
                    this.update_picker(window, cx);
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// Insert the picked row (`None`: the selected one).
    pub(super) fn pick(&mut self, at: Option<usize>, window: &mut Window, cx: &mut Context<Self>) {
        let Some(picker) = self.picker.take() else { return };
        let (token, insert) = match picker {
            Picker::Mention { token, items, sel, .. } => match items.get(at.unwrap_or(sel)) {
                Some((path, _)) => (token, format!("@{path}")),
                None => return,
            },
            Picker::Slash { token, items, sel } => match items.get(at.unwrap_or(sel)) {
                Some(i) => (token, i.insert.clone()),
                None => return,
            },
        };
        let (value, cursor) = {
            let c = self.composer.read(cx);
            (c.value().to_string(), c.cursor())
        };
        let (text, caret) = cmp::replace_token(&value, &token, cursor, &insert);
        self.programmatic = Some(text.clone());
        self.composer.update(cx, |s, cx| {
            s.set_value(text, window, cx);
            s.set_selected_range(caret..caret, cx);
        });
        let focus = self.composer.read(cx).focus_handle(cx);
        window.focus(&focus, cx);
        cx.notify();
    }

    /// Up / Down: move in an open picker, else recall sent prompts while the
    /// draft is empty (or shows a recalled one). False: not handled.
    pub(super) fn composer_arrow(&mut self, up: bool, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if let Some(p) = self.picker.as_mut() {
            let n = p.len();
            if n > 0 {
                let sel = p.sel_mut();
                *sel = if up { (*sel + n - 1) % n } else { (*sel + 1) % n };
                self.picker_follow += 1;
            }
            cx.notify();
            return true;
        }
        let Some(run) = self.run(cx) else { return false };
        let empty = self.composer.read(cx).value().trim().is_empty();
        if !empty && self.recall.is_none() {
            return false;
        }
        let prompts: Vec<String> = self.state.read(cx).orch.as_ref().map(|o| o.turns(&run.id).into_iter().filter(|t| t.user).map(|t| t.text).collect()).unwrap_or_default();
        if prompts.is_empty() {
            return false;
        }
        let next = match (self.recall, up) {
            (None, true) => Some(prompts.len() - 1),
            (None, false) => return false,
            (Some(i), true) => Some(i.saturating_sub(1)),
            (Some(i), false) if i + 1 < prompts.len() => Some(i + 1),
            (Some(_), false) => None,
        };
        let text = next.map(|i| prompts[i].clone()).unwrap_or_default();
        self.set_composer(text, window, cx);
        self.recall = next;
        cx.notify();
        true
    }

    /// Escape in the composer: close the image annotation, the picker,
    /// then the reply or edit strip. False: nothing to close.
    pub(super) fn composer_escape(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
        if self.extras.annotate.take().is_some() {
            cx.notify();
            return true;
        }
        if self.picker.take().is_some() {
            cx.notify();
            return true;
        }
        if self.reply.take().is_some() {
            cx.notify();
            return true;
        }
        if self.editing_queued.take().is_some() {
            self.set_composer(String::new(), window, cx);
            cx.notify();
            return true;
        }
        false
    }

    /// A queued card's control.
    pub(super) fn queue_action(&mut self, run: &str, action: QueueAction, window: &mut Window, cx: &mut Context<Self>) {
        if let QueueAction::Edit(qid) = action {
            let text = self.state.update(cx, |s, _| s.chat(run).and_then(|c| c.queued_ids.iter().position(|q| *q == qid).and_then(|at| c.queued.get(at).cloned())));
            if let Some(text) = text {
                self.editing_queued = Some((run.to_string(), qid));
                self.set_composer(text, window, cx);
                let focus = self.composer.read(cx).focus_handle(cx);
                window.focus(&focus, cx);
            }
            cx.notify();
            return;
        }
        if matches!(action, QueueAction::Delete(_) | QueueAction::Up(_) | QueueAction::Down(_) | QueueAction::Steer(_) | QueueAction::SendAll) {
            // The card being edited may move or go.
            if self.editing_queued.take().is_some() {
                self.set_composer(String::new(), window, cx);
            }
        }
        let run = run.to_string();
        self.state.update(cx, |s, cx| {
            if let Some(o) = s.orch.as_mut() {
                let res = match action {
                    QueueAction::Steer(q) => o.steer_queued(&run, q),
                    QueueAction::Delete(q) => {
                        o.remove_queued(&run, q);
                        Ok(())
                    }
                    QueueAction::Up(q) => {
                        o.move_queued(&run, q, -1);
                        Ok(())
                    }
                    QueueAction::Down(q) => {
                        o.move_queued(&run, q, 1);
                        Ok(())
                    }
                    QueueAction::SendAll => o.send_all_queued(&run),
                    QueueAction::Resume => o.resume_queue(&run),
                    QueueAction::Edit(_) => Ok(()),
                };
                if let Err(e) = res {
                    s.toast(format!("{e}"), true);
                }
            }
            s.changed();
            cx.notify();
        });
    }

}

#[cfg(test)]
mod tests {
    use super::{Piece, is_long, is_mermaid, pieces};

    #[test]
    fn mermaid_fences_in_replies_are_diagrams() {
        let reply = "Here is the flow:\n```mermaid\nflowchart LR\n  A[Start] --> B[Done]\n```\nThat's it.";
        let got = pieces(reply);
        assert_eq!(got.len(), 3);
        let Piece::Code { lang, code } = &got[1] else { panic!("{got:?}") };
        assert!(is_mermaid(lang));
        assert_eq!(code, "flowchart LR\n  A[Start] --> B[Done]");
        // The diagram reader takes the fence's text.
        let d = cosmo_core::mermaid_parse::parse(code).expect("a diagram");
        assert_eq!(d.nodes.len(), 2);
        assert!(is_mermaid("Mermaid"));
        assert!(!is_mermaid("rust") && !is_mermaid(""));
    }

    #[test]
    fn code_blocks_split_from_prose() {
        let got = pieces("Run this:\n```bash\ncargo test\n```\nThen look.");
        assert_eq!(got.len(), 3);
        assert_eq!(got[0], Piece::Text("Run this:".into()));
        assert_eq!(got[1], Piece::Code { lang: "bash".into(), code: "cargo test".into() });
        assert_eq!(got[2], Piece::Text("Then look.".into()));
        assert_eq!(pieces("```\nopen")[0], Piece::Code { lang: String::new(), code: "open".into() });
        assert!(super::ends_in_open_fence("text\n```mermaid\ngraph TD"));
        assert!(!super::ends_in_open_fence("```mermaid\ngraph TD\n```\nafter"));
        assert_eq!(pieces("plain")[0], Piece::Text("plain".into()));
        assert!(is_long(&"x\n".repeat(20)));
        assert!(!is_long("short"));
    }
}
