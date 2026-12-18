//! Codex: chat from its rollout file while it runs interactively.
//!
//! Codex writes `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`
//! (`CODEX_HOME` defaults to `~/.codex`). The first record is
//! `session_meta` (`id`, `cwd`); then `event_msg` records (`user_message`,
//! `agent_message`, `agent_reasoning`, `task_complete`, `turn_aborted`) and
//! `response_item` records (`function_call` / `local_shell_call` /
//! `custom_tool_call` and their `*_output`). Cosmo takes the newest rollout
//! that started after the run in the run's folder and that no other run
//! follows; on resume it looks for the file named after the session id.
//!
//! Codex has no per-run hook Cosmo could add without touching the user's
//! `~/.codex` (its hooks live in `hooks.json` there), so approvals come from
//! the terminal (OSC 7501 / title / screen) and are answered with keys.

use super::{ChatItem, ChatOp, ContextUsage, ReaderContext, Signal, SourceReader, ToolStatus, diff, read_new_records, summarize_input, tool_key};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// `$CODEX_HOME/sessions` (default `~/.codex/sessions`).
pub fn sessions_dir() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::home::dir_or_default().join(".codex"))
        .join("sessions")
}

/// Rollout files under `root` modified after `since`. The tree is filed by
/// date (`YYYY/MM/DD`) and can be large: of each level only the newest two
/// folders by name are entered (a run that starts just before midnight
/// writes into the next day's). A folder's own time says nothing here: a
/// year's changes only when a month is added to it.
fn recent_rollouts(root: &Path, since: SystemTime, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(root) else { return };
    let mut dirs = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        let Ok(meta) = e.metadata() else { continue };
        if meta.is_dir() {
            dirs.push(p);
        } else if p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("rollout-"))
            && p.extension().is_some_and(|x| x == "jsonl")
            && meta.modified().map(|m| m >= since).unwrap_or(false)
        {
            out.push(p);
        }
    }
    if depth < 4 {
        dirs.sort();
        for d in dirs.into_iter().rev().take(2) {
            recent_rollouts(&d, since, depth + 1, out);
        }
    }
}

/// The rollout whose name carries `session` (any date).
fn find_by_id(root: &Path, session: &str, depth: usize) -> Option<PathBuf> {
    let rd = std::fs::read_dir(root).ok()?;
    let mut dirs = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            dirs.push(p);
        } else if p.file_name().is_some_and(|n| {
            let n = n.to_string_lossy();
            n.starts_with("rollout-") && n.contains(session) && n.ends_with(".jsonl")
        }) {
            return Some(p);
        }
    }
    // Newest folders first.
    dirs.sort();
    dirs.into_iter().rev().filter(|_| depth < 4).find_map(|d| find_by_id(&d, session, depth + 1))
}

/// `(id, cwd)` from a rollout's first record.
fn session_meta(path: &Path) -> Option<(String, String)> {
    use std::io::BufRead;
    let f = std::fs::File::open(path).ok()?;
    let line = std::io::BufReader::new(f).lines().next()?.ok()?;
    let v: Value = serde_json::from_str(&line).ok()?;
    if v["type"] != "session_meta" {
        return None;
    }
    let p = &v["payload"];
    Some((p["id"].as_str()?.to_string(), p["cwd"].as_str().unwrap_or_default().to_string()))
}

fn same_dir(a: &str, b: &Path) -> bool {
    let n = |s: &str| {
        let s = s.trim_start_matches(r"\\?\").replace('\\', "/").trim_end_matches('/').to_string();
        if cfg!(windows) { s.to_lowercase() } else { s }
    };
    n(a) == n(&b.to_string_lossy())
}

/// Looks for a known session's rollout: every second at first, then less
/// often while it is missing (each look walks the whole sessions tree).
const BY_ID_FIRST: Duration = Duration::from_secs(1);
const BY_ID_MAX: Duration = Duration::from_secs(30);

pub struct CodexReader {
    ctx: ReaderContext,
    file: Option<PathBuf>,
    offset: u64,
    session: Option<String>,
    last_scan: Option<std::time::Instant>,
    /// Time between looks for the rollout ([`BY_ID_FIRST`] to [`BY_ID_MAX`]).
    scan_every: Duration,
}

impl CodexReader {
    pub fn new(ctx: ReaderContext) -> Self {
        let (file, offset) = (ctx.source.clone(), ctx.offset);
        let session = ctx.session.clone();
        Self { ctx, file, offset, session, last_scan: None, scan_every: BY_ID_FIRST }
    }

    fn discover(&mut self) -> Option<PathBuf> {
        if self.last_scan.is_some_and(|t| t.elapsed() < self.scan_every) {
            return None;
        }
        self.last_scan = Some(std::time::Instant::now());
        let root = self.ctx.home.as_ref().map(|h| h.join("sessions")).unwrap_or_else(sessions_dir);
        if let Some(id) = &self.session {
            let found = find_by_id(&root, id, 0);
            if found.is_none() {
                self.scan_every = (self.scan_every * 2).min(BY_ID_MAX);
            }
            return found;
        }
        let since = SystemTime::UNIX_EPOCH + Duration::from_secs((self.ctx.started - 2).max(0) as u64);
        let mut files = Vec::new();
        recent_rollouts(&root, since, 0, &mut files);
        files.sort();
        let claimed = self.ctx.claimed.lock().map(|c| c.clone()).unwrap_or_default();
        files.into_iter().rev().find(|f| {
            !claimed.contains(f) && session_meta(f).is_some_and(|(_, cwd)| cwd.is_empty() || same_dir(&cwd, &self.ctx.cwd))
        })
    }
}

impl SourceReader for CodexReader {
    fn poll(&mut self) -> (Vec<ChatOp>, Vec<Signal>) {
        let mut signals = Vec::new();
        if self.file.is_none()
            && let Some(f) = self.discover()
        {
            // Discovery and claiming are separate. A concurrent reader may
            // already have taken this file while we checked its metadata.
            if let Ok(mut c) = self.ctx.claimed.lock()
                && !c.insert(f.clone())
                && self.ctx.session.is_none()
            {
                return (vec![], signals);
            }
            if let Some((id, _)) = session_meta(&f)
                && self.session.as_deref() != Some(id.as_str())
            {
                self.session = Some(id.clone());
                signals.push(Signal::SessionId(id));
            }
            // A resumed session continues its old file: read only what is new.
            self.offset = if self.ctx.session.is_some() { std::fs::metadata(&f).map(|m| m.len()).unwrap_or(0) } else { 0 };
            signals.push(Signal::SourcePath(f.clone()));
            self.file = Some(f);
        }
        let mut ops = Vec::new();
        if let Some(f) = &self.file {
            let (lines, next) = read_new_records(f, self.offset);
            self.offset = next;
            let tag = file_tag(f);
            for (at, l) in lines {
                parse_line(&l, Some(&format!("codex@{tag}:{at}")), &mut ops, &mut signals);
            }
        }
        (ops, signals)
    }

    fn position(&self) -> (Option<PathBuf>, u64) {
        (self.file.clone(), self.offset)
    }
}

/// A short tag of a rollout file for the keys of its records: a run may
/// follow more than one rollout, and their offsets overlap.
fn file_tag(path: &Path) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy()).unwrap_or_default();
    // FNV-1a: stable across builds, as the keys are saved with the chat.
    let hash = name.bytes().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3));
    format!("{hash:016x}")
}

/// Instructions and environment Codex adds as user messages.
fn is_context(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("<environment_context>") || t.starts_with("<user_instructions>") || t.starts_with("# AGENTS.md")
}

/// A usage limit in an error record (`codex_error_info` names it, or its
/// text does), when it still holds: its reset is ahead, or the record is
/// recent (not one read back from an old rollout).
fn usage_limit(v: &Value, message: &str) -> Option<super::limits::UsageLimit> {
    let info = &v["payload"]["codex_error_info"];
    let named = info.as_str() == Some("usage_limit_exceeded") || info.get("usage_limit_exceeded").is_some();
    let now = crate::model::now();
    let limit = super::limits::error_limit(message, now).or_else(|| named.then(super::limits::UsageLimit::default))?;
    let current = match limit.resets_at {
        Some(at) => at > now,
        None => super::limits::record_time(v).is_none_or(|t| t >= now - 600),
    };
    current.then_some(limit)
}

/// Chat changes from one rollout line. `line_key` keys the records that
/// carry no id of their own (the line's place in the file), so reading the
/// rollout again from an earlier offset replaces them instead of adding
/// copies (the saved offset can lag the saved chat).
pub fn parse_line(line: &str, line_key: Option<&str>, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>) {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return };
    let key = || line_key.map(str::to_string);
    let p = &v["payload"];
    match (v["type"].as_str(), p["type"].as_str()) {
        // Newer Codex emits completed items instead of user_message /
        // agent_message. The subsequent response_item repeats the answer.
        (Some("event_msg"), Some("item_completed")) => {
            let item = &p["item"];
            let key = item["id"].as_str().map(|id| format!("codex:{id}"));
            let text = item["content"].as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).collect::<Vec<_>>().join("\n");
            let text = text.trim();
            if !text.is_empty() {
                match item["type"].as_str() {
                    Some("UserMessage" | "user_message") if !is_context(text) => {
                        ops.push(ChatOp::UserSeen { key, text: text.into() });
                        signals.push(Signal::TurnStarted);
                    }
                    Some("AgentMessage" | "agent_message") => {
                        ops.push(ChatOp::Upsert(key, ChatItem::AgentText { text: text.into() }));
                    }
                    _ => {}
                }
            }
        }
        (Some("event_msg"), Some("user_message")) => {
            let text = p["message"].as_str().unwrap_or_default();
            if !is_context(text) {
                ops.push(ChatOp::UserSeen { key: key(), text: text.to_string() });
                signals.push(Signal::TurnStarted);
            }
        }
        (Some("event_msg"), Some("agent_message")) => {
            let text = p["message"].as_str().unwrap_or_default().trim();
            if !text.is_empty() {
                ops.push(ChatOp::Upsert(key(), ChatItem::AgentText { text: text.to_string() }));
            }
        }
        (Some("event_msg"), Some("agent_reasoning")) => {
            let text = p["text"].as_str().unwrap_or_default().trim();
            if !text.is_empty() {
                ops.push(ChatOp::Upsert(key(), ChatItem::Thinking { text: text.to_string() }));
            }
        }
        (Some("event_msg"), Some("task_complete")) => {
            // Recent Codex reports some failures only on the final event.
            if let Some(message) = p["error"]["message"].as_str().or_else(|| p["error"].as_str()) {
                if let Some(limit) = usage_limit(&v, message) {
                    // The turn is over first; the limit then moves the session or waits.
                    signals.push(Signal::TurnEnded);
                    signals.push(Signal::UsageLimit(limit));
                    return;
                }
                // The orchestrator adds the error card and pauses the queue.
                signals.push(Signal::TurnFailed(message.into()));
            } else {
                signals.push(Signal::TurnEnded);
            }
        }
        (Some("event_msg"), Some("token_count")) => {
            // The last request's tokens and the model's window.
            let info = &p["info"];
            let last = &info["last_token_usage"];
            if last.is_object() {
                let n = |k: &str| last[k].as_u64().unwrap_or(0);
                let cached = n("cached_input_tokens");
                ops.push(ChatOp::Usage(ContextUsage {
                    model: String::new(),
                    input: n("input_tokens").saturating_sub(cached),
                    cache_read: cached,
                    cache_write: 0,
                    output: n("output_tokens"),
                    window: info["model_context_window"].as_u64().unwrap_or(0),
                }));
            }
        }
        (Some("event_msg"), Some("turn_aborted")) => {
            ops.push(ChatOp::Upsert(key(), ChatItem::Status { text: "Interrupted".into() }));
            signals.push(Signal::TurnEnded);
        }
        (Some("event_msg"), Some("error")) => {
            let text = p["message"].as_str().unwrap_or("Codex reported an error").to_string();
            match usage_limit(&v, &text) {
                // The account switch or the wait for the reset takes it from here.
                Some(limit) => {
                    // The turn is over first; the limit then moves the session or waits.
                    signals.push(Signal::TurnEnded);
                    signals.push(Signal::UsageLimit(limit));
                }
                None => signals.push(Signal::TurnFailed(text)),
            }
        }
        (Some("response_item"), Some("function_call" | "local_shell_call" | "custom_tool_call")) => {
            let id = p["call_id"].as_str().or_else(|| p["id"].as_str()).unwrap_or_default().to_string();
            let name = p["name"].as_str().unwrap_or(if p["type"] == "local_shell_call" { "shell" } else { "tool" }).to_string();
            // `arguments` is JSON text; `input` is raw text (apply_patch); `action` for local shell.
            let input: Value = match (&p["arguments"], &p["input"], &p["action"]) {
                (Value::String(a), _, _) => serde_json::from_str(a).unwrap_or(Value::String(a.clone())),
                (_, Value::String(i), _) => Value::String(i.clone()),
                (_, _, a) if !a.is_null() => a.clone(),
                _ => Value::Null,
            };
            if let Some(steps) = super::plan_steps(&name, &input) {
                ops.push(ChatOp::Upsert(Some(format!("plan:{id}")), ChatItem::Plan { steps }));
                return;
            }
            let patch = (name == "apply_patch").then(|| input.as_str().or_else(|| input["input"].as_str()).unwrap_or_default().to_string());
            let summary = match &patch {
                Some(p) => diff::parse_apply_patch(p).iter().map(|f| f.path.clone()).collect::<Vec<_>>().join(", "),
                None => summarize_input(&name, &input),
            };
            ops.push(ChatOp::Upsert(Some(tool_key(&id)), ChatItem::ToolCall { id: id.clone(), name, input: summary, output: None, status: ToolStatus::Running }));
            for (n, f) in patch.map(|p| diff::parse_apply_patch(&p)).unwrap_or_default().into_iter().enumerate() {
                ops.push(ChatOp::Upsert(Some(format!("diff:{id}:{n}")), ChatItem::Diff { file: f.path, hunks: f.hunks }));
            }
        }
        (Some("response_item"), Some("function_call_output" | "custom_tool_call_output" | "local_shell_call_output")) => {
            let id = p["call_id"].as_str().unwrap_or_default().to_string();
            let raw = &p["output"];
            // Often JSON text: {"output": "...", "metadata": {"exit_code": 0}}.
            let parsed: Option<Value> = raw.as_str().and_then(|s| serde_json::from_str(s).ok());
            let (output, ok) = match &parsed {
                Some(o) if o.get("output").is_some() => {
                    (o["output"].as_str().unwrap_or_default().to_string(), o["metadata"]["exit_code"].as_i64().unwrap_or(0) == 0)
                }
                _ => (super::result_text(raw), true),
            };
            ops.push(ChatOp::ToolResult { id, output, ok });
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Chat;

    #[test]
    fn custom_profile_rollout_is_claimed_only_once() {
        use crate::session::transcripts::{test_context, test_home};
        let root = test_home("custom-codex");
        let sessions = root.join("profile/sessions");
        std::fs::create_dir_all(&sessions).unwrap();
        let meta = serde_json::json!({"type":"session_meta","payload":{"id":"abc","cwd":root}});
        std::fs::write(sessions.join("rollout-abc.jsonl"), format!("{meta}\n")).unwrap();
        let mut settings = crate::providers::AgentKind::CODEX.default_settings();
        settings.env.insert("CODEX_HOME".into(), "profile".into());
        let ctx = test_context(root.clone());
        let mut first = crate::session::reader_with_settings(&settings, ctx.clone()).unwrap();
        let mut second = crate::session::reader_with_settings(&settings, ctx).unwrap();
        assert!(first.poll().1.contains(&Signal::SessionId("abc".into())));
        assert!(second.poll().1.is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn failed_completion_explains_the_missing_reply() {
        let (mut ops, mut signals) = (vec![], vec![]);
        parse_line(r#"{"type":"event_msg","payload":{"type":"task_complete","error":{"message":"context too small"}}}"#, None, &mut ops, &mut signals);
        assert!(ops.is_empty(), "the orchestrator shows the failure once");
        assert_eq!(signals, [Signal::TurnFailed("context too small".into())]);
    }

    #[test]
    fn completed_items_are_shown_once() {
        let mut chat = Chat::new();
        chat.user_message("Hi");
        let mut signals = Vec::new();
        for line in [
            r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","id":"u","content":[{"type":"text","text":"Hi"}]}}}"#,
            r#"{"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","id":"m","content":[{"type":"Text","text":"Hello"}]}}}"#,
            r#"{"type":"response_item","payload":{"type":"message","role":"assistant","content":[{"type":"output_text","text":"Hello"}]}}"#,
            r#"{"type":"event_msg","payload":{"type":"task_complete","last_agent_message":"Hello"}}"#,
        ] {
            let mut ops = vec![];
            parse_line(line, None, &mut ops, &mut signals);
            chat.apply(ops);
        }
        assert_eq!(chat.entries().len(), 2);
        assert!(matches!(&chat.entries()[1].item, ChatItem::AgentText { text } if text == "Hello"));
        assert_eq!(signals, [Signal::TurnStarted, Signal::TurnEnded]);
    }

    #[test]
    fn rollout_lines_become_chat() {
        let lines = [
            r#"{"type":"session_meta","payload":{"id":"abc","cwd":"/w"}}"#,
            r#"{"type":"event_msg","payload":{"type":"user_message","message":"<environment_context>x</environment_context>"}}"#,
            r#"{"type":"event_msg","payload":{"type":"user_message","message":"Add a test"}}"#,
            r#"{"type":"event_msg","payload":{"type":"agent_reasoning","text":"Planning"}}"#,
            r#"{"type":"response_item","payload":{"type":"function_call","name":"shell","arguments":"{\"command\":[\"bash\",\"-lc\",\"cargo test\"]}","call_id":"c1"}}"#,
            r#"{"type":"response_item","payload":{"type":"function_call_output","call_id":"c1","output":"{\"output\":\"failed\",\"metadata\":{\"exit_code\":1}}"}}"#,
            r#"{"type":"response_item","payload":{"type":"custom_tool_call","name":"apply_patch","call_id":"c2","input":"*** Begin Patch\n*** Update File: a.rs\n-x\n+y\n*** End Patch"}}"#,
            r#"{"type":"event_msg","payload":{"type":"agent_message","message":"Done."}}"#,
            r#"{"type":"event_msg","payload":{"type":"task_complete"}}"#,
        ];
        let (mut ops, mut sig) = (Vec::new(), Vec::new());
        for l in lines {
            parse_line(l, None, &mut ops, &mut sig);
        }
        let mut chat = Chat::new();
        chat.apply(ops);
        let e = chat.entries();
        assert!(matches!(&e[0].item, ChatItem::UserMessage { text } if text == "Add a test"));
        assert!(matches!(&e[1].item, ChatItem::Thinking { .. }));
        assert!(matches!(&e[2].item, ChatItem::ToolCall { input, status: ToolStatus::Error, .. } if input == "cargo test"));
        assert!(matches!(&e[3].item, ChatItem::ToolCall { input, .. } if input == "a.rs"));
        assert!(matches!(&e[4].item, ChatItem::Diff { file, .. } if file == "a.rs"));
        assert!(matches!(&e[5].item, ChatItem::AgentText { text } if text == "Done."));
        assert_eq!(sig, vec![Signal::TurnStarted, Signal::TurnEnded]);
    }

    #[test]
    fn reading_again_from_an_older_offset_adds_nothing() {
        use crate::session::transcripts::{test_context, test_home};
        let root = test_home("codex-reread");
        let file = root.join("rollout-x.jsonl");
        let lines = [
            r#"{"type":"event_msg","payload":{"type":"user_message","message":"Add a test"}}"#,
            r#"{"type":"event_msg","payload":{"type":"agent_reasoning","text":"Planning"}}"#,
            r#"{"type":"event_msg","payload":{"type":"agent_message","message":"Done."}}"#,
            r#"{"type":"event_msg","payload":{"type":"turn_aborted"}}"#,
        ];
        std::fs::write(&file, lines.iter().map(|l| format!("{l}\n")).collect::<String>()).unwrap();
        let mut chat = Chat::new();
        let mut first = CodexReader::new(test_context(root.clone()));
        first.file = Some(file.clone());
        chat.apply(first.poll().0);
        assert_eq!(chat.entries().len(), 4);
        // A restart that saved the chat but an older offset reads it all again.
        let mut again = CodexReader::new(test_context(root.clone()));
        again.file = Some(file);
        chat.apply(again.poll().0);
        assert_eq!(chat.entries().len(), 4, "{:?}", chat.entries());
        std::fs::remove_dir_all(root).unwrap();
    }

    /// A year's folder keeps the time its last month was added: a session
    /// started weeks later is found all the same.
    #[cfg(unix)]
    #[test]
    fn a_new_rollout_is_found_under_an_old_year_folder() {
        use crate::session::transcripts::{test_context, test_home};
        let root = test_home("codex-old-year");
        let day = root.join("sessions/2026/12/18");
        std::fs::create_dir_all(&day).unwrap();
        // Older days and months stay where they are, unread.
        std::fs::create_dir_all(root.join("sessions/2026/11/30")).unwrap();
        std::fs::create_dir_all(root.join("sessions/2025/12/31")).unwrap();
        let file = day.join("rollout-2026-12-18T17-35-02-01a28993-eac5-73e2-b7db-530e2eadd7a7.jsonl");
        let cwd = root.join("project");
        let meta = format!(r#"{{"type":"session_meta","payload":{{"id":"01a28993-eac5-73e2-b7db-530e2eadd7a7","cwd":"{}"}}}}"#, cwd.display());
        std::fs::write(&file, format!("{meta}\n")).unwrap();
        let month_ago = SystemTime::now() - Duration::from_secs(30 * 86_400);
        for dir in ["sessions", "sessions/2026", "sessions/2026/12"] {
            std::fs::File::open(root.join(dir)).unwrap().set_modified(month_ago).unwrap();
        }
        let mut ctx = test_context(cwd);
        ctx.home = Some(root.clone());
        let mut reader = CodexReader::new(ctx);
        let (_, signals) = reader.poll();
        assert!(signals.iter().any(|s| matches!(s, Signal::SourcePath(p) if *p == file)), "{signals:?}");
        assert!(signals.iter().any(|s| matches!(s, Signal::SessionId(id) if id == "01a28993-eac5-73e2-b7db-530e2eadd7a7")), "{signals:?}");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_usage_limit_error_is_a_limit_not_a_failure() {
        let (mut ops, mut signals) = (Vec::new(), Vec::new());
        let line = r#"{"type":"event_msg","payload":{"type":"error","message":"You've hit your usage limit. Try again in 3 hours.","codex_error_info":"usage_limit_exceeded"}}"#;
        parse_line(line, None, &mut ops, &mut signals);
        assert!(matches!(signals.as_slice(), [Signal::TurnEnded, Signal::UsageLimit(l)] if l.resets_at.is_some()));
        let mut signals = Vec::new();
        parse_line(r#"{"type":"event_msg","payload":{"type":"error","message":"stream disconnected"}}"#, None, &mut ops, &mut signals);
        assert!(matches!(signals.as_slice(), [Signal::TurnFailed(_)]));
    }
}
