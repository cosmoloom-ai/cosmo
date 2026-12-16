//! OpenCode's chat: read through OpenCode's own CLI, not its database (whose
//! tables change between releases). `opencode session list --format json`
//! finds the run's session (its folder, started after the run), `opencode
//! session export <id>` gives the conversation as JSON: `user` messages,
//! `assistant` ones with `reasoning` and `text` parts, and an `idle` record
//! where a turn ends. The chat shows the replies' text; reasoning is left
//! out, as OpenCode's own view leaves it out. Tool runs stay in the terminal.
//!
//! Each look runs the CLI (a short process), so the reader looks every
//! couple of seconds while the conversation changes and less often while
//! it does not.

use super::{ChatItem, ChatOp, ReaderContext, Signal, SourceReader};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// Looks between exports: from `FAST` while the chat changes, up to `SLOW`.
const FAST: Duration = Duration::from_secs(2);
const SLOW: Duration = Duration::from_secs(10);
/// While no session is found: `FAST` this long after the reader starts,
/// then slower (an agent nobody typed into yet may have none for a while).
const SEARCH_FAST: Duration = Duration::from_secs(30);
/// How long one CLI call may take.
const LIMIT: Duration = Duration::from_secs(20);

pub struct OpenCodeReader {
    /// The CLI (`opencode`, `opencode2`).
    program: String,
    cwd: PathBuf,
    /// The run's start, Unix milliseconds (a session older than it is not its).
    started_ms: i64,
    session: Option<String>,
    claimed: std::sync::Arc<std::sync::Mutex<HashSet<PathBuf>>>,
    /// Text shown per chat key, so only what changed is sent again.
    shown: HashMap<String, String>,
    /// Messages already seen (turn signals once each).
    seen: HashSet<String>,
    next: Option<Instant>,
    wait: Duration,
    /// When the reader started looking for its session.
    since: Instant,
}

impl OpenCodeReader {
    pub fn new(program: &str, ctx: ReaderContext) -> Self {
        OpenCodeReader {
            program: program.to_string(),
            cwd: ctx.cwd,
            started_ms: ctx.started * 1000,
            session: ctx.session,
            claimed: ctx.claimed,
            shown: HashMap::new(),
            seen: HashSet::new(),
            next: None,
            wait: FAST,
            since: Instant::now(),
        }
    }

    fn cli(&self, args: &[&str]) -> Option<String> {
        crate::process::run_limited(&self.program, args, &self.cwd, &[], LIMIT).ok()
    }

    fn export(&self, id: &str) -> Option<Value> {
        // OpenCode 1 used a top-level export command. In v2 a top-level
        // positional argument opens a directory, so never probe it there.
        let args = if crate::providers::opencode_major(&self.program) == Some(1) { vec!["export", id] } else { vec!["session", "export", id] };
        let out = self.cli(&args)?;
        serde_json::from_str(out.trim_start_matches(|c| c != '{')).ok()
    }

    /// The run's session: the newest in its folder that started with it or
    /// later and no other run follows.
    fn find_session(&self) -> Option<String> {
        let out = self.cli(&["session", "list", "--format", "json", "-n", "20"])?;
        let list: Vec<Value> = serde_json::from_str(out.trim_start_matches(|c| c != '[')).ok()?;
        let mut claimed = self.claimed.lock().ok()?;
        let id = pick_session(&list, &self.cwd, self.started_ms, |id| claimed.contains(&claim_key(id)))?;
        claimed.insert(claim_key(&id));
        Some(id)
    }
}

/// The key a followed session holds in the shared claim set.
fn claim_key(id: &str) -> PathBuf {
    PathBuf::from(format!("opencode-session:{id}"))
}

fn same_dir(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| {
        let s = p.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_string();
        if cfg!(windows) { s.to_lowercase() } else { s }
    };
    norm(a) == norm(b)
}

/// From `session list --format json`: the newest session in `cwd` created
/// at `started_ms` or later (a few seconds' slack) that is not `taken`.
fn pick_session(list: &[Value], cwd: &Path, started_ms: i64, taken: impl Fn(&str) -> bool) -> Option<String> {
    list.iter()
        .filter(|s| s["directory"].as_str().is_some_and(|d| same_dir(Path::new(d), cwd)))
        .filter(|s| s["created"].as_i64().is_some_and(|c| c >= started_ms - 5_000))
        .filter_map(|s| s["id"].as_str().filter(|id| !taken(id)).map(|id| (s["created"].as_i64().unwrap_or(0), id.to_string())))
        .max_by_key(|(created, _)| *created)
        .map(|(_, id)| id)
}

/// The chat as `session export` gives it: changes against `shown` (keys
/// `k:<message>` and `k:<message>:<part>`), and turn signals for messages
/// not in `seen` yet.
fn read_export(v: &Value, shown: &mut HashMap<String, String>, seen: &mut HashSet<String>, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>) {
    let Some(messages) = v["messages"].as_array() else { return };
    for m in messages {
        let legacy = m["info"].is_object();
        let info = if legacy { &m["info"] } else { m };
        let Some(id) = info["id"].as_str() else { continue };
        let new = seen.insert(id.to_string());
        let mut show = |key: String, text: &str, op: &dyn Fn(String, String) -> ChatOp| {
            let text = text.trim();
            if text.is_empty() || shown.get(&key).is_some_and(|t| t == text) {
                return;
            }
            shown.insert(key.clone(), text.to_string());
            ops.push(op(key, text.to_string()));
        };
        if legacy {
            let parts = m["parts"].as_array().into_iter().flatten().filter(|p| p["type"] == "text" && p["synthetic"] != true).filter_map(|p| p["text"].as_str()).collect::<Vec<_>>();
            let key = format!("k:{id}");
            match info["role"].as_str() {
                Some("user") => {
                    show(key, &parts.join("\n"), &|key, text| ChatOp::UserSeen { key: Some(key), text });
                    if new {
                        signals.push(Signal::TurnStarted);
                    }
                }
                Some("assistant") => {
                    show(key, &parts.join("\n"), &|key, text| ChatOp::Upsert(Some(key), ChatItem::AgentText { text }));
                    if matches!(info["finish"].as_str(), Some("stop" | "length")) && seen.insert(format!("end:{id}")) {
                        signals.push(Signal::TurnEnded);
                    }
                }
                _ => {}
            }
            continue;
        }
        match m["type"].as_str() {
            Some("user") => {
                if let Some(text) = m["text"].as_str() {
                    show(format!("k:{id}"), text, &|key, text| ChatOp::UserSeen { key: Some(key), text });
                    if new {
                        signals.push(Signal::TurnStarted);
                    }
                }
            }
            Some("assistant") => {
                for (i, part) in m["content"].as_array().into_iter().flatten().enumerate() {
                    let Some(text) = part["text"].as_str() else { continue };
                    let key = format!("k:{id}:{i}");
                    if part["type"] == "text" {
                        show(key, text, &|key, text| ChatOp::Upsert(Some(key), ChatItem::AgentText { text }));
                    }
                }
            }
            Some("idle") if new => signals.push(Signal::TurnEnded),
            _ => {}
        }
    }
}

impl SourceReader for OpenCodeReader {
    fn poll(&mut self) -> (Vec<ChatOp>, Vec<Signal>) {
        let (mut ops, mut signals) = (Vec::new(), Vec::new());
        if self.next.is_some_and(|t| Instant::now() < t) {
            return (ops, signals);
        }
        if self.session.is_none() {
            self.session = self.find_session();
            if let Some(id) = &self.session {
                signals.push(Signal::SessionId(id.clone()));
            }
        }
        let changed = match self.session.clone() {
            Some(id) => match self.export(&id) {
                Some(v) => {
                    read_export(&v, &mut self.shown, &mut self.seen, &mut ops, &mut signals);
                    !ops.is_empty() || !signals.is_empty()
                }
                None => false,
            },
            None => false,
        };
        // Quick while the conversation moves (or, for a while, no session
        // yet: each look runs `session list`), slower when still.
        let searching = self.session.is_none() && self.since.elapsed() < SEARCH_FAST;
        self.wait = if changed || searching { FAST } else { (self.wait * 2).min(SLOW) };
        self.next = Some(Instant::now() + self.wait);
        (ops, signals)
    }

    fn position(&self) -> (Option<PathBuf>, u64) {
        (None, 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_missing_session_is_looked_for_less_often_after_a_while() {
        let ctx = crate::session::transcripts::test_context(std::env::temp_dir());
        let mut r = OpenCodeReader::new("cosmo-test-no-such-opencode", ctx);
        r.poll();
        assert_eq!(r.wait, FAST);
        r.since = Instant::now().checked_sub(SEARCH_FAST).unwrap();
        for _ in 0..3 {
            r.next = None;
            r.poll();
        }
        assert!(r.session.is_none());
        assert_eq!(r.wait, SLOW);
    }

    /// An export as OpenCode 2.4 writes one (shortened).
    fn export() -> Value {
        json!({
            "info": { "id": "ses_1", "title": "Greeting" },
            "messages": [
                { "id": "msg_u1", "type": "user", "text": "Hello there", "files": [], "agents": [] },
                { "id": "msg_a1", "type": "assistant", "agent": "build", "content": [
                    { "type": "reasoning", "text": "**Greeting back**\n\nA short reply." },
                    { "type": "text", "text": "Hi! How can I help?" },
                    { "type": "tool", "name": "read" }
                ]},
                { "id": "msg_i1", "type": "idle", "outcome": "succeeded" }
            ]
        })
    }

    #[test]
    fn legacy_export_updates_an_incomplete_reply() {
        let mut v = json!({"messages":[
            {"info":{"id":"u","role":"user"},"parts":[{"type":"text","text":"hi"}]},
            {"info":{"id":"a","role":"assistant"},"parts":[{"type":"text","text":"hel"}]}
        ]});
        let (mut shown, mut seen, mut ops, mut signals) = Default::default();
        read_export(&v, &mut shown, &mut seen, &mut ops, &mut signals);
        v["messages"][1]["info"]["finish"] = json!("stop");
        v["messages"][1]["parts"][0]["text"] = json!("hello");
        read_export(&v, &mut shown, &mut seen, &mut ops, &mut signals);
        let mut chat = crate::session::Chat::new();
        chat.apply(ops);
        assert_eq!(chat.entries().len(), 2);
        assert!(matches!(&chat.entries()[1].item, ChatItem::AgentText { text } if text == "hello"));
        assert_eq!(signals, [Signal::TurnStarted, Signal::TurnEnded]);
    }

    #[test]
    fn an_export_becomes_the_chat_and_only_changes_are_sent_again() {
        let (mut shown, mut seen) = (HashMap::new(), HashSet::new());
        let (mut ops, mut signals) = (Vec::new(), Vec::new());
        read_export(&export(), &mut shown, &mut seen, &mut ops, &mut signals);
        assert!(matches!(&ops[0], ChatOp::UserSeen { key: Some(k), text } if k == "k:msg_u1" && text == "Hello there"));
        assert!(matches!(&ops[1], ChatOp::Upsert(Some(k), ChatItem::AgentText { text }) if k == "k:msg_a1:1" && text == "Hi! How can I help?"));
        assert_eq!(ops.len(), 2, "reasoning and an unknown part (a tool) are not shown");
        assert!(matches!(signals.as_slice(), [Signal::TurnStarted, Signal::TurnEnded]));

        // The same export again: nothing new.
        let (mut ops, mut signals) = (Vec::new(), Vec::new());
        read_export(&export(), &mut shown, &mut seen, &mut ops, &mut signals);
        assert!(ops.is_empty() && signals.is_empty());

        // A reply that grew is sent again under its key.
        let mut v = export();
        v["messages"][1]["content"][1]["text"] = json!("Hi! How can I help you today?");
        let (mut ops, mut signals) = (Vec::new(), Vec::new());
        read_export(&v, &mut shown, &mut seen, &mut ops, &mut signals);
        assert!(matches!(ops.as_slice(), [ChatOp::Upsert(Some(k), ChatItem::AgentText { .. })] if k == "k:msg_a1:1"));
    }

    /// Against a real OpenCode (its CLI on PATH): only by hand,
    /// `COSMO_TEST_OPENCODE_SESSION=<id> COSMO_TEST_OPENCODE_DIR=<folder>
    /// cargo test -p cosmo-core opencode -- --ignored`. Reads the session's
    /// export; starts no agent.
    #[test]
    #[ignore]
    fn a_real_session_reads_into_the_chat() {
        let (Ok(id), Ok(dir)) = (std::env::var("COSMO_TEST_OPENCODE_SESSION"), std::env::var("COSMO_TEST_OPENCODE_DIR")) else { return };
        let ctx = ReaderContext {
            cwd: PathBuf::from(dir),
            started: 0,
            session: Some(id),
            source: None,
            offset: 0,
            hooks: None,
            claimed: Default::default(),
            home: None,
        };
        let mut r = OpenCodeReader::new("opencode", ctx);
        let (ops, signals) = r.poll();
        let replies = ops.iter().filter(|o| matches!(o, ChatOp::Upsert(_, ChatItem::AgentText { .. }))).count();
        let prompts = ops.iter().filter(|o| matches!(o, ChatOp::UserSeen { .. })).count();
        eprintln!("prompts={prompts} replies={replies} signals={}", signals.len());
        assert!(prompts > 0 && replies > 0);
    }

    #[test]
    fn the_runs_session_is_the_newest_in_its_folder_since_it_started() {
        let cwd = Path::new("/work/app");
        let list = json!([
            { "id": "ses_old", "created": 1_000, "directory": "/work/app" },
            { "id": "ses_other_dir", "created": 9_000, "directory": "/work/other" },
            { "id": "ses_new", "created": 8_000, "directory": "/work/app/" },
            { "id": "ses_taken", "created": 9_500, "directory": "/work/app" }
        ]);
        let list = list.as_array().unwrap();
        assert_eq!(pick_session(list, cwd, 7_000, |id| id == "ses_taken").as_deref(), Some("ses_new"));
        assert_eq!(pick_session(list, cwd, 20_000, |_| false), None, "none started with the run");
    }
}
