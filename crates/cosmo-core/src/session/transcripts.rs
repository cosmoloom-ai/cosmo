//! Small pieces shared by the transcript readers of agents whose logs need
//! a side index to name the folder a session ran in, and a compact way to
//! emit chat changes.

use super::follow::{json_args, push_tool};
use super::{ChatItem, ChatOp, Signal};
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::SystemTime;

/// A JSON-lines file mapping session ids to folders, re-read only when it
/// changed (size or modification time).
pub(crate) struct FolderIndex {
    file: PathBuf,
    id_field: &'static str,
    folder_field: &'static str,
    entries: HashMap<String, String>,
    version: Option<(u64, Option<SystemTime>)>,
}

impl FolderIndex {
    pub(crate) fn new(file: PathBuf, id_field: &'static str, folder_field: &'static str) -> FolderIndex {
        FolderIndex { file, id_field, folder_field, entries: HashMap::new(), version: None }
    }

    /// The folder recorded for `id` (the last line naming it wins).
    pub(crate) fn folder_of(&mut self, id: &str) -> Option<String> {
        let version = std::fs::metadata(&self.file).ok().map(|m| (m.len(), m.modified().ok()));
        if version != self.version {
            self.version = version;
            let text = std::fs::read_to_string(&self.file).unwrap_or_default();
            self.entries = text
                .lines()
                .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                .filter_map(|v| Some((v.get(self.id_field)?.as_str()?.to_string(), v.get(self.folder_field)?.as_str()?.to_string())))
                .collect();
        }
        self.entries.get(id).cloned()
    }
}

/// Collects the chat changes and signals one record produces.
pub(crate) struct Emit<'a> {
    pub(crate) ops: &'a mut Vec<ChatOp>,
    pub(crate) signals: &'a mut Vec<Signal>,
}

impl Emit<'_> {
    /// A prompt the person typed (ignored when blank); starts a turn.
    pub(crate) fn prompt(&mut self, key: Option<String>, text: &str) {
        let text = text.trim();
        if !text.is_empty() {
            self.ops.push(ChatOp::UserSeen { key, text: text.to_string() });
            self.signals.push(Signal::TurnStarted);
        }
    }

    /// Agent text (ignored when blank).
    pub(crate) fn reply(&mut self, key: Option<String>, text: &str) {
        if !text.trim().is_empty() {
            self.ops.push(ChatOp::Upsert(key, ChatItem::AgentText { text: text.trim().to_string() }));
        }
    }

    /// Reasoning (ignored when blank).
    pub(crate) fn thought(&mut self, key: Option<String>, text: &str) {
        if !text.trim().is_empty() {
            self.ops.push(ChatOp::Upsert(key, ChatItem::Thinking { text: text.trim().to_string() }));
        }
    }

    pub(crate) fn failure(&mut self, key: Option<String>, text: &str) {
        if !text.trim().is_empty() {
            self.ops.push(ChatOp::Upsert(key, ChatItem::Error { text: text.to_string() }));
        }
    }

    /// A tool call; `args` may be an object or JSON text.
    pub(crate) fn call(&mut self, id: &str, name: &str, args: &Value) {
        push_tool(id, name, &json_args(args), self.ops);
    }

    pub(crate) fn result(&mut self, id: &str, output: String, ok: bool) {
        self.ops.push(ChatOp::ToolResult { id: id.to_string(), output, ok });
    }

    pub(crate) fn signal(&mut self, s: Signal) {
        self.signals.push(s);
    }
}

/// A reader context for tests: the run started a few seconds ago in `cwd`.
#[cfg(test)]
pub(crate) fn test_context(cwd: PathBuf) -> super::ReaderContext {
    super::ReaderContext { cwd, started: super::now_ms() / 1000 - 5, session: None, source: None, offset: 0, hooks: None, claimed: Default::default(), home: None }
}

/// A fresh temp folder for a test.
#[cfg(test)]
pub(crate) fn test_home(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("cosmo-{tag}-{}", super::new_uuid()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// Write JSON lines to `path`, creating its folder.
#[cfg(test)]
pub(crate) fn write_lines(path: &std::path::Path, lines: &[String]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, lines.iter().map(|l| format!("{l}\n")).collect::<String>()).unwrap();
}
