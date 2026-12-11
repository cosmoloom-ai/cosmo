//! The chat composer's helpers: the `@`
//! file and `/` command pickers, the queued-message cards (Steer, Edit,
//! reorder, Delete, Send all, Resume), the reply and edit strips, prompt
//! recall with Up / Down, the plan (todo) panel above the composer, the
//! context ring beside the model chip, and the pieces of a message (code
//! blocks with Copy, long messages folded).

use gpui_kit::component::scroll::ScrollableElement as _;
use super::{AgentsView, short_agent};
use crate::theme::{alpha, pal};
use crate::ui::*;
use cosmo_core::orchestrator::RunInfo;
use cosmo_core::session::composer::{self as cmp, SlashItem, SlashKind, Token};
use cosmo_core::session::{ContextUsage, PlanStep, StepStatus};
use gpui_kit::assets::IconName;
use gpui_kit::*;

/// Rows a picker shows.
const PICKER_ROWS: usize = 8;

/// The picker open over the composer.
pub(crate) enum Picker {
    Mention { token: Token, items: Vec<(String, bool)>, sel: usize, loading: bool },
    Slash { token: Token, items: Vec<SlashItem>, sel: usize },
}

impl Picker {
    fn len(&self) -> usize {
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

/// What a queued card's control does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum QueueAction {
    Steer(usize),
    Edit(usize),
    Delete(usize),
    Up(usize),
    Down(usize),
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
            if loading {
                self.load_mentions(run.cwd.clone(), window, cx);
            }
            let items = self.mention_files.get(&run.cwd).map(|e| cmp::rank_mentions(&token.query, e, PICKER_ROWS)).unwrap_or_default();
            self.picker = Some(Picker::Mention { token, items, sel: 0, loading });
            self.picker_follow.set(true);
            return;
        }
        if let Some(token) = cmp::token_at(&value, cursor, '/') {
            let key = (run.agent.id().to_string(), run.cwd.clone());
            let rows = self
                .slash_rows
                .entry(key)
                .or_insert_with(|| cmp::slash_items(run.agent, &cmp::Places::user(&run.cwd)))
                .clone();
            let items = cmp::filter_slash(&rows, &token.query, 40);
            self.picker = (!items.is_empty()).then_some(Picker::Slash { token, items, sel: 0 });
            self.picker_follow.set(true);
            return;
        }
        self.picker = None;
    }

    /// The workspace's files for `@`, read off the UI thread.
    fn load_mentions(&mut self, cwd: std::path::PathBuf, window: &mut Window, cx: &mut Context<Self>) {
        self.mention_files.insert(cwd.clone(), Vec::new());
        let dir = cwd.clone();
        let job = blocking(cx, move || cmp::mention_entries(&cosmo_core::git::ls_files(&dir)));
        cx.spawn_in(window, async move |this, cx| {
            let entries = job.await.unwrap_or_default();
            let _ = this.update_in(cx, |this, window, cx| {
                this.mention_files.insert(cwd, entries);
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
                self.picker_follow.set(true);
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

    /// Escape in the composer: close the picker, then the reply or edit
    /// strip. False: nothing to close.
    pub(super) fn composer_escape(&mut self, window: &mut Window, cx: &mut Context<Self>) -> bool {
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
        if let QueueAction::Edit(at) = action {
            let text = self.state.update(cx, |s, _| s.chat(run).and_then(|c| c.queued.get(at).cloned()));
            if let Some(text) = text {
                self.editing_queued = Some((run.to_string(), at));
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
                    QueueAction::Steer(at) => o.steer_queued(&run, at),
                    QueueAction::Delete(at) => {
                        o.remove_queued(&run, at);
                        Ok(())
                    }
                    QueueAction::Up(at) => {
                        o.move_queued(&run, at, at.saturating_sub(1));
                        Ok(())
                    }
                    QueueAction::Down(at) => {
                        o.move_queued(&run, at, at + 1);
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

    /// Queued messages as cards above the composer (queue): each
    /// with Steer (into the running turn), Edit, move and Delete; Send all
    /// and Resume above them.
    pub(super) fn queue_cards(&self, r: &RunInfo, queued: &[String], paused: bool, cx: &mut Context<Self>) -> Option<AnyElement> {
        if queued.is_empty() {
            return None;
        }
        let p = pal(cx);
        let fs = self.chat_text(cx);
        let live = r.state.is_live();
        let editing = self.editing_queued.as_ref().filter(|(id, _)| *id == r.id).map(|(_, at)| *at);
        let note = if paused {
            t("chat.queue_paused")
        } else if live {
            tf("chat.queue_note", &[("agent", short_agent(r))])
        } else {
            t("chat.not_sent")
        };
        let ctl = |id: SharedString, icon: IconName, tip: String, action: QueueAction, run: String, cx: &mut Context<Self>| {
            icon_button_sized(id, icon, tip, 24., 12., cx).on_click(cx.listener(move |this, _, window, cx| {
                cx.stop_propagation();
                this.queue_action(&run, action, window, cx);
            }))
        };
        let mut head = row()
            .gap(px(8.))
            .text_size(px(fs - 1.))
            .text_color(if paused { p.st_wait_text } else { p.fg3 })
            .child(ico(if paused { IconName::Pause } else { IconName::ListOrdered }, 12., p.fg3))
            .child(div().flex_1().min_w_0().truncate().child(format!("{} \u{b7} {note}", tf("chat.queued_n", &[("n", &queued.len().to_string())]))));
        if paused {
            let run = r.id.clone();
            head = head.child(btn("q-resume", t("chat.resume_queue"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, window, cx| this.queue_action(&run, QueueAction::Resume, window, cx))));
        }
        if queued.len() > 1 {
            let run = r.id.clone();
            head = head.child(btn("q-send-all", t("chat.send_all"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, window, cx| this.queue_action(&run, QueueAction::SendAll, window, cx))));
        }
        let mut list = col().gap(px(6.)).child(head);
        for (i, text) in queued.iter().enumerate() {
            let run = r.id.clone();
            let mut controls = row().gap(px(2.)).flex_none();
            if live {
                controls = controls.child(ctl(SharedString::from(format!("q-steer-{i}")), IconName::CornerDownRight, t("chat.steer"), QueueAction::Steer(i), run.clone(), cx));
            }
            controls = controls.child(ctl(SharedString::from(format!("q-edit-{i}")), IconName::Pencil, t("chat.edit_queued"), QueueAction::Edit(i), run.clone(), cx));
            if i > 0 {
                controls = controls.child(ctl(SharedString::from(format!("q-up-{i}")), IconName::ChevronUp, t("chat.move_up"), QueueAction::Up(i), run.clone(), cx));
            }
            if i + 1 < queued.len() {
                controls = controls.child(ctl(SharedString::from(format!("q-down-{i}")), IconName::ChevronDown, t("chat.move_down"), QueueAction::Down(i), run.clone(), cx));
            }
            controls = controls.child(ctl(SharedString::from(format!("q-del-{i}")), IconName::X, t("chat.delete_queued"), QueueAction::Delete(i), run, cx));
            list = list.child(
                hit(SharedString::from(format!("queued-{i}")))
                    .flex()
                    .flex_row()
                    .items_start()
                    .gap(px(8.))
                    .px(px(12.))
                    .py(px(8.))
                    .rounded(px(8.))
                    .bg(p.bubble)
                    .when(editing == Some(i), |d| d.border_1().border_color(p.accent))
                    .child(div().flex_1().min_w_0().text_size(px(fs)).line_height(px(fs + 7.)).text_color(p.fg2).whitespace_normal().child(selectable(("qt", i), cosmo_core::session::clip(text, 600), cx)))
                    .child(controls),
            );
        }
        Some(list.into_any_element())
    }

    /// The strip above the draft: replying to a message, or editing a
    /// queued one (× or Esc cancels).
    pub(super) fn composer_strip(&self, r: &RunInfo, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let (icon, label, body) = if let Some((_, _, quote)) = self.reply.as_ref().filter(|(id, _, _)| *id == r.id) {
            (IconName::Reply, t("chat.replying"), quote.lines().next().unwrap_or_default().trim_start_matches("> ").to_string())
        } else if self.editing_queued.as_ref().is_some_and(|(id, _)| *id == r.id) {
            (IconName::Pencil, t("chat.editing_queued"), t("chat.editing_hint"))
        } else {
            return None;
        };
        let jump = self.reply.as_ref().map(|(_, ix, _)| *ix);
        let fs = self.chat_text(cx);
        let key = SharedString::from(format!("composer-strip-in-{label}"));
        Some(
            crate::ui::motion::fade_in(hit("composer-strip")
                .flex()
                .flex_row()
                .items_center()
                .gap(px(8.))
                .mb(px(6.))
                .px(px(8.))
                .py(px(4.))
                .rounded(px(6.))
                .bg(p.bubble)
                .text_size(px(fs - 1.))
                .text_color(p.fg2)
                .cursor_pointer()
                .child(ico(icon, 12., p.fg3))
                .child(div().flex_none().font_weight(FontWeight::MEDIUM).child(label))
                .child(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(body))
                .child(icon_button_sized("strip-x", IconName::X, t("common.cancel"), 20., 12., cx).on_click(cx.listener(|this, _, window, cx| {
                    cx.stop_propagation();
                    this.composer_escape(window, cx);
                })))
                // Click: back to the message replied to.
                .on_click(cx.listener(move |this, _, _, cx| {
                    if let Some(ix) = jump {
                        this.scroll_to_entry = Some(ix);
                        cx.notify();
                    }
                })), key, crate::ui::motion::QUICK)
                .into_any_element(),
        )
    }

    /// The `@` / `/` picker above the composer.
    pub(super) fn picker_view(&self, cx: &mut Context<Self>) -> Option<AnyElement> {
        let p = pal(cx);
        let picker = self.picker.as_ref()?;
        // The picker reads at the chat's text size (Settings › chat look).
        let fs = self.chat_text(cx);
        // Rows with section labels between them: `chosen` is the chosen
        // row's place among all of them, to scroll to.
        let mut rows: Vec<AnyElement> = Vec::new();
        let mut chosen = 0;
        match picker {
            Picker::Mention { items, sel, loading, .. } => {
                if items.is_empty() {
                    rows.push(div().px(px(12.)).py(px(6.)).text_size(px(fs - 1.)).text_color(p.fg3).child(t(if *loading { "chat.mention_loading" } else { "chat.mention_none" })).into_any_element());
                }
                for (i, (path, dir)) in items.iter().enumerate() {
                    let (folder, name) = split_path(path.trim_end_matches('/'));
                    if i == *sel {
                        chosen = rows.len();
                    }
                    rows.push(
                        picker_row(i, i == *sel, fs, cx)
                            .child(ico(if *dir { IconName::Folder } else { IconName::File }, fs + 1., p.fg3))
                            .child(div().flex_none().text_color(p.fg).child(if *dir { format!("{name}/") } else { name }))
                            .child(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(folder))
                            .on_click(cx.listener(move |this, _, window, cx| this.pick(Some(i), window, cx)))
                            .into_any_element(),
                    );
                }
            }
            Picker::Slash { items, sel, .. } => {
                let mut last: Option<SlashKind> = None;
                for (i, item) in items.iter().enumerate() {
                    if last != Some(item.kind) {
                        last = Some(item.kind);
                        rows.push(div().px(px(12.)).pt(px(6.)).pb(px(2.)).child(section_label(t(if item.kind == SlashKind::Skill { "chat.skills" } else { "chat.commands" }), cx)).into_any_element());
                    }
                    // The first row brings its section label into view too.
                    if i == *sel {
                        chosen = if i == 0 { 0 } else { rows.len() };
                    }
                    rows.push(
                        picker_row(i, i == *sel, fs, cx)
                            .child(div().flex_none().font_family(crate::fonts::MONO).text_color(p.fg).child(item.insert.clone()))
                            .when(!item.hint.is_empty(), |d| d.child(div().flex_none().font_family(crate::fonts::MONO).text_color(p.fg4).child(item.hint.clone())))
                            .child(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(item.description.clone()))
                            .on_click(cx.listener(move |this, _, window, cx| this.pick(Some(i), window, cx)))
                            .into_any_element(),
                    );
                }
            }
        }
        if self.picker_follow.replace(false) {
            self.picker_scroll.scroll_to_item(chosen);
        }
        // Scrolls (wheel or ↑/↓), with a scrollbar, past what 320 px shows.
        let list = div()
            .id("composer-picker-list")
            .max_h(px(320.))
            .overflow_y_scroll()
            .track_scroll(&self.picker_scroll)
            .py(px(4.))
            .children(rows)
            .vertical_scrollbar(&self.picker_scroll);
        let card = card(cx)
            .id("composer-picker")
            .mb(px(8.))
            .overflow_hidden()
            // The wheel scrolls the list, not the conversation under it.
            .occlude()
            .child(list)
            .child(row().gap(px(6.)).px(px(12.)).py(px(6.)).border_t_1().border_color(p.card_line).text_size(px(11.)).text_color(p.fg3).child(kbd("\u{2191}\u{2193}", cx)).child(kbd("Enter", cx)).child(kbd("Esc", cx)));
        // Rises out of the composer when `@` or `/` opens it.
        let kind = if matches!(picker, Picker::Mention { .. }) { "mention" } else { "slash" };
        Some(crate::ui::motion::enter(card, SharedString::from(format!("composer-picker-in-{kind}")), 0., 6., crate::ui::motion::QUICK).into_any_element())
    }

    /// The latest plan, folded to one line or open, above the composer
    /// (progress panel).
    pub(super) fn plan_panel(&self, steps: &[PlanStep], cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let done = steps.iter().filter(|s| s.status == StepStatus::Completed).count();
        let current = steps.iter().find(|s| s.status == StepStatus::InProgress).or_else(|| steps.iter().find(|s| s.status == StepStatus::Pending));
        let folded = self.plan_folded;
        let fs = self.chat_text(cx);
        let head = row()
            .id("plan-head")
            .gap(px(8.))
            .px(px(12.))
            .h(px(fs + 19.))
            .cursor_pointer()
            .text_size(px(fs - 1.))
            .text_color(p.fg2)
            .child(ico(IconName::ListTodo, 13., p.fg3))
            .child(div().flex_none().font_weight(FontWeight::MEDIUM).child(tf("chat.plan_progress", &[("done", &done.to_string()), ("n", &steps.len().to_string())])))
            .child(div().flex_1().min_w_0().truncate().text_color(p.fg3).child(current.map(|s| s.text.clone()).unwrap_or_default()))
            .child(ico(if folded { IconName::ChevronUp } else { IconName::ChevronDown }, 12., p.fg4))
            .on_click(cx.listener(|this, _, _, cx| {
                this.plan_folded = !this.plan_folded;
                cx.notify();
            }));
        card(cx)
            .id("plan-panel")
            .mb(px(8.))
            .overflow_hidden()
            .child(head)
            .when(!folded, |d| d.child(crate::ui::motion::enter(div().px(px(12.)).pb(px(8.)).child(checklist(steps, fs, cx)), "plan-open-in", 0., -4., crate::ui::motion::QUICK)))
            .into_any_element()
    }
}

/// A picker row at the chat's text size `fs` (13 by default).
fn picker_row(i: usize, selected: bool, fs: f32, cx: &App) -> Stateful<Div> {
    let p = pal(cx);
    div()
        .id(("pick", i))
        .flex()
        .flex_row()
        .items_center()
        .gap(px(8.))
        .h(px(fs + 15.))
        .mx(px(4.))
        .px(px(8.))
        .rounded(px(6.))
        .text_size(px(fs - 1.))
        .cursor_pointer()
        .when(selected, |d| d.bg(p.active))
        .hover(|s| s.bg(p.hover))
}

/// A plan's steps with their state (done, doing, to do), at the chat's
/// text size `size`.
pub(crate) fn checklist(steps: &[PlanStep], size: f32, cx: &App) -> AnyElement {
    let p = pal(cx);
    col()
        .gap(px(4.))
        .children(steps.iter().enumerate().map(|(i, s)| {
            let (icon, color, text) = match s.status {
                StepStatus::Completed => (IconName::SquareCheckBig, p.st_done, p.fg3),
                StepStatus::InProgress => (IconName::CircleDot, p.accent_text, p.fg),
                StepStatus::Pending => (IconName::Square, p.fg4, p.fg2),
            };
            row()
                .id(("step", i))
                .items_start()
                .gap(px(8.))
                .text_size(px(size))
                .line_height(px(size + 7.))
                .child(div().flex_none().pt(px((size - 7.) / 2.)).child(ico(icon, size, color)))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .text_color(text)
                        .when(s.status == StepStatus::Completed, |d| d.line_through())
                        .when(s.status == StepStatus::InProgress, |d| d.font_weight(FontWeight::MEDIUM))
                        .child(s.text.clone()),
                )
        }))
        .into_any_element()
}

/// The context ring: how much of the window the conversation uses, with
/// the token breakdown in its tooltip (ring beside the model chip).
pub(crate) fn context_ring(u: &ContextUsage, cx: &App) -> AnyElement {
    let p = pal(cx);
    let f = u.fraction();
    let color = if f >= 0.9 { p.st_err } else if f >= 0.75 { p.st_wait } else { p.accent };
    let track = alpha(p.fg4, 0.35);
    let ring = canvas(
        |_, _, _| {},
        move |bounds, _, window, _| {
            let c = bounds.center();
            let r = bounds.size.width.min(bounds.size.height) / 2. - px(1.5);
            let arc = |from: f32, to: f32, color: Hsla, window: &mut Window| {
                let steps = ((to - from) * 48.).ceil().max(1.) as usize;
                let mut pb = PathBuilder::stroke(px(2.));
                for k in 0..=steps {
                    let a = (from + (to - from) * k as f32 / steps as f32) * std::f32::consts::TAU - std::f32::consts::FRAC_PI_2;
                    let pt = point(c.x + r * a.cos(), c.y + r * a.sin());
                    if k == 0 {
                        pb.move_to(pt);
                    } else {
                        pb.line_to(pt);
                    }
                }
                if let Ok(path) = pb.build() {
                    window.paint_path(path, color);
                }
            };
            arc(0., 1., track, window);
            if f > 0. {
                arc(0., f.max(0.02), color, window);
            }
        },
    )
    .size(px(14.));
    let k = |n: u64| if n >= 1000 { format!("{:.1}k", n as f64 / 1000.) } else { n.to_string() };
    let tip = format!(
        "{}\n{} {} / {}\n{}: {} \u{b7} {}: {} \u{b7} {}: {} \u{b7} {}: {}",
        t("chat.context"),
        format_args!("{:.0}%", f * 100.),
        k(u.used()),
        k(u.window()),
        t("chat.ctx_input"),
        k(u.input),
        t("chat.ctx_cached"),
        k(u.cache_read),
        t("chat.ctx_cache_write"),
        k(u.cache_write),
        t("chat.ctx_output"),
        k(u.output)
    );
    row()
        .id("ctx-ring")
        .gap(px(4.))
        .px(px(6.))
        .h(px(24.))
        .rounded(px(6.))
        .text_size(px(11.))
        .text_color(p.fg3)
        .hover(|s| s.bg(p.hover))
        .tooltip(move |w, cx| gpui_kit::component::tooltip::Tooltip::new(tip.clone()).build(w, cx))
        .child(ring)
        .child(format!("{:.0}%", f * 100.))
        .into_any_element()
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
        assert_eq!(pieces("plain")[0], Piece::Text("plain".into()));
        assert!(is_long(&"x\n".repeat(20)));
        assert!(!is_long("short"));
    }
}
