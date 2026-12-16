//! The chat of a session, from core's session chat (`Orchestrator::chat`):
//! what its rows are made of (see [`super::model`]), its keys, Find in
//! chat, the right-click menu, approvals and answers, subagent
//! transcripts, and the diff lines cards and the code viewer show.

use super::AgentsView;
use crate::state::Answer;
use crate::theme::pal;
use crate::ui::*;
use cosmo_core::git::{DiffLine, LineKind};
use cosmo_core::orchestrator::{Applied, ChatView, RunInfo, RunState};
use cosmo_core::providers::Permission;
use cosmo_core::session::{self, ChatEntry, ChatItem, PermissionState};
use gpui_kit::*;
use gpui_kit::assets::IconName;

actions!(chat, [CycleAccess, ComposerUp, ComposerDown, ComposerTab, ComposerEscape, ComposerEnter, FindInChat]);

/// Shift+Tab in the chat's message box cycles the agent's permission mode,
/// as in its own terminal ("mode" key sends Shift+Tab to Claude).
/// Bound on the text field itself (`Chat > Input`, bound after the kit's
/// keys): there the field's own Shift+Tab (outdent) would take the key
/// first, since GPUI runs key bindings before any key-down listener. Up /
/// Down (picker rows, prompt recall), Tab (pick) and Escape (close the
/// picker or a strip) are bound the same way and pass the key on to the
/// field when they have nothing to do. Enter sends (or picks in an open
/// picker) and Shift+Enter starts a new line; Ctrl+Enter (Cmd+Enter) still
/// steers into the running turn. Ctrl+F (Cmd+F) finds in the chat.
pub(crate) fn bind_keys(cx: &mut App) {
    cx.bind_keys([
        KeyBinding::new("shift-tab", CycleAccess, Some("Chat > Input")),
        KeyBinding::new("up", ComposerUp, Some("Chat > Input")),
        KeyBinding::new("down", ComposerDown, Some("Chat > Input")),
        KeyBinding::new("tab", ComposerTab, Some("Chat > Input")),
        KeyBinding::new("escape", ComposerEscape, Some("Chat > Input")),
        KeyBinding::new("enter", ComposerEnter, Some("Chat > Input")),
        KeyBinding::new(if cfg!(target_os = "macos") { "cmd-f" } else { "ctrl-f" }, FindInChat, Some("Chat")),
    ]);
}

/// A run of this many steps (thoughts, tool calls) in a row folds into one row.
pub(super) const STEP_RUN: usize = 3;

/// Searchable text of a chat item (Find in chat).
pub(super) fn item_text(item: &ChatItem) -> Option<String> {
    match item {
        // Reasoning is not shown, so it is not searched either.
        ChatItem::Thinking { .. } => None,
        ChatItem::UserMessage { text } | ChatItem::AgentText { text } | ChatItem::Error { text } | ChatItem::Status { text } => Some(text.clone()),
        ChatItem::Message { from, text } => Some(format!("{from} {text}")),
        ChatItem::ToolCall { name, input, output, .. } => Some(format!("{name} {input} {}", output.as_deref().unwrap_or_default())),
        ChatItem::Diff { file, .. } => Some(file.clone()),
        ChatItem::Plan { steps } => Some(steps.iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join("\n")),
        ChatItem::Ask { text, .. } => Some(text.clone()),
        ChatItem::Done { summary, .. } => Some(summary.clone()),
        ChatItem::PermissionRequest { tool, detail, .. } => Some(format!("{tool} {detail}")),
    }
}

/// A step that folds with its neighbours.
pub(super) fn is_step(item: &ChatItem) -> bool {
    matches!(item, ChatItem::ToolCall { .. } | ChatItem::Thinking { .. })
}

/// Shown before "N earlier steps" folds the rest.
pub(super) const VISIBLE_STEPS: usize = 8;

/// How long after it arrived a chat item is drawn with its entrance (the
/// animation itself is shorter; this only bounds when it may start).
pub(super) const ARRIVAL: std::time::Duration = std::time::Duration::from_millis(400);

/// The end of a chat that is not one of its items.
pub(super) enum Tail {
    /// The agent works: its last line (or "Working") and since when.
    Working { label: String, since: i64 },
    /// The agent waits at a prompt only its terminal shows.
    TerminalWait,
}

pub(super) fn is_shell(tool: &str) -> bool {
    matches!(tool, "Bash" | "shell" | "run_shell_command" | "exec_command" | "local_shell")
}

/// The card waiting for Allow once / Deny that entry `e` is, if any.
pub(super) fn open_approval(run: &str, e: &ChatEntry) -> Option<Answer> {
    match &e.item {
        ChatItem::PermissionRequest { id, state: PermissionState::Pending, .. } => Some(Answer::Permission { run: run.to_string(), request: id.clone() }),
        ChatItem::Ask { item, approval: true, state: PermissionState::Pending, .. } => Some(Answer::Inbox(item.clone())),
        _ => None,
    }
}

pub(super) fn is_open_card(e: &ChatEntry) -> bool {
    matches!(&e.item, ChatItem::PermissionRequest { state: PermissionState::Pending, .. } | ChatItem::Ask { state: PermissionState::Pending, .. })
}

/// The end of the chat. Working reads the session as it is now (`run`),
/// never the chat's cached copy (kept until the chat changes, and a turn
/// ends without changing it), and only once there is a conversation: the
/// chat takes every working state from the live session, and keeps its
/// empty state (no spinner) for a chat without messages until the agent's
/// session is known.
pub(super) fn tail(run: &RunInfo, chat: Option<&ChatView>) -> Option<Tail> {
    let entries = chat.map(|c| &c.entries[..]).unwrap_or_default();
    let working = run.state == RunState::Working && (!entries.is_empty() || run.session.is_some());
    if working {
        let label = run.last_line.trim();
        let label = if label.is_empty() || label.chars().count() > 80 { t("agentstate.working") } else { label.to_string() };
        Some(Tail::Working { label, since: run.started })
    } else if run.state == RunState::Waiting && !entries.iter().any(is_open_card) {
        Some(Tail::TerminalWait)
    } else {
        None
    }
}

/// The access mode Shift+Tab moves to, in the agent's own cycle order
/// (Claude: default → accept edits → plan → default); `None` when the agent
/// cannot switch while it runs.
pub(super) fn next_access(agent: cosmo_core::providers::AgentKind, current: Permission) -> Option<Permission> {
    let cycle = session::live_controls(agent).mode_cycle?;
    let order: Vec<Permission> = [Permission::Cli, Permission::Auto, Permission::Plan].into_iter().filter(|p| cycle.knows(*p)).collect();
    let at = order.iter().position(|p| *p == current).unwrap_or(0);
    order.get((at + 1) % order.len().max(1)).copied()
}

/// "Allowed once · cargo test" for a settled card.
pub(super) fn settled_label(state: PermissionState, approval: bool) -> (&'static str, bool) {
    match state {
        PermissionState::Allowed if approval => ("chat.approved", true),
        PermissionState::Allowed => ("chat.allowed_once", true),
        PermissionState::Denied => ("chat.denied", false),
        PermissionState::Expired => ("chat.expired", false),
        PermissionState::Answered | PermissionState::Pending => ("chat.answered", true),
    }
}

pub(super) enum SessionChange {
    Model(String),
    Access(Permission),
    /// A saved account (`None`: System default).
    Account(Option<String>),
}

impl AgentsView {
    pub(super) fn decide(&mut self, answer: Answer, allow: bool, cx: &mut Context<Self>) {
        self.state.update(cx, |s, cx| {
            if let Err(e) = s.decide(&answer, allow) {
                s.toast(format!("{e}"), true);
            }
            cx.notify();
        });
    }

    /// The oldest card waiting for Allow once / Deny (for the Y / N keys).
    fn first_open_permission(&self, run: &RunInfo, cx: &mut Context<Self>) -> Option<Answer> {
        self.state.update(cx, |s, _| s.chat(&run.id).and_then(|c| c.entries.iter().find_map(|e| open_approval(&run.id, e))))
    }

    pub(super) fn chat_key(&mut self, run: &RunInfo, ev: &KeyDownEvent, cx: &mut Context<Self>) {
        let run_id = run.id.clone();
        let k = &ev.keystroke;
        if k.modifiers.control || k.modifiers.alt || k.modifiers.platform {
            return;
        }
        match k.key.as_str() {
            digit @ ("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9") => {
                // Number keys answer numbered choices: the oldest open
                // question card, else the agent's own question dialog.
                let ask = self.state.update(cx, |s, _| {
                    s.chat(&run.id).and_then(|c| {
                        c.entries.iter().find_map(|e| match &e.item {
                            ChatItem::Ask { item, approval: false, options, state: PermissionState::Pending, .. } if !options.is_empty() => Some((item.clone(), options.clone())),
                            _ => None,
                        })
                    })
                });
                if let Some((item, options)) = ask {
                    if let Some(i) = cosmo_core::session::composer::numbered_choice(digit, options.len()) {
                        let reply = options[i].clone();
                        self.state.update(cx, |s, cx| {
                            if let Err(e) = s.answer(&item, &reply) {
                                s.toast(format!("{e}"), true);
                            }
                            cx.notify();
                        });
                        cx.stop_propagation();
                    }
                } else if run.state == RunState::Waiting && !self.state.update(cx, |s, _| s.chat(&run.id).is_some_and(|c| c.entries.iter().any(is_open_card))) {
                    let bytes = digit.as_bytes().to_vec();
                    self.state.update(cx, |s, _| {
                        if let Some(o) = s.orch.as_mut() {
                            o.input(&run_id, &bytes);
                        }
                    });
                    cx.stop_propagation();
                }
            }
            "y" | "n" => {
                if let Some(answer) = self.first_open_permission(run, cx) {
                    self.decide(answer, k.key == "y", cx);
                    cx.stop_propagation();
                }
            }
            "escape" if self.extras.annotate.is_some() => {
                // Esc closes the image annotation over the chat first.
                self.extras.annotate = None;
                cx.notify();
                cx.stop_propagation();
            }
            "escape" => {
                // Esc interrupts the agent, as in its terminal.
                self.state.update(cx, |s, _| {
                    if let Some(o) = s.orch.as_mut() {
                        o.input(&run_id, b"\x1b");
                    }
                });
                cx.stop_propagation();
            }
            _ => {}
        }
    }

    /// Keep the live terminal visible for agents without transcripts.
    /// For structured chat, show it only for prompts such as sign-in.
    pub(super) fn shows_cli(&self, r: &RunInfo, narrow: bool, cx: &App) -> bool {
        (!r.chat_source.is_structured() || (!narrow && r.screen_prompt)) && r.state.is_live() && self.state.read(cx).orch.as_ref().is_some_and(|o| o.has_terminal(&r.id))
    }

    /// Items past the count last drawn for `run` arrived now; on the first
    /// draw of a run, after its chat shrank or when many came at once (the
    /// chat was hidden meanwhile), nothing is new.
    pub(super) fn note_arrivals(&mut self, run: &str, n: usize) {
        let now = std::time::Instant::now();
        let known = self.chat_known.entry(run.to_string()).or_insert(n);
        if n > *known && n - *known <= 3 {
            for ix in *known..n {
                self.chat_new.insert((run.to_string(), ix), now);
            }
        }
        *known = n;
        self.chat_new.retain(|_, at| now.duration_since(*at) < ARRIVAL);
    }

    /// Ctrl+F: open the find bar (or give its field the keyboard again).
    pub(super) fn open_find(&mut self, _window: &mut Window, cx: &mut Context<Self>) {
        if self.find.is_none() {
            self.find = Some(String::new());
            self.find_at = 0;
        }
        self.find_focus += 1;
        cx.notify();
    }

    pub(super) fn close_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.find = None;
        self.find_at = 0;
        window.focus(&self.focus, cx);
        self.bottom_n += 1;
        cx.notify();
    }

    /// The query of an open find bar, lower case (`None`: closed).
    pub(super) fn needle(&self) -> Option<String> {
        self.find.as_ref().map(|q| q.trim().to_lowercase())
    }

    /// Scroll to the current find match on the next draw.
    pub(super) fn jump_to_match(&mut self) {
        self.jump = Some(usize::MAX);
        self.jump_n += 1;
    }

    /// A numbered option of a question card (`ix`), clicked.
    pub(super) fn answer_option(&mut self, r: &RunInfo, ix: usize, opt: usize, cx: &mut Context<Self>) {
        let pick = self.state.update(cx, |s, _| {
            s.chat(&r.id).and_then(|c| match c.entries.get(ix).map(|e| &e.item) {
                Some(ChatItem::Ask { item, options, .. }) => options.get(opt).map(|o| (item.clone(), o.clone())),
                _ => None,
            })
        });
        let Some((id, reply)) = pick else { return };
        self.state.update(cx, |s, cx| {
            if let Err(e) = s.answer(&id, &reply) {
                s.toast(format!("{e}"), true);
            }
            cx.notify();
        });
    }

    /// The conversation's right-click menu (Cosmo's, `ui::context_menu`):
    /// for the text selected Copy, Add to chat and Send to Agent / Crew;
    /// for the message under the pointer (`target`) Reply, Copy message and
    /// its web links to open in Cosmo's browser.
    pub(super) fn chat_menu_entries(&self, r: &RunInfo, text: &str, target: Option<usize>, cx: &mut Context<Self>) -> Vec<crate::ui::context_menu::Entry> {
        use crate::ui::context_menu::{Entry, Lead, keys, send_text_entries};
        let message: Option<String> = target.and_then(|ix| {
            self.state.update(cx, |s, _| {
                s.chat(&r.id).and_then(|c| match c.entries.get(ix).map(|e| &e.item) {
                    Some(ChatItem::UserMessage { text } | ChatItem::AgentText { text } | ChatItem::Message { text, .. }) => Some(text.clone()),
                    _ => None,
                })
            })
        });
        let msg = message.is_some();
        let me = cx.entity().downgrade();
        let op = |op: super::Op| {
            let me = me.clone();
            move |window: &mut Window, cx: &mut App| {
                let _ = me.update(cx, |this, cx| this.op(op.clone(), window, cx));
            }
        };
        let mut out = vec![];
        if !text.trim().is_empty() {
            out.push(Entry::item("chat-copy", Lead::Icon(IconName::Copy), t("chat.copy"), op(super::Op::MenuCopy)).keys(keys("C")));
            out.push(Entry::item("chat-add", Lead::Icon(IconName::TextQuote), t("chat.add_to_chat"), op(super::Op::MenuAdd)));
            out.extend(crate::ui::context_menu::browse_entry(text));
        }
        if msg {
            out.push(Entry::Sep);
            out.push(Entry::item("chat-reply", Lead::Icon(IconName::Reply), t("chat.reply_to_message"), op(super::Op::MenuReply)));
            out.push(Entry::item("chat-copy-msg", Lead::Icon(IconName::Copy), t("chat.copy_message"), op(super::Op::MenuCopyMsg)));
            // The message's links (a few), each to a browser tab.
            let links = crate::ui::browser::web_links(message.as_deref().unwrap_or_default());
            if !links.is_empty() {
                out.push(Entry::Sep);
            }
            for (i, url) in links.into_iter().take(3).enumerate() {
                let label = crate::i18n::tf("ctx.open_link_in_browser", &[("url", &crate::ui::browser::short_url(&url))]);
                out.push(Entry::item(format!("chat-link-{i}"), Lead::Icon(IconName::Globe), label, move |_, cx| crate::ui::browser::open(&url, cx)));
            }
        }
        if !text.trim().is_empty() {
            out.push(Entry::Sep);
            out.extend(send_text_entries(&self.state, cosmo_core::session::composer::selection_quote(text), cx));
        }
        out
    }

    /// A row of the conversation's right-click menu: Copy and Add to chat
    /// (the text selected), Reply and Copy message (the message).
    pub(super) fn menu_pick(&mut self, r: &RunInfo, op: super::Op, window: &mut Window, cx: &mut Context<Self>) {
        let Some((_, text, target)) = self.chat_menu.take() else { return };
        let message = target.and_then(|ix| {
            self.state.update(cx, |s, _| {
                s.chat(&r.id).and_then(|c| match c.entries.get(ix).map(|e| &e.item) {
                    Some(ChatItem::UserMessage { text } | ChatItem::AgentText { text } | ChatItem::Message { text, .. }) => Some((ix, text.clone())),
                    _ => None,
                })
            })
        });
        match op {
            super::Op::MenuCopy => cx.write_to_clipboard(ClipboardItem::new_string(text.trim().to_string())),
            super::Op::MenuAdd => {
                let draft = self.composer.read(cx).value().to_string();
                let text = format!("{}{draft}", cosmo_core::session::composer::selection_quote(&text));
                self.set_composer(text, window, cx);
                self.focus_composer(window, cx);
            }
            super::Op::MenuReply => {
                if let Some((ix, msg)) = message {
                    self.reply = Some((r.id.clone(), ix, cosmo_core::session::composer::reply_quote(&msg, 300)));
                    self.focus_composer(window, cx);
                }
            }
            super::Op::MenuCopyMsg => {
                if let Some((_, msg)) = message {
                    cx.write_to_clipboard(ClipboardItem::new_string(msg.trim().to_string()));
                }
            }
            _ => {}
        }
        cx.notify();
    }

    /// Open a Claude subagent's transcript (the Task / Agent call `tool`),
    /// read off the UI thread (a long one is megabytes of JSON lines).
    pub(super) fn open_subagent(&mut self, r: &RunInfo, tool: &str, title: String, cx: &mut Context<Self>) {
        let Some(session) = r.session.clone() else { return };
        let (cwd, tool, run) = (r.cwd.clone(), tool.to_string(), r.id.clone());
        let job = blocking(cx, move || {
            let transcript = cosmo_core::session::claude::transcript_path(&cwd, &session);
            let sub = cosmo_core::session::history::subagents(&transcript).into_iter().find(|s| s.tool_use == tool)?;
            let turns = cosmo_core::session::history::subagent_turns(&sub.path);
            Some((sub.description, turns))
        });
        cx.spawn(async move |this, cx| {
            let found = job.await.flatten();
            let _ = this.update(cx, |this, cx| {
                // The view went to another session meanwhile: not shown there.
                if this.shown_run.as_deref() != Some(run.as_str()) {
                    return;
                }
                match found {
                    Some((description, turns)) => {
                        let title = if description.is_empty() { title } else { description };
                        this.subagent = Some((run, title, turns));
                    }
                    None => this.state.update(cx, |s, _| s.toast(t("chat.no_subagent"), false)),
                }
                cx.notify();
            });
        })
        .detach();
    }

    /// The chat while the agent needs its own screen: one line, the live
    /// terminal (focused when it waits for the user), messages waiting for the agent,
    /// and the composer (what is sent now waits until the agent is ready).
    /// Does the agent's terminal screen ask to sign in?
    pub(super) fn screen_asks_sign_in(&self, r: &RunInfo, cx: &App) -> bool {
        self.state.read(cx).orch.as_ref().and_then(|o| o.terminal(&r.id)).is_some_and(|t| cosmo_core::agent_auth::asks_to_sign_in(&t.lines().join("\n")))
    }

    /// Model or access for the session from a composer chip. Live when the
    /// agent can switch in-session; otherwise from its next resume.
    pub(super) fn change_session(&mut self, run: &str, change: SessionChange, cx: &mut Context<Self>) {
        let run = run.to_string();
        self.state.update(cx, |s, cx| {
            let res = match (s.orch.as_mut(), &change) {
                (Some(o), SessionChange::Model(m)) => o.set_model(&run, m),
                (Some(o), SessionChange::Access(a)) => o.set_access(&run, *a),
                (Some(o), SessionChange::Account(a)) => o.switch_account(&run, a.clone()).map(|()| Applied::Live),
                (None, _) => Err(anyhow::anyhow!("no workspace")),
            };
            match res {
                Ok(Applied::Live) => {}
                Ok(Applied::NextResume) => s.toast(t("chat.applies_on_resume"), false),
                Err(e) => s.toast(format!("{e}"), true),
            }
            s.changed();
            cx.notify();
        });
    }

    pub(super) fn attach(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let rx = cx.prompt_for_paths(PathPromptOptions { files: true, directories: false, multiple: true, prompt: None });
        let composer = self.composer.clone();
        cx.spawn_in(window, async move |_, cx| {
            if let Ok(Ok(Some(paths))) = rx.await {
                let _ = composer.update_in(cx, |s, window, cx| {
                    let mut text = s.value().to_string();
                    for p in paths {
                        if !text.is_empty() && !text.ends_with(' ') {
                            text.push(' ');
                        }
                        text.push('@');
                        text.push_str(&p.to_string_lossy());
                    }
                    s.set_value(text, window, cx);
                });
            }
        })
        .detach();
    }
}

/// Replies that end a finished turn (Fork from this response): the last
/// agent text before each later prompt, and the last one when no turn runs.
pub(super) fn fork_points(entries: &[ChatEntry], working: bool) -> std::collections::HashSet<usize> {
    let mut out = std::collections::HashSet::new();
    let mut last: Option<usize> = None;
    for (i, e) in entries.iter().enumerate() {
        match &e.item {
            ChatItem::UserMessage { .. } => out.extend(last.take()),
            ChatItem::Message { from, .. } if from == "you" => out.extend(last.take()),
            ChatItem::AgentText { .. } => last = Some(i),
            _ => {}
        }
    }
    if !working {
        out.extend(last);
    }
    out
}

/// Diff lines with a gutter number, line tint and stronger word tint; the
/// text is selectable (its ids are unique under the caller's element id).
pub fn diff_rows(lines: &[DiffLine], cx: &App) -> Vec<AnyElement> {
    let p = pal(cx);
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let l = &lines[i];
        // Pair a removed line with the added line after it for word marks.
        let partner = match l.kind {
            LineKind::Removed => lines.get(i + 1).filter(|n| n.kind == LineKind::Added).map(|n| n.text.as_str()),
            LineKind::Added if i > 0 && lines[i - 1].kind == LineKind::Removed => Some(lines[i - 1].text.as_str()),
            _ => None,
        };
        out.push(diff_row(i, l, partner, false, &p, cx));
        i += 1;
    }
    out
}

/// A full-height diff that lays out only the rows on screen: a long diff
/// (a lock file) costs a frame what a short one does (laying out every
/// row took ~18 µs a line, 90 ms a frame for 5000 lines in a debug
/// build). Rows are one height here, hunk headers too.
#[cfg(test)]
pub fn diff_list(id: impl Into<ElementId>, lines: &[DiffLine]) -> AnyElement {
    diff_list_shared(id, lines.into())
}

/// A diff list (see `diff_list`) of lines the caller keeps shared: the list takes them
/// without copying the whole diff on every draw.
pub fn diff_list_shared(id: impl Into<ElementId>, lines: std::rc::Rc<[DiffLine]>) -> AnyElement {
    uniform_list(id, lines.len(), move |range, _window, cx| {
        let p = pal(cx);
        range
            .map(|i| {
                let l = &lines[i];
                let partner = match l.kind {
                    LineKind::Removed => lines.get(i + 1).filter(|n| n.kind == LineKind::Added).map(|n| n.text.as_str()),
                    LineKind::Added if i > 0 && lines[i - 1].kind == LineKind::Removed => Some(lines[i - 1].text.as_str()),
                    _ => None,
                };
                diff_row(i, l, partner, true, &p, cx)
            })
            .collect()
    })
    .flex_1()
    .min_h_0()
    .py(px(8.))
    .into_any_element()
}

/// `uniform`: every row the same height (hunk headers without their margin).
fn diff_row(i: usize, l: &DiffLine, partner: Option<&str>, uniform: bool, p: &crate::theme::Pal, cx: &App) -> AnyElement {
    if l.kind == LineKind::Hunk {
        return div()
            .w_full()
            .px(px(16.))
            .when(!uniform, |d| d.my(px(4.)))
            .bg(p.bg_sunk)
            .font_family(crate::fonts::MONO)
            .text_size(px(12.))
            .line_height(px(20.))
            .text_color(p.fg3)
            .whitespace_nowrap()
            .overflow_hidden()
            .child(selectable(("dl", i), l.text.clone(), cx))
            .into_any_element();
    }
    let (bg, num) = match l.kind {
        LineKind::Added => (Some(p.add_bg), p.add),
        LineKind::Removed => (Some(p.del_bg), p.del),
        _ => (None, p.fg4),
    };
    let strong = if l.kind == LineKind::Added { p.add_bg_strong } else { p.del_bg_strong };
    let hl = match partner {
        Some(other) if l.kind != LineKind::Context => {
            let (a, b) = changed_span(&l.text, other);
            if a < b { vec![(a..b, HighlightStyle { background_color: Some(strong), ..Default::default() })] } else { vec![] }
        }
        _ => vec![],
    };
    let text = selectable(("dl", i), l.text.clone(), cx).highlights(hl);
    // Full width: an added or removed line is tinted to the edge, not just
    // under its text (a uniform list sizes its rows to their content).
    row()
        .w_full()
        .font_family(crate::fonts::MONO)
        .font_features(FontFeatures::disable_ligatures())
        .text_size(px(12.))
        .line_height(px(20.))
        .pr(px(12.))
        .whitespace_nowrap()
        .overflow_hidden()
        .when_some(bg, |d, b| d.bg(b))
        .child(div().w(px(40.)).flex_none().text_right().pr(px(12.)).text_color(num).child(l.new_no.or(l.old_no).map(|n| n.to_string()).unwrap_or_default()))
        .child(div().flex_1().min_w_0().overflow_hidden().text_color(if bg.is_some() { p.fg } else { p.fg2 }).child(text))
        .into_any_element()
}

/// Byte range of `line` that differs from `other` (common prefix and
/// suffix removed), on char boundaries.
pub fn changed_span(line: &str, other: &str) -> (usize, usize) {
    let pre = line.char_indices().zip(other.chars()).take_while(|((_, a), b)| a == b).last().map(|((i, c), _)| i + c.len_utf8()).unwrap_or(0);
    let suf = line.chars().rev().zip(other.chars().rev()).take_while(|(a, b)| a == b).map(|(c, _)| c.len_utf8()).sum::<usize>();
    let end = line.len().saturating_sub(suf).max(pre);
    (pre, end)
}

#[cfg(test)]
mod tests {
    use super::changed_span;

    #[test]
    fn forks_are_offered_after_finished_turns() {
        use cosmo_core::session::{ChatEntry, ChatItem};
        let e = |seq: u64, item: ChatItem| ChatEntry { seq, ts: 0, key: None, item };
        let entries = vec![
            e(0, ChatItem::UserMessage { text: "a".into() }),
            e(1, ChatItem::AgentText { text: "one".into() }),
            e(2, ChatItem::AgentText { text: "two".into() }),
            e(3, ChatItem::UserMessage { text: "b".into() }),
            e(4, ChatItem::AgentText { text: "three".into() }),
        ];
        let done = super::fork_points(&entries, false);
        assert!(done.contains(&2) && done.contains(&4) && !done.contains(&1));
        assert!(!super::fork_points(&entries, true).contains(&4), "not the reply of a running turn");
    }

    #[test]
    fn changed_span_trims_common_ends() {
        let a = "let size = COORD { X: cols as i16 };";
        let b = "let size = COORD { X: cols.max(2) as i16 };";
        let (s, e) = changed_span(b, a);
        assert_eq!(&b[s..e], ".max(2)");
        assert_eq!(changed_span("same", "same"), (4, 4));
    }
}

#[cfg(test)]
mod render_cost {
    use cosmo_core::git::{DiffLine, LineKind};
    use gpui_kit::{AppContext as _, Context, InteractiveElement as _, IntoElement, ParentElement as _, Render, StatefulInteractiveElement as _, Styled as _, TestAppContext, VisualTestContext, Window, div};

    struct Diff(Vec<DiffLine>, bool);

    impl Render for Diff {
        fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
            if self.1 {
                return div().size_full().flex().flex_col().child(super::diff_list("d", &self.0)).into_any_element();
            }
            div().id("d").size_full().overflow_y_scroll().children(super::diff_rows(&self.0, cx)).into_any_element()
        }
    }

    /// Time of drawing a diff of n lines, every line laid out
    /// (`cargo test -p cosmo-app diff_render_cost -- --ignored --nocapture`).
    #[test]
    #[ignore]
    fn diff_render_cost() {
        for (n, virtual_list) in [(500usize, false), (5000, false), (5000, true)] {
            let lines: Vec<DiffLine> = (0..n)
                .map(|i| DiffLine { kind: [LineKind::Context, LineKind::Added, LineKind::Removed][i % 3], old_no: Some(i as u32), new_no: Some(i as u32), text: format!("    let value_{i} = compute(&input, {i}); // a line of code") })
                .collect();
            let cx = TestAppContext::single();
            cx.update(|cx| {
                gpui_kit::init(cx);
                crate::theme::apply(cosmo_core::config::ThemePref::Light, None, cx);
            });
            let mut cx = cx;
            let window = cx.add_window(move |window, cx| {
                let v = cx.new(|_| Diff(lines, virtual_list));
                gpui_kit::base::Root::new(v, window, cx)
            });
            let mut vcx = VisualTestContext::from_window(window.into(), &cx);
            let frame = |vcx: &mut VisualTestContext| {
                vcx.update(|window, cx| {
                    window.refresh();
                    window.draw(cx).clear(cx);
                })
            };
            frame(&mut vcx);
            let t = std::time::Instant::now();
            for _ in 0..5 {
                frame(&mut vcx);
            }
            let how = if virtual_list { "rows on screen" } else { "every row" };
            println!("diff of {n} lines, {how}: {:.1} ms per frame", t.elapsed().as_secs_f64() * 1000.0 / 5.0);
        }
    }
}
