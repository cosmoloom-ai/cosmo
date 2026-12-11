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

use super::{ChatItem, ChatOp, ContextUsage, ReaderContext, Signal, SourceReader, ToolStatus, diff, read_new_lines, summarize_input, tool_key};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// `$CODEX_HOME/sessions` (default `~/.codex/sessions`).
pub fn sessions_dir() -> PathBuf {
    std::env::var_os("CODEX_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".codex"))
        .join("sessions")
}

/// Rollout files under `root` modified after `since` (directories older
/// than that are not entered: the tree is date-sorted and can be large).
fn recent_rollouts(root: &Path, since: SystemTime, depth: usize, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(root) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(meta) = e.metadata() else { continue };
        let fresh = meta.modified().map(|m| m + Duration::from_secs(86_400) >= since).unwrap_or(true);
        if meta.is_dir() {
            if depth < 4 && fresh {
                recent_rollouts(&p, since, depth + 1, out);
            }
        } else if p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("rollout-"))
            && p.extension().is_some_and(|x| x == "jsonl")
            && meta.modified().map(|m| m >= since).unwrap_or(false)
        {
            out.push(p);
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

pub struct CodexReader {
    ctx: ReaderContext,
    file: Option<PathBuf>,
    offset: u64,
    session: Option<String>,
    last_scan: Option<std::time::Instant>,
}

impl CodexReader {
    pub fn new(ctx: ReaderContext) -> Self {
        let (file, offset) = (ctx.source.clone(), ctx.offset);
        let session = ctx.session.clone();
        Self { ctx, file, offset, session, last_scan: None }
    }

    fn discover(&mut self) -> Option<PathBuf> {
        if self.last_scan.is_some_and(|t| t.elapsed() < Duration::from_secs(1)) {
            return None;
        }
        self.last_scan = Some(std::time::Instant::now());
        let root = self.ctx.home.as_ref().map(|h| h.join("sessions")).unwrap_or_else(sessions_dir);
        if let Some(id) = &self.session {
            return find_by_id(&root, id, 0);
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
            if let Ok(mut c) = self.ctx.claimed.lock() {
                c.insert(f.clone());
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
            let (lines, next) = read_new_lines(f, self.offset);
            self.offset = next;
            for l in lines {
                parse_line(&l, &mut ops, &mut signals);
            }
        }
        (ops, signals)
    }

    fn position(&self) -> (Option<PathBuf>, u64) {
        (self.file.clone(), self.offset)
    }
}

/// Instructions and environment Codex adds as user messages.
fn is_context(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("<environment_context>") || t.starts_with("<user_instructions>") || t.starts_with("# AGENTS.md")
}

/// Chat changes from one rollout line.
pub fn parse_line(line: &str, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>) {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return };
    let p = &v["payload"];
    match (v["type"].as_str(), p["type"].as_str()) {
        (Some("event_msg"), Some("user_message")) => {
            let text = p["message"].as_str().unwrap_or_default();
            if !is_context(text) {
                ops.push(ChatOp::UserSeen { key: None, text: text.to_string() });
                signals.push(Signal::TurnStarted);
            }
        }
        (Some("event_msg"), Some("agent_message")) => {
            let text = p["message"].as_str().unwrap_or_default().trim();
            if !text.is_empty() {
                ops.push(ChatOp::Upsert(None, ChatItem::AgentText { text: text.to_string() }));
            }
        }
        (Some("event_msg"), Some("agent_reasoning")) => {
            let text = p["text"].as_str().unwrap_or_default().trim();
            if !text.is_empty() {
                ops.push(ChatOp::Upsert(None, ChatItem::Thinking { text: text.to_string() }));
            }
        }
        (Some("event_msg"), Some("task_complete")) => signals.push(Signal::TurnEnded),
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
            ops.push(ChatOp::Upsert(None, ChatItem::Status { text: "Interrupted".into() }));
            signals.push(Signal::TurnEnded);
        }
        (Some("event_msg"), Some("error")) => {
            let text = p["message"].as_str().unwrap_or("Codex reported an error").to_string();
            ops.push(ChatOp::Upsert(None, ChatItem::Error { text: text.clone() }));
            signals.push(Signal::TurnFailed(text));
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
            parse_line(l, &mut ops, &mut sig);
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
}
