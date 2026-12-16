//! What the native chat adds around messages: **Fork from this
//! response** under the last reply of a finished turn, **Rewind to here**
//! on a sent message (with "Also rewind workspace files"), `/fork`, `/btw`
//! and `/side`, Mermaid diagrams drawn inside replies (inline
//! visuals), and image annotation before sending ("Annotate").
//!
//! Other inline visuals (charts and mockups) are HTML pages an
//! agent writes for a web view; Cosmo has no web view, so only Mermaid
//! fences are drawn, with Cosmo's own diagram renderer.

use super::AgentsView;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::session::fork::{self, ForkCommand};
use gpui_kit::*;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// A Mermaid picture: the image and its size at 100 %.
type Picture = (Arc<Image>, (u32, u32));

/// Mermaid pictures kept past which those not on screen are let go (see
/// [`ChatExtras::diagrams`]).
const DIAGRAMS_KEPT: usize = 64;

/// Rewind to here asked on a message, waiting for the user's choice.
#[derive(Clone, Debug)]
pub(crate) struct RewindAsk {
    run: String,
    at: usize,
    /// A file snapshot from before the message exists.
    files_available: bool,
    /// Also rewind workspace files.
    files: bool,
}

#[derive(Default)]
pub(crate) struct ChatExtras {
    /// Mermaid pictures by (text hash, dark theme); `None`: not a notation
    /// Cosmo draws (the code stays). With each, the `round` it was last
    /// asked for in.
    diagrams: HashMap<(u64, bool), (Option<Picture>, u64)>,
    /// Counts the times the chat's rows were made: a picture asked for in
    /// the latest is on screen, and stays past the bound (dropping it
    /// would draw it again, and again).
    round: u64,
    pending: HashSet<(u64, bool)>,
    /// Diagrams the user flipped to their code.
    code_shown: HashSet<u64>,
    rewind: Option<RewindAsk>,
    /// The image being annotated.
    pub(crate) annotate: Option<super::annotate::Annotation>,
    /// Images pasted into a session's message box, waiting to go with the
    /// next message (per session).
    pub(crate) attachments: HashMap<String, Vec<super::annotate::Attachment>>,
}

impl ChatExtras {
    /// A drawn Mermaid picture by the key the model gave the script.
    pub(crate) fn picture(&self, key: &str) -> Option<Picture> {
        let (hash, dark) = key.split_once('-')?;
        self.diagrams.get(&(hash.parse().ok()?, dark == "d")).and_then(|(p, _)| p.clone())
    }

    /// The diagram with this key shows its code from now on.
    pub(crate) fn show_code(&mut self, key: &str) {
        if let Some(hash) = key.split_once('-').and_then(|(h, _)| h.parse().ok()) {
            self.code_shown.insert(hash);
        }
    }

    /// The Rewind to here question asked on item `at` of `run`: whether a
    /// file snapshot exists, and whether the files go back too.
    pub(crate) fn rewind_ask(&self, run: &str, at: usize) -> Option<(bool, bool)> {
        self.rewind.as_ref().filter(|a| a.run == run && a.at == at).map(|a| (a.files_available, a.files))
    }

    pub(crate) fn toggle_rewind_files(&mut self) {
        if let Some(a) = self.rewind.as_mut().filter(|a| a.files_available) {
            a.files = !a.files;
        }
    }

    pub(crate) fn cancel_rewind(&mut self) {
        self.rewind = None;
    }

    /// The chat's rows are being made (see `round`).
    pub(crate) fn next_round(&mut self) {
        self.round += 1;
    }

    /// What of these the chat's rows show (Rewind asked, diagrams shown as
    /// code or drawn): the rows are made again when it moves.
    pub(crate) fn hash_shown(&self, h: &mut impl std::hash::Hasher) {
        use std::hash::Hash;
        self.rewind.as_ref().map(|a| (&a.run, a.at, a.files_available, a.files)).hash(h);
        let mut code: Vec<u64> = self.code_shown.iter().copied().collect();
        code.sort_unstable();
        code.hash(h);
        let mut drawn: Vec<((u64, bool), bool)> = self.diagrams.iter().map(|(k, (p, _))| (*k, p.is_some())).collect();
        drawn.sort_unstable();
        drawn.hash(h);
    }
}

/// The key of a Mermaid picture for the script.
pub(crate) fn picture_key(code: &str, dark: bool) -> String {
    format!("{}-{}", text_hash(code), if dark { "d" } else { "l" })
}

fn text_hash(text: &str) -> u64 {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
}

impl AgentsView {
    /// The picture of a Mermaid block, drawn in the background the first
    /// time it is asked for (the code shows meanwhile).
    pub(super) fn diagram(&mut self, code: &str, cx: &mut Context<Self>) -> Option<Picture> {
        let dark = pal(cx).dark;
        let key = (text_hash(code), dark);
        let round = self.extras.round;
        if let Some((found, seen)) = self.extras.diagrams.get_mut(&key) {
            *seen = round;
            return found.clone();
        }
        if self.extras.pending.insert(key) {
            let text = code.to_string();
            let job = blocking(cx, move || crate::editor::mermaid::render(&text, dark));
            cx.spawn(async move |this, cx| {
                let res = job.await.flatten();
                let _ = this.update(cx, |this, cx| {
                    this.extras.pending.remove(&key);
                    // Kept for the chat looked at now, not every diagram
                    // ever drawn (each is a picture): past the bound those
                    // not on screen are let go.
                    let now = this.extras.round;
                    if this.extras.diagrams.len() >= DIAGRAMS_KEPT {
                        this.extras.diagrams.retain(|_, (_, seen)| *seen == now);
                    }
                    this.extras.diagrams.insert(key, (res, now));
                    cx.notify();
                });
            })
            .detach();
        }
        None
    }

    /// Whether a Mermaid block shows its code (the user chose so).
    pub(super) fn diagram_as_code(&self, code: &str) -> bool {
        self.extras.code_shown.contains(&text_hash(code))
    }

    /// Fork the session (Fork from this response, `/fork`, `/btw`):
    /// the new session opens.
    pub(super) fn fork_from(&mut self, run: &str, at: Option<usize>, question: Option<String>, cx: &mut Context<Self>) {
        let run = run.to_string();
        self.state.update(cx, |s, cx| {
            let res = match s.orch.as_mut() {
                Some(o) => o.fork(&run, at, question.as_deref()),
                None => Err(anyhow::anyhow!("no workspace")),
            };
            match res {
                Ok(new) => {
                    s.selected_run = Some(new);
                    s.toast(t(if question.is_some() { "chat.side_started" } else { "chat.forked" }), false);
                }
                Err(e) => s.toast(format!("{e}"), true),
            }
            s.changed();
            cx.notify();
        });
    }

    /// `/fork`, `/btw <question>`, `/side <question>`, `/exit` from the
    /// composer. True when the draft was one.
    pub(super) fn fork_command(&mut self, run: &RunInfo, text: &str, cx: &mut Context<Self>) -> bool {
        match fork::parse_command(text) {
            Some(ForkCommand::Fork) => self.fork_from(&run.id, None, None, cx),
            Some(ForkCommand::Side(q)) => self.fork_from(&run.id, None, Some(q), cx),
            // As the header's stop button: the session ends, its chat stays.
            Some(ForkCommand::Exit) => self.stop(run.id.clone(), cx),
            None => return false,
        }
        true
    }

    pub(super) fn ask_rewind(&mut self, run: &str, at: usize, cx: &mut Context<Self>) {
        let check = self.state.read(cx).orch.as_ref().map(|o| o.rewind_check(run, at));
        match check {
            Some(Ok(c)) => self.extras.rewind = Some(RewindAsk { run: run.to_string(), at, files_available: c.files, files: false }),
            Some(Err(e)) => self.state.update(cx, |s, _| s.toast(format!("{e}"), true)),
            None => {}
        }
        cx.notify();
    }

    pub(super) fn do_rewind(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(ask) = self.extras.rewind.take() else { return };
        let res = self.state.update(cx, |s, cx| {
            let res = match s.orch.as_mut() {
                Some(o) => o.rewind(&ask.run, ask.at, ask.files),
                None => Err(anyhow::anyhow!("no workspace")),
            };
            s.changed();
            cx.notify();
            res
        });
        match res {
            Ok(text) => {
                // The message comes back to the composer to edit and resend.
                self.set_composer(text, window, cx);
                let focus = self.composer.read(cx).focus_handle(cx);
                window.focus(&focus, cx);
            }
            Err(e) => self.state.update(cx, |s, _| s.toast(format!("{e}"), true)),
        }
        cx.notify();
    }

    /// Is the draft `/btw …` or `/side …` (a side chat)?
    pub(super) fn side_draft(&self, cx: &App) -> bool {
        fork::is_side_draft(self.composer.read(cx).value().as_ref())
    }
}
