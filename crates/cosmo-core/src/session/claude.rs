//! Claude Code: chat from its transcript, status and permission requests
//! from hooks, both while it runs interactively in the PTY.
//!
//! Cosmo starts Claude with `--session-id <uuid>` (so the transcript path
//! is known before the first hook) and `--settings <run>.claude.json`, a
//! per-run settings file that:
//! - registers `cosmo hook claude` for SessionStart, UserPromptSubmit,
//!   Pre/PostToolUse(Failure), PermissionRequest, Notification, Stop and
//!   StopFailure (the user's own settings and hooks still apply; nothing is
//!   written to them);
//! - allows `Bash(cosmo:*)`, so the Cosmo protocol works in every
//!   permission mode, and adds the workspace's `.cosmo` folder (briefs,
//!   memory) as an additional directory.
//!
//! The hook appends each event to `.cosmo/runs/<run>.hooks.jsonl`. For a
//! PermissionRequest it holds Claude for up to `permission_hold_secs`,
//! waiting for Allow once / Deny from the chat or the Inbox
//! (`.cosmo/bus/<run>.decisions/<id>`); without an answer it lets Claude show
//! its own dialog (and records that it let go).
//!
//! Transcript records (`~/.claude/projects/<encoded cwd>/<session>.jsonl`):
//! `user` (string or blocks: text, tool_result), `assistant` (blocks: text,
//! thinking, tool_use); `isSidechain` (subagents) and `isMeta` lines are
//! skipped. Every item is keyed by the record's `uuid`, so reading a resumed
//! transcript again never duplicates the chat.

use super::{ChatItem, ChatOp, ContextUsage, PermissionState, ReaderContext, Signal, SourceReader, ToolStatus, clip, diff, read_new_lines, result_text, summarize_input, tool_key};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Claude's config folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`).
pub fn config_dir() -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| dirs::home_dir().unwrap_or_default().join(".claude"))
}

/// Claude's project bucket name: every non-alphanumeric character becomes `-`.
pub fn encode_project(cwd: &Path) -> String {
    let s = cwd.to_string_lossy().trim_start_matches(r"\\?\").replace('\\', "/");
    let s = if s.len() > 1 && !s.ends_with(":/") { s.trim_end_matches('/').to_string() } else { s };
    s.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// Where Claude writes the transcript of `session` started in `cwd`.
pub fn transcript_path(cwd: &Path, session: &str) -> PathBuf {
    transcript_path_in(&config_dir(), cwd, session)
}

/// [`transcript_path`] under the config folder `home` (an account's).
pub fn transcript_path_in(home: &Path, cwd: &Path, session: &str) -> PathBuf {
    home.join("projects").join(encode_project(cwd)).join(format!("{session}.jsonl"))
}

/// Hook events Cosmo listens to.
pub const HOOK_EVENTS: &[&str] = &[
    "SessionStart",
    "UserPromptSubmit",
    "PreToolUse",
    "PostToolUse",
    "PostToolUseFailure",
    "PermissionRequest",
    "Notification",
    "Stop",
    "StopFailure",
];

/// The hook command line: the `cosmo` executable (forward slashes, quoted
/// when needed, so Git Bash, cmd and sh all run it) and `hook claude`.
pub fn hook_command(cosmo_exe: &Path) -> String {
    let exe = cosmo_exe.to_string_lossy().replace('\\', "/");
    let exe = if exe.contains(' ') { format!("\"{exe}\"") } else { exe };
    format!("{exe} hook claude")
}

/// The per-run settings file Claude gets with `--settings`.
pub fn settings(cosmo_exe: &Path, hold_secs: u32, extra_dirs: &[PathBuf]) -> Value {
    let command = hook_command(cosmo_exe);
    let mut hooks = serde_json::Map::new();
    for ev in HOOK_EVENTS {
        let mut hook = json!({ "type": "command", "command": command });
        // The permission hook may wait for the user; the others return at once.
        hook["timeout"] = json!(if *ev == "PermissionRequest" { hold_secs as u64 + 30 } else { 30 });
        let mut entry = json!({ "hooks": [hook] });
        if matches!(*ev, "PreToolUse" | "PostToolUse" | "PostToolUseFailure" | "PermissionRequest") {
            entry["matcher"] = json!("*");
        }
        hooks.insert(ev.to_string(), json!([entry]));
    }
    let dirs: Vec<String> = extra_dirs.iter().map(|d| d.to_string_lossy().replace('\\', "/")).collect();
    json!({
        "permissions": {
            "allow": ["Bash(cosmo:*)"],
            "additionalDirectories": dirs,
        },
        "hooks": hooks,
    })
}

/// What the PermissionRequest hook prints for a decision (`None` = let
/// Claude ask in its own dialog).
pub fn permission_reply(decision: Option<bool>) -> String {
    match decision {
        None => "{}".into(),
        Some(true) => json!({"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}).to_string(),
        Some(false) => json!({"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {
            "behavior": "deny", "message": "The user denied this in Cosmo. Do not retry it; choose another way or ask."
        }}})
        .to_string(),
    }
}

/// A hook payload trimmed for the event log (tool responses can be huge;
/// the transcript has them).
pub fn trim_payload(mut v: Value) -> Value {
    if let Some(o) = v.as_object_mut() {
        o.remove("tool_response");
        if let Some(input) = o.get_mut("tool_input") {
            let text = input.to_string();
            if text.len() > 8000 {
                *input = json!({ "summary": clip(&text, 8000) });
            }
        }
    }
    v
}

/// Follows the hook log and the transcript of one Claude session.
pub struct ClaudeReader {
    hooks: Option<PathBuf>,
    hooks_offset: u64,
    transcript: Option<PathBuf>,
    offset: u64,
    session: Option<String>,
    cwd: PathBuf,
    /// The run's config folder (its account's, else the default).
    home: PathBuf,
}

impl ClaudeReader {
    pub fn new(ctx: ReaderContext) -> Self {
        let hooks_offset = ctx.hooks.as_ref().and_then(|h| std::fs::metadata(h).ok()).map(|m| m.len()).unwrap_or(0);
        let home = ctx.home.clone().unwrap_or_else(config_dir);
        let transcript = ctx.source.clone().or_else(|| ctx.session.as_ref().map(|s| transcript_path_in(&home, &ctx.cwd, s)));
        let offset = if ctx.source.is_some() { ctx.offset } else { 0 };
        Self { hooks: ctx.hooks, hooks_offset, transcript, offset, session: ctx.session, cwd: ctx.cwd, home }
    }

    fn poll_hooks(&mut self, signals: &mut Vec<Signal>) {
        let Some(path) = &self.hooks else { return };
        let (lines, next) = read_new_lines(path, self.hooks_offset);
        self.hooks_offset = next;
        for line in lines {
            let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(sid) = v["session_id"].as_str().filter(|s| !s.is_empty())
                && self.session.as_deref() != Some(sid)
            {
                self.session = Some(sid.to_string());
                signals.push(Signal::SessionId(sid.to_string()));
            }
            if let Some(tp) = v["transcript_path"].as_str().filter(|s| !s.is_empty()) {
                let tp = PathBuf::from(tp);
                if self.transcript.as_ref() != Some(&tp) {
                    self.transcript = Some(tp.clone());
                    self.offset = 0;
                    signals.push(Signal::SourcePath(tp));
                }
            }
            signals.extend(hook_signal(&v));
        }
    }
}

/// The signal one hook event carries.
pub fn hook_signal(v: &Value) -> Option<Signal> {
    let event = v["hook_event_name"].as_str().unwrap_or_default();
    match event {
        // Claude passed its own start-up screens (folder trust, sign-in).
        "SessionStart" => Some(Signal::Ready),
        "UserPromptSubmit" => Some(Signal::TurnStarted),
        "PostToolUse" | "PostToolUseFailure" => Some(Signal::ToolFinished(v["tool_name"].as_str().unwrap_or_default().to_string())),
        "Stop" => Some(Signal::TurnEnded),
        "StopFailure" => Some(Signal::TurnFailed(
            v["error"].as_str().or_else(|| v["message"].as_str()).unwrap_or("Claude stopped with an error").to_string(),
        )),
        "PermissionRequest" => {
            let request = v["cosmo_request"].as_str()?.to_string();
            let tool = v["tool_name"].as_str().unwrap_or("tool").to_string();
            let input = &v["tool_input"];
            let mut detail = summarize_input(&tool, input);
            if let Some(desc) = input["description"].as_str().filter(|d| !d.is_empty() && !detail.contains(d)) {
                detail = format!("{desc}\n{detail}");
            }
            Some(Signal::PermissionAsked { request, tool, detail, held: v["cosmo_held"].as_bool().unwrap_or(false) })
        }
        "CosmoPermissionReleased" => Some(Signal::PermissionReleased { request: v["cosmo_request"].as_str()?.to_string() }),
        _ => None,
    }
}

impl SourceReader for ClaudeReader {
    fn poll(&mut self) -> (Vec<ChatOp>, Vec<Signal>) {
        let mut signals = Vec::new();
        self.poll_hooks(&mut signals);
        if self.transcript.is_none()
            && let Some(s) = &self.session
        {
            self.transcript = Some(transcript_path_in(&self.home, &self.cwd, s));
        }
        let mut ops = Vec::new();
        if let Some(path) = &self.transcript {
            let (lines, next) = read_new_lines(path, self.offset);
            self.offset = next;
            let now = crate::model::now();
            for line in lines {
                parse_line(&line, &mut ops);
                // A limit that still holds (not one read back from an old transcript).
                if let Some(limit) = super::limits::claude_limit_record(&line, now)
                    && match limit.resets_at {
                        Some(at) => at > now,
                        None => serde_json::from_str::<Value>(&line).ok().and_then(|v| super::limits::record_time(&v)).is_some_and(|t| t >= now - 600),
                    }
                {
                    signals.push(Signal::UsageLimit(limit));
                }
            }
        }
        (ops, signals)
    }

    fn position(&self) -> (Option<PathBuf>, u64) {
        (self.transcript.clone(), self.offset)
    }
}

/// Chat changes from one transcript line.
pub fn parse_line(line: &str, ops: &mut Vec<ChatOp>) {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return };
    if v["isSidechain"].as_bool() == Some(true) || v["isMeta"].as_bool() == Some(true) {
        return;
    }
    let uuid = v["uuid"].as_str().unwrap_or_default();
    let key = |i: usize, part: &str| (!uuid.is_empty()).then(|| format!("c:{uuid}:{i}:{part}"));
    let content = &v["message"]["content"];
    if let Some(u) = usage_of(&v) {
        ops.push(ChatOp::Usage(u));
    }
    match v["type"].as_str() {
        Some("ai-title") => {
            if let Some(t) = v["aiTitle"].as_str() {
                ops.push(ChatOp::Title { text: t.to_string(), custom: false });
            }
        }
        Some("custom-title") => {
            if let Some(t) = v["customTitle"].as_str().or(v["title"].as_str()) {
                ops.push(ChatOp::Title { text: t.to_string(), custom: true });
            }
        }
        Some("user") => {
            if let Some(text) = content.as_str() {
                push_user_text(text, key(0, "u"), ops);
                return;
            }
            for (i, block) in content.as_array().into_iter().flatten().enumerate() {
                match block["type"].as_str() {
                    Some("text") => push_user_text(block["text"].as_str().unwrap_or_default(), key(i, "u"), ops),
                    Some("tool_result") => {
                        let id = block["tool_use_id"].as_str().unwrap_or_default().to_string();
                        let ok = block["is_error"].as_bool() != Some(true);
                        ops.push(ChatOp::ToolResult { id, output: result_text(&block["content"]), ok });
                    }
                    _ => {}
                }
            }
        }
        Some("assistant") => {
            for (i, block) in content.as_array().into_iter().flatten().enumerate() {
                match block["type"].as_str() {
                    Some("text") => {
                        let text = block["text"].as_str().unwrap_or_default().trim();
                        if !text.is_empty() && text != "(no content)" {
                            ops.push(ChatOp::Upsert(key(i, "t"), ChatItem::AgentText { text: text.to_string() }));
                        }
                    }
                    Some("thinking") => {
                        let text = block["thinking"].as_str().unwrap_or_default().trim();
                        if !text.is_empty() {
                            ops.push(ChatOp::Upsert(key(i, "th"), ChatItem::Thinking { text: text.to_string() }));
                        }
                    }
                    Some("tool_use") => push_tool_use(block, ops),
                    _ => {}
                }
            }
        }
        _ => {}
    }
}

/// The context use an assistant record reports (`message.usage`): what its
/// request sent (fresh, cached, newly cached input) and what it answered.
pub fn usage_of(v: &Value) -> Option<ContextUsage> {
    if v["type"] != "assistant" {
        return None;
    }
    let m = &v["message"];
    let u = &m["usage"];
    let n = |k: &str| u[k].as_u64().unwrap_or(0);
    let usage = ContextUsage {
        model: m["model"].as_str().unwrap_or_default().to_string(),
        input: n("input_tokens"),
        cache_read: n("cache_read_input_tokens"),
        cache_write: n("cache_creation_input_tokens"),
        output: n("output_tokens"),
        window: 0,
    };
    // Synthetic replies (errors, limits) carry no real usage.
    (usage.used() > 0 && !usage.model.starts_with('<')).then_some(usage)
}

fn push_user_text(text: &str, key: Option<String>, ops: &mut Vec<ChatOp>) {
    let t = text.trim();
    // Slash commands and their output, and Claude's own notes, are not chat.
    if t.is_empty() || t.starts_with("<command-") || t.starts_with("<local-command-") || t.starts_with("Caveat:") {
        return;
    }
    if t.starts_with("[Request interrupted") {
        ops.push(ChatOp::Upsert(key, ChatItem::Status { text: "Interrupted".into() }));
        return;
    }
    ops.push(ChatOp::UserSeen { key, text: t.to_string() });
}

fn push_tool_use(block: &Value, ops: &mut Vec<ChatOp>) {
    let id = block["id"].as_str().unwrap_or_default().to_string();
    let name = block["name"].as_str().unwrap_or("tool").to_string();
    let input = &block["input"];
    // A todo list is shown as the plan it is, not as a tool call.
    if let Some(steps) = super::plan_steps(&name, input) {
        ops.push(ChatOp::Upsert(Some(format!("plan:{id}")), ChatItem::Plan { steps }));
        return;
    }
    ops.push(ChatOp::Upsert(
        Some(tool_key(&id)),
        ChatItem::ToolCall { id: id.clone(), name: name.clone(), input: summarize_input(&name, input), output: None, status: ToolStatus::Running },
    ));
    let file = input["file_path"].as_str().or_else(|| input["notebook_path"].as_str()).unwrap_or_default().to_string();
    let hunks = match name.as_str() {
        "Edit" => diff::hunks(input["old_string"].as_str().unwrap_or_default(), input["new_string"].as_str().unwrap_or_default()),
        "MultiEdit" => input["edits"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|e| diff::hunks(e["old_string"].as_str().unwrap_or_default(), e["new_string"].as_str().unwrap_or_default()))
            .collect(),
        "Write" => diff::added(input["content"].as_str().unwrap_or_default()),
        _ => return,
    };
    if !hunks.is_empty() {
        ops.push(ChatOp::Upsert(Some(format!("diff:{id}")), ChatItem::Diff { file, hunks }));
    }
}

/// A pending permission card for a hook request.
pub fn permission_item(request: &str, tool: &str, detail: &str) -> ChatItem {
    ChatItem::PermissionRequest { id: request.into(), tool: tool.into(), detail: detail.into(), state: PermissionState::Pending }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::Chat;

    #[test]
    fn project_buckets_match_claude() {
        assert_eq!(encode_project(Path::new(r"C:\Users\me\my app")), "C--Users-me-my-app");
        assert_eq!(encode_project(Path::new("/home/me/x.y/")), "-home-me-x-y");
    }

    #[test]
    fn transcript_lines_become_chat() {
        let lines = [
            r#"{"type":"user","uuid":"u1","message":{"role":"user","content":"Read the Cosmo task brief at /b.md and follow it."}}"#,
            r#"{"type":"assistant","uuid":"a1","message":{"content":[{"type":"thinking","thinking":"Let me look."},{"type":"text","text":"I'll **edit** it."}]}}"#,
            r#"{"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"t1","name":"Edit","input":{"file_path":"src/a.rs","old_string":"x\ny","new_string":"x\nz"}}]}}"#,
            r#"{"type":"user","uuid":"u2","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok","is_error":false}]}}"#,
            r#"{"type":"user","uuid":"u3","isMeta":true,"message":{"content":"Caveat"}}"#,
            r#"{"type":"assistant","uuid":"s1","isSidechain":true,"message":{"content":[{"type":"text","text":"subagent"}]}}"#,
            r#"{"type":"user","uuid":"u4","message":{"content":[{"type":"text","text":"<command-name>/clear</command-name>"}]}}"#,
        ];
        let mut ops = Vec::new();
        for l in lines {
            parse_line(l, &mut ops);
        }
        let mut chat = Chat::new();
        chat.user_message("Fix the bug");
        chat.expect_echo("Read the Cosmo task brief at /b.md and follow it.");
        chat.apply(ops.clone());
        let kinds: Vec<&str> = chat
            .entries()
            .iter()
            .map(|e| match &e.item {
                ChatItem::UserMessage { .. } => "user",
                ChatItem::Thinking { .. } => "thinking",
                ChatItem::AgentText { .. } => "text",
                ChatItem::ToolCall { status: ToolStatus::Ok, .. } => "tool-ok",
                ChatItem::Diff { .. } => "diff",
                _ => "other",
            })
            .collect();
        assert_eq!(kinds, ["user", "thinking", "text", "tool-ok", "diff"]);
        // Reading the same transcript again (a resume) changes nothing.
        chat.apply(ops);
        assert_eq!(chat.entries().len(), 5);
    }

    #[test]
    fn todos_usage_and_titles_are_read() {
        let lines = [
            r#"{"type":"assistant","uuid":"a1","message":{"model":"claude-opus-4-5","usage":{"input_tokens":3,"cache_read_input_tokens":40000,"cache_creation_input_tokens":2000,"output_tokens":100},"content":[{"type":"tool_use","id":"t9","name":"TodoWrite","input":{"todos":[{"content":"Read","status":"completed"},{"content":"Fix","status":"in_progress"}]}}]}}"#,
            r#"{"type":"ai-title","aiTitle":"Fix the login flow","sessionId":"s"}"#,
            r#"{"type":"custom-title","customTitle":"Login","sessionId":"s"}"#,
            r#"{"type":"ai-title","aiTitle":"Later agent title","sessionId":"s"}"#,
        ];
        let mut ops = Vec::new();
        for l in lines {
            parse_line(l, &mut ops);
        }
        let mut chat = Chat::new();
        chat.apply(ops);
        assert_eq!(chat.entries().len(), 1, "the todo list is a plan, not a tool card");
        assert!(matches!(&chat.entries()[0].item, ChatItem::Plan { steps } if steps.len() == 2));
        assert_eq!(chat.usage().map(|u| u.used()), Some(42_103));
        assert_eq!(chat.agent_title(), Some(("Login", true)), "the user's name stays");
    }

    #[test]
    fn hooks_give_session_and_permission() {
        let v: Value = serde_json::from_str(
            r#"{"hook_event_name":"PermissionRequest","session_id":"s","tool_name":"Bash","tool_input":{"command":"rm -rf build","description":"Clean"},"cosmo_request":"perm-1","cosmo_held":true}"#,
        )
        .unwrap();
        match hook_signal(&v) {
            Some(Signal::PermissionAsked { request, tool, detail, held }) => {
                assert_eq!((request.as_str(), tool.as_str(), held), ("perm-1", "Bash", true));
                assert!(detail.contains("rm -rf build") && detail.contains("Clean"));
            }
            other => panic!("{other:?}"),
        }
        let s = settings(Path::new(r"C:\Program Files\Cosmo\cosmo.exe"), 90, &[PathBuf::from("/w/.cosmo")]);
        assert_eq!(s["hooks"]["PermissionRequest"][0]["hooks"][0]["timeout"], 120);
        assert_eq!(s["hooks"]["Stop"][0]["hooks"][0]["command"], "\"C:/Program Files/Cosmo/cosmo.exe\" hook claude");
        assert_eq!(s["permissions"]["allow"][0], "Bash(cosmo:*)");
        assert!(permission_reply(Some(true)).contains("\"allow\""));
        assert_eq!(permission_reply(None), "{}");
    }
}
