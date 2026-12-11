//! Activity: what the agents did and when, across every session, newest
//! first. Built only from what Cosmo already keeps: each session's start and
//! end, and its chat (messages typed or delivered, `cosmo` bus messages from
//! other agents, tool calls, file edits, permission requests and their
//! answers, questions, reports, errors). Nothing extra is written to disk.
//!
//! [`collect`] locks each chat only while it copies the last
//! [`PER_SESSION`] entries, so it can run on a background thread while the
//! orchestrator keeps going; the result is capped at [`MAX`] entries.

use crate::orchestrator::{RunInfo, RunState};
use crate::providers::AgentKind;
use crate::session::{Chat, ChatItem, PermissionState};
use std::sync::{Arc, Mutex};

/// One session as [`collect`] reads it (cheap to take: the chat is shared).
#[derive(Clone)]
pub struct Source {
    pub info: RunInfo,
    pub chat: Arc<Mutex<Chat>>,
}

/// What happened.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    Started,
    /// A message from the user (typed, a broadcast, an answer).
    Message,
    /// A message from another agent through the `cosmo` bus.
    Received,
    /// The agent's reply.
    Replied,
    Tool,
    Edit,
    /// The agent's own permission request; `state` says how it was answered.
    Permission,
    /// A question or approval through `cosmo ask`.
    Asked,
    /// The agent's report (`cosmo done`).
    Reported,
    Error,
    Done,
    Failed,
    Stopped,
}

impl Kind {
    pub fn key(self) -> &'static str {
        match self {
            Kind::Started => "activity.started",
            Kind::Message => "activity.message",
            Kind::Received => "activity.received",
            Kind::Replied => "activity.replied",
            Kind::Tool => "activity.tool",
            Kind::Edit => "activity.edit",
            Kind::Permission => "activity.permission",
            Kind::Asked => "activity.asked",
            Kind::Reported => "activity.reported",
            Kind::Error => "activity.error",
            Kind::Done => "activity.done",
            Kind::Failed => "activity.failed",
            Kind::Stopped => "activity.stopped",
        }
    }
}

/// One line of the activity log.
#[derive(Clone, Debug)]
pub struct Entry {
    /// Unix milliseconds.
    pub ts: i64,
    /// Order within the session at the same `ts` (start first, end last).
    pub seq: u64,
    pub run: String,
    pub title: String,
    pub agent: AgentKind,
    pub role: String,
    pub kind: Kind,
    /// One line: the message, the tool and its input, the file.
    pub text: String,
    /// Who sent a [`Kind::Received`] message (a role).
    pub from: Option<String>,
    /// How a permission request or question was answered (if it was).
    pub state: Option<PermissionState>,
}

/// Chat entries read per session (its newest).
pub const PER_SESSION: usize = 400;
/// Entries returned at most.
pub const MAX: usize = 2000;
/// Characters of text kept per entry.
const TEXT: usize = 200;

/// First non-empty line, at most [`TEXT`] characters.
fn line(text: &str) -> String {
    let first = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    if first.chars().count() > TEXT {
        let mut s: String = first.chars().take(TEXT - 1).collect();
        s.push('\u{2026}');
        s
    } else {
        first.to_string()
    }
}

/// Every session's activity, newest first, at most [`MAX`] entries.
pub fn collect(sources: &[Source]) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::new();
    for s in sources {
        let i = &s.info;
        let entry = |ts: i64, seq: u64, kind: Kind, text: String| Entry {
            ts,
            seq,
            run: i.id.clone(),
            title: i.title.clone(),
            agent: i.agent,
            role: i.role.clone(),
            kind,
            text,
            from: None,
            state: None,
        };
        out.push(entry(i.started * 1000, 0, Kind::Started, String::new()));
        let mut last = i.started * 1000;
        // Only one line of each item is copied, under the lock.
        if let Ok(c) = s.chat.lock() {
            let all = c.entries();
            for e in &all[all.len().saturating_sub(PER_SESSION)..] {
                let (ts, seq) = (e.ts, e.seq + 1);
                last = last.max(ts);
                let e = match &e.item {
                    ChatItem::UserMessage { text } => entry(ts, seq, Kind::Message, line(text)),
                    ChatItem::Message { from, text } if from == "you" => entry(ts, seq, Kind::Message, line(text)),
                    ChatItem::Message { from, text } => Entry { from: Some(from.clone()), ..entry(ts, seq, Kind::Received, line(text)) },
                    ChatItem::AgentText { text } => entry(ts, seq, Kind::Replied, line(text)),
                    ChatItem::ToolCall { name, input, .. } => entry(ts, seq, Kind::Tool, line(&format!("{name} {}", line(input)))),
                    ChatItem::Diff { file, .. } => entry(ts, seq, Kind::Edit, file.clone()),
                    ChatItem::PermissionRequest { tool, detail, state, .. } => {
                        let text = if detail.is_empty() { tool.clone() } else { format!("{tool}: {}", line(detail)) };
                        Entry { state: Some(*state), ..entry(ts, seq, Kind::Permission, line(&text)) }
                    }
                    ChatItem::Ask { text, state, .. } => Entry { state: Some(*state), ..entry(ts, seq, Kind::Asked, line(text)) },
                    ChatItem::Done { summary, .. } if !summary.trim().is_empty() => entry(ts, seq, Kind::Reported, line(summary)),
                    ChatItem::Error { text } => entry(ts, seq, Kind::Error, line(text)),
                    ChatItem::Done { .. } | ChatItem::Thinking { .. } | ChatItem::Status { .. } | ChatItem::Plan { .. } => continue,
                };
                out.push(e);
            }
        }
        let end = match i.state {
            RunState::Done => Some(Kind::Done),
            RunState::Failed => Some(Kind::Failed),
            RunState::Stopped => Some(Kind::Stopped),
            _ => None,
        };
        if let (Some(kind), Some(ended)) = (end, i.ended) {
            out.push(entry((ended * 1000).max(last), u64::MAX, kind, String::new()));
        }
    }
    out.sort_by_key(|e| std::cmp::Reverse((e.ts, e.seq)));
    out.truncate(MAX);
    out
}
