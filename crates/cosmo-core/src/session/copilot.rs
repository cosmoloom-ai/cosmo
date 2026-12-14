//! GitHub Copilot CLI: the chat of a running session, read from its event
//! log.
//!
//! Copilot keeps its state in `$COPILOT_HOME` (default `~/.copilot`); each
//! session is a folder `session-state/<session id>/` with an
//! `events.jsonl`. Every line is one event with a `type`, an `id` and a
//! `data` object. The `session.start` event records the working folder;
//! user and assistant messages, tool completions and session errors make
//! up the chat. Events from sub-agents carry an `agentId` (or a
//! `parentToolCallId`) and are left out, as are prompts the agent wrote
//! itself (`source` `agent-…`). `copilot --resume=<id>` resumes a session.

use super::follow::{JsonlReader, Layout, head_json};
use super::transcripts::Emit;
use super::{ChatOp, ReaderContext, Signal, result_text};
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

const EVENTS: &str = "events.jsonl";

pub fn reader(ctx: ReaderContext) -> JsonlReader<Copilot> {
    let base = ctx.home.clone().or_else(|| std::env::var_os("COPILOT_HOME").filter(|v| !v.is_empty()).map(PathBuf::from)).unwrap_or_else(|| crate::home::dir_or_default().join(".copilot"));
    JsonlReader::new(ctx, Copilot { sessions: base.join("session-state") })
}

pub struct Copilot {
    sessions: PathBuf,
}

impl Layout for Copilot {
    fn recent(&self, since: SystemTime) -> Vec<PathBuf> {
        let changed = |p: &PathBuf| std::fs::metadata(p).and_then(|m| m.modified()).is_ok_and(|t| t >= since);
        super::follow::fresh_dirs(&self.sessions, since).into_iter().map(|d| d.join(EVENTS)).filter(changed).collect()
    }

    fn by_id(&self, session: &str) -> Option<PathBuf> {
        let file = self.sessions.join(session).join(EVENTS);
        file.is_file().then_some(file)
    }

    fn meta(&mut self, file: &Path) -> (Option<String>, Option<String>) {
        let id = file.parent().and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned());
        let folder = head_json(file, 20).into_iter().find(|e| e["type"] == "session.start").and_then(|e| {
            let context = &e["data"]["context"];
            ["cwd", "gitRoot"].iter().find_map(|k| context[*k].as_str().filter(|s| !s.trim().is_empty()).map(str::to_string))
        });
        (id, folder)
    }

    fn line(&mut self, line: &str, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>) {
        if let Ok(event) = serde_json::from_str::<Event>(line) {
            event.emit(&mut Emit { ops, signals });
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Event {
    #[serde(rename = "type")]
    kind: String,
    id: Option<String>,
    #[serde(rename = "agentId")]
    agent_id: Option<String>,
    data: Data,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Data {
    content: Option<String>,
    source: Option<String>,
    reasoning_text: Option<String>,
    tool_requests: Option<Vec<ToolRequest>>,
    tool_call_id: Option<String>,
    parent_tool_call_id: Option<String>,
    success: Option<bool>,
    result: Value,
    error: Value,
    message: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct ToolRequest {
    tool_call_id: Option<String>,
    name: Option<String>,
    arguments: Value,
}

fn present(s: &Option<String>) -> Option<&str> {
    s.as_deref().filter(|s| !s.trim().is_empty())
}

impl Event {
    fn emit(&self, out: &mut Emit) {
        let d = &self.data;
        if present(&self.agent_id).is_some() || present(&d.parent_tool_call_id).is_some() {
            return; // a sub-agent's own run
        }
        let key = |part: &str| self.id.as_deref().filter(|i| !i.is_empty()).map(|i| format!("cp:{i}:{part}"));
        match self.kind.as_str() {
            "user.message" if !d.source.as_deref().is_some_and(|s| s.starts_with("agent-")) => out.prompt(key("u"), d.content.as_deref().unwrap_or_default()),
            "assistant.message" => {
                out.thought(key("th"), d.reasoning_text.as_deref().unwrap_or_default());
                out.reply(key("t"), d.content.as_deref().unwrap_or_default());
                let own = self.id.as_deref().unwrap_or_default();
                for request in d.tool_requests.iter().flatten() {
                    let name = request.name.as_deref().unwrap_or("tool");
                    let call = request.tool_call_id.clone().unwrap_or_else(|| format!("{own}-{name}"));
                    out.call(&call, name, &request.arguments);
                }
            }
            "tool.execution_complete" => {
                let Some(call) = present(&d.tool_call_id) else { return };
                let output = if !d.result["content"].is_null() {
                    result_text(&d.result["content"])
                } else if let Some(msg) = d.error["message"].as_str() {
                    msg.to_string()
                } else {
                    result_text(&d.result)
                };
                out.result(call, output, d.success != Some(false));
            }
            "session.error" => out.failure(key("e"), d.message.as_deref().unwrap_or_default()),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::transcripts::{test_context, test_home, write_lines};
    use crate::session::{Chat, ChatItem, SourceReader, ToolStatus};

    #[test]
    fn events_become_chat_and_the_folder_is_matched() {
        let root = test_home("copilot");
        let cwd = root.join("work");
        let lines = [
            serde_json::json!({"type": "session.start", "id": "e0", "data": {"sessionId": "s1", "context": {"cwd": cwd}}}).to_string(),
            r#"{"type":"user.message","id":"e1","data":{"content":"list files"}}"#.to_string(),
            r#"{"type":"user.message","id":"e2","data":{"content":"sub prompt","source":"agent-explore"}}"#.to_string(),
            r#"{"type":"assistant.message","id":"e3","data":{"content":"Listing.","toolRequests":[{"toolCallId":"t1","name":"bash","arguments":"{\"command\":\"ls\"}"},{"toolCallId":"t2","name":"create","arguments":{"path":"a.txt","file_text":"hi\n"}}]}}"#.to_string(),
            r#"{"type":"tool.execution_complete","id":"e4","data":{"toolCallId":"t1","success":true,"result":{"content":"a.txt"}}}"#.to_string(),
            r#"{"type":"assistant.message","id":"e5","agentId":"sub","data":{"content":"from a sub-agent"}}"#.to_string(),
            r#"{"type":"tool.execution_complete","id":"e6","data":{"toolCallId":"t9","parentToolCallId":"t1","success":true}}"#.to_string(),
        ];
        write_lines(&root.join("state").join("s1").join(EVENTS), &lines);
        let mut r = JsonlReader::new(test_context(cwd), Copilot { sessions: root.join("state") });
        let (ops, signals) = r.poll();
        assert!(signals.contains(&Signal::SessionId("s1".into())));
        let mut chat = Chat::new();
        chat.apply(ops);
        let e = chat.entries();
        assert!(matches!(&e[0].item, ChatItem::UserMessage { text } if text == "list files"), "{e:?}");
        assert!(matches!(&e[1].item, ChatItem::AgentText { text } if text == "Listing."));
        assert!(matches!(&e[2].item, ChatItem::ToolCall { input, status: ToolStatus::Ok, output: Some(o), .. } if input == "ls" && o == "a.txt"));
        assert!(matches!(&e[3].item, ChatItem::ToolCall { input, status: ToolStatus::Running, .. } if input == "a.txt"));
        assert!(matches!(&e[4].item, ChatItem::Diff { file, .. } if file == "a.txt"));
        assert_eq!(e.len(), 5);
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn failures_and_errors() {
        let mut c = Copilot { sessions: PathBuf::new() };
        let (mut ops, mut signals) = (Vec::new(), Vec::new());
        c.line(r#"{"type":"tool.execution_complete","id":"x","data":{"toolCallId":"t1","success":false,"error":{"message":"denied"}}}"#, &mut ops, &mut signals);
        c.line(r#"{"type":"session.error","id":"y","data":{"message":"rate limited"}}"#, &mut ops, &mut signals);
        assert!(matches!(&ops[0], ChatOp::ToolResult { output, ok: false, .. } if output == "denied"), "{ops:?}");
        assert!(matches!(&ops[1], ChatOp::Upsert(_, ChatItem::Error { text }) if text == "rate limited"));
    }
}
