//! What the session script draws: the header, the conversation as rows
//! (folded runs of steps, user bubbles, agent items, notes, the working
//! row), the composer with its picker, queue, plan and attachments, find,
//! the right-click menu and the annotation dialog. Built from the session's
//! state on every draw; the script's surface re-renders only when it
//! changed.

use super::chat::{self, ARRIVAL, STEP_RUN, Tail, VISIBLE_STEPS};
use super::chat_extras::picture_key;
use super::composer::{self as cm, Picker, Piece};
use super::{AgentsView, access_label, agent_line, short_agent, state_label};
use crate::prefs::SessionView;
use crate::ui::*;
use cosmo_core::git::LineKind;
use cosmo_core::model::ago;
use cosmo_core::orchestrator::{RunInfo, RunState};
use cosmo_core::providers::Permission;
use cosmo_core::providers::models::ModelEntry;
use cosmo_core::session::composer::SlashKind;
use cosmo_core::session::{self, ChatEntry, ChatItem, PermissionState, Quote, StepStatus, ToolStatus};
use gpui_kit::*;
use serde_json::{Value, json};
use std::collections::HashMap;

/// A status as the script's kit names it.
fn status_key(s: Status) -> &'static str {
    match s {
        Status::Working => "working",
        Status::Waiting => "waiting",
        Status::Done => "done",
        Status::Unseen => "unseen",
        Status::Idle => "idle",
        Status::Error => "error",
    }
}

fn step_status(s: StepStatus) -> &'static str {
    match s {
        StepStatus::Completed => "done",
        StepStatus::InProgress => "doing",
        StepStatus::Pending => "todo",
    }
}

fn steps_json(steps: &[session::PlanStep]) -> Value {
    Value::Array(steps.iter().map(|s| json!({ "text": s.text, "status": step_status(s.status) })).collect())
}

/// The rows of a chat's items as last made, with the row each item is in
/// and whether each row is the agent's side (see `AgentsView::chat_rows`).
pub(super) struct RowsMemo {
    key: u64,
    rows: Vec<Value>,
    side: Vec<bool>,
    row_of: HashMap<usize, usize>,
}

/// Spacing and the gutter glyph of rows `from..`: 10 px inside a run of
/// agent rows (the first carries the glyph), 16 px between blocks.
fn space_rows(rows: &mut [Value], side: &[bool], from: usize) {
    for i in from..rows.len() {
        let joined = i > 0 && side[i] && side[i - 1];
        rows[i]["gap"] = json!(if i == 0 { 0 } else if joined { 10 } else { 16 });
        rows[i]["glyph"] = json!(side[i] && !joined);
        rows[i]["agentside"] = json!(side[i]);
    }
}

/// Lines a chat diff card shows; the rest open in the code viewer.
const DIFF_CARD_LINES: usize = 60;

fn quote_json(q: &Quote) -> Value {
    let name = q.path.rsplit('/').next().unwrap_or(&q.path).to_string();
    json!({ "name": name, "range": q.range(), "start": q.start, "lines": q.lines.iter().take(12).collect::<Vec<_>>() })
}

impl AgentsView {
    /// Everything the script draws now.
    pub(super) fn model(&mut self, window: &mut Window, cx: &mut Context<Self>) -> Value {
        let Some(r) = self.run(cx) else {
            let has_ws = self.state.read(cx).ws.is_some();
            return json!({ "v": self.v, "empty": { "has_ws": has_ws } });
        };
        if let Some(spec) = self.dev_code.take() {
            let (path, lines) = spec.split_once(':').map(|(p, l)| (p.to_string(), Some(l.to_string()))).unwrap_or((spec, None));
            self.open_code(Some(path), false, window, cx);
            if let (Some(code), Some((a, b))) = (self.code.clone(), lines.as_deref().and_then(|l| l.split_once('-'))) {
                let (a, b) = (a.parse().unwrap_or(1), b.parse().unwrap_or(1));
                code.update(cx, |c, cx| c.select_lines(a, b, cx));
            }
        }
        let view = self.view_of(&r, cx);
        let header = self.header_model(&r, view, cx);
        let main = if let Some(code) = self.code.clone() {
            let split = code.read(cx).sent_once();
            let chat = split.then(|| self.chat_model(&r, true, window, cx));
            json!({ "kind": "code", "split": split, "chat": chat, "motion": format!("sess-code-{}", r.id) })
        } else {
            match view {
                SessionView::Chat => {
                    let mut m = self.chat_model(&r, false, window, cx);
                    // The chat fades in; not while it shows the agent's terminal.
                    if m["kind"] == "chat" {
                        m["motion"] = json!(format!("sess-chat-{}", r.id));
                    }
                    m
                }
                SessionView::Terminal => self.terminal_model(&r, window, cx),
            }
        };
        let changes_open = self.state.read(cx).prefs.changes_open && self.code.is_none();
        json!({ "v": self.v, "run": header, "main": main, "changes_open": changes_open })
    }

    fn header_model(&mut self, r: &RunInfo, view: SessionView, cx: &mut Context<Self>) -> Value {
        let status = Status::of_run(r);
        let crew = r.crew_id.clone().filter(|_| r.parent.is_none());
        let (added, removed) = self.changes.read(cx).totals();
        let changes_open = self.state.read(cx).prefs.changes_open;
        let enabled = crate::ui::agent_picker::enabled_agents(&self.state.read(cx).config);
        let handoff: Vec<Value> = enabled.into_iter().map(|k| json!({ "id": k.id(), "label": k.label(), "on": k == r.agent })).collect();
        let look = self.state.read(cx).prefs.chat;
        let widths: Vec<Value> = crate::prefs::ChatWidth::ALL.iter().map(|w| json!({ "label": t(w.key()), "on": look.width == *w })).collect();
        json!({
            "id": r.id,
            "title": r.title,
            "agent": r.agent.id(),
            "crew": crew,
            "status": status_key(status),
            "state": state_label(r),
            "branch": r.branch,
            "agent_line": agent_line(r),
            "access": access_label(r.permission),
            "ago": ago(r.started),
            "sleeping": r.hibernated,
            "live": r.state.is_live(),
            "restart": !r.state.is_live() && r.state != RunState::Queued,
            "computer": cosmo_core::computer::session_allowed_cached(&r.id),
            "view": if view == SessionView::Chat { "chat" } else { "terminal" },
            "code": self.code.is_some(),
            "changes": { "open": changes_open, "added": added, "removed": removed },
            "renaming": self.renaming,
            "handoff": handoff,
            "look": { "size": look.text_size, "widths": widths },
        })
    }

    /// The Terminal view: the live terminal, or, when the session has none
    /// (finished or restored), what it printed with the composer under it,
    /// which resumes it.
    fn terminal_model(&mut self, r: &RunInfo, window: &mut Window, cx: &mut Context<Self>) -> Value {
        let term = self.terminal_for(r, window, cx).is_some();
        let live_term = self.state.read(cx).orch.as_ref().is_some_and(|o| o.has_terminal(&r.id));
        let log: Option<Vec<String>> = (!term).then(|| self.run_log(r, cx));
        let composer = (!live_term).then(|| self.composer_model(r, window, cx));
        json!({ "kind": "terminal", "command": cosmo_core::providers::AgentKind::spec(r.agent).command, "term": term, "log": log, "composer": composer })
    }

    /// What a session without a terminal printed (its last 400 lines),
    /// kept until the session moves: a restored session's is read from
    /// disk, and this ran on every draw.
    fn run_log(&mut self, r: &RunInfo, cx: &App) -> Vec<String> {
        let key = (r.id.clone(), r.state, r.ended, r.last_line.clone());
        if let Some((k, lines)) = &self.log_cache
            && *k == key
        {
            return lines.clone();
        }
        let log = self.state.read(cx).orch.as_ref().map(|o| o.log(&r.id)).unwrap_or_default();
        let lines = log[log.len().saturating_sub(400)..].to_vec();
        self.log_cache = Some((key, lines.clone()));
        lines
    }

    /// The chat column: the conversation (or, while the agent waits at a
    /// prompt only its terminal shows, that terminal), sign-in notice,
    /// find bar, composer, annotation dialog.
    fn chat_model(&mut self, r: &RunInfo, narrow: bool, window: &mut Window, cx: &mut Context<Self>) -> Value {
        if self.shows_cli(r, narrow, cx)
            && let Some(term) = self.terminal_for(r, window, cx)
        {
            // Focused once, when it waits for the user (not while it only loads).
            if r.screen_prompt && self.inline_term.as_deref() != Some(r.id.as_str()) {
                self.inline_term = Some(r.id.clone());
                let focus = term.read(cx).focus_handle(cx);
                window.focus(&focus, cx);
            }
            let agent = short_agent(r);
            let (line, color) = if r.screen_prompt { (tf("chat.needs_terminal", &[("agent", agent)]), "st_wait_text") } else { (agent.to_string(), "fg2") };
            // The agent asks to sign in on its own screen: offer Cosmo's sign-in panel.
            let sign_in = (r.screen_prompt && self.screen_asks_sign_in(r, cx)).then(|| tf("login.sign_in_agent", &[("agent", r.agent.label())]));
            let composer = self.composer_model(r, window, cx);
            return json!({ "kind": "cli", "line": line, "color": color, "sign_in": sign_in, "composer": composer });
        }
        if self.inline_term.as_deref() == Some(r.id.as_str()) {
            // The terminal left the chat: its keys go back to the chat.
            self.inline_term = None;
            let term_focused = self.terminals.get(&r.id).is_some_and(|(_, t)| t.read(cx).focus_handle(cx).is_focused(window));
            if term_focused {
                window.focus(&self.focus, cx);
            }
        }
        let look = self.state.read(cx).prefs.chat;
        let (entries, revision, tail, queued) = self.state.update(cx, |s, _| {
            let view = s.chat(&r.id);
            (view.map(|v| v.entries.clone()).unwrap_or_default(), view.map(|v| v.revision).unwrap_or_default(), chat::tail(r, view), view.map(|v| v.queued.len()).unwrap_or_default())
        });
        self.note_arrivals(&r.id, entries.len());
        let count = entries.len() + queued + usize::from(tail.is_some());
        let needle = self.needle();
        if self.chat_seen.0 != r.id || self.chat_seen.1 != count {
            self.chat_seen = (r.id.clone(), count);
            if needle.is_none() {
                self.bottom_n += 1;
            }
        }
        // Find in chat: every item whose text has the query; the current one is marked.
        let finding = needle.is_some();
        let needle = needle.unwrap_or_default();
        let matches: Vec<usize> = if needle.is_empty() {
            vec![]
        } else {
            entries.iter().enumerate().filter(|(_, e)| chat::item_text(&e.item).is_some_and(|t| t.to_lowercase().contains(&needle))).map(|(i, _)| i).collect()
        };
        let current = (!matches.is_empty()).then(|| matches[self.find_at % matches.len()]);
        let rows = self.chat_rows(r, &entries, revision, tail, &needle, finding, current, cx);
        // Scroll to an item asked for (find, the reply strip).
        if let Some(j) = self.jump.take() {
            let target = if j == usize::MAX { current } else { Some(j) };
            if let Some(row) = target.and_then(|t| self.rows_memo.as_ref()?.row_of.get(&t).copied()) {
                self.jump_to = (self.jump_n, row);
            }
        }
        let find = self.find.as_ref().map(|q| {
            let total = matches.len();
            let label = if total == 0 { if q.trim().is_empty() { String::new() } else { t("chat.find_none") } } else { format!("{} / {total}", self.find_at % total + 1) };
            json!({ "label": label, "focus": self.find_focus, "value": q })
        });
        let sign_in = self.sign_in_notice(r, &entries, cx);
        let subagent = self.subagent.as_ref().filter(|(id, _, _)| *id == r.id).map(|(_, title, turns)| json!({ "title": title, "turns": turns.iter().map(|t| json!({ "user": t.user, "text": t.text })).collect::<Vec<_>>() }));
        let annotate = self.extras.annotate.as_ref().map(|a| {
            let (w, h) = (a.size.0.max(1) as f32, a.size.1.max(1) as f32);
            let s = (super::annotate::AREA.0 / w).min(super::annotate::AREA.1 / h).min(1.);
            let marks: Vec<Value> = a.marks.iter().enumerate().map(|(i, (_, note, id))| json!({ "id": id, "n": i + 1, "note": note })).collect();
            json!({ "w": w * s, "h": h * s, "boxed": a.tool == super::annotate::Tool::Box, "marks": marks, "saving": a.saving })
        });
        let composer = self.composer_model(r, window, cx);
        json!({
            "kind": "chat",
            // The list pads its rows in rems: the script evens them out.
            "rem": f32::from(window.rem_size()),
            "run": r.id,
            "agent": r.agent.id(),
            "narrow": narrow,
            "size": look.text_size,
            "width": look.width.px(),
            "rows": rows,
            "needle": needle,
            "bottom": self.bottom_n,
            "scroll": [self.jump_to.0, self.jump_to.1],
            "find": find,
            "sign_in": sign_in,
            "subagent": subagent,
            "annotate": annotate,
            "composer": composer,
        })
    }

    /// Above the composer of a session that is not running and whose last
    /// words (its last line, an error, its screen) ask to sign in.
    fn sign_in_notice(&self, r: &RunInfo, entries: &[ChatEntry], cx: &App) -> Option<Value> {
        use cosmo_core::agent_auth::asks_to_sign_in;
        let error = entries.iter().rev().take(3).any(|e| matches!(&e.item, ChatItem::Error { text } if asks_to_sign_in(text)));
        let ended = !r.state.is_live() && (asks_to_sign_in(&r.last_line) || self.screen_asks_sign_in(r, cx));
        (error || ended).then(|| json!({ "text": tf("login.chat_notice", &[("agent", r.agent.label())]), "button": tf("login.sign_in_agent", &[("agent", r.agent.label())]) }))
    }

    /// The conversation's rows. Reasoning is not shown. A run of tool calls
    /// folds into one row (except the one still growing at the end of a
    /// working turn); consecutive agent-side items share one gutter glyph.
    ///
    /// The rows of the chat's items are kept (with the row each item is in,
    /// [`RowsMemo`]) until something they show moves ([`Self::rows_key`]):
    /// the view draws on every keystroke in the composer and every tick of
    /// a working session, and an unfolded chat is hundreds of rows. The
    /// rows after them (starting, the limit, working with its time) are
    /// made on every draw.
    #[allow(clippy::too_many_arguments)]
    fn chat_rows(&mut self, r: &RunInfo, entries: &[ChatEntry], revision: u64, tail: Option<Tail>, needle: &str, finding: bool, current: Option<usize>, cx: &mut Context<Self>) -> Vec<Value> {
        let now = std::time::Instant::now();
        let mut arrived: Vec<usize> = self.chat_new.iter().filter(|((run, _), at)| *run == r.id && now.duration_since(**at) < ARRIVAL).map(|((_, ix), _)| *ix).collect();
        arrived.sort_unstable();
        let dark = crate::theme::pal(cx).dark;
        // The chat by its revision and the shared copy drawn (a chat read
        // again starts its count over).
        let chat = (revision, entries.as_ptr() as usize, entries.len());
        let key = self.rows_key(r, chat, needle, finding, current, &arrived, dark);
        let (mut rows, mut side) = match self.rows_memo.as_ref().filter(|m| m.key == key) {
            Some(m) => (m.rows.clone(), m.side.clone()),
            None => {
                let memo = self.item_rows(r, entries, key, needle, finding, current, &arrived, dark, cx);
                let out = (memo.rows.clone(), memo.side.clone());
                self.rows_memo = Some(memo);
                out
            }
        };
        let body = rows.len();
        let push = |rows: &mut Vec<Value>, side: &mut Vec<bool>, row: Value, agent: bool| {
            rows.push(row);
            side.push(agent);
        };
        if r.starting && r.state.is_live() {
            push(&mut rows, &mut side, json!({ "k": "starting", "t": "starting", "label": tf("chat.starting", &[("agent", short_agent(r))]) }), false);
        }
        if let Some(reset) = r.limit_reset {
            push(&mut rows, &mut side, json!({ "k": "limit", "t": "limit", "label": tf("chat.continues_at", &[("time", &cosmo_core::session::limits::clock(reset))]) }), false);
        }
        match tail {
            Some(Tail::Working { label, since }) => push(&mut rows, &mut side, json!({ "k": "working", "t": "working", "label": label, "ago": ago(since) }), false),
            Some(Tail::TerminalWait) => push(&mut rows, &mut side, json!({ "k": "twait", "t": "twait" }), true),
            None => {}
        }
        space_rows(&mut rows, &side, body);
        rows
    }

    /// What the rows of the chat's items show besides the chat itself:
    /// the session's state and folder, find, folds and unfolded cards,
    /// arrivals, the theme, Rewind and the drawn diagrams, the language.
    #[allow(clippy::too_many_arguments)]
    fn rows_key(&self, r: &RunInfo, chat: (u64, usize, usize), needle: &str, finding: bool, current: Option<usize>, arrived: &[usize], dark: bool) -> u64 {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        (&r.id, chat, r.state.key(), r.chat_source == cosmo_core::session::ChatSource::ClaudeTranscript, &r.cwd).hash(&mut h);
        (needle, finding, current, self.jump.is_some(), dark, arrived).hash(&mut h);
        self.unfolded.contains(&r.id).hash(&mut h);
        for set in [&self.open_steps, &self.open_tools, &self.open_msgs] {
            let mut mine: Vec<usize> = set.iter().filter(|(id, _)| *id == r.id).map(|(_, ix)| *ix).collect();
            mine.sort_unstable();
            mine.hash(&mut h);
        }
        self.extras.hash_shown(&mut h);
        t("chat.steps").hash(&mut h);
        h.finish()
    }

    /// The rows of the chat's items (see [`Self::chat_rows`]), spaced.
    #[allow(clippy::too_many_arguments)]
    fn item_rows(&mut self, r: &RunInfo, entries: &[ChatEntry], key: u64, needle: &str, finding: bool, current: Option<usize>, arrived: &[usize], dark: bool, cx: &mut Context<Self>) -> RowsMemo {
        self.extras.next_round();
        let vis: Vec<usize> = (0..entries.len()).filter(|&i| !matches!(entries[i].item, ChatItem::Thinking { .. })).collect();
        let unfolded = self.unfolded.contains(&r.id) || finding || self.jump.is_some();
        let hidden = if !unfolded && vis.len() > VISIBLE_STEPS { vis.len() - VISIBLE_STEPS } else { 0 };
        let mut rows: Vec<Value> = Vec::new();
        let mut row_of: HashMap<usize, usize> = HashMap::new();
        // Whether each row belongs to the agent's side (shares its glyph).
        let mut side: Vec<bool> = Vec::new();
        let push = |rows: &mut Vec<Value>, side: &mut Vec<bool>, row: Value, agent: bool| {
            rows.push(row);
            side.push(agent);
        };
        if hidden > 0 {
            push(&mut rows, &mut side, json!({ "k": "earlier", "t": "earlier", "label": tf("chat.earlier", &[("n", &hidden.to_string())]) }), false);
        }
        let live_turn = r.state == RunState::Working;
        let fork_points = chat::fork_points(entries, live_turn);
        let can_rewind = r.chat_source == cosmo_core::session::ChatSource::ClaudeTranscript && !matches!(r.state, RunState::Working | RunState::Waiting | RunState::WaitingOnAgent | RunState::Queued);
        let arrive = |ix: usize| arrived.binary_search(&ix).is_ok();
        let mut run_end = 0;
        let mut p = hidden;
        while p < vis.len() {
            let ix = vis[p];
            let e = &entries[ix];
            let marked = current == Some(ix);
            if chat::is_step(&e.item) && !finding && p >= run_end {
                let len = vis[p..].iter().take_while(|&&i| chat::is_step(&entries[i].item)).count();
                run_end = p + len;
                let at_end = p + len == vis.len();
                if len >= STEP_RUN && !(at_end && live_turn) {
                    let open = self.open_steps.contains(&(r.id.clone(), ix));
                    let last = match &entries[vis[p + len - 1]].item {
                        ChatItem::ToolCall { name, input, .. } => Some(format!("{name} {}", strip_root(input, &r.cwd))),
                        _ => None,
                    };
                    let tools = vis[p..p + len].iter().filter(|&&i| matches!(entries[i].item, ChatItem::ToolCall { .. })).count();
                    row_of.insert(ix, rows.len());
                    let label = tf("chat.steps", &[("n", &len.to_string()), ("tools", &tools.to_string())]);
                    push(&mut rows, &mut side, json!({ "k": format!("s{ix}"), "t": "steps", "ix": ix, "label": label, "open": open, "last": last.filter(|_| !open) }), true);
                    if !open {
                        for &j in &vis[p..p + len] {
                            row_of.insert(j, rows.len() - 1);
                        }
                        p += len;
                        continue;
                    }
                }
            }
            row_of.insert(ix, rows.len());
            let base = |t: &str| json!({ "k": format!("e{ix}"), "t": t, "ix": ix, "marked": marked, "arrive": arrive(ix) });
            match &e.item {
                ChatItem::Message { from, text } if from == "you" => {
                    let mut row = base("user");
                    self.user_fields(&mut row, &r.id, ix, text.clone(), None, needle);
                    push(&mut rows, &mut side, row, false);
                }
                ChatItem::UserMessage { text } => {
                    let (text, quote) = match Quote::parse(text) {
                        Some((quote, note)) => (note, Some(quote)),
                        None => (text.clone(), None),
                    };
                    let mut row = base("user");
                    self.user_fields(&mut row, &r.id, ix, text, quote.as_ref(), needle);
                    let rewind = can_rewind && e.key.as_deref().is_some_and(|k| cosmo_core::session::fork::record_uuid(k).is_some());
                    row["rewind"] = json!(rewind);
                    row["rewind_ask"] = json!(self.extras.rewind_ask(&r.id, ix).map(|(available, on)| json!({ "available": available, "on": on })));
                    push(&mut rows, &mut side, row, false);
                }
                ChatItem::Status { text } => {
                    let mut row = base("note");
                    row["text"] = json!(text);
                    row["ok"] = json!(true);
                    push(&mut rows, &mut side, row, false);
                }
                ChatItem::PermissionRequest { tool, detail, state, .. } if *state != PermissionState::Pending => {
                    let (key, ok) = chat::settled_label(*state, false);
                    let mut row = base("note");
                    row["text"] = json!(format!("{} \u{b7} {}", t(key), if detail.is_empty() { tool } else { detail }));
                    row["ok"] = json!(ok);
                    push(&mut rows, &mut side, row, false);
                }
                ChatItem::Ask { approval, text, state, reply, .. } if *state != PermissionState::Pending => {
                    let (key, ok) = chat::settled_label(*state, *approval);
                    let first = text.lines().next().unwrap_or_default();
                    let shown = match reply.as_deref().filter(|_| !approval) {
                        Some(r) => format!("{} \u{b7} {first} \u{2192} {r}", t(key)),
                        None => format!("{} \u{b7} {first}", t(key)),
                    };
                    let mut row = base("note");
                    row["text"] = json!(shown);
                    row["ok"] = json!(ok);
                    push(&mut rows, &mut side, row, false);
                }
                item => {
                    let mut row = base("");
                    self.agent_fields(&mut row, ix, item, r, needle, dark, cx);
                    row["fork"] = json!(fork_points.contains(&ix));
                    push(&mut rows, &mut side, row, true);
                }
            }
            p += 1;
        }
        space_rows(&mut rows, &side, 0);
        RowsMemo { key, rows, side, row_of }
    }

    /// A message from the user: its text (a long one folds behind Show
    /// more), the code it quotes.
    fn user_fields(&self, row: &mut Value, run: &str, ix: usize, text: String, quote: Option<&Quote>, needle: &str) {
        let long = cm::is_long(&text) && needle.is_empty();
        let open = self.open_msgs.contains(&(run.to_string(), ix));
        let shown = if long && !open { cm::folded(&text) } else { text };
        row["text"] = json!(shown);
        row["long"] = json!(long);
        row["open"] = json!(open);
        row["quote"] = json!(quote.map(quote_json));
    }

    /// An agent-side item's fields.
    #[allow(clippy::too_many_arguments)]
    fn agent_fields(&mut self, row: &mut Value, ix: usize, item: &ChatItem, r: &RunInfo, needle: &str, dark: bool, cx: &mut Context<Self>) {
        let set = |row: &mut Value, t: &str, v: Value| {
            row["t"] = json!(t);
            if let (Value::Object(m), Value::Object(add)) = (row, v) {
                m.extend(add);
            }
        };
        match item {
            ChatItem::AgentText { text } => {
                let mut pieces = Vec::new();
                let all = cm::pieces(text);
                // A block still being written (its fence not closed) is
                // drawn only once whole: each streamed line would be
                // another picture to draw.
                let open_last = cm::ends_in_open_fence(text);
                let n = all.len();
                for (k, piece) in all.into_iter().enumerate() {
                    // Inline visuals: a Mermaid block is drawn (its code
                    // shows while it is drawn, and when Cosmo cannot read it).
                    let whole = !(open_last && k + 1 == n);
                    let picture = match &piece {
                        Piece::Code { lang, code } if whole && cm::is_mermaid(lang) && needle.is_empty() && !self.diagram_as_code(code) => self.diagram(code, cx).map(|pic| (code.clone(), pic)),
                        _ => None,
                    };
                    if let Some((code, (_, (w, h)))) = picture {
                        pieces.push(json!({ "t": "diagram", "k": k, "key": picture_key(&code, dark), "w": w, "h": (h as f32).clamp(40., 520.), "code": code }));
                        continue;
                    }
                    pieces.push(match piece {
                        Piece::Text(t) => json!({ "t": "text", "k": k, "text": t }),
                        Piece::Code { lang, code } => json!({ "t": "code", "k": k, "lang": lang, "code": code }),
                    });
                }
                set(row, "text", json!({ "pieces": pieces }));
            }
            ChatItem::Plan { steps } => set(row, "plan", json!({ "steps": steps_json(steps) })),
            ChatItem::ToolCall { name, input, output, status, .. } => {
                // A Claude subagent: its own conversation can be opened.
                let sub = r.chat_source == cosmo_core::session::ChatSource::ClaudeTranscript && matches!(name.as_str(), "Task" | "Agent");
                let open = self.open_tools.contains(&(r.id.clone(), ix));
                let output = output.as_ref().filter(|o| !o.trim().is_empty());
                let has_output = output.is_some();
                let shown = output.filter(|_| open).map(|o| o.lines().take(40).collect::<Vec<_>>().join("\n"));
                let status = match status {
                    ToolStatus::Running => "running",
                    ToolStatus::Ok => "ok",
                    ToolStatus::Error => "error",
                };
                set(row, "tool", json!({ "name": name, "input": strip_root(input, &r.cwd), "status": status, "has_output": has_output, "open": open, "output": shown, "sub": sub }));
            }
            ChatItem::Diff { file, hunks } => {
                let (lines, added, removed) = session::numbered_lines(hunks);
                let (dir, name) = split_path(&shown_path(file, &r.cwd));
                // A card shows the first lines (a new file written whole is
                // thousands, each a row on every draw); the rest open in the
                // code viewer.
                let more = lines.len().saturating_sub(DIFF_CARD_LINES);
                let lines: Vec<Value> = lines
                    .iter()
                    .take(DIFF_CARD_LINES)
                    .map(|l| {
                        let k = match l.kind {
                            LineKind::Added => "+",
                            LineKind::Removed => "-",
                            LineKind::Hunk | LineKind::Meta => "@",
                            _ => " ",
                        };
                        json!([k, l.new_no.or(l.old_no), l.text])
                    })
                    .collect();
                let more = (more > 0).then(|| json!({ "label": tf("trust.more", &[("n", &more.to_string())]), "open": t("sc.open_file") }));
                set(row, "diff", json!({ "dir": dir, "name": name, "added": added, "removed": removed, "lines": lines, "more": more }));
            }
            ChatItem::PermissionRequest { tool, detail, .. } => {
                let command = if chat::is_shell(tool) && !detail.is_empty() { Some(detail.clone()) } else { session::quoted_command(detail) };
                let title = if detail.is_empty() { tool.clone() } else { format!("{tool} \u{b7} {detail}") };
                let head = if command.is_some() { t("chat.run_command") } else { title };
                set(row, "approval", json!({ "head": head, "command": command }));
            }
            ChatItem::Ask { approval: true, text, command, .. } => {
                let head = if command.is_some() { t("chat.run_command") } else { text.clone() };
                set(row, "approval", json!({ "head": head, "command": command }));
            }
            ChatItem::Ask { text, options, .. } => set(row, "ask", json!({ "text": text, "options": options })),
            ChatItem::Message { from, text } => set(row, "message", json!({ "from": from, "text": text })),
            ChatItem::Error { text } => set(row, "error", json!({ "text": text })),
            ChatItem::Done { summary, ok } => set(row, "done", json!({ "text": if summary.trim().is_empty() { t("agentstate.done") } else { summary.clone() }, "ok": ok })),
            ChatItem::Thinking { .. } | ChatItem::UserMessage { .. } | ChatItem::Status { .. } => set(row, "none", json!({})),
        }
    }

    /// The composer card and what stands above it: the picker, queued
    /// messages, the plan, the reply / edit strip, the side chat pill and
    /// the images for the next message.
    pub(super) fn composer_model(&mut self, r: &RunInfo, window: &mut Window, cx: &mut Context<Self>) -> Value {
        let has_text = !self.composer.read(cx).value().trim().is_empty();
        let focused = self.composer.read(cx).focus_handle(cx).is_focused(window);
        let live = self.state.read(cx).orch.as_ref().map(|o| o.can_change_live(&r.id)).unwrap_or_default();
        let prov = self.state.read(cx).config.provider(r.agent);
        let has_models = r.agent.spec().model_flag.is_some() && !prov.model_choices().is_empty();
        let hint = |live: bool| if live { t("chat.switches_now") } else { t("chat.from_next_resume") };
        let models = has_models.then(|| {
            let current = if r.model.is_empty() { "default" } else { r.model.as_str() };
            let mut list = vec![ModelEntry::new("default", t("chat.default_model"))];
            list.extend(prov.model_choices());
            if !list.iter().any(|m| m.id == current) {
                list.push(ModelEntry::new(current, prov.model_label(current)));
            }
            let label = if r.model.is_empty() || r.model == "default" { t("chat.default_model") } else { prov.model_label(&r.model) };
            json!({ "label": label, "hint": hint(live.model), "items": list.into_iter().map(|m| json!({ "id": m.id, "label": m.label, "on": m.id == current })).collect::<Vec<_>>() })
        });
        // The account switch (Claude, Codex, Antigravity with saved accounts):
        // the agent resumes the conversation on the one picked.
        let accounts = cosmo_core::accounts::Provider::of(r.agent).and_then(|provider| {
            let all = cosmo_core::accounts::get();
            all.of(provider).next()?;
            let current = self.state.read(cx).orch.as_ref().and_then(|o| o.account_id(&r.id));
            let lanes: Vec<(Option<String>, String)> = std::iter::once((None, t("accounts.system_default"))).chain(all.of(provider).map(|a| (Some(a.id.clone()), a.label.clone()))).collect();
            let label = lanes.iter().find(|(id, _)| *id == current).map(|(_, l)| l.clone()).unwrap_or_else(|| t("accounts.system_default"));
            let items: Vec<Value> = lanes.into_iter().map(|(id, label)| json!({ "on": id == current, "id": id, "label": label })).collect();
            Some(json!({ "label": label, "hint": t("chat.account_hint"), "items": items }))
        });
        let access = json!({
            "label": access_label(r.permission),
            "hint": hint(live.access),
            "items": Permission::LEADER.iter().map(|a| json!({ "label": access_label(*a), "on": *a == r.permission })).collect::<Vec<_>>(),
        });
        let (queued, queued_ids, paused, usage, plan) = self.state.update(cx, |s, _| match s.chat(&r.id) {
            Some(v) => {
                let plan = v.entries.iter().rev().find_map(|e| match &e.item {
                    ChatItem::Plan { steps } => Some(steps.clone()),
                    _ => None,
                });
                (v.queued.clone(), v.queued_ids.clone(), v.queue_paused, v.usage.clone(), plan)
            }
            None => (vec![], vec![], false, None, None),
        });
        // The plan panel while some step is still open.
        let plan = plan.filter(|s| s.iter().any(|s| s.status != StepStatus::Completed)).map(|steps| {
            let done = steps.iter().filter(|s| s.status == StepStatus::Completed).count();
            let current = steps.iter().find(|s| s.status == StepStatus::InProgress).or_else(|| steps.iter().find(|s| s.status == StepStatus::Pending)).map(|s| s.text.clone()).unwrap_or_default();
            json!({ "label": tf("chat.plan_progress", &[("done", &done.to_string()), ("n", &steps.len().to_string())]), "current": current, "folded": self.plan_folded, "steps": steps_json(&steps) })
        });
        let ring = usage.filter(|u| u.used() > 0).map(|u| {
            let f = u.fraction();
            let k = |n: u64| if n >= 1000 { format!("{:.1}k", n as f64 / 1000.) } else { n.to_string() };
            let tip = format!(
                "{}\n{:.0}% {} / {}\n{}: {} \u{b7} {}: {} \u{b7} {}: {} \u{b7} {}: {}",
                t("chat.context"),
                f * 100.,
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
            json!({ "f": f, "pct": format!("{:.0}%", f * 100.), "tip": tip })
        });
        let queue = self.queue_model(r, &queued, &queued_ids, paused);
        let strip = if let Some((_, _, quote)) = self.reply.as_ref().filter(|(id, _, _)| *id == r.id) {
            Some(json!({ "icon": "reply", "label": t("chat.replying"), "body": quote.lines().next().unwrap_or_default().trim_start_matches("> "), "jump": true }))
        } else if self.editing_queued.as_ref().is_some_and(|(id, _)| *id == r.id) {
            Some(json!({ "icon": "pencil", "label": t("chat.editing_queued"), "body": t("chat.editing_hint"), "jump": false }))
        } else {
            None
        };
        // `path` as the draft names it (the ops take it back), `file` the
        // picture's file (a name relative to the session's folder).
        let images: Vec<Value> = self.waiting_images(&r.id, cx).into_iter().map(|(p, removable)| json!({ "path": p.to_string_lossy(), "file": self.image_file(&p, cx).to_string_lossy(), "removable": removable })).collect();
        json!({
            "fs": self.chat_text(cx),
            "width": self.state.read(cx).prefs.chat.width.px(),
            "has_text": has_text,
            "focused": focused,
            "models": models,
            "accounts": accounts,
            "access": access,
            "ring": ring,
            "plan": plan,
            "queue": queue,
            "strip": strip,
            "side": self.side_draft(cx),
            "images": images,
            "picker": self.picker_model(cx),
        })
    }

    /// Queued messages as cards above the composer: each with Steer (into
    /// the running turn), Edit, move and Delete; Send all and Resume above.
    /// Each card carries its message's id (`ids`, in the same order), which
    /// its controls send back.
    fn queue_model(&self, r: &RunInfo, queued: &[String], ids: &[u64], paused: bool) -> Option<Value> {
        if queued.is_empty() {
            return None;
        }
        let live = r.state.is_live();
        let editing = self.editing_queued.as_ref().filter(|(id, _)| *id == r.id).map(|(_, qid)| *qid);
        let note = if paused {
            t("chat.queue_paused")
        } else if live {
            tf("chat.queue_note", &[("agent", short_agent(r))])
        } else {
            t("chat.not_sent")
        };
        let items: Vec<Value> = queued
            .iter()
            .zip(ids)
            .enumerate()
            .map(|(i, (text, id))| json!({ "id": id, "text": cosmo_core::session::clip(text, 600), "editing": editing == Some(*id), "steer": live, "up": i > 0, "down": i + 1 < queued.len() }))
            .collect();
        Some(json!({ "head": format!("{} \u{b7} {note}", tf("chat.queued_n", &[("n", &queued.len().to_string())])), "paused": paused, "send_all": queued.len() > 1, "items": items }))
    }

    /// The `@` / `/` picker: its rows (with section labels), the chosen
    /// row's place among them, and when to scroll to it.
    fn picker_model(&self, _cx: &App) -> Option<Value> {
        let picker = self.picker.as_ref()?;
        let mut rows: Vec<Value> = Vec::new();
        let mut chosen = 0;
        let kind = match picker {
            Picker::Mention { items, sel, loading, .. } => {
                if items.is_empty() {
                    rows.push(json!({ "t": "empty", "text": t(if *loading { "chat.mention_loading" } else { "chat.mention_none" }) }));
                }
                for (i, (path, dir)) in items.iter().enumerate() {
                    let (folder, name) = split_path(path.trim_end_matches('/'));
                    if i == *sel {
                        chosen = rows.len();
                    }
                    rows.push(json!({ "t": "file", "i": i, "sel": i == *sel, "dir": dir, "name": if *dir { format!("{name}/") } else { name }, "folder": folder }));
                }
                "mention"
            }
            Picker::Slash { items, sel, .. } => {
                let mut last: Option<SlashKind> = None;
                for (i, item) in items.iter().enumerate() {
                    if last != Some(item.kind) {
                        last = Some(item.kind);
                        rows.push(json!({ "t": "label", "text": t(if item.kind == SlashKind::Skill { "chat.skills" } else { "chat.commands" }) }));
                    }
                    // The first row brings its section label into view too.
                    if i == *sel {
                        chosen = if i == 0 { 0 } else { rows.len() };
                    }
                    rows.push(json!({ "t": "slash", "i": i, "sel": i == *sel, "insert": item.insert, "hint": item.hint, "desc": item.description }));
                }
                "slash"
            }
        };
        Some(json!({ "kind": kind, "rows": rows, "scroll": [self.picker_follow, chosen] }))
    }
}
