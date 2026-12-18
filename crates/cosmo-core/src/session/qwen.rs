//! Qwen Code: chat from its chat recording while it runs interactively.
//!
//! Qwen Code (a Gemini CLI fork) records each session in
//! `~/.qwen/projects/<project>/chats/<session id>.jsonl`, one record per
//! line: `uuid`, `sessionId`, `timestamp`, `type` (`user`, `assistant`,
//! `tool_result`, `system`), `cwd`, and `message`, a Gemini `Content`
//! (`role`, `parts`: `text` — `thought: true` for reasoning —,
//! `functionCall` `{id, name, args}`, `functionResponse` `{id, name,
//! response}`); a `tool_result` also carries `toolCallResult` (`callId`,
//! `status`, `resultDisplay`, `error`). Every record names its folder, so
//! the run's file is the newest one whose records name the run's folder.
//! The session id resumes it (`qwen --resume <id>`). Approvals come from the
//! terminal, like Gemini's.

use super::follow::{JsonlReader, Layout, first_str, fresh_dir, fresh_files, head_json, json_args, push_tool};
use super::{ChatItem, ChatOp, ReaderContext, Signal, result_text};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// `~/.qwen/projects`.
pub fn projects_dir() -> PathBuf {
    crate::home::dir_or_default().join(".qwen").join("projects")
}

pub fn reader(ctx: ReaderContext) -> JsonlReader<Qwen> {
    JsonlReader::new(ctx, Qwen { root: projects_dir() })
}

pub struct Qwen {
    pub root: PathBuf,
}

impl Layout for Qwen {
    fn recent(&self, since: SystemTime) -> Vec<PathBuf> {
        // A new chat goes into `<project>/chats`: that folder's time moves,
        // the project's own does not.
        let chats = std::fs::read_dir(&self.root).into_iter().flatten().flatten().map(|e| e.path().join("chats"));
        chats.filter(|c| fresh_dir(c, since)).flat_map(|c| fresh_files(&c, since, |n| n.ends_with(".jsonl"))).collect()
    }

    fn by_id(&self, session: &str) -> Option<PathBuf> {
        let name = format!("{session}.jsonl");
        std::fs::read_dir(&self.root).ok()?.flatten().map(|p| p.path().join("chats").join(&name)).find(|p| p.is_file())
    }

    fn meta(&mut self, file: &Path) -> (Option<String>, Option<String>) {
        let head = head_json(file, 5);
        let id = head.iter().find_map(|v| first_str(v, &["sessionId"]).map(str::to_string)).or_else(|| file.file_stem().map(|s| s.to_string_lossy().into_owned()));
        let cwd = head.iter().find_map(|v| first_str(v, &["cwd"]).map(str::to_string));
        (id, cwd)
    }

    fn line(&mut self, line: &str, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>) {
        parse_line(line, ops, signals);
    }
}

/// Chat changes from one record.
pub fn parse_line(line: &str, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>) {
    let Ok(v) = serde_json::from_str::<Value>(line) else { return };
    let uuid = v["uuid"].as_str().unwrap_or_default();
    let key = |i: usize, part: &str| (!uuid.is_empty()).then(|| format!("q:{uuid}:{i}:{part}"));
    let parts = v["message"]["parts"].as_array().map(Vec::as_slice).unwrap_or_default();
    match v["type"].as_str() {
        Some("user") => {
            // Slash commands and their output are not chat.
            if v["subtype"].is_string() {
                return;
            }
            let text: String = parts.iter().filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("");
            if !text.trim().is_empty() {
                ops.push(ChatOp::UserSeen { key: key(0, "u"), text: text.trim().to_string() });
                signals.push(Signal::TurnStarted);
            }
        }
        Some("assistant") => {
            for (i, p) in parts.iter().enumerate() {
                if let Some(call) = p.get("functionCall") {
                    let name = call["name"].as_str().unwrap_or("tool");
                    let id = call["id"].as_str().map(str::to_string).unwrap_or_else(|| format!("{uuid}-{i}"));
                    push_tool(&id, name, &json_args(&call["args"]), ops);
                } else if let Some(t) = p["text"].as_str().filter(|t| !t.trim().is_empty()) {
                    let item = if p["thought"].as_bool() == Some(true) {
                        ChatItem::Thinking { text: t.trim().to_string() }
                    } else {
                        ChatItem::AgentText { text: t.trim().to_string() }
                    };
                    ops.push(ChatOp::Upsert(key(i, "t"), item));
                }
            }
        }
        Some("tool_result") => {
            let r = &v["toolCallResult"];
            let response = parts.iter().find_map(|p| p.get("functionResponse"));
            let Some(id) = first_str(r, &["callId"]).or_else(|| response.and_then(|f| f["id"].as_str())) else { return };
            let ok = !matches!(r["status"].as_str(), Some("error" | "cancelled")) && r["error"].is_null();
            let output = match &r["resultDisplay"] {
                Value::String(s) => s.clone(),
                d if d["fileDiff"].is_string() => d["fileDiff"].as_str().unwrap_or_default().to_string(),
                _ => response.map(|f| result_text(&f["response"])).unwrap_or_default(),
            };
            ops.push(ChatOp::ToolResult { id: id.to_string(), output, ok });
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::{Chat, SourceReader, ToolStatus};

    #[test]
    fn records_become_chat_for_the_run_folder() {
        let root = std::env::temp_dir().join(format!("cosmo-qwen-{}", crate::session::new_uuid()));
        let cwd = root.join("work");
        let rec = |v: serde_json::Value| v.to_string();
        let lines = [
            rec(serde_json::json!({"uuid": "u1", "sessionId": "s1", "type": "user", "cwd": cwd, "message": {"role": "user", "parts": [{"text": "fix it"}]}})),
            rec(serde_json::json!({"uuid": "a1", "sessionId": "s1", "type": "assistant", "cwd": cwd, "message": {"role": "model", "parts": [
                {"text": "Looking", "thought": true},
                {"text": "On it."},
                {"functionCall": {"id": "c1", "name": "edit", "args": {"file_path": "a.rs", "old_string": "x", "new_string": "y"}}}
            ]}})),
            rec(serde_json::json!({"uuid": "r1", "sessionId": "s1", "type": "tool_result", "cwd": cwd, "message": {"role": "user", "parts": [{"functionResponse": {"id": "c1", "name": "edit", "response": {"output": "ok"}}}]}, "toolCallResult": {"callId": "c1", "status": "success", "resultDisplay": "Edited a.rs"}})),
        ];
        let chats = root.join("p").join("chats");
        std::fs::create_dir_all(&chats).unwrap();
        std::fs::write(chats.join("s1.jsonl"), lines.join("\n") + "\n").unwrap();
        // A project used before: its own folder's time is old, a new chat
        // changes only `chats`.
        #[cfg(unix)]
        std::fs::File::open(root.join("p")).unwrap().set_modified(SystemTime::now() - std::time::Duration::from_secs(30 * 86_400)).unwrap();
        // Another folder's session is not taken.
        let other = root.join("q").join("chats");
        std::fs::create_dir_all(&other).unwrap();
        std::fs::write(other.join("s2.jsonl"), rec(serde_json::json!({"uuid": "x", "sessionId": "s2", "type": "user", "cwd": root.join("else")})) + "\n").unwrap();
        let ctx = ReaderContext {
            cwd,
            started: crate::session::now_ms() / 1000 - 5,
            session: None,
            source: None,
            offset: 0,
            hooks: None,
            claimed: Default::default(),
            home: None,
        };
        let mut r = JsonlReader::new(ctx, Qwen { root: root.clone() });
        let (ops, signals) = r.poll();
        assert!(signals.contains(&Signal::SessionId("s1".into())), "{signals:?}");
        let mut chat = Chat::new();
        chat.apply(ops);
        let e = chat.entries();
        assert!(matches!(&e[0].item, ChatItem::UserMessage { text } if text == "fix it"), "{e:?}");
        assert!(matches!(&e[1].item, ChatItem::Thinking { .. }));
        assert!(matches!(&e[2].item, ChatItem::AgentText { text } if text == "On it."));
        assert!(matches!(&e[3].item, ChatItem::ToolCall { status: ToolStatus::Ok, output: Some(o), .. } if o == "Edited a.rs"));
        assert!(matches!(&e[4].item, ChatItem::Diff { file, .. } if file == "a.rs"));
        std::fs::remove_dir_all(root).ok();
    }
}
