//! Sessions: the conversation view of an agent run.
//!
//! Every run has two views: its **Terminal** (the agent's own UI in a PTY,
//! always the source of truth) and its **Chat**, a structured list of
//! [`ChatItem`]s. For Deep agents the chat is built from the agent's own
//! structured records *while it runs interactively in the PTY*:
//!
//! | Agent | Chat source | Session id / resume | Permission requests |
//! |---|---|---|---|
//! | Claude Code | transcript JSONL (`~/.claude/projects/<cwd>/<session>.jsonl`), found through `--session-id` and hook events; hooks (`--settings`, per run, never the user's files) for status and session | `--session-id` at start, `--resume <id>` | `PermissionRequest` hook: held up to `permission_hold_secs` for Allow once / Deny from chat or Inbox, then Claude's own dialog; answered there by keys (`1` / Esc) |
//! | Codex | rollout JSONL (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`, matched by `cwd` and start time) | from the rollout's `session_meta`; `codex resume <id>` | terminal signal (OSC 7501 / title / screen) → card; answered by keys (`y` / Esc) |
//! | Gemini CLI | session file (`~/.gemini/tmp/<project>/chats/session-*.json[l]`, matched by project root and start time) | from the session file; `--resume <id>` | terminal signal → card; answered by keys (Enter / Esc) |
//! | Antigravity (`agy`) | transcript (`~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript_full.jsonl`; the folder from `history.jsonl`): prompts, replies, thinking, tool calls and results (denials included), file diffs | the conversation id; `--conversation <id>` | terminal signal → card; answered by keys (Enter / Esc) |
//! | GitHub Copilot CLI | `$COPILOT_HOME/session-state/<id>/events.jsonl` (folder from `session.start`): prompts, replies, reasoning, tool calls and results, file diffs | the folder name; `--resume=<id>` | terminal signal → card |
//! | Qwen Code | `~/.qwen/projects/<project>/chats/<id>.jsonl` (every record names its folder): prompts, replies, thoughts, tool calls and results, file diffs | from the records; `--resume <id>` | terminal signal → card |
//! | Kimi Code | `$KIMI_CODE_HOME/sessions/<workspace>/<id>/agents/main/wire.jsonl` (folder from `session_index.jsonl`): prompts, replies, thinking (tool runs only in the terminal) | the session folder name; `--session <id>` | terminal signal → card |
//! | Factory Droid | `~/.factory/sessions/<folder>/<id>.jsonl` (folder from `session_start`): prompts, replies, thinking, tool calls and results, file diffs | from `session_start`; `--resume <id>` | terminal signal → card |
//! | Qoder CLI | `~/.qoder/projects/<project>/<id>.jsonl`, Claude's record format (folder from `cwd` / `workspace-directories`): prompts, replies, thinking, tool calls and results, file diffs | the file name; `--resume <id>` | terminal signal → card |
//! | OpenCode (1 and 2) | its own CLI, not its database: `opencode session list --format json` finds the session (the run's folder, started with it), `opencode session export <id>` gives prompts and replies (reasoning hidden, as OpenCode does; tool runs stay in the terminal) | the session id; `--session <id>` | terminal signal → card |
//! | every other agent | none: the chat shows the prompts Cosmo sent, messages from other agents, needs-you cards and the end of the run | only if the catalogue has a resume flag *and* the id is known (it is not, so a follow-up starts a new conversation in the same session) | terminal signal → card; answered by keys (Enter / Esc) |
//!
//! "Terminal signal" is the agent's state read from its terminal
//! (`crate::term`: OSC 7501, the agent's screen manifest in `crate::detect`,
//! its title): a card appears only while the agent's own permission or
//! question dialog is on screen.
//!
//! Agents left terminal-only and why: Cursor CLI keeps its chats in a SQLite
//! store of opaque blobs (OpenCode does too, in a database whose tables
//! change between releases, so Cosmo asks its CLI instead); Grok writes two different record layouts (1.x
//! `chat_history.jsonl`, 2.0 `agent-host` transcripts) under hashed folder
//! names; Qoder CN, Kiro, Amp, Cline, Aider and the rest either keep no
//! local record of an interactive session or one whose format Cosmo could
//! not check against real files or a reference reader.
//!
//! Hooks are never installed into the user's own configuration; Claude gets
//! them for one run through `--settings <run file>`. Codex and Gemini hooks
//! would need their global config files, so Cosmo reads their session files
//! instead. The one exception is the user's own choice: Settings › Agents ›
//! Install integration (or `cosmo integration install`) writes the
//! hook or plugin for Pi, OpenCode, Kilo, Kimi or Grok, and Uninstall
//! removes it ([`crate::agent_integrations`]). The JSONL readers share
//! [`follow::JsonlReader`].

pub mod annotate;
pub mod antigravity;
pub mod claude;
pub mod composer;
pub mod codex;
pub mod copilot;
pub mod diff;
pub mod droid;
pub mod follow;
pub mod fork;
pub mod history;
pub mod kimi;
pub mod limits;
pub mod ollama;
pub mod opencode;
pub mod qoder;
pub mod qwen;
pub mod stats;
pub(crate) mod transcripts;

use crate::providers::{AgentKind, Permission};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;

// ---- chat items ---------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    #[default]
    Running,
    Ok,
    Error,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PermissionState {
    /// Waiting for Allow once / Deny.
    #[default]
    Pending,
    Allowed,
    Denied,
    /// Answered in the terminal (or the agent moved on by itself).
    Answered,
    /// The run ended or Cosmo restarted before an answer.
    Expired,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffLineKind {
    #[default]
    Context,
    Added,
    Removed,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffHunk {
    /// `@@ … @@` line or a short label.
    pub header: String,
    pub lines: Vec<DiffLine>,
}

/// Where one step of an agent's plan stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StepStatus {
    #[default]
    Pending,
    InProgress,
    Completed,
}

impl StepStatus {
    /// Claude's `TodoWrite` and Codex's `update_plan` statuses.
    pub fn parse(s: &str) -> StepStatus {
        match s {
            "in_progress" | "inProgress" | "in-progress" => StepStatus::InProgress,
            "completed" | "done" => StepStatus::Completed,
            _ => StepStatus::Pending,
        }
    }
}

/// One step of an agent's plan (a Claude todo, a Codex plan step).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlanStep {
    pub text: String,
    pub status: StepStatus,
}

/// How much of its context window a conversation uses, from the agent's
/// own records (Claude: the last reply's `usage`; Codex: `token_count`).
/// Context ring beside the model chip.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ContextUsage {
    pub model: String,
    /// Fresh input tokens of the last request.
    pub input: u64,
    pub cache_read: u64,
    pub cache_write: u64,
    pub output: u64,
    /// The model's context window (0: unknown, see [`ContextUsage::window`]).
    pub window: u64,
}

impl ContextUsage {
    /// Tokens the conversation takes now: everything the last request sent
    /// plus what it answered.
    pub fn used(&self) -> u64 {
        self.input + self.cache_read + self.cache_write + self.output
    }

    /// The context window: the one the agent reported, else 1M for a
    /// long-context model (`[1m]`, or more used than 200k), else 200k.
    pub fn window(&self) -> u64 {
        if self.window > 0 {
            return self.window;
        }
        let m = self.model.to_ascii_lowercase();
        if m.contains("[1m]") || m.ends_with("-1m") || self.used() > 200_000 { 1_000_000 } else { 200_000 }
    }

    /// Used share of the window, 0..=1.
    pub fn fraction(&self) -> f32 {
        (self.used() as f64 / self.window().max(1) as f64).clamp(0., 1.) as f32
    }
}

/// One thing in a session's chat.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ChatItem {
    /// What the user (or Cosmo on the user's behalf) sent.
    UserMessage { text: String },
    /// The agent's reply, Markdown.
    AgentText { text: String },
    /// The agent's visible reasoning (summary), Markdown.
    Thinking { text: String },
    /// A tool call: `input` is a one-line summary (command, file, pattern…).
    ToolCall { id: String, name: String, input: String, output: Option<String>, status: ToolStatus },
    /// A file change the agent made or proposed.
    Diff { file: String, hunks: Vec<DiffHunk> },
    /// The agent's plan / todo list (Claude `TodoWrite`, Codex `update_plan`).
    Plan { steps: Vec<PlanStep> },
    /// The agent asks to do something: Allow once / Deny.
    PermissionRequest { id: String, tool: String, detail: String, state: PermissionState },
    /// The agent asked the user through `cosmo ask`: a question (options as
    /// chips plus a free reply) or, with `approval`, Approve / Deny. It is
    /// also an Inbox item (`item`); both answer through
    /// `Orchestrator::answer`, and the card settles either way (`Answered`,
    /// or `Allowed` / `Denied` for an approval; `Expired` when the run ends).
    Ask {
        item: String,
        approval: bool,
        /// The question without its option lines.
        text: String,
        /// Options listed in the question as `- option` lines.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        options: Vec<String>,
        /// A command quoted in backticks (an approval to run it).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        command: Option<String>,
        state: PermissionState,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply: Option<String>,
    },
    /// A message from another agent or a reply delivered through Cosmo.
    Message { from: String, text: String },
    /// A short line from Cosmo ("Resumed the session", "Waiting for tester").
    Status { text: String },
    Error { text: String },
    /// The run reported (`cosmo done`) or ended.
    Done { summary: String, ok: bool },
}

/// A chat item with its place in the session.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatEntry {
    /// Stable within the session; never reused.
    pub seq: u64,
    /// Unix milliseconds when Cosmo added it.
    pub ts: i64,
    /// Source key, so a re-read source updates the entry instead of adding
    /// a copy (tool results, rewritten Gemini messages, resumed transcripts).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    pub item: ChatItem,
}

/// A change a source reader wants made to a chat.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ChatOp {
    /// Append (or, with a key already present, replace in place).
    Upsert(Option<String>, ChatItem),
    /// A user message as the agent recorded it: skipped when it is what
    /// Cosmo itself sent (already shown).
    UserSeen { key: Option<String>, text: String },
    /// Fill in a tool call's result.
    ToolResult { id: String, output: String, ok: bool },
    /// The conversation's context use after the agent's last request.
    Usage(ContextUsage),
    /// The agent named the conversation (Claude's `ai-title`, or the
    /// user's `/rename` as `custom-title`).
    Title { text: String, custom: bool },
}

/// How many entries a session keeps (oldest go first). A chat may run a
/// tenth over before it is trimmed back to this, so it is trimmed once per
/// chunk instead of on every push.
pub const MAX_ENTRIES: usize = 5000;
/// Tool output kept per call.
pub const MAX_OUTPUT: usize = 4000;

/// A session's chat.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Chat {
    entries: Vec<ChatEntry>,
    next_seq: u64,
    #[serde(skip)]
    revision: u64,
    #[serde(skip)]
    index: HashMap<String, usize>,
    /// Texts Cosmo typed that the agent's record will repeat.
    #[serde(skip)]
    echoes: VecDeque<(String, Option<usize>)>,
    /// Source keys of records deliberately not shown (e.g. the brief pointer),
    /// so reading the source again never shows them.
    skipped: std::collections::HashSet<String>,
    /// Messages for the agent that it has not received yet: its UI is not up
    /// (still starting, or it exited before it was ready). Shown as pending.
    #[serde(skip_serializing_if = "Vec::is_empty", deserialize_with = "saved_queue")]
    queued: Vec<QueuedMessage>,
    /// The last id given to a queued message: an id is never given twice
    /// in a chat, so one a control still holds never finds another message.
    #[serde(skip_serializing_if = "is_zero")]
    queued_seq: u64,
    /// A turn failed: queued messages wait for Resume instead of going
    /// into the same failure (paused queue).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    queue_paused: bool,
    /// The conversation's context use, as the agent last reported it.
    #[serde(skip_serializing_if = "Option::is_none")]
    usage: Option<ContextUsage>,
    /// The agent's own name for the conversation (and whether the user set it there).
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<(String, bool)>,
}

/// A message waiting for the agent ([`Chat::queue`]). Its id stays while it
/// waits: the queue's controls name it by id, so a click on a row drawn
/// before the queue changed (the agent took the first message meanwhile)
/// does nothing rather than act on another message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct QueuedMessage {
    pub id: u64,
    pub text: String,
}

/// A saved queue: `{ id, text }` items, or plain texts saved before queued
/// messages had ids (those get ids here, in order, after any saved one).
fn saved_queue<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<QueuedMessage>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Saved {
        Text(String),
        Item { id: u64, text: String },
    }
    let saved = Vec::<Saved>::deserialize(d)?;
    let mut last = saved.iter().filter_map(|s| if let Saved::Item { id, .. } = s { Some(*id) } else { None }).max().unwrap_or(0);
    Ok(saved
        .into_iter()
        .map(|s| match s {
            Saved::Item { id, text } => QueuedMessage { id, text },
            Saved::Text(text) => {
                last += 1;
                QueuedMessage { id: last, text }
            }
        })
        .collect())
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

/// Whitespace-insensitive form for matching echoes.
fn norm(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or_default()
}

/// Cut long text for storage and display (on a char boundary).
pub fn clip(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &text[..end])
}

impl Chat {
    pub fn new() -> Self {
        Self::default()
    }

    /// Rebuild lookups after loading from disk.
    pub fn reindex(&mut self) {
        self.index = self.entries.iter().enumerate().filter_map(|(i, e)| e.key.clone().map(|k| (k, i))).collect();
        self.next_seq = self.next_seq.max(self.entries.iter().map(|e| e.seq + 1).max().unwrap_or(0));
        self.revision += 1;
    }

    pub fn entries(&self) -> &[ChatEntry] {
        &self.entries
    }

    /// Moves on every change.
    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    fn touch(&mut self) {
        self.revision += 1;
        // Trimmed in chunks: a trim moves every entry and rebuilds the key
        // index, too much to do on every push of a long chat (the follower
        // holds the chat's lock meanwhile and the UI waits on it).
        if self.entries.len() > MAX_ENTRIES + MAX_ENTRIES / 10 {
            let drop = self.entries.len() - MAX_ENTRIES;
            self.entries.drain(..drop);
            // Echoes still expected keep pointing at their entries. One whose
            // entry is gone still skips the agent's copy: it was shown once.
            for (_, ix) in self.echoes.iter_mut() {
                *ix = ix.and_then(|i| i.checked_sub(drop));
            }
            self.reindex();
        }
    }

    /// Append an item; returns its `seq`.
    pub fn push(&mut self, item: ChatItem) -> u64 {
        self.push_keyed(None, item)
    }

    fn push_keyed(&mut self, key: Option<String>, item: ChatItem) -> u64 {
        let seq = self.next_seq;
        self.next_seq += 1;
        if let Some(k) = &key {
            self.index.insert(k.clone(), self.entries.len());
        }
        self.entries.push(ChatEntry { seq, ts: now_ms(), key, item });
        self.touch();
        seq
    }

    /// Replace the entry with `key`, or append. A user message already shown
    /// is kept as it is.
    pub fn upsert(&mut self, key: Option<String>, item: ChatItem) {
        if let Some(&ix) = key.as_ref().and_then(|k| self.index.get(k)) {
            let e = &mut self.entries[ix];
            if !matches!(e.item, ChatItem::UserMessage { .. }) && e.item != item {
                e.item = item;
                self.touch();
            }
            return;
        }
        self.push_keyed(key, item);
    }

    /// Something Cosmo sent to the agent: shown now, and its copy in the
    /// agent's own record is skipped later.
    pub fn user_message(&mut self, text: &str) {
        self.push(ChatItem::UserMessage { text: text.trim().to_string() });
        let ix = self.entries.len() - 1;
        self.expect_echo_at(text, Some(ix));
    }

    /// A message from another agent (or a reply) Cosmo typed into the agent.
    pub fn message(&mut self, from: &str, text: &str, typed_as: &str) {
        self.push(ChatItem::Message { from: from.to_string(), text: text.trim().to_string() });
        let ix = self.entries.len() - 1;
        self.expect_echo_at(typed_as, Some(ix));
    }

    /// The agent's record will contain `text` as a user message (e.g. the
    /// one-line pointer to the task brief): skip it when it comes.
    pub fn expect_echo(&mut self, text: &str) {
        self.expect_echo_at(text, None);
    }

    fn expect_echo_at(&mut self, text: &str, entry: Option<usize>) {
        self.echoes.push_back((norm(text), entry));
        while self.echoes.len() > 20 {
            self.echoes.pop_front();
        }
    }

    fn take_echo(&mut self, text: &str) -> Option<Option<usize>> {
        let n = norm(text);
        let pos = self.echoes.iter().position(|(e, _)| {
            let head: String = e.chars().take(40).collect();
            *e == n || (head.chars().count() == 40 && (n.starts_with(&head) || n.contains(e.as_str())))
        })?;
        self.echoes.remove(pos).map(|(_, ix)| ix)
    }

    /// Before messages leave the queue: their ids stay given (a chat saved
    /// before ids had none counted, its queue got them when it loaded).
    fn keep_ids(&mut self) {
        self.queued_seq = self.queued_seq.max(self.queued.iter().map(|q| q.id).max().unwrap_or(0));
    }

    /// A new queued message's id: never one the chat gave before.
    fn next_queued_id(&mut self) -> u64 {
        self.keep_ids();
        self.queued_seq += 1;
        self.queued_seq
    }

    /// Hold a message until the agent can take it; its id.
    pub fn queue(&mut self, text: &str) -> u64 {
        let id = self.next_queued_id();
        self.queued.push(QueuedMessage { id, text: text.trim().to_string() });
        self.revision += 1;
        id
    }

    /// Messages waiting for the agent, in order.
    pub fn queued(&self) -> &[QueuedMessage] {
        &self.queued
    }

    /// Take the waiting messages' texts (to send them now).
    pub fn take_queued(&mut self) -> Vec<String> {
        if self.queued.is_empty() {
            return vec![];
        }
        self.keep_ids();
        self.revision += 1;
        std::mem::take(&mut self.queued).into_iter().map(|q| q.text).collect()
    }

    fn queued_place(&self, id: u64) -> Option<usize> {
        self.queued.iter().position(|q| q.id == id)
    }

    /// Change queued message `id` in place (an empty text deletes it).
    /// False when it is not queued any more.
    pub fn edit_queued(&mut self, id: u64, text: &str) -> bool {
        let text = text.trim();
        let Some(ix) = self.queued_place(id) else { return false };
        if text.is_empty() {
            self.keep_ids();
            self.queued.remove(ix);
        } else {
            self.queued[ix].text = text.to_string();
        }
        self.revision += 1;
        true
    }

    /// Take the message at place `ix` out (the next one to send: `0`).
    pub fn take_queued_at(&mut self, ix: usize) -> Option<String> {
        if ix >= self.queued.len() {
            return None;
        }
        self.keep_ids();
        self.revision += 1;
        Some(self.queued.remove(ix).text)
    }

    /// Take queued message `id` out (to delete it, or to steer it in now),
    /// with the place it had. None when it is not queued any more.
    pub fn remove_queued(&mut self, id: u64) -> Option<(usize, QueuedMessage)> {
        let ix = self.queued_place(id)?;
        self.keep_ids();
        self.revision += 1;
        Some((ix, self.queued.remove(ix)))
    }

    /// Put a message [`Chat::remove_queued`] took back at its place, with its id.
    pub fn restore_queued(&mut self, ix: usize, message: QueuedMessage) {
        self.queued_seq = self.queued_seq.max(message.id);
        self.queued.insert(ix.min(self.queued.len()), message);
        self.revision += 1;
    }

    /// Move queued message `id` `by` places (negative: up, toward the
    /// next to send). False when it is not queued any more or cannot move.
    pub fn move_queued(&mut self, id: u64, by: isize) -> bool {
        let Some(from) = self.queued_place(id) else { return false };
        let to = from.saturating_add_signed(by).min(self.queued.len() - 1);
        if to == from {
            return false;
        }
        let m = self.queued.remove(from);
        self.queued.insert(to, m);
        self.revision += 1;
        true
    }

    /// Join the queue, in order, into one message (Send all). It gets a new
    /// id: a control still naming one of the parts does nothing.
    pub fn merge_queued(&mut self) -> bool {
        if self.queued.len() < 2 {
            return false;
        }
        self.keep_ids();
        let all = std::mem::take(&mut self.queued).into_iter().map(|q| q.text).collect::<Vec<_>>().join("\n\n");
        let id = self.next_queued_id();
        self.queued.push(QueuedMessage { id, text: all });
        self.revision += 1;
        true
    }

    /// Whether queued messages wait for Resume (a turn failed).
    pub fn queue_paused(&self) -> bool {
        self.queue_paused && !self.queued.is_empty()
    }

    pub fn set_queue_paused(&mut self, paused: bool) {
        if self.queue_paused != paused {
            self.queue_paused = paused;
            self.revision += 1;
        }
    }

    /// The agent's own name for the conversation: (title, set by the user).
    pub fn agent_title(&self) -> Option<(&str, bool)> {
        self.title.as_ref().map(|(t, c)| (t.as_str(), *c))
    }

    /// The conversation's context use, if the agent reported it.
    pub fn usage(&self) -> Option<&ContextUsage> {
        self.usage.as_ref()
    }

    /// The latest plan (todo list) the agent wrote.
    pub fn latest_plan(&self) -> Option<&[PlanStep]> {
        self.entries.iter().rev().find_map(|e| match &e.item {
            ChatItem::Plan { steps } => Some(steps.as_slice()),
            _ => None,
        })
    }

    /// Prompts the user sent, oldest first (for Up / Down recall).
    pub fn sent_prompts(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for e in &self.entries {
            if let ChatItem::UserMessage { text } = &e.item {
                let t = text.trim();
                if !t.is_empty() && out.last().map(String::as_str) != Some(t) {
                    out.push(t.to_string());
                }
            }
        }
        out
    }

    /// Apply a reader's changes.
    pub fn apply(&mut self, ops: Vec<ChatOp>) {
        for op in ops {
            match op {
                ChatOp::Upsert(key, item) => self.upsert(key, item),
                ChatOp::UserSeen { key, text } => {
                    if key.as_ref().is_some_and(|k| self.index.contains_key(k) || self.skipped.contains(k)) {
                        continue;
                    }
                    if text.trim().is_empty() {
                        continue;
                    }
                    match self.take_echo(&text) {
                        Some(shown) => {
                            // Remember the source key on the entry we showed,
                            // so a re-read never adds it again.
                            match (key, shown) {
                                (Some(k), Some(ix)) if ix < self.entries.len() => {
                                    self.entries[ix].key = Some(k.clone());
                                    self.index.insert(k, ix);
                                }
                                (Some(k), _) => {
                                    self.skipped.insert(k);
                                }
                                _ => {}
                            }
                        }
                        None => self.upsert(key, ChatItem::UserMessage { text: text.trim().to_string() }),
                    }
                }
                ChatOp::Title { text, custom } => {
                    let text = history::one_line(&text, 120);
                    // A title the user set is not replaced by the agent's own.
                    let keep = self.title.as_ref().is_some_and(|(_, c)| *c && !custom);
                    if !text.is_empty() && !keep && self.title.as_ref().map(|(t, _)| t) != Some(&text) {
                        self.title = Some((text, custom));
                        self.revision += 1;
                    }
                }
                ChatOp::Usage(u) => {
                    if self.usage.as_ref() != Some(&u) {
                        self.usage = Some(u);
                        self.revision += 1;
                    }
                }
                ChatOp::ToolResult { id, output, ok } => {
                    let key = tool_key(&id);
                    if let Some(&ix) = self.index.get(&key)
                        && let ChatItem::ToolCall { output: o, status, .. } = &mut self.entries[ix].item
                    {
                        *o = Some(clip(&output, MAX_OUTPUT));
                        *status = if ok { ToolStatus::Ok } else { ToolStatus::Error };
                        self.touch();
                    }
                }
            }
        }
    }

    /// Open permission requests: `(id, tool)`.
    pub fn pending_permissions(&self) -> Vec<(String, String)> {
        self.entries
            .iter()
            .filter_map(|e| match &e.item {
                ChatItem::PermissionRequest { id, tool, state: PermissionState::Pending, .. } => Some((id.clone(), tool.clone())),
                _ => None,
            })
            .collect()
    }

    pub fn has_pending_permission(&self) -> bool {
        self.entries.iter().any(|e| matches!(e.item, ChatItem::PermissionRequest { state: PermissionState::Pending, .. }))
    }

    /// Set a permission card's state. Returns false if it was not pending.
    pub fn set_permission(&mut self, request: &str, new_state: PermissionState) -> bool {
        for e in self.entries.iter_mut().rev() {
            if let ChatItem::PermissionRequest { id, state, .. } = &mut e.item
                && id == request
            {
                if *state != PermissionState::Pending {
                    return false;
                }
                *state = new_state;
                self.touch();
                return true;
            }
        }
        false
    }

    /// Close every pending card, permission requests and asks (the run
    /// ended, the agent moved on). Returns the permission request ids.
    pub fn settle_all(&mut self, new_state: PermissionState) -> Vec<String> {
        let ids: Vec<String> = self.pending_permissions().into_iter().map(|(id, _)| id).collect();
        for id in &ids {
            self.set_permission(id, new_state);
        }
        for item in self.pending_asks() {
            self.set_ask(&item, new_state, None);
        }
        ids
    }

    /// Inbox items of asks still waiting for the user.
    pub fn pending_asks(&self) -> Vec<String> {
        self.entries
            .iter()
            .filter_map(|e| match &e.item {
                ChatItem::Ask { item, state: PermissionState::Pending, .. } => Some(item.clone()),
                _ => None,
            })
            .collect()
    }

    /// Settle an ask card (answered here or in the Inbox, or expired).
    /// Returns false if it was not pending.
    pub fn set_ask(&mut self, inbox_item: &str, new_state: PermissionState, answer: Option<&str>) -> bool {
        for e in self.entries.iter_mut().rev() {
            if let ChatItem::Ask { item, state, reply, .. } = &mut e.item
                && item == inbox_item
            {
                if *state != PermissionState::Pending {
                    return false;
                }
                *state = new_state;
                *reply = answer.map(|a| a.trim().to_string()).filter(|a| !a.is_empty());
                self.touch();
                return true;
            }
        }
        false
    }

    /// Keep only the entries before `ix` (Rewind to here): later items,
    /// queued messages and what the agent's record said after go.
    pub fn truncate(&mut self, ix: usize) {
        if ix >= self.entries.len() {
            return;
        }
        self.entries.truncate(ix);
        self.keep_ids();
        self.queued.clear();
        self.queue_paused = false;
        self.echoes.clear();
        self.reindex();
    }

    /// A copy of the entries before `ix` as a new chat (a fork's history).
    /// Source keys go through `rekey` (the fork's copied records have new
    /// ids); a key it does not map is dropped.
    pub fn forked(&self, ix: usize, rekey: impl Fn(&str) -> Option<String>) -> Chat {
        let mut c = Chat::new();
        // The conversation only: Cosmo's notes and the run's end stay behind.
        for e in self.entries.iter().take(ix).filter(|e| !matches!(e.item, ChatItem::Status { .. } | ChatItem::Error { .. } | ChatItem::Done { .. })) {
            let key = e.key.as_deref().and_then(&rekey);
            c.push_keyed(key, e.item.clone());
        }
        c.title = self.title.clone();
        c.usage = self.usage.clone();
        c
    }

    /// Change the source keys (the records were copied under new ids); a
    /// key `rekey` does not map is dropped.
    pub fn rekey(&mut self, rekey: impl Fn(&str) -> Option<String>) {
        for e in self.entries.iter_mut() {
            e.key = e.key.as_deref().and_then(&rekey);
        }
        self.skipped.clear();
        self.reindex();
    }

    /// Mark tool calls still running as finished (the turn or run ended).
    pub fn finish_running_tools(&mut self) {
        let mut any = false;
        for e in self.entries.iter_mut() {
            if let ChatItem::ToolCall { status: s @ ToolStatus::Running, .. } = &mut e.item {
                *s = ToolStatus::Ok;
                any = true;
            }
        }
        if any {
            self.touch();
        }
    }
}

pub fn tool_key(id: &str) -> String {
    format!("tool:{id}")
}

// ---- where a session's chat comes from ----------------------------------------

/// The structured source a session's chat is built from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChatSource {
    ClaudeTranscript,
    CodexRollout,
    Ollama,
    /// Sessions of the Gemini CLI, which Cosmo no longer offers: kept so
    /// their saved records still load (they show no chat).
    GeminiSession,
    AntigravityTranscript,
    CopilotEvents,
    QwenChat,
    KimiWire,
    DroidSession,
    QoderTranscript,
    /// OpenCode, through its CLI's session export.
    OpencodeExport,
    /// No structured source: prompts, messages and status only.
    Terminal,
}

impl ChatSource {
    pub fn of(kind: AgentKind) -> ChatSource {
        match kind {
            AgentKind::CLAUDE_CODE => ChatSource::ClaudeTranscript,
            AgentKind::CODEX => ChatSource::CodexRollout,
            AgentKind::OLLAMA => ChatSource::Ollama,
            AgentKind::ANTIGRAVITY => ChatSource::AntigravityTranscript,
            k => match k.id() {
                "copilot" => ChatSource::CopilotEvents,
                "qwen_code" => ChatSource::QwenChat,
                "kimi" => ChatSource::KimiWire,
                "droid" => ChatSource::DroidSession,
                "qoder" => ChatSource::QoderTranscript,
                "opencode" | "opencode2" => ChatSource::OpencodeExport,
                _ => ChatSource::Terminal,
            },
        }
    }

    /// Whether the chat shows the agent's replies and tool calls.
    pub fn is_structured(self) -> bool {
        self != ChatSource::Terminal
    }
}

/// How an agent's own terminal UI changes model or permission mode while it
/// runs. Cosmo types these into the agent; agents without them get the new
/// setting when their session resumes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LiveControls {
    /// Slash command that switches the model; `{model}` is replaced.
    pub model_command: Option<&'static str>,
    /// Key that cycles the permission mode, checked against the screen.
    pub mode_cycle: Option<ModeCycle>,
}

/// A permission-mode cycle key and how each mode shows on screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModeCycle {
    pub key: &'static [u8],
    /// Footer text of each mode (lowercase). A mode without text on screen
    /// is the agent's plain default, Cosmo's `Permission::Cli`.
    pub markers: &'static [(Permission, &'static str)],
}

/// Claude Code: `/model <name>`, and Shift+Tab cycling default → accept
/// edits → plan (→ bypass permissions when started with it), shown in the
/// footer as "⏵⏵ accept edits on", "⏸ plan mode on", "bypass permissions on".
pub fn live_controls(kind: AgentKind) -> LiveControls {
    match kind {
        AgentKind::CLAUDE_CODE => LiveControls {
            model_command: Some("/model {model}"),
            mode_cycle: Some(ModeCycle {
                key: b"\x1b[Z",
                markers: &[(Permission::Plan, "plan mode on"), (Permission::Auto, "accept edits on"), (Permission::Full, "bypass permissions on")],
            }),
        },
        _ => LiveControls { model_command: None, mode_cycle: None },
    }
}

impl ModeCycle {
    /// The mode the agent's footer shows (bottom lines of its screen).
    pub fn current(&self, screen: &[String]) -> Permission {
        let footer: Vec<String> = screen.iter().rev().filter(|l| !l.trim().is_empty()).take(6).map(|l| l.to_lowercase()).collect();
        self.markers.iter().find(|(_, m)| footer.iter().any(|l| l.contains(m))).map(|(p, _)| *p).unwrap_or(Permission::Cli)
    }

    /// Whether Cosmo can name this mode on screen (Inherit never is one).
    pub fn knows(&self, p: Permission) -> bool {
        p == Permission::Cli || self.markers.iter().any(|(m, _)| *m == p)
    }
}

/// Keys that answer an agent's own permission prompt in its terminal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ApprovalKeys {
    pub allow: &'static [u8],
    pub deny: &'static [u8],
}

/// Allow once / Deny for an agent's terminal prompt. Claude's dialog takes
/// `1` (Yes); Codex takes `y`; elsewhere Enter picks the first option (allow
/// once in every dialog we know). Esc declines everywhere.
pub fn approval_keys(kind: AgentKind) -> ApprovalKeys {
    match kind {
        AgentKind::CLAUDE_CODE => ApprovalKeys { allow: b"1", deny: b"\x1b" },
        AgentKind::CODEX => ApprovalKeys { allow: b"y", deny: b"\x1b" },
        _ => ApprovalKeys { allow: b"\r", deny: b"\x1b" },
    }
}

/// Something a source reader learned besides chat items.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Signal {
    /// The agent's own UI is up and takes input (Claude's SessionStart hook).
    Ready,
    /// The agent's own session id (for resume).
    SessionId(String),
    /// The agent's record file (persisted so a restart continues reading it).
    SourcePath(PathBuf),
    /// The agent asks for permission (Claude's hook). `held` = Cosmo is
    /// holding the request and answers it through the hook.
    PermissionAsked { request: String, tool: String, detail: String, held: bool },
    /// The hook stopped holding a request; the agent shows its own prompt now.
    PermissionReleased { request: String },
    /// A tool finished: an open request for that tool was answered elsewhere.
    ToolFinished(String),
    /// The agent started working on a prompt.
    TurnStarted,
    /// The agent finished its turn and waits for input.
    TurnEnded,
    /// The agent reported an error ending its turn.
    TurnFailed(String),
    /// The agent stopped on a usage limit (Claude's limit line).
    UsageLimit(limits::UsageLimit),
}

/// Reads a session's structured source incrementally.
pub trait SourceReader: Send {
    /// New chat changes and signals since the last poll. Does file I/O: call
    /// it off the UI thread.
    fn poll(&mut self) -> (Vec<ChatOp>, Vec<Signal>);
    /// Where reading stands (persisted with the run): file and byte offset.
    fn position(&self) -> (Option<PathBuf>, u64);
}

/// The reader for an agent, starting where a persisted session left off.
pub fn reader_for(kind: AgentKind, ctx: ReaderContext) -> Option<Box<dyn SourceReader>> {
    reader_with_settings(&kind.default_settings(), ctx)
}

pub(crate) fn reader_with_settings(settings: &crate::config::ProviderSettings, mut ctx: ReaderContext) -> Option<Box<dyn SourceReader>> {
    let kind = settings.kind;
    // A custom profile can move the transcript outside the process default.
    let home_var = match kind.id() {
        "codex" => Some("CODEX_HOME"),
        "copilot" => Some("COPILOT_HOME"),
        "kimi" => Some("KIMI_CODE_HOME"),
        _ => None,
    };
    if let Some(dir) = home_var.and_then(|key| settings.env.get(key)).filter(|dir| !dir.is_empty()) {
        ctx.home = Some(ctx.cwd.join(dir));
    }
    match ChatSource::of(kind) {
        ChatSource::ClaudeTranscript => Some(Box::new(claude::ClaudeReader::new(ctx))),
        ChatSource::CodexRollout => Some(Box::new(codex::CodexReader::new(ctx))),
        ChatSource::GeminiSession => None,
        ChatSource::AntigravityTranscript => Some(Box::new(antigravity::reader(ctx))),
        ChatSource::CopilotEvents => Some(Box::new(copilot::reader(ctx))),
        ChatSource::QwenChat => Some(Box::new(qwen::reader(ctx))),
        ChatSource::KimiWire => Some(Box::new(kimi::reader(ctx))),
        ChatSource::DroidSession => Some(Box::new(droid::reader(ctx))),
        ChatSource::QoderTranscript => Some(Box::new(qoder::reader(ctx))),
        ChatSource::OpencodeExport => Some(Box::new(opencode::OpenCodeReader::new(&settings.command, ctx))),
        ChatSource::Ollama => Some(Box::new(ollama::Reader::new(ctx)?)),
        ChatSource::Terminal => None,
    }
}

/// What a reader needs to find and follow its source.
#[derive(Clone, Debug)]
pub struct ReaderContext {
    /// The run's folder (the agent's cwd).
    pub cwd: PathBuf,
    /// Unix seconds when this process started (finds new session files).
    pub started: i64,
    /// The agent's session id, if known (resume, or Claude's `--session-id`).
    pub session: Option<String>,
    /// Source file and offset from a previous process of this session.
    pub source: Option<PathBuf>,
    pub offset: u64,
    /// Claude: the run's hook event log.
    pub hooks: Option<PathBuf>,
    /// Files other sessions already follow (so two runs in one folder never
    /// take the same file). Shared between readers.
    pub claimed: std::sync::Arc<std::sync::Mutex<std::collections::HashSet<PathBuf>>>,
    /// The agent's config folder for this run (`CLAUDE_CONFIG_DIR` /
    /// `CODEX_HOME` of the account it runs under, [`crate::accounts`]);
    /// `None`: the default one.
    pub home: Option<PathBuf>,
}

// ---- helpers --------------------------------------------------------------------

/// A random UUID (v4 layout) without a crate: std's randomly keyed hasher
/// mixed with time, process id and a counter.
pub fn new_uuid() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let mut bytes = [0u8; 16];
    for (i, chunk) in bytes.chunks_mut(8).enumerate() {
        let mut h = RandomState::new().build_hasher();
        h.write_i64(now_ms());
        h.write_u32(std::process::id());
        h.write_u64(N.fetch_add(1, Ordering::Relaxed));
        h.write_usize(i);
        chunk.copy_from_slice(&h.finish().to_le_bytes());
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

/// A line note or code selection to send to a session: the file, the
/// lines, the code and what the user wants.
pub fn note_message(file: &str, start: u32, end: u32, code: &str, note: &str) -> String {
    let lines = if start == end { format!("line {start}") } else { format!("lines {start}-{end}") };
    let mut text = format!("{} ({lines}):\n", file);
    if !code.trim().is_empty() {
        text.push_str(&format!("```\n{}\n```\n", code.trim_end()));
    }
    text.push_str(note.trim());
    text
}

/// Lines of a file quoted into a message to an agent.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Quote {
    pub path: String,
    pub start: u32,
    pub end: u32,
    pub lines: Vec<String>,
}

impl Quote {
    /// `7` or `3-9`.
    pub fn range(&self) -> String {
        if self.start == self.end { self.start.to_string() } else { format!("{}-{}", self.start, self.end) }
    }

    /// The text the agent receives for this quote and a note ([`note_message`]).
    pub fn prompt(&self, note: &str) -> String {
        note_message(&self.path, self.start, self.end, &self.lines.join("\n"), note)
    }

    /// Read back a message written by [`Quote::prompt`]: (quote, note), so a
    /// user message shows its quoted code as a card.
    pub fn parse(text: &str) -> Option<(Quote, String)> {
        let (head, rest) = text.split_once('\n')?;
        let (path, lines) = head.strip_suffix("):")?.rsplit_once(" (")?;
        let (start, end) = match lines.strip_prefix("lines ") {
            Some(r) => {
                let (a, b) = r.split_once('-')?;
                (a.parse().ok()?, b.parse().ok()?)
            }
            None => {
                let n: u32 = lines.strip_prefix("line ")?.parse().ok()?;
                (n, n)
            }
        };
        let (code, note) = match rest.strip_prefix("```\n").and_then(|r| r.split_once("\n```\n").or_else(|| r.strip_suffix("\n```").map(|c| (c, "")))) {
            Some((code, note)) => (code.lines().map(str::to_string).collect(), note.trim().to_string()),
            None => (vec![], rest.trim().to_string()),
        };
        Some((Quote { path: path.to_string(), start, end, lines: code }, note))
    }
}

/// Replies Cosmo sends for an approval asked through `cosmo ask --approval`.
pub const APPROVE: &str = "Approved. Go ahead.";
pub const DENY: &str = "Denied. Do not do this; choose another way or stop.";

/// The first command quoted in backticks: "Run `cargo test`?" → `cargo test`.
pub fn quoted_command(text: &str) -> Option<String> {
    let start = text.find('`')?;
    let rest = &text[start + 1..];
    let end = rest.find('`')?;
    let cmd = rest[..end].trim();
    (!cmd.is_empty()).then(|| cmd.to_string())
}

/// A `cosmo ask` as a chat card: options are the question's `- option`
/// lines (up to four short ones), the rest is the question.
pub fn ask_item(inbox_item: &str, body: &str, approval: bool) -> ChatItem {
    let mut options = Vec::new();
    let mut text = Vec::new();
    for line in body.trim().lines() {
        match line.trim().strip_prefix("- ").map(str::trim) {
            Some(o) if !approval && !o.is_empty() && o.chars().count() < 60 && options.len() < 4 => options.push(o.to_string()),
            _ => text.push(line),
        }
    }
    let text = text.join("\n").trim().to_string();
    ChatItem::Ask {
        item: inbox_item.to_string(),
        approval,
        command: if approval { quoted_command(&text) } else { None },
        text,
        options,
        state: PermissionState::Pending,
        reply: None,
    }
}

/// A chat diff's hunks as numbered lines (the shape git diffs have), with
/// the added and removed line counts.
pub fn numbered_lines(hunks: &[DiffHunk]) -> (Vec<crate::git::DiffLine>, u32, u32) {
    use crate::git::{DiffLine as Line, LineKind};
    let (mut out, mut added, mut removed) = (Vec::new(), 0, 0);
    for h in hunks {
        // "@@ -116,7 +116,9 @@ …" → (116, 116).
        let nums: Vec<u32> = h.header.split(['-', '+', ',', ' ']).filter_map(|s| s.parse().ok()).collect();
        let (mut old, mut new) = (nums.first().copied().unwrap_or(1), nums.get(2).copied().or(nums.get(1).copied()).unwrap_or(1));
        if !h.header.is_empty() {
            out.push(Line { kind: LineKind::Hunk, old_no: None, new_no: None, text: h.header.clone() });
        }
        for l in &h.lines {
            match l.kind {
                DiffLineKind::Added => {
                    out.push(Line { kind: LineKind::Added, old_no: None, new_no: Some(new), text: l.text.clone() });
                    new += 1;
                    added += 1;
                }
                DiffLineKind::Removed => {
                    out.push(Line { kind: LineKind::Removed, old_no: Some(old), new_no: None, text: l.text.clone() });
                    old += 1;
                    removed += 1;
                }
                DiffLineKind::Context => {
                    out.push(Line { kind: LineKind::Context, old_no: Some(old), new_no: Some(new), text: l.text.clone() });
                    old += 1;
                    new += 1;
                }
            }
        }
    }
    (out, added, removed)
}

/// One-line summary of a tool call's input.
pub fn summarize_input(name: &str, input: &serde_json::Value) -> String {
    let s = |k: &str| input.get(k).and_then(|v| v.as_str()).map(str::to_string);
    let line = match name {
        "Bash" | "shell" | "run_shell_command" | "exec_command" | "local_shell" => s("command")
            .or_else(|| {
                input.get("command").and_then(|c| c.as_array()).map(|a| {
                    let parts: Vec<&str> = a.iter().filter_map(|v| v.as_str()).collect();
                    // `bash -lc "<script>"`: show the script.
                    match parts.as_slice() {
                        [_, flag, script] if flag.starts_with('-') && flag.contains('c') => script.to_string(),
                        _ => parts.join(" "),
                    }
                })
            })
            .or_else(|| s("cmd")),
        "Read" | "Write" | "Edit" | "MultiEdit" | "NotebookEdit" | "read_file" | "write_file" | "replace" => {
            s("file_path").or_else(|| s("path")).or_else(|| s("notebook_path"))
        }
        "Grep" | "Glob" | "search_file_content" | "glob" => s("pattern"),
        "WebFetch" | "web_fetch" => s("url").or_else(|| s("prompt")),
        "WebSearch" | "google_web_search" => s("query"),
        "Task" | "Agent" => s("description").or_else(|| s("prompt")),
        "TodoWrite" => Some("update todo list".into()),
        _ => None,
    };
    let line = line.unwrap_or_else(|| match input {
        serde_json::Value::Null => String::new(),
        serde_json::Value::String(t) => t.clone(),
        other => other.to_string(),
    });
    clip(line.lines().next().unwrap_or_default(), 240)
}

/// The steps of a plan tool call: Claude's `TodoWrite` (`todos`: `content`,
/// `status`, `activeForm`) or Codex's `update_plan` (`plan`: `step`,
/// `status`). `None` for any other tool.
pub fn plan_steps(tool: &str, input: &serde_json::Value) -> Option<Vec<PlanStep>> {
    let (list, text_key) = match tool {
        "TodoWrite" => (input.get("todos")?, "content"),
        "update_plan" => (input.get("plan")?, "step"),
        _ => return None,
    };
    let steps: Vec<PlanStep> = list
        .as_array()?
        .iter()
        .filter_map(|t| {
            let text = t.get(text_key).and_then(|v| v.as_str()).map(str::trim).filter(|v| !v.is_empty())?;
            Some(PlanStep { text: text.to_string(), status: StepStatus::parse(t.get("status").and_then(|v| v.as_str()).unwrap_or_default()) })
        })
        .collect();
    Some(steps)
}

/// Text of a tool result (string, or a list of text blocks).
pub fn result_text(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Array(a) => a
            .iter()
            .filter_map(|b| b.get("text").and_then(|t| t.as_str()).or_else(|| b.as_str()))
            .collect::<Vec<_>>()
            .join("\n"),
        serde_json::Value::Null => String::new(),
        other => other.get("output").and_then(|o| o.as_str()).map(str::to_string).unwrap_or_else(|| other.to_string()),
    }
}

/// Most bytes one poll of a record file reads; the rest comes next time.
const READ_CAP: u64 = 8 << 20;

/// Read complete lines appended to `path` since `offset`. Returns the
/// lines and the new offset (a partial last line stays for next time).
pub fn read_new_lines(path: &std::path::Path, offset: u64) -> (Vec<String>, u64) {
    let (lines, next) = read_new_records(path, offset);
    (lines.into_iter().map(|(_, l)| l).collect(), next)
}

/// [`read_new_lines`] with the byte offset each line starts at: a stable
/// key for a record that carries no id of its own (reading the file again
/// from an earlier offset gives the same keys).
pub fn read_new_records(path: &std::path::Path, offset: u64) -> (Vec<(u64, String)>, u64) {
    read_records_capped(path, offset, READ_CAP)
}

fn read_records_capped(path: &std::path::Path, offset: u64, cap: u64) -> (Vec<(u64, String)>, u64) {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return (vec![], offset) };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let offset = if len < offset { 0 } else { offset };
    if len == offset || f.seek(SeekFrom::Start(offset)).is_err() {
        return (vec![], offset);
    }
    let mut buf = Vec::new();
    if (&mut f).take(cap).read_to_end(&mut buf).is_err() {
        return (vec![], offset);
    }
    let Some(end) = buf.iter().rposition(|b| *b == b'\n') else {
        // One line longer than a whole read would be read again on every
        // poll and never got past: skip it once it is complete.
        if buf.len() as u64 == cap
            && let Some(next) = past_line(&mut f, offset + cap)
        {
            crate::store::log_warn(&format!("skipped a {} byte line of {} (too long to read)", next - offset, path.display()));
            return (vec![], next);
        }
        return (vec![], offset);
    };
    let mut lines = Vec::new();
    let mut at = offset;
    for raw in buf[..=end].split_inclusive(|b| *b == b'\n') {
        let line = String::from_utf8_lossy(raw);
        let line = line.trim_end_matches('\n').trim_end_matches('\r');
        if !line.is_empty() {
            lines.push((at, line.to_string()));
        }
        at += raw.len() as u64;
    }
    (lines, offset + end as u64 + 1)
}

/// The offset just past the newline of the line `f` is in the middle of
/// (its read position is `pos`), read in small pieces; `None` while that
/// line is not complete yet.
fn past_line(f: &mut std::fs::File, mut pos: u64) -> Option<u64> {
    use std::io::Read;
    let mut chunk = vec![0u8; 64 << 10];
    loop {
        let n = f.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        if let Some(i) = chunk[..n].iter().position(|b| *b == b'\n') {
            return Some(pos + i as u64 + 1);
        }
        pos += n as u64;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn echoes_are_not_shown_twice_and_keys_dedupe() {
        let mut c = Chat::new();
        c.user_message("Fix the  login\nbug");
        c.expect_echo("Read the Cosmo task brief at /x.md and follow it.");
        c.apply(vec![
            ChatOp::UserSeen { key: Some("c:u1".into()), text: "Read the Cosmo task brief at /x.md and follow it.".into() },
            ChatOp::UserSeen { key: Some("c:u2".into()), text: "Fix the login bug".into() },
            ChatOp::Upsert(Some("tool:t1".into()), ChatItem::ToolCall { id: "t1".into(), name: "Bash".into(), input: "ls".into(), output: None, status: ToolStatus::Running }),
            ChatOp::ToolResult { id: "t1".into(), output: "a\nb".into(), ok: true },
        ]);
        assert_eq!(c.entries().len(), 2, "{:?}", c.entries());
        // A re-read of the same records adds nothing.
        c.apply(vec![ChatOp::UserSeen { key: Some("c:u2".into()), text: "Fix the login bug".into() }]);
        assert_eq!(c.entries().len(), 2);
        match &c.entries()[1].item {
            ChatItem::ToolCall { output, status, .. } => {
                assert_eq!(output.as_deref(), Some("a\nb"));
                assert_eq!(*status, ToolStatus::Ok);
            }
            other => panic!("{other:?}"),
        }
        // A message the agent got some other way is shown.
        c.apply(vec![ChatOp::UserSeen { key: Some("c:u3".into()), text: "typed in the terminal".into() }]);
        assert_eq!(c.entries().len(), 3);
    }

    #[test]
    fn permission_cards_settle_once() {
        let mut c = Chat::new();
        c.push(ChatItem::PermissionRequest { id: "p1".into(), tool: "Bash".into(), detail: "rm x".into(), state: PermissionState::Pending });
        assert_eq!(c.pending_permissions().len(), 1);
        assert!(c.set_permission("p1", PermissionState::Allowed));
        assert!(!c.set_permission("p1", PermissionState::Denied));
        assert!(!c.has_pending_permission());
    }

    #[test]
    fn chat_round_trips_through_json() {
        let mut c = Chat::new();
        c.upsert(Some("k".into()), ChatItem::AgentText { text: "hi".into() });
        let text = serde_json::to_string(&c).unwrap();
        let mut back: Chat = serde_json::from_str(&text).unwrap();
        back.reindex();
        back.upsert(Some("k".into()), ChatItem::AgentText { text: "hi there".into() });
        assert_eq!(back.entries().len(), 1);
        back.push(ChatItem::Status { text: "x".into() });
        assert_eq!(back.entries()[1].seq, 1);
    }

    #[test]
    fn asks_become_cards_and_settle_once() {
        let mut c = Chat::new();
        c.push(ask_item("i1", "Which accent?\n- Theme accent\n- Fixed palette", false));
        c.push(ask_item("i2", "Run `cargo test -p a`?", true));
        match &c.entries()[0].item {
            ChatItem::Ask { text, options, command, .. } => {
                assert_eq!(text, "Which accent?");
                assert_eq!(options, &vec!["Theme accent".to_string(), "Fixed palette".to_string()]);
                assert!(command.is_none());
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(&c.entries()[1].item, ChatItem::Ask { command: Some(cmd), .. } if cmd == "cargo test -p a"));
        assert_eq!(c.pending_asks(), vec!["i1".to_string(), "i2".to_string()]);
        assert!(c.set_ask("i1", PermissionState::Answered, Some("Theme accent")));
        assert!(!c.set_ask("i1", PermissionState::Answered, Some("again")));
        c.settle_all(PermissionState::Expired);
        assert!(c.pending_asks().is_empty());
        assert!(matches!(&c.entries()[0].item, ChatItem::Ask { reply: Some(r), state: PermissionState::Answered, .. } if r == "Theme accent"));
    }

    #[test]
    fn quote_round_trips_through_the_message_text() {
        let q = Quote { path: "src/a.rs".into(), start: 3, end: 4, lines: vec!["a".into(), "b".into()] };
        let (back, note) = Quote::parse(&q.prompt("round up")).expect("parses");
        assert_eq!(back, q);
        assert_eq!(note, "round up");
        let one = Quote { path: "x.rs".into(), start: 7, end: 7, lines: vec!["let x = 1;".into()] };
        let (back, note) = Quote::parse(&one.prompt("")).expect("parses");
        assert_eq!(back.range(), "7");
        assert!(note.is_empty());
        assert!(Quote::parse("Fix the bug, please").is_none());
    }

    #[test]
    fn chat_diffs_get_line_numbers() {
        let h = DiffHunk {
            header: "@@ -10,2 +10,3 @@".into(),
            lines: vec![
                DiffLine { kind: DiffLineKind::Context, text: "a".into() },
                DiffLine { kind: DiffLineKind::Removed, text: "b".into() },
                DiffLine { kind: DiffLineKind::Added, text: "c".into() },
                DiffLine { kind: DiffLineKind::Added, text: "d".into() },
            ],
        };
        let (lines, added, removed) = numbered_lines(&[h]);
        assert_eq!((added, removed), (2, 1));
        assert_eq!(lines[1].new_no, Some(10));
        assert_eq!(lines[2].old_no, Some(11));
        assert_eq!(lines[4].new_no, Some(12));
    }

    #[test]
    fn claude_mode_is_read_from_its_footer() {
        let cycle = live_controls(AgentKind::CLAUDE_CODE).mode_cycle.expect("claude cycles modes");
        let screen = |footer: &str| vec!["> fix the bug".to_string(), String::new(), footer.to_string(), String::new()];
        assert_eq!(cycle.current(&screen("  ⏸ plan mode on (shift+tab to cycle)")), Permission::Plan);
        assert_eq!(cycle.current(&screen("  ⏵⏵ accept edits on (shift+tab to cycle)")), Permission::Auto);
        assert_eq!(cycle.current(&screen("  ? for shortcuts")), Permission::Cli);
        assert!(cycle.knows(Permission::Full) && !cycle.knows(Permission::Inherit));
        assert!(live_controls(AgentKind::CODEX).model_command.is_none());
    }

    fn queued_texts(c: &Chat) -> Vec<&str> {
        c.queued().iter().map(|q| q.text.as_str()).collect()
    }

    #[test]
    fn queue_can_be_edited_reordered_merged_and_paused() {
        let mut c = Chat::new();
        let [one, two, three] = ["one", "two", "three"].map(|m| c.queue(m));
        assert!(c.edit_queued(two, "two, edited"));
        assert!(c.move_queued(three, -2));
        assert_eq!(queued_texts(&c), ["three", "one", "two, edited"]);
        assert_eq!(c.take_queued_at(1).as_deref(), Some("one"));
        assert!(c.edit_queued(three, "  "), "an empty edit deletes");
        assert_eq!(queued_texts(&c), ["two, edited"]);
        assert!(!c.edit_queued(one, "gone"), "a message sent already is not there to edit");
        c.queue("four");
        assert!(c.merge_queued());
        assert_eq!(queued_texts(&c), ["two, edited\n\nfour"]);
        c.set_queue_paused(true);
        assert!(c.queue_paused());
        // The queue (and its pause) survives a restart.
        let back: Chat = serde_json::from_str(&serde_json::to_string(&c).unwrap()).unwrap();
        assert!(back.queue_paused());
        assert_eq!(back.queued(), c.queued(), "with its ids");
        c.take_queued();
        assert!(!c.queue_paused(), "nothing waits, nothing is paused");
    }

    /// A control drawn before the queue changed names its message by id:
    /// after the agent took the first message, the second row's Delete or
    /// move still acts on the second message, and a gone one's on nothing.
    #[test]
    fn queued_messages_are_named_by_an_id_that_stays() {
        let mut c = Chat::new();
        let [first, second, third] = ["first", "second", "third"].map(|m| c.queue(m));
        assert!(first != second && second != third && first != third);
        // The agent takes the first one: every place moves up by one.
        assert_eq!(c.take_queued_at(0).as_deref(), Some("first"));
        assert!(c.remove_queued(first).is_none(), "a stale id does nothing");
        assert!(!c.move_queued(first, 1));
        assert!(!c.edit_queued(first, "x"));
        assert_eq!(queued_texts(&c), ["second", "third"]);
        assert_eq!(c.remove_queued(third).map(|(at, q)| (at, q.text)), Some((1, "third".to_string())));
        assert_eq!(queued_texts(&c), ["second"]);
        // Moving past either end stays put.
        let fourth = c.queue("fourth");
        assert!(!c.move_queued(second, -1) && !c.move_queued(fourth, 1));
        assert!(c.move_queued(fourth, -5));
        assert_eq!(queued_texts(&c), ["fourth", "second"]);
        // Taken out and put back: the same place and id.
        let (at, q) = c.remove_queued(second).unwrap();
        c.restore_queued(at, q);
        assert_eq!(c.queued().iter().map(|q| q.id).collect::<Vec<_>>(), [fourth, second]);
        // Ids are never given twice, also after the queue emptied and the
        // chat was saved and loaded again; a merged message has a new one.
        c.take_queued();
        let mut back: Chat = serde_json::from_str(&serde_json::to_string(&c).unwrap()).unwrap();
        let fifth = back.queue("fifth");
        assert!(fifth > fourth.max(second).max(third).max(first));
        let sixth = back.queue("sixth");
        assert!(back.merge_queued());
        let merged = back.queued()[0].id;
        assert!(merged != fifth && merged != sixth);
        assert!(back.remove_queued(fifth).is_none());
    }

    /// A chat saved before queued messages had ids still loads: its queue's
    /// texts get ids, in order, and new ones never repeat them.
    #[test]
    fn a_queue_saved_without_ids_loads() {
        let saved = r#"{"entries":[],"next_seq":0,"skipped":[],"queued":["one","two"],"queue_paused":true}"#;
        let mut c: Chat = serde_json::from_str(saved).unwrap();
        assert_eq!(queued_texts(&c), ["one", "two"]);
        assert!(c.queue_paused());
        let ids: Vec<u64> = c.queued().iter().map(|q| q.id).collect();
        assert!(ids[0] != ids[1] && ids.iter().all(|id| *id > 0));
        // The last one leaves; a new message does not take its id.
        assert!(c.remove_queued(ids[1]).is_some());
        let three = c.queue("three");
        assert!(!ids.contains(&three));
        assert!(c.remove_queued(ids[0]).is_some());
        assert_eq!(queued_texts(&c), ["three"]);
        // Saved now, it has ids; a chat with no queue at all still loads.
        assert!(serde_json::to_string(&c).unwrap().contains(&format!(r#"{{"id":{three},"text":"three"}}"#)));
        assert!(serde_json::from_str::<Chat>(r#"{"entries":[]}"#).unwrap().queued().is_empty());
    }

    #[test]
    fn plans_come_from_todo_and_update_plan() {
        let todo = serde_json::json!({"todos": [
            {"content": "Read the code", "status": "completed", "activeForm": "Reading"},
            {"content": "Fix it", "status": "in_progress"},
            {"content": "Test", "status": "pending"}
        ]});
        let steps = plan_steps("TodoWrite", &todo).unwrap();
        assert_eq!(steps.iter().map(|s| s.status).collect::<Vec<_>>(), [StepStatus::Completed, StepStatus::InProgress, StepStatus::Pending]);
        let plan = serde_json::json!({"plan": [{"step": "Add a test", "status": "in_progress"}]});
        assert_eq!(plan_steps("update_plan", &plan).unwrap()[0].text, "Add a test");
        assert!(plan_steps("Bash", &todo).is_none());
        let mut c = Chat::new();
        c.push(ChatItem::Plan { steps: steps.clone() });
        c.push(ChatItem::AgentText { text: "ok".into() });
        assert_eq!(c.latest_plan().map(|p| p.len()), Some(3));
    }

    #[test]
    fn context_usage_reads_its_window() {
        let u = ContextUsage { model: "claude-opus-4-5".into(), input: 10, cache_read: 49_990, output: 0, ..Default::default() };
        assert_eq!(u.window(), 200_000);
        assert!((u.fraction() - 0.25).abs() < 0.001);
        let big = ContextUsage { cache_read: 300_000, ..u.clone() };
        assert_eq!(big.window(), 1_000_000);
        let codex = ContextUsage { input: 1000, window: 272_000, ..Default::default() };
        assert_eq!(codex.window(), 272_000);
        let mut c = Chat::new();
        c.user_message("a");
        c.user_message("b");
        c.user_message("b");
        assert_eq!(c.sent_prompts(), ["a", "b"]);
        let rev = c.revision();
        c.apply(vec![ChatOp::Usage(u.clone())]);
        assert!(c.revision() > rev);
        assert_eq!(c.usage(), Some(&u));
    }

    #[test]
    fn long_chats_trim_in_chunks_and_keep_their_echoes() {
        let mut c = Chat::new();
        c.user_message("first prompt");
        let mut n = 0;
        let mut item = |c: &mut Chat| {
            c.upsert(Some(format!("k{n}")), ChatItem::AgentText { text: n.to_string() });
            n += 1;
        };
        for _ in 0..MAX_ENTRIES {
            item(&mut c);
        }
        c.user_message("second prompt");
        // Over the limit, but not by a whole chunk yet: nothing went.
        assert_eq!(c.entries().len(), MAX_ENTRIES + 2);
        let rev = c.revision();
        while c.entries().len() > MAX_ENTRIES {
            item(&mut c);
        }
        assert!(c.revision() > rev);
        assert!(!c.entries().iter().any(|e| e.item == ChatItem::UserMessage { text: "first prompt".into() }));
        // The agent's copies of both prompts are not shown again.
        c.apply(vec![
            ChatOp::UserSeen { key: Some("u1".into()), text: "first prompt".into() },
            ChatOp::UserSeen { key: Some("u2".into()), text: "second prompt".into() },
        ]);
        assert_eq!(c.entries().len(), MAX_ENTRIES);
        let second = c.entries().iter().find(|e| e.item == ChatItem::UserMessage { text: "second prompt".into() }).expect("kept");
        assert_eq!(second.key.as_deref(), Some("u2"));
        // Keys still find their (moved) entries.
        let last = format!("k{}", n - 1);
        c.upsert(Some(last.clone()), ChatItem::AgentText { text: "changed".into() });
        assert_eq!(c.entries().len(), MAX_ENTRIES);
        assert_eq!(c.entries().last().map(|e| (e.key.clone(), e.item.clone())), Some((Some(last), ChatItem::AgentText { text: "changed".into() })));
    }

    #[test]
    fn new_lines_come_with_their_offsets_and_a_huge_line_is_skipped() {
        let dir = transcripts::test_home("read-lines");
        let path = dir.join("r.jsonl");
        std::fs::write(&path, "one\r\ntwo\n\nthr").unwrap();
        let (lines, next) = read_records_capped(&path, 0, 1 << 10);
        assert_eq!(lines, [(0, "one".to_string()), (5, "two".to_string())]);
        assert_eq!(next, 10, "the partial last line waits");
        // A line longer than one read: skipped once it is complete.
        std::fs::write(&path, format!("{}\nnext\n", "x".repeat(100))).unwrap();
        assert_eq!(read_records_capped(&path, 0, 16), (vec![], 101));
        assert_eq!(read_records_capped(&path, 101, 16), (vec![(101, "next".to_string())], 106));
        std::fs::write(&path, "x".repeat(100)).unwrap();
        assert_eq!(read_records_capped(&path, 0, 16), (vec![], 0), "still being written");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn uuids_look_right() {
        let a = new_uuid();
        assert_eq!(a.len(), 36);
        assert_eq!(&a[14..15], "4");
        assert_ne!(a, new_uuid());
    }
}
