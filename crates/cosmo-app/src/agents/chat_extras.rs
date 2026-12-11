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
use gpui_kit::assets::IconName;
use gpui_kit::*;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// A Mermaid picture: the image and its size at 100 %.
type Picture = (Arc<Image>, (u32, u32));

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
    /// Cosmo draws (the code stays).
    diagrams: HashMap<(u64, bool), Option<Picture>>,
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
        if let Some(found) = self.extras.diagrams.get(&key) {
            return found.clone();
        }
        if self.extras.pending.insert(key) {
            let text = code.to_string();
            let job = blocking(cx, move || crate::editor::mermaid::render(&text, dark));
            cx.spawn(async move |this, cx| {
                let res = job.await.flatten();
                let _ = this.update(cx, |this, cx| {
                    this.extras.pending.remove(&key);
                    this.extras.diagrams.insert(key, res);
                    cx.notify();
                });
            })
            .detach();
        }
        None
    }

    /// A drawn Mermaid block: the picture, with Copy code and a switch to its code.
    pub(super) fn diagram_card(&self, ix: usize, k: usize, code: &str, pic: Picture, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (image, (w, h)) = pic;
        let copy = code.to_string();
        let hash = text_hash(code);
        col()
            .rounded(px(8.))
            .overflow_hidden()
            .border_1()
            .border_color(p.card_line)
            .bg(p.card)
            .child(
                row()
                    .h(px(28.))
                    .pl(px(10.))
                    .pr(px(4.))
                    .gap(px(6.))
                    .border_b_1()
                    .border_color(p.card_line)
                    .text_size(px(11.))
                    .text_color(p.fg3)
                    .child(ico(IconName::Workflow, 12., p.fg3))
                    .child(div().flex_1().child(t("chat.diagram")))
                    .child(btn_icon(SharedString::from(format!("diagram-code-{ix}-{k}")), IconName::Code, t("chat.show_code"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                        this.extras.code_shown.insert(hash);
                        cx.notify();
                    })))
                    .child(btn_icon(SharedString::from(format!("diagram-copy-{ix}-{k}")), IconName::Copy, t("chat.copy_code"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                        cx.write_to_clipboard(ClipboardItem::new_string(copy.clone()));
                        this.state.update(cx, |s, _| s.toast(t("chat.copied"), false));
                        cx.notify();
                    }))),
            )
            .child(
                div()
                    .w_full()
                    .h(px((h as f32).clamp(40., 520.)))
                    .p(px(12.))
                    .flex()
                    .justify_center()
                    .child(img(image).max_w(px(w as f32)).size_full().object_fit(ObjectFit::ScaleDown)),
            )
            .into_any_element()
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

    /// The hover action under the last reply of a finished turn.
    pub(super) fn fork_action(&self, run: &str, ix: usize, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let group = SharedString::from(format!("reply-{ix}"));
        let run = run.to_string();
        row()
            .mt(px(2.))
            .gap(px(4.))
            .invisible()
            .group_hover(group, |s| s.visible())
            .child(
                hit(("fork", ix))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .px(px(6.))
                    .py(px(2.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .text_size(px(12.))
                    .text_color(p.fg3)
                    .hover(|s| s.bg(p.hover).text_color(p.fg))
                    .child(ico(IconName::GitFork, 12., p.fg3))
                    .child(t("chat.fork_here"))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.fork_from(&run, Some(ix), None, cx);
                    })),
            )
            .into_any_element()
    }

    /// The hover action under a sent message: Rewind to here.
    pub(super) fn rewind_action(&self, run: &RunInfo, ix: usize, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let group = SharedString::from(format!("prompt-{ix}"));
        let id = run.id.clone();
        row()
            .w_full()
            .justify_end()
            .mt(px(2.))
            .invisible()
            .group_hover(group, |s| s.visible())
            .child(
                hit(("rewind", ix))
                    .flex()
                    .items_center()
                    .gap(px(6.))
                    .px(px(6.))
                    .py(px(2.))
                    .rounded(px(6.))
                    .cursor_pointer()
                    .text_size(px(12.))
                    .text_color(p.fg3)
                    .hover(|s| s.bg(p.hover).text_color(p.fg))
                    .child(ico(IconName::Undo2, 12., p.fg3))
                    .child(t("chat.rewind_here"))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.stop_propagation();
                        this.ask_rewind(&id, ix, cx);
                    })),
            )
            .into_any_element()
    }

    fn ask_rewind(&mut self, run: &str, at: usize, cx: &mut Context<Self>) {
        let check = self.state.read(cx).orch.as_ref().map(|o| o.rewind_check(run, at));
        match check {
            Some(Ok(c)) => self.extras.rewind = Some(RewindAsk { run: run.to_string(), at, files_available: c.files, files: false }),
            Some(Err(e)) => self.state.update(cx, |s, _| s.toast(format!("{e}"), true)),
            None => {}
        }
        cx.notify();
    }

    fn do_rewind(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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

    /// The Rewind to here question under the message it was asked on.
    pub(super) fn rewind_prompt(&self, run: &str, ix: usize, cx: &mut Context<Self>) -> Option<AnyElement> {
        let ask = self.extras.rewind.as_ref().filter(|a| a.run == run && a.at == ix)?;
        let p = pal(cx);
        let (available, on) = (ask.files_available, ask.files);
        let files = row()
            .id("rewind-files")
            .w_full()
            .items_start()
            .gap(px(8.))
            .text_size(px(12.))
            .text_color(if available { p.fg2 } else { p.fg4 })
            .when(available, |d| d.cursor_pointer())
            .child(ico(if on { IconName::SquareCheck } else { IconName::Square }, 14., if on { p.accent_text } else { p.fg3 }))
            .child(div().flex_1().min_w_0().whitespace_normal().child(t(if available { "chat.rewind_files" } else { "chat.rewind_no_files" })))
            .on_click(cx.listener(move |this, _, _, cx| {
                if let Some(a) = this.extras.rewind.as_mut().filter(|a| a.files_available) {
                    a.files = !a.files;
                }
                cx.notify();
            }));
        Some(
            card(cx)
                .id(("rewind-ask", ix))
                .mt(px(6.))
                .ml_auto()
                .max_w(px(420.))
                .px(px(14.))
                .py(px(12.))
                .gap(px(10.))
                .child(div().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(t("chat.rewind_title")))
                .child(div().text_size(px(12.)).text_color(p.fg3).whitespace_normal().child(t("chat.rewind_detail")))
                .child(files)
                .child(
                    row()
                        .gap(px(8.))
                        .child(div().flex_1())
                        .child(btn("rewind-cancel", t("common.cancel"), Btn::Secondary, true, cx).on_click(cx.listener(|this, _, _, cx| {
                            this.extras.rewind = None;
                            cx.notify();
                        })))
                        .child(btn("rewind-go", t("chat.rewind"), Btn::Primary, true, cx).on_click(cx.listener(|this, _, window, cx| this.do_rewind(window, cx)))),
                )
                .into_any_element(),
        )
    }

    /// The composer's Side chat pill while the draft is `/btw …` or `/side …`.
    pub(super) fn side_pill(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let draft = self.composer.read(cx).value().to_string();
        if !fork::is_side_draft(&draft) {
            return None;
        }
        let p = pal(cx);
        let fs = self.chat_text(cx);
        Some(
            row()
                .gap(px(6.))
                .mb(px(6.))
                .child(
                    row()
                        .gap(px(6.))
                        .px(px(8.))
                        .py(px(2.))
                        .rounded(px(999.))
                        .bg(p.bubble)
                        .text_size(px(fs - 2.))
                        .text_color(p.fg2)
                        .child(ico(IconName::MessageSquarePlus, fs - 1., p.fg3))
                        .child(t("chat.side_chat")),
                )
                .child(div().min_w_0().truncate().text_size(px(fs - 2.)).text_color(p.fg3).child(t("chat.side_hint")))
                .into_any_element(),
        )
    }
}
