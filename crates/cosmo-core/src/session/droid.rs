//! Factory Droid: the chat of a running session, read from its session
//! file.
//!
//! Droid writes `~/.factory/sessions/<folder>/<session id>.jsonl` (older
//! builds used `~/.factory/projects/…`). The file opens with a
//! `session_start` record naming the session and its working folder;
//! `message` records follow, each holding a role and content blocks in the
//! familiar text / thinking / tool_use / tool_result shape. Messages only
//! meant for one side (`visibility` `user_only` notices, `llm_only`
//! injected context) are not chat. `droid --resume <id>` resumes.

use super::follow::{JsonlReader, Layout, fresh_dirs, fresh_files, head_json};
use super::transcripts::Emit;
use super::{ChatOp, ReaderContext, Signal, result_text};
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub fn reader(ctx: ReaderContext) -> JsonlReader<Droid> {
    JsonlReader::new(ctx, Droid::at(dirs::home_dir().unwrap_or_default().join(".factory")))
}

pub struct Droid {
    /// Current layout first, then the older one.
    roots: [PathBuf; 2],
}

impl Droid {
    pub fn at(home: PathBuf) -> Droid {
        Droid { roots: [home.join("sessions"), home.join("projects")] }
    }
}

fn is_session_file(name: &str) -> bool {
    name.ends_with(".jsonl")
}

impl Layout for Droid {
    fn recent(&self, since: SystemTime) -> Vec<PathBuf> {
        let mut found = Vec::new();
        for root in &self.roots {
            found.extend(fresh_files(root, since, is_session_file));
            for folder in fresh_dirs(root, since) {
                found.extend(fresh_files(&folder, since, is_session_file));
            }
        }
        found
    }

    fn by_id(&self, session: &str) -> Option<PathBuf> {
        let name = format!("{session}.jsonl");
        self.roots.iter().find_map(|root| {
            let nested = std::fs::read_dir(root).into_iter().flatten().flatten().map(|f| f.path().join(&name));
            std::iter::once(root.join(&name)).chain(nested).find(|p| p.is_file())
        })
    }

    fn meta(&mut self, file: &Path) -> (Option<String>, Option<String>) {
        let start = head_json(file, 5).into_iter().find(|r| r["type"] == "session_start").unwrap_or_default();
        let text = |field: &str| start[field].as_str().filter(|s| !s.trim().is_empty()).map(str::to_string);
        let id = text("id").or_else(|| file.file_stem().map(|s| s.to_string_lossy().into_owned()));
        (id, text("cwd"))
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
    id: Option<String>,
    message: Message,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct Message {
    role: Option<String>,
    visibility: Option<String>,
    content: Value,
}

impl Record {
    fn emit(&self, out: &mut Emit) {
        let m = &self.message;
        if self.kind != "message" || matches!(m.visibility.as_deref(), Some("user_only" | "llm_only")) {
            return;
        }
        let rid = self.id.as_deref().unwrap_or_default();
        let key = |i: usize, part: &str| (!rid.is_empty()).then(|| format!("d:{rid}:{i}:{part}"));
        let blocks = match &m.content {
            Value::String(s) => vec![serde_json::json!({"type": "text", "text": s})],
            Value::Array(list) => list.clone(),
            _ => Vec::new(),
        };
        let from_user = m.role.as_deref() == Some("user");
        for (i, block) in blocks.iter().enumerate() {
            let field = |name: &str| block[name].as_str().unwrap_or_default();
            match (from_user, field("type")) {
                (true, "text") => out.prompt(key(i, "u"), field("text")),
                (true, "tool_result") => {
                    if let Some(call) = block["tool_use_id"].as_str() {
                        // Shell results end with "[Process exited with code N]".
                        let output = result_text(&block["content"]).trim_end().to_string();
                        out.result(call, output, block["is_error"] != true);
                    }
                }
                (false, "text") => out.reply(key(i, "t"), field("text")),
                (false, "thinking") => out.thought(key(i, "th"), field("thinking")),
                (false, "tool_use") => {
                    let call = block["id"].as_str().map_or_else(|| format!("{rid}-{i}"), str::to_string);
                    out.call(&call, block["name"].as_str().unwrap_or("tool"), &block["input"]);
                }
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::transcripts::{test_context, test_home, write_lines};
    use crate::session::{Chat, ChatItem, SourceReader, ToolStatus};

    #[test]
    fn session_records_become_chat() {
        let home = test_home("droid");
        let cwd = home.join("work");
        let lines = [
            serde_json::json!({"type": "session_start", "id": "s1", "cwd": cwd, "title": "hi"}),
            serde_json::json!({"type": "message", "id": "n1", "message": {"role": "user", "content": [{"type": "text", "text": "No active subscription found."}], "visibility": "user_only"}}),
            serde_json::json!({"type": "message", "id": "u1", "message": {"role": "user", "content": [{"type": "text", "text": "show the folder"}]}}),
            serde_json::json!({"type": "message", "id": "a1", "message": {"role": "assistant", "content": [
                {"type": "thinking", "thinking": "I should run pwd"},
                {"type": "text", "text": "Let me check."},
                {"type": "tool_use", "id": "c1", "name": "Execute", "input": {"command": "pwd"}}
            ]}}),
            serde_json::json!({"type": "message", "id": "r1", "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "c1", "is_error": false, "content": "/w\n\n[Process exited with code 0]"}]}}),
        ];
        write_lines(&home.join("sessions").join("work").join("s1.jsonl"), &lines.iter().map(|l| l.to_string()).collect::<Vec<_>>());
        let mut r = JsonlReader::new(test_context(cwd), Droid::at(home.clone()));
        let (ops, signals) = r.poll();
        assert!(signals.contains(&Signal::SessionId("s1".into())), "{signals:?}");
        let mut chat = Chat::new();
        chat.apply(ops);
        let e = chat.entries();
        assert_eq!(e.len(), 4, "{e:?}");
        assert!(matches!(&e[0].item, ChatItem::UserMessage { text } if text == "show the folder"));
        assert!(matches!(&e[1].item, ChatItem::Thinking { .. }));
        assert!(matches!(&e[2].item, ChatItem::AgentText { .. }));
        assert!(matches!(&e[3].item, ChatItem::ToolCall { input, status: ToolStatus::Ok, .. } if input == "pwd"));
        std::fs::remove_dir_all(home).ok();
    }

    #[test]
    fn older_layout_and_resume_by_id() {
        let home = test_home("droid-old");
        write_lines(&home.join("projects").join("p").join("s9.jsonl"), &["{}".to_string()]);
        let d = Droid::at(home.clone());
        assert_eq!(d.by_id("s9"), Some(home.join("projects").join("p").join("s9.jsonl")));
        assert_eq!(d.by_id("nope"), None);
        let mut d = d;
        assert_eq!(d.meta(&home.join("projects").join("p").join("s9.jsonl")), (Some("s9".into()), None), "the file name is the id");
        std::fs::remove_dir_all(home).ok();
    }
}
