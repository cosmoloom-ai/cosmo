//! Kimi Code: the chat of a running session, read from its wire log.
//!
//! Kimi's home is `$KIMI_CODE_HOME` (default `~/.kimi-code`). A session is
//! a folder `sessions/<workspace folder>/<session id>/`; the main agent's
//! log is `agents/<agent>/wire.jsonl`, where the agent is the one
//! `state.json` lists as the main agent (else `main`). The home's
//! `session_index.jsonl` tells which folder each session works in. The
//! person's prompts, the agent's text and reasoning parts and turn ends
//! are read; tool records are not (they stay visible in the terminal).
//! `kimi --session <id>` resumes a session.

use super::follow::{JsonlReader, Layout, fresh_dirs};
use super::transcripts::{Emit, FolderIndex};
use super::{ChatOp, ReaderContext, Signal};
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub fn reader(ctx: ReaderContext) -> JsonlReader<Kimi> {
    let home = ctx.home.clone().or_else(|| std::env::var_os("KIMI_CODE_HOME").filter(|v| !v.is_empty()).map(PathBuf::from)).unwrap_or_else(|| crate::home::dir_or_default().join(".kimi-code"));
    JsonlReader::new(ctx, Kimi::at(home))
}

pub struct Kimi {
    sessions: PathBuf,
    index: FolderIndex,
}

impl Kimi {
    pub fn at(home: PathBuf) -> Kimi {
        Kimi { sessions: home.join("sessions"), index: FolderIndex::new(home.join("session_index.jsonl"), "sessionId", "workDir") }
    }
}

/// The main agent's id in a session's `state.json` (default `main`).
fn main_agent(session: &Path) -> String {
    let state: Value = std::fs::read_to_string(session.join("state.json")).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    let agents = state.get("agents").and_then(Value::as_object);
    agents.and_then(|all| all.iter().find(|(_, a)| a["type"] == "main" && a["parentAgentId"].is_null())).map_or_else(|| "main".to_string(), |(id, _)| id.clone())
}

fn wire_log(session: &Path) -> PathBuf {
    session.join("agents").join(main_agent(session)).join("wire.jsonl")
}

impl Layout for Kimi {
    fn recent(&self, since: SystemTime) -> Vec<PathBuf> {
        let changed = |p: &PathBuf| std::fs::metadata(p).and_then(|m| m.modified()).is_ok_and(|t| t >= since);
        fresh_dirs(&self.sessions, since).iter().flat_map(|workspace| fresh_dirs(workspace, since)).map(|s| wire_log(&s)).filter(changed).collect()
    }

    fn by_id(&self, session: &str) -> Option<PathBuf> {
        let workspaces = std::fs::read_dir(&self.sessions).ok()?;
        workspaces.flatten().map(|w| w.path().join(session)).filter(|s| s.is_dir()).map(|s| wire_log(&s)).find(|w| w.is_file())
    }

    fn meta(&mut self, file: &Path) -> (Option<String>, Option<String>) {
        // <session>/agents/<agent>/wire.jsonl
        let id = file.ancestors().nth(3).and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned());
        let folder = id.as_deref().and_then(|i| self.index.folder_of(i));
        (id, folder)
    }

    fn line(&mut self, line: &str, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>) {
        if let Ok(record) = serde_json::from_str::<Record>(line) {
            record.emit(&mut Emit { ops, signals });
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Record {
    #[serde(rename = "type")]
    kind: String,
    message: Value,
    event: Value,
}

impl Record {
    fn emit(&self, out: &mut Emit) {
        match self.kind.as_str() {
            "context.append_message" => {
                let m = &self.message;
                // Reminders Kimi injects have another origin.
                if m["role"] == "user" && m["origin"]["kind"] == "user" {
                    out.prompt(m["id"].as_str().map(|id| format!("k:{id}")), &typed_text(&m["content"]));
                }
            }
            "context.append_loop_event" if self.event["type"] == "content.part" => {
                let key = self.event["uuid"].as_str().map(|id| format!("k:{id}"));
                let part = &self.event["part"];
                let body = |field: &str| part[field].as_str().unwrap_or_default().to_string();
                match part["type"].as_str() {
                    Some("text") => out.reply(key, &body("text")),
                    Some("think") => out.thought(key, &body("think")),
                    _ => {}
                }
            }
            "turn.ended" => out.signal(Signal::TurnEnded),
            _ => {}
        }
    }
}

/// A message's content: plain text, or text and image parts.
fn typed_text(content: &Value) -> String {
    if let Some(s) = content.as_str() {
        return s.to_string();
    }
    let parts = content.as_array().map(Vec::as_slice).unwrap_or_default();
    let pieces: Vec<&str> = parts
        .iter()
        .filter_map(|p| match p["type"].as_str()? {
            "text" => p["text"].as_str(),
            "image_url" => Some("[image]"),
            _ => None,
        })
        .collect();
    pieces.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::transcripts::{test_context, test_home, write_lines};
    use crate::session::{Chat, ChatItem, SourceReader};

    // Records as Kimi Code 2.7.2 writes them.
    const WIRE: &[&str] = &[
        r#"{"type":"turn.prompt","agentId":"main","input":[{"type":"text","text":"Third with thinking"}],"origin":{"kind":"user"},"promptId":"msg_1","turnId":0,"trigger":"normal","time":1795740550363}"#,
        r#"{"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":"Third with thinking"}],"toolCalls":[],"id":"msg_1","origin":{"kind":"user"}},"time":1795740550363}"#,
        r#"{"type":"context.append_message","agentId":"main","message":{"role":"user","content":[{"type":"text","text":"<system-reminder>\nAuto permission mode is active.</system-reminder>"}],"toolCalls":[],"origin":{"kind":"injection","variant":"permission_mode"}},"time":1795740550371}"#,
        r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"step.begin","uuid":"s1","turnId":"0","step":1},"time":1795740550380}"#,
        r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","uuid":"p1","turnId":"0","step":1,"block":0,"part":{"type":"think","think":"pondering secretly"}},"time":1795740550390}"#,
        r#"{"type":"context.append_loop_event","agentId":"main","event":{"type":"content.part","uuid":"p2","turnId":"0","step":1,"block":1,"part":{"type":"text","text":"ECHO[1]: Third with thinking"}},"time":1795740550390}"#,
        r#"{"type":"turn.ended","agentId":"main","turnId":0,"reason":"completed","durationMs":24,"time":1795740550392}"#,
    ];

    #[test]
    fn wire_records_become_chat_and_the_index_names_the_folder() {
        let home = test_home("kimi");
        let cwd = home.join("work");
        let wire = home.join("sessions").join("wd_work_0123456789ab").join("session_abc").join("agents").join("main").join("wire.jsonl");
        write_lines(&wire, &WIRE.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        write_lines(&home.join("session_index.jsonl"), &[serde_json::json!({"sessionId": "session_abc", "workDir": cwd}).to_string()]);
        let mut r = JsonlReader::new(test_context(cwd), Kimi::at(home.clone()));
        let (ops, signals) = r.poll();
        assert!(signals.contains(&Signal::SessionId("session_abc".into())), "{signals:?}");
        assert!(signals.contains(&Signal::TurnEnded));
        let mut chat = Chat::new();
        chat.apply(ops);
        let e = chat.entries();
        assert_eq!(e.len(), 3, "{e:?}");
        assert!(matches!(&e[0].item, ChatItem::UserMessage { text } if text == "Third with thinking"));
        assert!(matches!(&e[1].item, ChatItem::Thinking { text } if text == "pondering secretly"));
        assert!(matches!(&e[2].item, ChatItem::AgentText { text } if text == "ECHO[1]: Third with thinking"));
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn state_names_the_main_agent() {
        let home = test_home("kimi-state");
        std::fs::write(home.join("state.json"), r#"{"agents":{"sub1":{"type":"sub","parentAgentId":"a7"},"a7":{"type":"main"}}}"#).unwrap();
        assert_eq!(wire_log(&home), home.join("agents").join("a7").join("wire.jsonl"));
        assert_eq!(typed_text(&serde_json::json!([{"type":"text","text":"look"},{"type":"image_url"}])), "look\n[image]");
        std::fs::remove_dir_all(home).ok();
    }
}
