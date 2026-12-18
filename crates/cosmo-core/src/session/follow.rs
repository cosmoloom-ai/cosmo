//! Following an agent's JSONL record while it runs: the part every
//! JSONL-based reader shares. A [`Layout`] says where an agent keeps its
//! session files, which folder a file belongs to and how one line becomes
//! chat changes; [`JsonlReader`] finds the run's file (by session id on
//! resume; else the newest unclaimed file that changed after the run started
//! and belongs to the run's folder) and reads the lines appended since the
//! last poll.

use super::{ChatItem, ChatOp, DiffHunk, ReaderContext, Signal, SourceReader, ToolStatus, diff, read_new_lines, summarize_input, tool_key};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

/// Where an agent's session files are and how to read them.
pub trait Layout: Send {
    /// Session files changed at or after `since`.
    fn recent(&self, since: SystemTime) -> Vec<PathBuf>;
    /// The file of a known session.
    fn by_id(&self, session: &str) -> Option<PathBuf>;
    /// The session id and the folder the agent ran in, as far as the file
    /// (or the agent's index next to it) says.
    fn meta(&mut self, file: &Path) -> (Option<String>, Option<String>);
    /// Chat changes and signals from one line.
    fn line(&mut self, line: &str, ops: &mut Vec<ChatOp>, signals: &mut Vec<Signal>);
}

pub struct JsonlReader<L: Layout> {
    ctx: ReaderContext,
    layout: L,
    file: Option<PathBuf>,
    offset: u64,
    session: Option<String>,
    last_scan: Option<Instant>,
}

impl<L: Layout> JsonlReader<L> {
    pub fn new(ctx: ReaderContext, layout: L) -> Self {
        let (file, offset, session) = (ctx.source.clone(), ctx.offset, ctx.session.clone());
        Self { ctx, layout, file, offset, session, last_scan: None }
    }

    fn discover(&mut self) -> Option<PathBuf> {
        if self.last_scan.is_some_and(|t| t.elapsed() < Duration::from_secs(1)) {
            return None;
        }
        self.last_scan = Some(Instant::now());
        if let Some(id) = &self.ctx.session {
            return self.layout.by_id(id);
        }
        let since = SystemTime::UNIX_EPOCH + Duration::from_secs((self.ctx.started - 2).max(0) as u64);
        let claimed = self.ctx.claimed.lock().map(|c| c.clone()).unwrap_or_default();
        let mut files: Vec<(SystemTime, PathBuf)> = self
            .layout
            .recent(since)
            .into_iter()
            .filter(|f| !claimed.contains(f))
            .map(|f| (std::fs::metadata(&f).and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH), f))
            .collect();
        files.sort();
        // Newest first: a file of this folder; failing that, one that names no folder.
        let mut unknown = None;
        for (_, f) in files.into_iter().rev() {
            match self.layout.meta(&f).1 {
                Some(dir) if same_dir(&dir, &self.ctx.cwd) => return Some(f),
                None if unknown.is_none() => unknown = Some(f),
                _ => {}
            }
        }
        unknown
    }
}

impl<L: Layout> SourceReader for JsonlReader<L> {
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
            if let (Some(id), _) = self.layout.meta(&f)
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
                self.layout.line(&l, &mut ops, &mut signals);
            }
        }
        (ops, signals)
    }

    fn position(&self) -> (Option<PathBuf>, u64) {
        (self.file.clone(), self.offset)
    }
}

// ---- helpers ----------------------------------------------------------------

/// A folder path in one comparable form (separators, `\\?\`, trailing
/// slash; case on Windows).
pub fn norm_dir(p: &str) -> String {
    let s = p.trim().trim_start_matches(r"\\?\").replace('\\', "/").trim_end_matches('/').to_string();
    if cfg!(windows) { s.to_lowercase() } else { s }
}

pub fn same_dir(a: &str, b: &Path) -> bool {
    norm_dir(a) == norm_dir(&b.to_string_lossy())
}

/// The files under `dir` (one level) whose names satisfy `want`, changed at
/// or after `since`.
pub fn fresh_files(dir: &Path, since: SystemTime, want: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    rd.flatten()
        .filter(|e| want(&e.file_name().to_string_lossy()))
        .filter(|e| e.metadata().and_then(|m| m.modified()).is_ok_and(|m| m >= since))
        .map(|e| e.path())
        .collect()
}

/// Sub-folders of `dir` changed at or after `since` (a day's slack). A
/// folder's time moves only when an entry is added to it or removed: this
/// finds the folders new files go straight into, never their parents.
pub fn fresh_dirs(dir: &Path, since: SystemTime) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    rd.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()).filter(|p| fresh_dir(p, since)).collect()
}

/// Whether an entry was added to (or removed from) the folder `dir` since
/// `since`, with a day's slack.
pub fn fresh_dir(dir: &Path, since: SystemTime) -> bool {
    std::fs::metadata(dir).and_then(|m| m.modified()).map(|m| m + Duration::from_secs(86_400) >= since).unwrap_or(false)
}

/// The first `n` lines of a file that parse as JSON.
pub fn head_json(path: &Path, n: usize) -> Vec<Value> {
    use std::io::BufRead;
    let Ok(f) = std::fs::File::open(path) else { return vec![] };
    std::io::BufReader::new(f).lines().take(n).map_while(Result::ok).filter_map(|l| serde_json::from_str(&l).ok()).collect()
}

/// One string field of `v`, the first of `keys` present.
pub fn first_str<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| v.get(*k).and_then(Value::as_str)).filter(|s| !s.trim().is_empty())
}

/// One-line summary of a tool call's input for any agent: Cosmo's known
/// tool names first, then the usual argument names (commands, paths,
/// patterns, URLs) in the spellings agents use.
pub fn summarize_tool(name: &str, input: &Value) -> String {
    let known = summarize_input(name, input);
    if input.is_object() && known.starts_with('{') {
        const KEYS: &[&str] = &[
            "command", "CommandLine", "cmd", "file_path", "filePath", "path", "Path", "TargetFile", "AbsolutePath", "DirectoryPath",
            "pattern", "Pattern", "query", "Query", "url", "Url", "description", "prompt",
        ];
        if let Some(s) = first_str(input, KEYS) {
            return super::clip(s.lines().next().unwrap_or_default(), 240);
        }
        // An MCP call: `server/tool`.
        if let (Some(server), Some(tool)) = (first_str(input, &["ServerName", "server"]), first_str(input, &["ToolName", "tool"])) {
            return format!("{server}/{tool}");
        }
    }
    known
}

/// The file change a tool call makes, read from its arguments: a
/// replacement (`old_string`/`new_string` and the other spellings agents
/// use), a list of replacements, or a whole new file for a tool whose name
/// says it writes or creates one.
pub fn tool_diff(name: &str, input: &Value) -> Option<(String, Vec<DiffHunk>)> {
    let file = first_str(input, &["file_path", "filePath", "path", "Path", "TargetFile", "AbsolutePath"])?.to_string();
    let pair = |v: &Value| -> Option<Vec<DiffHunk>> {
        let old = first_str(v, &["old_string", "oldString", "old_str", "TargetContent", "Target"]);
        let new = v.get("new_string").or(v.get("newString")).or(v.get("new_str")).or(v.get("ReplacementContent")).or(v.get("Replacement"));
        match (old, new.and_then(Value::as_str)) {
            (Some(o), Some(n)) => Some(diff::hunks(o, n)),
            _ => None,
        }
    };
    let hunks = if let Some(h) = pair(input) {
        h
    } else if let Some(list) = ["edits", "Edits", "ReplacementChunks"].iter().find_map(|k| input.get(*k).and_then(Value::as_array)) {
        list.iter().filter_map(pair).flatten().collect()
    } else {
        let n = name.to_lowercase();
        if !(n.contains("write") || n.contains("create")) {
            return None;
        }
        diff::added(first_str(input, &["content", "Content", "CodeContent", "file_text", "newContent"])?)
    };
    (!hunks.is_empty()).then_some((file, hunks))
}

/// A tool call and the diff it implies, as chat changes.
pub fn push_tool(id: &str, name: &str, input: &Value, ops: &mut Vec<ChatOp>) {
    ops.push(ChatOp::Upsert(
        Some(tool_key(id)),
        ChatItem::ToolCall { id: id.to_string(), name: name.to_string(), input: summarize_tool(name, input), output: None, status: ToolStatus::Running },
    ));
    if let Some((file, hunks)) = tool_diff(name, input) {
        ops.push(ChatOp::Upsert(Some(format!("diff:{id}")), ChatItem::Diff { file, hunks }));
    }
}

/// Arguments that may come as JSON text.
pub fn json_args(v: &Value) -> Value {
    match v {
        Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| v.clone()),
        Value::Null => Value::Object(Default::default()),
        _ => v.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_inputs_in_every_spelling() {
        let v = serde_json::json!({"CommandLine": "cargo test", "toolSummary": "Run tests"});
        assert_eq!(summarize_tool("run_command", &v), "cargo test");
        let v = serde_json::json!({"Arguments": {}, "ServerName": "coord", "ToolName": "status"});
        assert_eq!(summarize_tool("call_mcp_tool", &v), "coord/status");
        assert_eq!(summarize_tool("Bash", &serde_json::json!({"command": "ls"})), "ls");

        let edit = serde_json::json!({"TargetFile": "a.rs", "TargetContent": "x", "ReplacementContent": "y"});
        assert_eq!(tool_diff("replace_file_content", &edit).map(|(f, _)| f), Some("a.rs".into()));
        let write = serde_json::json!({"Path": "b.txt", "Content": "hello\n"});
        assert!(tool_diff("write_file", &write).is_some());
        assert!(tool_diff("read_file", &serde_json::json!({"Path": "b.txt"})).is_none());
    }
}
