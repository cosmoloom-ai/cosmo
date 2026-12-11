//! The chat view of a session, drawn straight from core's session chat
//! (`Orchestrator::chat`): user bubbles (with quoted code), agent text with
//! a gutter glyph, tool and diff cards, approval cards (Allow once / Deny,
//! Y / N) for the agent's own permission requests and for `cosmo ask
//! --approval`, question cards for `cosmo ask`, a working line, and the
//! floating composer.

use gpui_kit::component::scroll::ScrollableElement as _;
use super::composer::{self as cm, Piece};
use super::{AgentsView, access_label, short_agent};
use cosmo_core::providers::models::ModelEntry;
use crate::prefs::SessionView;
use crate::state::Answer;
use crate::theme::{alpha, pal};
use crate::ui::motion;
use crate::ui::*;
use cosmo_core::git::{DiffLine, LineKind};
use cosmo_core::model::ago;
use cosmo_core::orchestrator::{Applied, ChatView, LiveChange, RunInfo, RunState};
use cosmo_core::providers::Permission;
use cosmo_core::session::{self, ChatEntry, ChatItem, PermissionState, Quote, ToolStatus};
use gpui_kit::assets::IconName;
use gpui_kit::component::input::{Input, InputEvent, InputState, Textarea};
use gpui_kit::*;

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

/// `scroll_to_entry` value meaning "the current find match".
const FIND_JUMP: usize = usize::MAX;

/// A run of this many steps (thoughts, tool calls) in a row folds into one row.
const STEP_RUN: usize = 3;

/// Searchable text of a chat item (Find in chat).
fn item_text(item: &ChatItem) -> Option<String> {
    match item {
        ChatItem::UserMessage { text } | ChatItem::AgentText { text } | ChatItem::Thinking { text } | ChatItem::Error { text } | ChatItem::Status { text } => Some(text.clone()),
        ChatItem::Message { from, text } => Some(format!("{from} {text}")),
        ChatItem::ToolCall { name, input, output, .. } => Some(format!("{name} {input} {}", output.as_deref().unwrap_or_default())),
        ChatItem::Diff { file, .. } => Some(file.clone()),
        ChatItem::Plan { steps } => Some(steps.iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join("\n")),
        ChatItem::Ask { text, .. } => Some(text.clone()),
        ChatItem::Done { summary, .. } => Some(summary.clone()),
        ChatItem::PermissionRequest { tool, detail, .. } => Some(format!("{tool} {detail}")),
    }
}

/// Byte ranges of `needle` (lowercase) in `text`, case-insensitively.
fn find_ranges(text: &str, needle: &str) -> Vec<std::ops::Range<usize>> {
    if needle.is_empty() {
        return vec![];
    }
    let lower = text.to_lowercase();
    if lower.len() != text.len() {
        return vec![];
    }
    lower.match_indices(needle).map(|(i, m)| i..i + m.len()).collect()
}

/// A step that folds with its neighbours.
fn is_step(item: &ChatItem) -> bool {
    matches!(item, ChatItem::ToolCall { .. } | ChatItem::Thinking { .. })
}

/// Shown before "N earlier steps" folds the rest.
const VISIBLE_STEPS: usize = 8;

/// How long after it arrived a chat item is drawn with its entrance (the
/// animation itself is shorter; this only bounds when it may start).
const ARRIVAL: std::time::Duration = std::time::Duration::from_millis(400);

/// The end of a chat that is not one of its items.
enum Tail {
    /// The agent works: its last line (or "Working") and since when.
    Working { label: String, since: i64 },
    /// The agent waits at a prompt only its terminal shows.
    TerminalWait,
}

fn is_shell(tool: &str) -> bool {
    matches!(tool, "Bash" | "shell" | "run_shell_command" | "exec_command" | "local_shell")
}

/// The card waiting for Allow once / Deny that entry `e` is, if any.
fn open_approval(run: &str, e: &ChatEntry) -> Option<Answer> {
    match &e.item {
        ChatItem::PermissionRequest { id, state: PermissionState::Pending, .. } => Some(Answer::Permission { run: run.to_string(), request: id.clone() }),
        ChatItem::Ask { item, approval: true, state: PermissionState::Pending, .. } => Some(Answer::Inbox(item.clone())),
        _ => None,
    }
}

fn is_open_card(e: &ChatEntry) -> bool {
    matches!(&e.item, ChatItem::PermissionRequest { state: PermissionState::Pending, .. } | ChatItem::Ask { state: PermissionState::Pending, .. })
}

/// The end of the chat. Working reads the session as it is now (`run`),
/// never the chat's cached copy (kept until the chat changes, and a turn
/// ends without changing it), and only once there is a conversation: the
/// chat takes every working state from the live session, and keeps its
/// empty state (no spinner) for a chat without messages until the agent's
/// session is known.
fn tail(run: &RunInfo, chat: Option<&ChatView>) -> Option<Tail> {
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
fn next_access(agent: cosmo_core::providers::AgentKind, current: Permission) -> Option<Permission> {
    let cycle = session::live_controls(agent).mode_cycle?;
    let order: Vec<Permission> = [Permission::Cli, Permission::Auto, Permission::Plan].into_iter().filter(|p| cycle.knows(*p)).collect();
    let at = order.iter().position(|p| *p == current).unwrap_or(0);
    order.get((at + 1) % order.len().max(1)).copied()
}

/// "Allowed once · cargo test" for a settled card.
fn settled_label(state: PermissionState, approval: bool) -> (&'static str, bool) {
    match state {
        PermissionState::Allowed if approval => ("chat.approved", true),
        PermissionState::Allowed => ("chat.allowed_once", true),
        PermissionState::Denied => ("chat.denied", false),
        PermissionState::Expired => ("chat.expired", false),
        PermissionState::Answered | PermissionState::Pending => ("chat.answered", true),
    }
}

/// Which composer chip menu is open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ComposerMenu {
    Model,
    Access,
}

enum SessionChange {
    Model(String),
    Access(Permission),
}

/// A small line between items ("Allowed once · cargo test").
fn note_row(ix: usize, text: String, ok: bool, cx: &App) -> AnyElement {
    let p = pal(cx);
    row()
        .id(("ci", ix))
        .gap(px(8.))
        .text_size(px(12.))
        .text_color(p.fg3)
        .child(ico(if ok { IconName::Check } else { IconName::X }, 12., p.fg3))
        .child(div().truncate().child(selectable("t", text, cx)))
        .into_any_element()
}

impl AgentsView {
    fn decide(&mut self, answer: Answer, allow: bool, cx: &mut Context<Self>) {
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

    fn chat_key(&mut self, run: &RunInfo, ev: &KeyDownEvent, cx: &mut Context<Self>) {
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

    /// Whether the chat shows the agent's own terminal: it waits at a prompt
    /// only its terminal shows (folder trust, sign-in, a menu). A normal start
    /// stays in the chat (a "Starting" line), so the view doesn't flash to the
    /// terminal and back.
    pub(super) fn shows_cli(&self, r: &RunInfo, narrow: bool, cx: &App) -> bool {
        !narrow && r.state.is_live() && r.screen_prompt && self.state.read(cx).orch.as_ref().is_some_and(|o| o.has_terminal(&r.id))
    }

    /// Items past the count last drawn for `run` arrived now; on the first
    /// draw of a run, after its chat shrank or when many came at once (the
    /// chat was hidden meanwhile), nothing is new.
    fn note_arrivals(&mut self, run: &str, n: usize) {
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

    /// A chat item that just arrived fades in, rising 8 px; any other is as is.
    fn arrive(&self, run: &str, ix: usize, el: AnyElement) -> AnyElement {
        match self.chat_new.get(&(run.to_string(), ix)) {
            Some(at) if at.elapsed() < ARRIVAL => motion::enter(div().child(el), SharedString::from(format!("arrive-{run}-{ix}")), 0., 8., motion::BASE).into_any_element(),
            _ => el,
        }
    }

    pub(super) fn chat_column(&mut self, r: &RunInfo, narrow: bool, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        if self.shows_cli(r, narrow, cx)
            && let Some(term) = self.terminal_for(r, window, cx)
        {
            return self.cli_column(r, term, window, cx);
        }
        if self.inline_term.as_deref() == Some(r.id.as_str()) {
            // The terminal left the chat: its keys go back to the chat.
            self.inline_term = None;
            let term_focused = self.terminals.get(&r.id).is_some_and(|t| t.read(cx).focus_handle(cx).is_focused(window));
            if term_focused {
                window.focus(&self.focus, cx);
            }
        }
        let p = pal(cx);
        let look = self.state.read(cx).prefs.chat;
        let (entries, tail, queued) = self.state.update(cx, |s, _| {
            let view = s.chat(&r.id);
            (view.map(|v| v.entries.clone()).unwrap_or_default(), tail(r, view), view.map(|v| v.queued.clone()).unwrap_or_default())
        });
        self.note_arrivals(&r.id, entries.len());
        let count = entries.len() + queued.len() + usize::from(tail.is_some());
        let finding = self.find.as_ref().map(|f| f.read(cx).value().trim().to_lowercase());
        if self.chat_seen.0 != r.id || self.chat_seen.1 != count {
            self.chat_seen = (r.id.clone(), count);
            if finding.is_none() {
                self.chat_scroll.scroll_to_bottom();
            }
        }
        // Find in chat: every item whose text has the query; the current one is marked.
        let needle = finding.clone().unwrap_or_default();
        let matches: Vec<usize> = if needle.is_empty() {
            vec![]
        } else {
            entries.iter().enumerate().filter(|(_, e)| item_text(&e.item).is_some_and(|t| t.to_lowercase().contains(&needle))).map(|(i, _)| i).collect()
        };
        let current = (!matches.is_empty()).then(|| matches[self.find_at % matches.len()]);
        let unfolded = self.unfolded.contains(&r.id) || finding.is_some() || self.scroll_to_entry.is_some();
        let hidden = if !unfolded && entries.len() > VISIBLE_STEPS { entries.len() - VISIBLE_STEPS } else { 0 };
        let width = look.width.px();
        let text_size = look.text_size;
        // Blocks are the conversation's direct children (so one can be
        // scrolled to); `block_of` maps a chat item to its block.
        let mut blocks: Vec<AnyElement> = Vec::new();
        let mut block_of: std::collections::HashMap<usize, usize> = std::collections::HashMap::new();
        if hidden > 0 {
            let id = r.id.clone();
            blocks.push(
                row()
                    .id("earlier")
                    .gap(px(8.))
                    .cursor_pointer()
                    .text_size(px(12.))
                    .text_color(p.fg3)
                    .child(div().flex_1().h(px(1.)).bg(p.sheet_line))
                    .child(ico(IconName::ChevronRight, 12., p.fg3))
                    .child(tf("chat.earlier", &[("n", &hidden.to_string())]))
                    .child(div().flex_1().h(px(1.)).bg(p.sheet_line))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        this.unfolded.insert(id.clone());
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }
        // Consecutive agent-side items share one gutter glyph.
        let mut group: Vec<AnyElement> = Vec::new();
        let mut group_items: Vec<usize> = Vec::new();
        let flush = |group: &mut Vec<AnyElement>, items: &mut Vec<usize>, blocks: &mut Vec<AnyElement>, block_of: &mut std::collections::HashMap<usize, usize>, cx: &mut Context<Self>| {
            if group.is_empty() {
                return;
            }
            for i in items.drain(..) {
                block_of.insert(i, blocks.len());
            }
            let body = col().flex_1().min_w_0().gap(px(10.)).children(std::mem::take(group));
            blocks.push(row().items_start().gap(px(12.)).child(div().w(px(20.)).flex_none().pt(px(2.)).flex().justify_center().child(agent_glyph(r.agent, 16., cx))).child(body).into_any_element());
        };
        let live_turn = r.state == RunState::Working;
        // Fork from this response: under the last reply of each
        // finished turn. Rewind to here: on sent prompts of an idle Claude
        // session that its record has.
        let fork_points = fork_points(&entries, live_turn);
        let can_rewind = r.chat_source == cosmo_core::session::ChatSource::ClaudeTranscript
            && !matches!(r.state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent | RunState::Queued);
        // The end of the run of steps last looked at (an open run's items are drawn one by one).
        let mut run_end = 0;
        let mut ix = hidden;
        while ix < entries.len() {
            let e = &entries[ix];
            let marked = current == Some(ix);
            // A run of thoughts and tool calls folds into one row,
            // except the one still growing at the end of a working turn.
            if is_step(&e.item) && finding.is_none() && ix >= run_end {
                let len = entries[ix..].iter().take_while(|e| is_step(&e.item)).count();
                run_end = ix + len;
                let at_end = ix + len == entries.len();
                let key = (r.id.clone(), ix);
                if len >= STEP_RUN && !(at_end && live_turn) {
                    let open = self.open_steps.contains(&key);
                    let last = entries[ix + len - 1..ix + len].iter().find_map(|e| match &e.item {
                        ChatItem::ToolCall { name, input, .. } => Some(format!("{name} {}", strip_root(input, &r.cwd))),
                        _ => None,
                    });
                    let tools = entries[ix..ix + len].iter().filter(|e| matches!(e.item, ChatItem::ToolCall { .. })).count();
                    let k2 = key.clone();
                    group.push(
                        row()
                            .id(("steps", ix))
                            .gap(px(8.))
                            .cursor_pointer()
                            .text_size(px(12.))
                            .text_color(p.fg3)
                            .child(ico(if open { IconName::ChevronDown } else { IconName::ChevronRight }, 12., p.fg3))
                            .child(div().flex_none().child(tf("chat.steps", &[("n", &len.to_string()), ("tools", &tools.to_string())])))
                            .when_some(last.filter(|_| !open), |d, l| d.child(div().flex_1().min_w_0().truncate().font_family(crate::fonts::MONO).child(l)))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                if !this.open_steps.remove(&k2) {
                                    this.open_steps.insert(k2.clone());
                                }
                                cx.notify();
                            }))
                            .into_any_element(),
                    );
                    group_items.push(ix);
                    if !open {
                        for j in ix..ix + len {
                            group_items.push(j);
                        }
                        ix += len;
                        continue;
                    }
                }
            }
            match &e.item {
                ChatItem::Message { from, text } if from == "you" => {
                    flush(&mut group, &mut group_items, &mut blocks, &mut block_of, cx);
                    block_of.insert(ix, blocks.len());
                    blocks.push(self.arrive(&r.id, ix, self.user_bubble(&r.id, ix, text.clone(), None, &needle, marked, text_size, cx)));
                }
                ChatItem::UserMessage { text } => {
                    flush(&mut group, &mut group_items, &mut blocks, &mut block_of, cx);
                    let (text, quote) = match Quote::parse(text) {
                        Some((quote, note)) => (note, Some(quote)),
                        None => (text.clone(), None),
                    };
                    block_of.insert(ix, blocks.len());
                    let rewind = can_rewind && e.key.as_deref().is_some_and(|k| cosmo_core::session::fork::record_uuid(k).is_some());
                    let bubble = self.user_bubble(&r.id, ix, text, quote, &needle, marked, text_size, cx);
                    let el = if rewind {
                        col().w_full().group(SharedString::from(format!("prompt-{ix}"))).child(bubble).child(self.rewind_action(r, ix, cx)).children(self.rewind_prompt(&r.id, ix, cx)).into_any_element()
                    } else {
                        bubble
                    };
                    blocks.push(self.arrive(&r.id, ix, el));
                }
                ChatItem::Status { text } => {
                    flush(&mut group, &mut group_items, &mut blocks, &mut block_of, cx);
                    block_of.insert(ix, blocks.len());
                    blocks.push(self.arrive(&r.id, ix, note_row(ix, text.clone(), true, cx)));
                }
                ChatItem::PermissionRequest { tool, detail, state, .. } if *state != PermissionState::Pending => {
                    flush(&mut group, &mut group_items, &mut blocks, &mut block_of, cx);
                    let (key, ok) = settled_label(*state, false);
                    block_of.insert(ix, blocks.len());
                    blocks.push(note_row(ix, format!("{} \u{b7} {}", t(key), if detail.is_empty() { tool } else { detail }), ok, cx));
                }
                ChatItem::Ask { approval, text, state, reply, .. } if *state != PermissionState::Pending => {
                    flush(&mut group, &mut group_items, &mut blocks, &mut block_of, cx);
                    let (key, ok) = settled_label(*state, *approval);
                    let first = text.lines().next().unwrap_or_default();
                    let shown = match reply.as_deref().filter(|_| !approval) {
                        Some(r) => format!("{} \u{b7} {first} \u{2192} {r}", t(key)),
                        None => format!("{} \u{b7} {first}", t(key)),
                    };
                    block_of.insert(ix, blocks.len());
                    blocks.push(note_row(ix, shown, ok, cx));
                }
                item => {
                    let el = self.agent_item(ix, item, r, &needle, marked, text_size, cx);
                    let el = if fork_points.contains(&ix) {
                        col().w_full().group(SharedString::from(format!("reply-{ix}"))).child(el).child(self.fork_action(&r.id, ix, cx)).into_any_element()
                    } else {
                        el
                    };
                    group.push(self.arrive(&r.id, ix, el));
                    group_items.push(ix);
                }
            }
            ix += 1;
        }
        flush(&mut group, &mut group_items, &mut blocks, &mut block_of, cx);
        if r.starting && r.state.is_live() {
            let p = pal(cx);
            blocks.push(
                hit("chat-starting")
                    .flex()
                    .gap(px(8.))
                    .items_center()
                    .text_size(px(13.))
                    .text_color(p.fg3)
                    .child(ico(IconName::SquareTerminal, 14., p.fg3))
                    .child(tf("chat.starting", &[("agent", short_agent(r))]))
                    .into_any_element(),
            );
        }
        if let Some(reset) = r.limit_reset {
            let id = r.id.clone();
            blocks.push(
                row()
                    .id("limit-wait")
                    .gap(px(8.))
                    .text_size(px(12.))
                    .text_color(p.st_wait_text)
                    .child(ico(IconName::Hourglass, 13., p.st_wait_text))
                    .child(div().flex_1().min_w_0().child(tf("chat.continues_at", &[("time", &cosmo_core::session::limits::clock(reset))])))
                    .child(btn("limit-skip", t("chat.dont_continue"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                        let id = id.clone();
                        this.state.update(cx, |s, cx| {
                            if let Some(o) = s.orch.as_mut() {
                                o.skip_continue(&id);
                            }
                            s.changed();
                            cx.notify();
                        });
                    })))
                    .into_any_element(),
            );
        }
        match tail {
            Some(Tail::Working { label, since }) => {
                blocks.push(
                    hit("chat-working")
                        .flex()
                        .items_center()
                        .gap(px(10.))
                        .pl(px(2.))
                        .text_size(px(13.))
                        .text_color(p.fg2)
                        .child(working_dots(cx))
                        .child(div().truncate().child(label))
                        .child(div().text_color(p.fg3).child(ago(since)))
                        .child(kbd("Esc", cx))
                        .into_any_element(),
                );
            }
            Some(Tail::TerminalWait) => {
                let rr = r.clone();
                let card = ask_card(cx).child(
                    row()
                        .gap(px(10.))
                        .px(px(14.))
                        .py(px(12.))
                        .child(ico(IconName::SquareTerminal, 14., p.st_wait_text))
                        .child(div().flex_1().font_weight(FontWeight::SEMIBOLD).text_size(px(13.)).child(t("chat.waits_in_terminal")))
                        .child(btn("open-term", t("chat.open_terminal"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.set_view(&rr, SessionView::Terminal, cx)))),
                );
                blocks.push(row().items_start().gap(px(12.)).child(div().w(px(20.)).flex_none().pt(px(2.)).flex().justify_center().child(agent_glyph(r.agent, 16., cx))).child(div().flex_1().min_w_0().child(card)).into_any_element());
            }
            None => {}
        }
        // Scroll to an item asked for (find, the reply strip).
        match self.scroll_to_entry.take() {
            Some(FIND_JUMP) => {
                if let Some(b) = current.and_then(|c| block_of.get(&c)) {
                    self.chat_scroll.scroll_to_item(*b);
                }
            }
            Some(ix) => {
                if let Some(b) = block_of.get(&ix) {
                    self.chat_scroll.scroll_to_item(*b);
                }
            }
            None => {}
        }
        let run_for_keys = r.clone();
        let blocks = blocks.into_iter().map(|b| div().w_full().when_some(width, |d, w| d.max_w(px(w))).mx_auto().child(b));
        let conv = div()
            .id("conv")
            .flex_1()
            .min_h_0()
            .flex()
            .flex_col()
            .gap(px(16.))
            .overflow_y_scroll()
            .track_scroll(&self.chat_scroll)
            .pt(px(24.))
            .pb(px(16.))
            .px(px(if narrow { 24. } else { 32. }))
            // A click in the conversation takes the focus (Y / N / Esc keys);
            // not on the whole column, or a click into the composer would
            // lose the focus its field just took.
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, window, cx| {
                    window.focus(&this.focus, cx);
                }),
            )
            // Right-click: Copy and Add to chat for selected text; Reply and
            // Copy message on a message.
            .on_mouse_down(
                MouseButton::Right,
                cx.listener(|this, ev: &MouseDownEvent, window, cx| {
                    let text = gpui_kit::base::TextSelection::selected_text(window, cx);
                    let target = this.menu_target.take();
                    if !text.trim().is_empty() || target.is_some() {
                        this.chat_menu = Some((ev.position, text, target));
                        cx.notify();
                    }
                }),
            )
            .children(blocks)
            .children(self.chat_menu.clone().map(|(at, text, target)| self.chat_menu_view(r, at, text, target, &entries, cx)));
        // A session that ended (or erred) because its agent is not signed in.
        let sign_in = self.sign_in_notice(r, &entries, narrow, cx);
        let composer = self.composer_card(r, window, cx);
        let find_bar = self.find_bar(matches.len(), cx);
        let annotation = self.annotation_view(cx);
        let main: AnyElement = match self.subagent.clone().filter(|(id, _, _)| *id == r.id) {
            Some((_, title, turns)) => self.subagent_view(&title, &turns, narrow, width, cx),
            None => conv.into_any_element(),
        };
        col()
            .id("chat")
            .relative()
            .flex_1()
            .size_full()
            .min_w_0()
            .track_focus(&self.focus)
            .key_context("Chat")
            .on_key_down(cx.listener(move |this, ev: &KeyDownEvent, _, cx| this.chat_key(&run_for_keys, ev, cx)))
            .on_action(cx.listener(|this, _: &FindInChat, window, cx| this.open_find(window, cx)))
            .children(find_bar)
            .child(main)
            .children(sign_in)
            .child(div().flex_none().pt(px(12.)).pb(px(16.)).px(px(if narrow { 24. } else { 32. })).child(composer))
            .children(annotation)
            .into_any_element()
    }

    /// The right-click menu of the conversation.
    fn chat_menu_view(&self, r: &RunInfo, at: Point<Pixels>, text: String, target: Option<usize>, entries: &[ChatEntry], cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut items: Vec<AnyElement> = Vec::new();
        if !text.trim().is_empty() {
            let copy = text.clone();
            items.push(
                menu_row("chat-copy", Some(ico(IconName::Copy, 14., p.fg3).into_any_element()), t("chat.copy"), Some(kbd(if cfg!(target_os = "macos") { "Cmd C" } else { "Ctrl C" }, cx).into_any_element()), false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.write_to_clipboard(ClipboardItem::new_string(copy.trim().to_string()));
                        this.chat_menu = None;
                        cx.notify();
                    }))
                    .into_any_element(),
            );
            let quote = text.clone();
            items.push(
                menu_row("chat-add", Some(ico(IconName::TextQuote, 14., p.fg3).into_any_element()), t("chat.add_to_chat"), None, false, cx)
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.chat_menu = None;
                        let draft = this.composer.read(cx).value().to_string();
                        let text = format!("{}{draft}", cosmo_core::session::composer::selection_quote(&quote));
                        this.set_composer(text, window, cx);
                        let focus = this.composer.read(cx).focus_handle(cx);
                        window.focus(&focus, cx);
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }
        let message = target.and_then(|ix| entries.get(ix).map(|e| (ix, e))).and_then(|(ix, e)| match &e.item {
            ChatItem::UserMessage { text } | ChatItem::AgentText { text } => Some((ix, text.clone())),
            ChatItem::Message { text, .. } => Some((ix, text.clone())),
            _ => None,
        });
        if let Some((ix, msg)) = message {
            let (run, quote) = (r.id.clone(), cosmo_core::session::composer::reply_quote(&msg, 300));
            items.push(
                menu_row("chat-reply", Some(ico(IconName::Reply, 14., p.fg3).into_any_element()), t("chat.reply_to_message"), None, false, cx)
                    .on_click(cx.listener(move |this, _, window, cx| {
                        this.chat_menu = None;
                        this.reply = Some((run.clone(), ix, quote.clone()));
                        let focus = this.composer.read(cx).focus_handle(cx);
                        window.focus(&focus, cx);
                        cx.notify();
                    }))
                    .into_any_element(),
            );
            items.push(
                menu_row("chat-copy-msg", Some(ico(IconName::Copy, 14., p.fg3).into_any_element()), t("chat.copy_message"), None, false, cx)
                    .on_click(cx.listener(move |this, _, _, cx| {
                        cx.write_to_clipboard(ClipboardItem::new_string(msg.trim().to_string()));
                        this.chat_menu = None;
                        cx.notify();
                    }))
                    .into_any_element(),
            );
        }
        menu_at(at, items, 200., cx.listener(|this, _, _, cx| {
            this.chat_menu = None;
            cx.notify();
        }), cx)
        .into_any_element()
    }

    /// Ctrl+F: open (or select) the find bar.
    fn open_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let input = match self.find.clone() {
            Some(i) => i,
            None => {
                let i = cx.new(|cx| InputState::new(window, cx).placeholder(t("chat.find")));
                self._subs.push(cx.subscribe_in(&i, window, |this, _, ev: &InputEvent, _, cx| match ev {
                    InputEvent::Change => {
                        this.find_at = 0;
                        this.scroll_to_entry = Some(FIND_JUMP);
                        cx.notify();
                    }
                    InputEvent::PressEnter { shift, .. } => {
                        this.find_at = if *shift { this.find_at.wrapping_sub(1) } else { this.find_at.wrapping_add(1) };
                        this.scroll_to_entry = Some(FIND_JUMP);
                        cx.notify();
                    }
                    _ => {}
                }));
                self.find = Some(i.clone());
                i
            }
        };
        let focus = input.read(cx).focus_handle(cx);
        window.focus(&focus, cx);
        cx.notify();
    }

    fn close_find(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.find = None;
        self.find_at = 0;
        window.focus(&self.focus, cx);
        self.chat_scroll.scroll_to_bottom();
        cx.notify();
    }

    /// The find bar over the conversation: query, n of m, previous / next.
    fn find_bar(&self, total: usize, cx: &mut Context<Self>) -> Option<AnyElement> {
        let input = self.find.clone()?;
        let p = pal(cx);
        let has_query = !input.read(cx).value().trim().is_empty();
        let label = if total == 0 { if has_query { t("chat.find_none") } else { String::new() } } else { format!("{} / {total}", self.find_at % total + 1) };
        let step = |id: &'static str, icon: IconName, back: bool, cx: &mut Context<Self>| {
            icon_button_sized(id, icon, t(if back { "chat.find_prev" } else { "chat.find_next" }), 24., 12., cx).on_click(cx.listener(move |this, _, _, cx| {
                this.find_at = if back { this.find_at.wrapping_sub(1) } else { this.find_at.wrapping_add(1) };
                this.scroll_to_entry = Some(FIND_JUMP);
                cx.notify();
            }))
        };
        Some(
            row()
                .id("find-bar")
                .flex_none()
                .gap(px(6.))
                .px(px(16.))
                .py(px(6.))
                .border_b_1()
                .border_color(p.sheet_line)
                .on_action(cx.listener(|this, _: &ComposerEscape, window, cx| this.close_find(window, cx)))
                .on_key_down(cx.listener(|this, ev: &KeyDownEvent, window, cx| {
                    if ev.keystroke.key == "escape" {
                        this.close_find(window, cx);
                        cx.stop_propagation();
                    }
                }))
                .child(ico(IconName::Search, 13., p.fg3))
                .child(div().flex_1().min_w_0().child(Input::new(&input).appearance(false)))
                .child(div().flex_none().text_size(px(12.)).text_color(p.fg3).child(label))
                .child(step("find-prev", IconName::ChevronUp, true, cx))
                .child(step("find-next", IconName::ChevronDown, false, cx))
                .child(icon_button_sized("find-close", IconName::X, t("common.close"), 24., 12., cx).on_click(cx.listener(|this, _, window, cx| this.close_find(window, cx))))
                .into_any_element(),
        )
    }

    /// A Claude subagent's conversation, shown in place of the chat.
    fn subagent_view(&self, title: &str, turns: &[cosmo_core::session::history::Turn], narrow: bool, width: Option<f32>, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let head = row()
            .gap(px(8.))
            .child(btn_icon("sub-back", IconName::ArrowLeft, t("chat.back_to_chat"), Btn::Ghost, true, cx).on_click(cx.listener(|this, _, _, cx| {
                this.subagent = None;
                cx.notify();
            })))
            .child(div().flex_1().min_w_0().truncate().text_size(px(13.)).font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(title.to_string()));
        let body = turns.iter().enumerate().map(|(i, turn)| {
            let el = div().text_size(px(13.)).line_height(px(21.)).whitespace_normal().child(selectable(("sub", i), turn.text.clone(), cx));
            if turn.user { div().px(px(12.)).py(px(8.)).rounded(px(10.)).bg(p.bubble).text_color(p.fg).child(el) } else { div().text_color(p.fg).child(el) }
        });
        div()
            .id("subagent")
            .flex_1()
            .min_h_0()
            .overflow_y_scrollbar()
            .pt(px(16.))
            .px(px(if narrow { 24. } else { 32. }))
            .child(col().w_full().when_some(width, |d, w| d.max_w(px(w))).mx_auto().gap(px(12.)).pb(px(16.)).child(head).children(body))
            .into_any_element()
    }

    /// Open a Claude subagent's transcript (the Task / Agent call `tool`).
    fn open_subagent(&mut self, r: &RunInfo, tool: &str, title: String, cx: &mut Context<Self>) {
        let Some(session) = r.session.clone() else { return };
        let transcript = cosmo_core::session::claude::transcript_path(&r.cwd, &session);
        let found = cosmo_core::session::history::subagents(&transcript).into_iter().find(|s| s.tool_use == tool);
        match found {
            Some(sub) => {
                let turns = cosmo_core::session::history::subagent_turns(&sub.path);
                let title = if sub.description.is_empty() { title } else { sub.description };
                self.subagent = Some((r.id.clone(), title, turns));
            }
            None => self.state.update(cx, |s, _| s.toast(t("chat.no_subagent"), false)),
        }
        cx.notify();
    }

    /// The chat while the agent needs its own screen: one line, the live
    /// terminal (focused when it waits for the user), messages waiting for the agent,
    /// and the composer (what is sent now waits until the agent is ready).
    /// Does the agent's terminal screen ask to sign in?
    fn screen_asks_sign_in(&self, r: &RunInfo, cx: &App) -> bool {
        self.state.read(cx).orch.as_ref().and_then(|o| o.terminal(&r.id)).is_some_and(|t| cosmo_core::agent_auth::asks_to_sign_in(&t.lines().join("\n")))
    }

    /// "Sign in to <agent>": the agent's sign-in in Cosmo's panel.
    fn sign_in_button(&self, r: &RunInfo, cx: &mut Context<Self>) -> AnyElement {
        let kind = r.agent;
        btn_icon("chat-sign-in", IconName::LogIn, tf("login.sign_in_agent", &[("agent", kind.label())]), Btn::Primary, true, cx)
            .on_click(cx.listener(move |this, _, _, cx| {
                let config = this.state.read(cx).config.clone();
                crate::overlays::agent_login::sign_in(kind, cosmo_core::agent_auth::Action::Login, &config, cx);
            }))
            .into_any_element()
    }

    /// Above the composer of a session that is not running and whose last
    /// words (its last line, an error, its screen) ask to sign in.
    fn sign_in_notice(&self, r: &RunInfo, entries: &[ChatEntry], narrow: bool, cx: &mut Context<Self>) -> Option<AnyElement> {
        use cosmo_core::agent_auth::asks_to_sign_in;
        let error = entries.iter().rev().take(3).any(|e| matches!(&e.item, ChatItem::Error { text } if asks_to_sign_in(text)));
        let ended = !r.state.is_live() && (asks_to_sign_in(&r.last_line) || self.screen_asks_sign_in(r, cx));
        if !(error || ended) {
            return None;
        }
        let p = pal(cx);
        Some(
            div()
                .flex_none()
                .px(px(if narrow { 24. } else { 32. }))
                .child(
                    row()
                        .id("chat-sign-in-notice")
                        .gap(px(10.))
                        .px(px(12.))
                        .py(px(8.))
                        .rounded(px(8.))
                        .bg(p.bg_sunk)
                        .text_size(px(13.))
                        .child(ico(IconName::LogIn, 14., p.fg3))
                        .child(div().flex_1().min_w_0().whitespace_normal().text_color(p.fg2).child(tf("login.chat_notice", &[("agent", r.agent.label())])))
                        .child(self.sign_in_button(r, cx)),
                )
                .into_any_element(),
        )
    }

    fn cli_column(&mut self, r: &RunInfo, term: Entity<crate::ui::terminal::TerminalView>, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        // Focused once, when it waits for the user (not while it only loads).
        if r.screen_prompt && self.inline_term.as_deref() != Some(r.id.as_str()) {
            self.inline_term = Some(r.id.clone());
            let focus = term.read(cx).focus_handle(cx);
            window.focus(&focus, cx);
        }
        let agent = short_agent(r);
        let (line, color) = if r.screen_prompt { (tf("chat.needs_terminal", &[("agent", agent)]), p.st_wait_text) } else { (tf("chat.starting", &[("agent", agent)]), p.fg2) };
        // The agent asks to sign in on its own screen: offer Cosmo's sign-in panel.
        let sign_in = (r.screen_prompt && self.screen_asks_sign_in(r, cx)).then(|| self.sign_in_button(r, cx));
        let composer = self.composer_card(r, window, cx);
        col()
            .id("chat")
            .flex_1()
            .size_full()
            .min_w_0()
            .child(
                col()
                    .flex_1()
                    .min_h_0()
                    .pt(px(16.))
                    .px(px(32.))
                    .gap(px(10.))
                    .child(row().gap(px(8.)).text_size(px(13.)).font_weight(FontWeight::MEDIUM).text_color(color).child(ico(IconName::SquareTerminal, 14., color)).child(div().flex_1().min_w_0().child(line)).children(sign_in))
                    .child(
                        hit("chat-terminal")
                            .flex_1()
                            .min_h(px(240.))
                            .rounded(px(10.))
                            .bg(p.term_bg)
                            .border_1()
                            .border_color(p.card_line)
                            .overflow_hidden()
                            .flex()
                            .child(div().flex_1().min_h_0().flex().child(term)),
                    ),
            )
            .child(div().flex_none().pt(px(12.)).pb(px(16.)).px(px(32.)).child(composer))
            .into_any_element()
    }

    /// A message from the user, its text selectable; a long one folds
    /// behind Show more, find matches are tinted.
    #[allow(clippy::too_many_arguments)]
    fn user_bubble(&self, run: &str, ix: usize, text: String, quote: Option<Quote>, needle: &str, marked: bool, size: f32, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut bubble = col()
            .max_w(px(560.))
            .min_w_0()
            .flex_shrink(1.)
            .overflow_hidden()
            .bg(p.bubble)
            .rounded_tl(px(12.))
            .rounded_tr(px(12.))
            .rounded_bl(px(12.))
            .rounded_br(px(4.))
            .px(px(14.))
            .py(px(10.))
            .text_size(px(size))
            .line_height(px(size + 7.))
            .text_color(p.fg)
            .when(marked, |d| d.border_1().border_color(p.accent));
        if let Some(q) = quote {
            bubble = bubble.child(quote_card(&q, cx));
        }
        if !text.trim().is_empty() {
            let key = (run.to_string(), ix);
            let long = cm::is_long(&text) && needle.is_empty();
            let open = self.open_msgs.contains(&key);
            let shown = if long && !open { cm::folded(&text) } else { text };
            bubble = bubble.child(div().whitespace_normal().child(marked_text("t", &shown, needle, cx)));
            if long {
                bubble = bubble.child(
                    div()
                        .id(("fold", ix))
                        .mt(px(4.))
                        .text_size(px(12.))
                        .text_color(p.accent_text)
                        .cursor_pointer()
                        .child(t(if open { "chat.show_less" } else { "chat.show_more" }))
                        .on_click(cx.listener(move |this, _, _, cx| {
                            if !this.open_msgs.remove(&key) {
                                this.open_msgs.insert(key.clone());
                            }
                            cx.notify();
                        })),
                );
            }
        }
        row()
            .id(("cu", ix))
            .w_full()
            .min_w_0()
            .justify_end()
            .on_mouse_down(MouseButton::Right, cx.listener(move |this, _, _, _| this.menu_target = Some(ix)))
            .child(bubble)
            .into_any_element()
    }

    /// An agent reply: prose, and fenced code blocks with a Copy button
    /// that copies only the snippet.
    fn agent_text(&mut self, ix: usize, text: &str, needle: &str, marked: bool, size: f32, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let mut body = col().gap(px(8.));
        for (k, piece) in cm::pieces(text).into_iter().enumerate() {
            // Inline visuals: a Mermaid block is drawn (its code
            // shows while it is drawn, and when Cosmo cannot read it).
            let picture = match &piece {
                Piece::Code { lang, code } if cm::is_mermaid(lang) && needle.is_empty() && !self.diagram_as_code(code) => self.diagram(code, cx).map(|pic| (code.clone(), pic)),
                _ => None,
            };
            if let Some((code, pic)) = picture {
                body = body.child(self.diagram_card(ix, k, &code, pic, cx));
                continue;
            }
            body = match piece {
                Piece::Text(t) => body.child(div().whitespace_normal().child(inline_code(("t", k), &t, needle, cx))),
                Piece::Code { lang, code } => {
                    let copy = code.clone();
                    body.child(
                        col()
                            .rounded(px(8.))
                            .overflow_hidden()
                            .border_1()
                            .border_color(p.card_line)
                            .bg(p.term_bg)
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
                                    .child(div().flex_1().child(lang))
                                    .child(
                                        btn_icon(SharedString::from(format!("copy-code-{ix}-{k}")), IconName::Copy, t("chat.copy_code"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                                            cx.write_to_clipboard(ClipboardItem::new_string(copy.clone()));
                                            this.state.update(cx, |s, _| s.toast(t("chat.copied"), false));
                                            cx.notify();
                                        })),
                                    ),
                            )
                            .child(div().px(px(12.)).py(px(8.)).font_family(crate::fonts::MONO).text_size(px(size - 1.)).line_height(px(size + 6.)).text_color(p.fg).overflow_hidden().child(marked_text(("code", k), &code, needle, cx))),
                    )
                }
            };
        }
        div()
            .id(("ci", ix))
            .text_size(px(size))
            .line_height(px(size + 8.))
            .text_color(p.fg)
            .when(marked, |d| d.rounded(px(6.)).border_1().border_color(p.accent).p(px(4.)))
            .on_mouse_down(MouseButton::Right, cx.listener(move |this, _, _, _| this.menu_target = Some(ix)))
            .child(body)
            .into_any_element()
    }

    /// Allow once / Deny card (an agent's permission request or a `cosmo ask --approval`).
    fn approval_card(&self, ix: usize, answer: Answer, title: String, command: Option<String>, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let (a, d) = (answer.clone(), answer);
        let head = if command.is_some() { t("chat.run_command") } else { title };
        ask_card(cx)
            .id(("ci", ix))
            .child(row().gap(px(10.)).pt(px(12.)).px(px(14.)).font_weight(FontWeight::SEMIBOLD).text_size(px(13.)).child(ico(IconName::SquareTerminal, 14., p.st_wait_text)).child(div().whitespace_normal().child(selectable("head", head, cx))))
            .when_some(command, |d, c| {
                d.child(
                    row()
                        .mx(px(14.))
                        .mt(px(10.))
                        .px(px(12.))
                        .py(px(8.))
                        .gap(px(8.))
                        .rounded(px(6.))
                        .bg(p.term_bg)
                        .border_1()
                        .border_color(p.card_line)
                        .font_family(crate::fonts::MONO)
                        .text_size(px(12.))
                        .line_height(px(18.))
                        .child(div().text_color(p.fg3).child("$"))
                        .child(div().flex_1().min_w_0().child(selectable("cmd", c, cx))),
                )
            })
            .child(
                row()
                    .gap(px(8.))
                    .px(px(14.))
                    .pt(px(12.))
                    .pb(px(14.))
                    .child(btn(("allow", ix), t("chat.allow_once"), Btn::Primary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.decide(a.clone(), true, cx))))
                    .child(btn(("deny", ix), t("inbox.deny"), Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| this.decide(d.clone(), false, cx))))
                    .child(div().flex_1())
                    .child(row().gap(px(6.)).child(kbd("Y", cx)).child(kbd("N", cx))),
            )
            .into_any_element()
    }

    #[allow(clippy::too_many_arguments)]
    fn agent_item(&mut self, ix: usize, item: &ChatItem, r: &RunInfo, needle: &str, marked: bool, size: f32, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        match item {
            ChatItem::AgentText { text } => self.agent_text(ix, text, needle, marked, size, cx),
            ChatItem::Plan { steps } => card(cx)
                .id(("ci", ix))
                .px(px(12.))
                .py(px(10.))
                .gap(px(6.))
                .child(row().gap(px(6.)).text_size(px(12.)).text_color(p.fg3).child(ico(IconName::ListTodo, 12., p.fg3)).child(t("chat.plan")))
                .child(cm::checklist(steps, size, cx))
                .into_any_element(),
            ChatItem::ToolCall { id: call, name, input, output, status } => {
                // A Claude subagent: its own conversation can be opened.
                let sub = (r.chat_source == cosmo_core::session::ChatSource::ClaudeTranscript && matches!(name.as_str(), "Task" | "Agent")).then(|| (call.clone(), input.clone()));
                let open = self.open_tools.contains(&(r.id.clone(), ix));
                let output = output.as_ref().filter(|o| !o.trim().is_empty());
                let has_output = output.is_some();
                let key = (r.id.clone(), ix);
                let lead: AnyElement = match status {
                    ToolStatus::Running => status_dot(Status::Working, cx).into_any_element(),
                    ToolStatus::Ok => ico(IconName::Check, 14., p.st_done).into_any_element(),
                    ToolStatus::Error => ico(IconName::X, 14., p.st_err).into_any_element(),
                };
                let tool = div()
                    .id(("tool", ix))
                    .h(px(36.))
                    .px(px(12.))
                    .flex()
                    .flex_row()
                    .items_center()
                    .gap(px(10.))
                    .whitespace_nowrap()
                    .when(has_output, |d| d.cursor_pointer().hover(|s| s.bg(p.hover)))
                    .child(div().w(px(14.)).flex().justify_center().child(lead))
                    .child(div().flex_shrink_0().max_w(px(260.)).truncate().font_weight(FontWeight::SEMIBOLD).text_size(px(13.)).child(selectable("name", name.clone(), cx)))
                    .child(div().flex_1().min_w_0().truncate().font_family(crate::fonts::MONO).text_size(px(12.)).text_color(p.fg2).child(selectable("input", strip_root(input, &r.cwd), cx)))
                    .when_some(sub, |d, (call, title)| {
                        let rr = r.clone();
                        d.child(btn(("sub-open", ix), t("chat.open_subagent"), Btn::Ghost, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                            cx.stop_propagation();
                            this.open_subagent(&rr, &call, title.clone(), cx);
                        })))
                    })
                    .when(has_output, |d| d.child(ico(if open { IconName::ChevronDown } else { IconName::ChevronRight }, 12., p.fg4)))
                    .when(marked, |d| d.bg(p.active))
                    .on_click(cx.listener(move |this, _, window, cx| {
                        // A drag that selected some of the line is not a click.
                        if gpui_kit::base::TextSelection::has_selection(window, cx) {
                            return;
                        }
                        if !this.open_tools.remove(&key) {
                            this.open_tools.insert(key.clone());
                        }
                        cx.notify();
                    }));
                let output = output.filter(|_| open).map(|o| o.lines().take(40).collect::<Vec<_>>().join("\n"));
                card(cx)
                    .id(("ci", ix))
                    .overflow_hidden()
                    .child(tool)
                    .when_some(output, |d, out| {
                        d.child(crate::ui::motion::fade_in(
                            div()
                                .border_t_1()
                                .border_color(p.card_line)
                                .bg(p.term_bg)
                                .px(px(14.))
                                .py(px(10.))
                                .font_family(crate::fonts::MONO)
                                .text_size(px(12.))
                                .line_height(px(19.))
                                .text_color(p.fg2)
                                .whitespace_normal()
                                .child(selectable("out", out, cx)),
                            ("tool-out-in", ix),
                            crate::ui::motion::QUICK,
                        ))
                    })
                    .into_any_element()
            }
            ChatItem::Diff { file, hunks } => {
                let (lines, added, removed) = session::numbered_lines(hunks);
                let (dir, name) = split_path(&shown_path(file, &r.cwd));
                card(cx)
                    .id(("ci", ix))
                    .overflow_hidden()
                    .child(
                        row()
                            .h(px(36.))
                            .pl(px(12.))
                            .pr(px(8.))
                            .gap(px(8.))
                            .border_b_1()
                            .border_color(p.card_line)
                            .child(ico(IconName::FileText, 14., p.fg3))
                            // The folder gives way first; the counts never overlap the name.
                            .child(
                                row()
                                    .flex_1()
                                    .min_w_0()
                                    .overflow_hidden()
                                    .whitespace_nowrap()
                                    .font_weight(FontWeight::MEDIUM)
                                    .child(div().min_w_0().flex_shrink(1.).truncate().text_color(p.fg3).font_weight(FontWeight::NORMAL).child(dir))
                                    .child(div().min_w_0().flex_shrink_0().truncate().child(name)),
                            )
                            .child(nums(added, removed, cx).flex_none()),
                    )
                    .child(div().py(px(4.)).children(diff_rows(&lines, cx)))
                    .into_any_element()
            }
            ChatItem::PermissionRequest { id, tool, detail, .. } => {
                let command = if is_shell(tool) && !detail.is_empty() { Some(detail.clone()) } else { session::quoted_command(detail) };
                let title = if detail.is_empty() { tool.clone() } else { format!("{tool} \u{b7} {detail}") };
                self.approval_card(ix, Answer::Permission { run: r.id.clone(), request: id.clone() }, title, command, cx)
            }
            ChatItem::Ask { item, approval: true, text, command, .. } => self.approval_card(ix, Answer::Inbox(item.clone()), text.clone(), command.clone(), cx),
            ChatItem::Ask { item, text, options, .. } => ask_card(cx)
                .id(("ci", ix))
                .child(row().items_start().gap(px(10.)).pt(px(12.)).px(px(14.)).font_weight(FontWeight::SEMIBOLD).text_size(px(13.)).child(div().pt(px(3.)).child(ico(IconName::MessageSquare, 14., p.st_wait_text))).child(div().flex_1().min_w_0().whitespace_normal().child(selectable("t", text.clone(), cx))))
                .child(
                    row()
                        .flex_wrap()
                        .gap(px(8.))
                        .px(px(14.))
                        .pt(px(12.))
                        .pb(px(14.))
                        .children(options.iter().enumerate().map(|(i, o)| {
                            let (id, reply) = (item.clone(), o.clone());
                            btn(SharedString::from(format!("opt-{ix}-{i}")), if i < 9 { format!("{}  {o}", i + 1) } else { o.clone() }, Btn::Secondary, true, cx).on_click(cx.listener(move |this, _, _, cx| {
                                let (id, reply) = (id.clone(), reply.clone());
                                this.state.update(cx, |s, cx| {
                                    if let Err(e) = s.answer(&id, &reply) {
                                        s.toast(format!("{e}"), true);
                                    }
                                    cx.notify();
                                });
                            }))
                        }))
                        .child(div().text_size(px(12.)).text_color(p.fg3).child(t("chat.reply_below"))),
                )
                .into_any_element(),
            ChatItem::Thinking { text } => div().id(("ci", ix)).text_size(px(size)).line_height(px(size + 8.)).text_color(p.fg3).italic().whitespace_normal().child(marked_text("t", text, needle, cx)).into_any_element(),
            ChatItem::Message { from, text } => col()
                .id(("ci", ix))
                .gap(px(2.))
                .on_mouse_down(MouseButton::Right, cx.listener(move |this, _, _, _| this.menu_target = Some(ix)))
                .child(div().text_size(px(12.)).font_weight(FontWeight::MEDIUM).text_color(p.fg3).child(selectable("from", from.clone(), cx)))
                .child(div().text_size(px(size)).line_height(px(size + 8.)).text_color(p.fg).whitespace_normal().child(inline_code("t", text, needle, cx)))
                .into_any_element(),
            ChatItem::Error { text } => row().id(("ci", ix)).items_start().gap(px(8.)).text_size(px(size)).line_height(px(size + 8.)).text_color(p.st_err).child(div().pt(px(4.)).child(status_dot(Status::Error, cx))).child(div().whitespace_normal().child(selectable("t", text.clone(), cx))).into_any_element(),
            ChatItem::Done { summary, ok } => row()
                .id(("ci", ix))
                .items_start()
                .gap(px(8.))
                .text_size(px(size))
                .line_height(px(size + 8.))
                .text_color(p.fg)
                .child(div().pt(px(4.)).child(status_dot(if *ok { Status::Done } else { Status::Error }, cx)))
                .child(div().debug_selector(move || format!("done-text-{ix}")).whitespace_normal().child(selectable("t", if summary.trim().is_empty() { t("agentstate.done") } else { summary.clone() }, cx)))
                .into_any_element(),
            ChatItem::UserMessage { .. } | ChatItem::Status { .. } => div().into_any_element(),
        }
    }

    /// Model or access for the session from a composer chip. Live when the
    /// agent can switch in-session; otherwise from its next resume.
    fn change_session(&mut self, run: &str, change: SessionChange, cx: &mut Context<Self>) {
        self.composer_menu = None;
        let run = run.to_string();
        self.state.update(cx, |s, cx| {
            let res = match (s.orch.as_mut(), &change) {
                (Some(o), SessionChange::Model(m)) => o.set_model(&run, m),
                (Some(o), SessionChange::Access(a)) => o.set_access(&run, *a),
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

    fn composer_menu(&self, r: &RunInfo, which: ComposerMenu, live: LiveChange, cx: &mut Context<Self>) -> AnyElement {
        let mut items: Vec<AnyElement> = Vec::new();
        let hint = |live: bool| if live { t("chat.switches_now") } else { t("chat.from_next_resume") };
        match which {
            ComposerMenu::Model => {
                items.push(menu_label(hint(live.model), cx));
                let current = if r.model.is_empty() { "default" } else { r.model.as_str() };
                let prov = self.state.read(cx).config.provider(r.agent);
                let mut models = vec![ModelEntry::new("default", t("chat.default_model"))];
                models.extend(prov.model_choices());
                if !models.iter().any(|m| m.id == current) {
                    models.push(ModelEntry::new(current, prov.model_label(current)));
                }
                for (i, m) in models.into_iter().enumerate() {
                    let (id, model) = (r.id.clone(), m.id.clone());
                    items.push(
                        menu_item(("cm-model", i), m.label, m.id == current, cx)
                            .on_click(cx.listener(move |this, _, _, cx| this.change_session(&id, SessionChange::Model(model.clone()), cx)))
                            .into_any_element(),
                    );
                }
            }
            ComposerMenu::Access => {
                items.push(menu_label(hint(live.access), cx));
                for (i, a) in Permission::LEADER.into_iter().enumerate() {
                    let id = r.id.clone();
                    items.push(
                        menu_item(("cm-access", i), access_label(a), a == r.permission, cx)
                            .on_click(cx.listener(move |this, _, _, cx| this.change_session(&id, SessionChange::Access(a), cx)))
                            .into_any_element(),
                    );
                }
            }
        }
        menu_up(items, 220., cx.listener(|this, _, _, cx| {
            this.composer_menu = None;
            cx.notify();
        }), cx)
        .into_any_element()
    }

    pub(super) fn composer_card(&mut self, r: &RunInfo, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let p = pal(cx);
        let has_text = !self.composer.read(cx).value().trim().is_empty();
        let focused = self.composer.read(cx).focus_handle(cx).is_focused(window);
        let live = self.state.read(cx).orch.as_ref().map(|o| o.can_change_live(&r.id)).unwrap_or_default();
        let prov = self.state.read(cx).config.provider(r.agent);
        let has_models = r.agent.spec().model_flag.is_some() && !prov.model_choices().is_empty();
        let model = if r.model.is_empty() || r.model == "default" { t("chat.default_model") } else { prov.model_label(&r.model) };
        let send = hit("send")
            .size(px(30.))
            .flex_none()
            .rounded(px(8.))
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .when(has_text, |d| d.bg(p.accent).text_color(p.accent_fg).hover(|s| s.bg(p.accent_hover)))
            .when(!has_text, |d| d.bg(p.bubble).text_color(p.fg3))
            .child(icon(IconName::ArrowUp).size(px(14.)))
            .on_click(cx.listener(|this, _, window, cx| this.send(false, window, cx)));
        let attach = icon_button_sized("attach", IconName::Paperclip, t("chat.attach"), 28., 14., cx).on_click(cx.listener(|this, _, window, cx| this.attach(window, cx)));
        let toggle = |which: ComposerMenu| {
            move |this: &mut Self, _: &ClickEvent, _: &mut Window, cx: &mut Context<Self>| {
                this.composer_menu = if this.composer_menu == Some(which) { None } else { Some(which) };
                cx.notify();
            }
        };
        // The draft, its placeholder and the chips under it follow the
        // chat's text size (Settings › chat look), like the messages above.
        let fs = self.chat_text(cx);
        // Their menus open upwards, over the chips (at the window's bottom).
        let model_chip = col()
            .when(self.composer_menu == Some(ComposerMenu::Model), |d| d.child(self.composer_menu(r, ComposerMenu::Model, live, cx)))
            .child(chip("c-model", model, None, ChipKind::Ghost, cx).text_size(px(fs - 1.)).h(px((fs + 11.).max(24.))).on_click(cx.listener(toggle(ComposerMenu::Model))));
        let access_chip = col()
            .when(self.composer_menu == Some(ComposerMenu::Access), |d| d.child(self.composer_menu(r, ComposerMenu::Access, live, cx)))
            .child(chip("c-access", access_label(r.permission), Some(IconName::Shield), ChipKind::Ghost, cx).text_size(px(fs - 1.)).h(px((fs + 11.).max(24.))).on_click(cx.listener(toggle(ComposerMenu::Access))));
        let width = self.state.read(cx).prefs.chat.width.px();
        let (queued, paused, usage, plan) = self.state.update(cx, |s, _| match s.chat(&r.id) {
            Some(v) => {
                let plan = v.entries.iter().rev().find_map(|e| match &e.item {
                    ChatItem::Plan { steps } => Some(steps.clone()),
                    _ => None,
                });
                (v.queued.clone(), v.queue_paused, v.usage.clone(), plan)
            }
            None => (vec![], false, None, None),
        });
        // The plan panel while some step is still open.
        let plan = plan.filter(|s| s.iter().any(|s| s.status != cosmo_core::session::StepStatus::Completed));
        let ring = usage.filter(|u| u.used() > 0).map(|u| cm::context_ring(&u, cx));
        let card = col()
            .w_full()
            .bg(p.card)
            .rounded(px(12.))
            .shadow(if focused { let mut s = p.composer_shadow(); s.push(BoxShadow { color: alpha(p.accent, 0.5), offset: point(px(0.), px(0.)), blur_radius: px(0.), spread_radius: px(1.), inset: false }); s } else { p.composer_shadow() })
            .pt(px(8.))
            .pr(px(12.))
            .pb(px(10.))
            .pl(px(10.))
            .children(self.composer_strip(r, cx))
            .children(self.side_pill(cx))
            .children(self.image_strip(cx))
            .child(hit("composer").min_h(px(fs + 27.)).child(Textarea::new(&self.composer).appearance(false).text_size(px(fs)).line_height(px(fs + 7.)).on_paste({
                let view = cx.entity().downgrade();
                move |item, window, cx| view.update(cx, |this, cx| this.paste_into_composer(item, window, cx)).unwrap_or(false)
            })))
            .on_action(cx.listener(|this, _: &ComposerUp, window, cx| {
                if !this.composer_arrow(true, window, cx) {
                    cx.propagate();
                }
            }))
            .on_action(cx.listener(|this, _: &ComposerDown, window, cx| {
                if !this.composer_arrow(false, window, cx) {
                    cx.propagate();
                }
            }))
            .on_action(cx.listener(|this, _: &ComposerTab, window, cx| {
                if this.picker.is_some() {
                    this.pick(None, window, cx);
                } else {
                    cx.propagate();
                }
            }))
            // Enter: the picker's row, or the field's own Enter (it sends).
            .on_action(cx.listener(|this, _: &ComposerEnter, window, cx| {
                if this.picker.is_some() {
                    this.pick(None, window, cx);
                } else {
                    cx.propagate();
                }
            }))
            .on_action(cx.listener(|this, _: &ComposerEscape, window, cx| {
                if !this.composer_escape(window, cx) {
                    cx.propagate();
                }
            }))
            // Shift+Tab cycles the access mode, as in the agent's own
            // terminal ([`bind_keys`]); an agent without a cycle leaves the
            // key to the text field.
            .on_action({
                let (id, current, agent) = (r.id.clone(), r.permission, r.agent);
                cx.listener(move |this, _: &CycleAccess, _, cx| match next_access(agent, current) {
                    Some(next) => this.change_session(&id, SessionChange::Access(next), cx),
                    None => cx.propagate(),
                })
            })
            .child(
                row()
                    .gap(px(4.))
                    .mt(px(4.))
                    .child(attach)
                    .when(has_models, |d| d.child(model_chip))
                    .child(access_chip)
                    .children(ring)
                    .child(div().flex_1())
                    .child(send),
            );
        col()
            .w_full()
            .when_some(width, |d, w| d.max_w(px(w)))
            .mx_auto()
            .children(self.picker_view(cx))
            .children(self.queue_cards(r, &queued, paused, cx).map(|q| div().mb(px(8.)).child(q)))
            .children(plan.map(|steps| self.plan_panel(&steps, cx)))
            .child(card)
            .into_any_element()
    }

    fn attach(&mut self, window: &mut Window, cx: &mut Context<Self>) {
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
fn fork_points(entries: &[ChatEntry], working: bool) -> std::collections::HashSet<usize> {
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

/// Card with the amber "needs you" ring.
fn ask_card(cx: &App) -> Div {
    let p = pal(cx);
    let drop = BoxShadow { color: alpha(crate::theme::hex(0x000000), if p.dark { 0.3 } else { 0.04 }), offset: point(px(0.), px(1.)), blur_radius: px(2.), spread_radius: px(0.), inset: false };
    col().bg(p.card).rounded(px(10.)).shadow(vec![drop, BoxShadow { color: alpha(p.st_wait, 0.45), offset: point(px(0.), px(0.)), blur_radius: px(0.), spread_radius: px(1.), inset: false }])
}

/// File lines quoted into a message: header (file · lines) above the code.
pub fn quote_card(q: &Quote, cx: &App) -> AnyElement {
    let p = pal(cx);
    let name = q.path.rsplit('/').next().unwrap_or(&q.path).to_string();
    col()
        .mb(px(8.))
        .rounded(px(8.))
        .overflow_hidden()
        .bg(p.card)
        .border_1().border_color(p.card_line)
        .child(
            row()
                .h(px(30.))
                .px(px(10.))
                .gap(px(6.))
                .border_b_1()
                .border_color(p.card_line)
                .text_size(px(12.))
                .text_color(p.fg2)
                .child(ico(IconName::FileText, 12., p.fg3))
                .child(name)
                .child(div().font_family(crate::fonts::MONO).text_size(px(11.)).text_color(p.fg3).child(q.range())),
        )
        .child(
            col().px(px(10.)).py(px(8.)).bg(p.term_bg).font_family(crate::fonts::MONO).text_size(px(12.)).line_height(px(19.)).overflow_hidden().children(q.lines.iter().take(12).enumerate().map(|(i, l)| {
                row()
                    .gap(px(12.))
                    .whitespace_nowrap()
                    .child(div().w(px(20.)).flex_none().text_color(p.fg4).child((q.start + i as u32).to_string()))
                    .child(div().text_color(p.fg).child(selectable(("ql", i), l.clone(), cx)))
            })),
        )
        .into_any_element()
}

/// Selectable text with find matches tinted.
fn marked_text(id: impl Into<ElementId>, text: &str, needle: &str, cx: &App) -> gpui_kit::base::SelectableText {
    let p = pal(cx);
    let hl = find_ranges(text, needle).into_iter().map(|r| (r, HighlightStyle { background_color: Some(alpha(p.st_wait, 0.45)), ..Default::default() })).collect::<Vec<_>>();
    selectable(id, text.to_string(), cx).highlights(hl)
}

/// Selectable text with `code` spans tinted (and find matches).
fn inline_code(id: impl Into<ElementId>, text: &str, needle: &str, cx: &App) -> gpui_kit::base::SelectableText {
    let p = pal(cx);
    let mut out = String::new();
    let mut highlights = Vec::new();
    let mut in_code = false;
    for (i, part) in text.split('`').enumerate() {
        if i > 0 {
            in_code = !in_code;
        }
        let start = out.len();
        out.push_str(part);
        if in_code && !part.is_empty() {
            highlights.push((start..out.len(), HighlightStyle { background_color: Some(p.bubble), color: Some(p.fg), ..Default::default() }));
        }
    }
    let marks = find_ranges(&out, needle);
    if !marks.is_empty() {
        // Find matches win over code tints.
        highlights.retain(|(r, _)| !marks.iter().any(|m| m.start < r.end && r.start < m.end));
        highlights.extend(marks.into_iter().map(|r| (r, HighlightStyle { background_color: Some(alpha(p.st_wait, 0.45)), ..Default::default() })));
        highlights.sort_by_key(|(r, _)| r.start);
    }
    selectable(id, out, cx).highlights(highlights)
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
pub fn diff_list(id: impl Into<ElementId>, lines: &[DiffLine]) -> AnyElement {
    let lines: std::rc::Rc<[DiffLine]> = lines.into();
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
    row()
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
