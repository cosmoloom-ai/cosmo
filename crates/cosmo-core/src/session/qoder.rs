//! Qoder CLI (`qodercli`): the chat of a running session.
//!
//! Qoder stores sessions in Claude Code's transcript format, at
//! `~/.qoder/projects/<project>/<session id>.jsonl`: `user` / `assistant`
//! records with content blocks (read by [`super::claude::parse_line`]),
//! plus start-up records of its own such as `workspace-directories` and
//! `runtime-config`. The working folder is a record's `cwd`, or the first
//! of the workspace directories. The file name is the session id
//! (`qodercli --resume <id>`).

use super::follow::{JsonlReader, Layout, fresh_dirs, fresh_files, head_json};
use super::{ChatOp, ReaderContext, Signal};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

pub fn reader(ctx: ReaderContext) -> JsonlReader<Qoder> {
    JsonlReader::new(ctx, Qoder { projects: dirs::home_dir().unwrap_or_default().join(".qoder").join("projects") })
}

pub struct Qoder {
    projects: PathBuf,
}

/// The working folder a start-up record names.
fn folder_in(record: &Value) -> Option<String> {
    let named = record.get("cwd").and_then(Value::as_str).filter(|s| !s.trim().is_empty());
    let listed = || (record["type"] == "workspace-directories").then(|| record["directories"].get(0)?.as_str()).flatten();
    named.or_else(listed).map(str::to_string)
}

impl Layout for Qoder {
    fn recent(&self, since: SystemTime) -> Vec<PathBuf> {
        fresh_dirs(&self.projects, since).iter().flat_map(|project| fresh_files(project, since, |n| n.ends_with(".jsonl"))).collect()
    }

    fn by_id(&self, session: &str) -> Option<PathBuf> {
        let projects = std::fs::read_dir(&self.projects).ok()?;
        projects.flatten().map(|p| p.path().join(format!("{session}.jsonl"))).find(|f| f.is_file())
    }

    fn meta(&mut self, file: &Path) -> (Option<String>, Option<String>) {
        let id = file.file_stem().map(|s| s.to_string_lossy().into_owned());
        (id, head_json(file, 20).iter().find_map(folder_in))
    }

    fn line(&mut self, line: &str, ops: &mut Vec<ChatOp>, _signals: &mut Vec<Signal>) {
        super::claude::parse_line(line, ops);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::transcripts::{test_context, test_home, write_lines};
    use crate::session::{Chat, ChatItem, SourceReader};

    #[test]
    fn claude_style_records_of_the_run_folder() {
        let root = test_home("qoder");
        let cwd = root.join("work");
        let lines = [
            serde_json::json!({"type": "workspace-directories", "directories": [cwd]}),
            serde_json::json!({"type": "user", "uuid": "u1", "message": {"role": "user", "content": "hello"}}),
            serde_json::json!({"type": "assistant", "uuid": "a1", "message": {"role": "assistant", "content": [{"type": "text", "text": "Hi."}]}}),
        ];
        write_lines(&root.join("C--work").join("s1.jsonl"), &lines.iter().map(|l| l.to_string()).collect::<Vec<_>>());
        let mut r = JsonlReader::new(test_context(cwd), Qoder { projects: root.clone() });
        let (ops, signals) = r.poll();
        assert!(signals.contains(&Signal::SessionId("s1".into())), "{signals:?}");
        let mut chat = Chat::new();
        chat.apply(ops);
        assert!(matches!(&chat.entries()[1].item, ChatItem::AgentText { text } if text == "Hi."), "{:?}", chat.entries());
        assert_eq!(Qoder { projects: root.clone() }.by_id("s1"), Some(root.join("C--work").join("s1.jsonl")));
        std::fs::remove_dir_all(root).ok();
    }

    #[test]
    fn folder_from_cwd_or_workspace_list() {
        assert_eq!(folder_in(&serde_json::json!({"type": "user", "cwd": "/w"})).as_deref(), Some("/w"));
        assert_eq!(folder_in(&serde_json::json!({"type": "workspace-directories", "directories": ["/a", "/b"]})).as_deref(), Some("/a"));
        assert_eq!(folder_in(&serde_json::json!({"type": "runtime-config"})), None);
    }
}
