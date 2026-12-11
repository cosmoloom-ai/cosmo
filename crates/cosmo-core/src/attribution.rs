//! AI line attribution: which lines of a
//! diff an agent wrote. When an agent writes a file through its tools, its
//! session transcript records the change (Claude / Gemini edits and
//! writes, Codex `apply_patch`, read into the chat as [`ChatItem::Diff`]).
//! The lines those changes added are the agent's; the diff viewer marks
//! an added line whose text is one of them. A human edit on top of an AI
//! line changes its text, so it no longer matches and counts as human
//! again. Lines with no content of their own (blank, a lone `}`) count as
//! the agent's only next to an agent line of the same change.
//!
//! Attribution stays local (never committed); [`export_json`] writes it out
//! for the diff toolbar's Export.

use crate::git::{DiffLine, LineKind};
use crate::session::{ChatEntry, ChatItem, DiffHunk, DiffLineKind};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

/// What agents wrote in one checkout: per file (relative, `/`), each added
/// line's text (trailing whitespace trimmed) → the agent that wrote it last.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AgentLines {
    files: HashMap<String, HashMap<String, String>>,
}

/// A file path as recorded by an agent, relative to the checkout `cwd`
/// (forward slashes; lower case on Windows). `None` outside the checkout.
pub fn file_key(cwd: &Path, file: &str) -> Option<String> {
    let p = Path::new(file);
    let rel = if p.is_absolute() {
        let a = crate::worktree_meta::key(p);
        let root = crate::worktree_meta::key(cwd);
        a.strip_prefix(root.as_str())?.strip_prefix('/')?.to_string()
    } else {
        file.replace('\\', "/").trim_start_matches("./").to_string()
    };
    if rel.is_empty() || rel.split('/').any(|s| s == "..") {
        return None;
    }
    Some(if cfg!(windows) { rel.to_lowercase() } else { rel })
}

fn norm(text: &str) -> String {
    text.trim_end().to_string()
}

/// A line with no content of its own: blank or only brackets / punctuation.
pub fn trivial(text: &str) -> bool {
    text.trim().chars().all(|c| !c.is_alphanumeric())
}

impl AgentLines {
    pub fn is_empty(&self) -> bool {
        self.files.is_empty()
    }

    /// Record one change an agent made to `file`.
    pub fn add_edit(&mut self, cwd: &Path, agent: &str, file: &str, hunks: &[DiffHunk]) {
        let Some(key) = file_key(cwd, file) else { return };
        let lines = self.files.entry(key).or_default();
        for h in hunks {
            for l in h.lines.iter().filter(|l| l.kind == DiffLineKind::Added) {
                lines.insert(norm(&l.text), agent.to_string());
            }
        }
    }

    /// Record every change in a session's chat.
    pub fn add_chat(&mut self, cwd: &Path, agent: &str, entries: &[ChatEntry]) {
        for e in entries {
            if let ChatItem::Diff { file, hunks } = &e.item {
                self.add_edit(cwd, agent, file, hunks);
            }
        }
    }

    /// The agent lines of a file (`path` relative to the checkout).
    pub fn file(&self, path: &str) -> Option<&HashMap<String, String>> {
        let key = path.replace('\\', "/");
        self.files.get(&if cfg!(windows) { key.to_lowercase() } else { key })
    }

    /// Which lines of `diff` (a diff of `path`) an agent wrote: the agent's
    /// name for each such line, `None` for the rest.
    pub fn mark(&self, path: &str, diff: &[DiffLine]) -> Vec<Option<String>> {
        match self.file(path) {
            Some(written) => mark(diff, written),
            None => vec![None; diff.len()],
        }
    }
}

/// [`AgentLines::mark`] for one file's agent lines.
pub fn mark(diff: &[DiffLine], written: &HashMap<String, String>) -> Vec<Option<String>> {
    let mut out: Vec<Option<String>> = diff
        .iter()
        .map(|l| if l.kind == LineKind::Added && !trivial(&l.text) { written.get(&norm(&l.text)).cloned() } else { None })
        .collect();
    // Trivial lines: the agent's when they are in its change and the nearest
    // content line of the same run of added lines is the agent's.
    for i in 0..diff.len() {
        let l = &diff[i];
        if l.kind != LineKind::Added || !trivial(&l.text) || !written.contains_key(&norm(&l.text)) {
            continue;
        }
        let near = |range: &mut dyn Iterator<Item = usize>| -> Option<Option<String>> {
            for j in range {
                if diff[j].kind != LineKind::Added {
                    return None;
                }
                if !trivial(&diff[j].text) {
                    return Some(out[j].clone());
                }
            }
            None
        };
        let before = near(&mut (0..i).rev()).flatten();
        let after = near(&mut (i + 1..diff.len())).flatten();
        out[i] = before.or(after);
    }
    out
}

/// One attributed line, for export.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ExportLine {
    pub line: u32,
    pub agent: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ExportFile {
    pub path: String,
    pub lines: Vec<ExportLine>,
}

/// The attribution of some files' diffs as JSON (the diff toolbar's Export):
/// `{ "base": …, "files": [{ "path", "lines": [{ "line", "agent" }] }] }`,
/// new-side line numbers.
pub fn export_json(base: Option<&str>, files: &[(String, Vec<DiffLine>)], agents: &AgentLines) -> String {
    let files: Vec<ExportFile> = files
        .iter()
        .filter_map(|(path, diff)| {
            let lines: Vec<ExportLine> = agents.mark(path, diff).into_iter().zip(diff).filter_map(|(m, l)| Some(ExportLine { line: l.new_no?, agent: m? })).collect();
            (!lines.is_empty()).then(|| ExportFile { path: path.clone(), lines })
        })
        .collect();
    serde_json::to_string_pretty(&serde_json::json!({ "kind": "cosmo-ai-attribution", "base": base, "files": files })).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::DiffLine as HunkLine;

    fn hunk(added: &[&str]) -> Vec<DiffHunk> {
        vec![DiffHunk { header: "@@".into(), lines: added.iter().map(|t| HunkLine { kind: DiffLineKind::Added, text: t.to_string() }).collect() }]
    }

    fn line(kind: LineKind, n: u32, text: &str) -> DiffLine {
        DiffLine { kind, old_no: None, new_no: Some(n), text: text.into() }
    }

    fn root() -> std::path::PathBuf {
        if cfg!(windows) { "C:\\w\\repo".into() } else { "/w/repo".into() }
    }

    #[test]
    fn paths_are_relative_to_the_checkout() {
        let r = root();
        let abs = r.join("src").join("a.rs");
        assert_eq!(file_key(&r, &abs.to_string_lossy()).as_deref(), Some("src/a.rs"));
        assert_eq!(file_key(&r, "./src/b.rs").as_deref(), Some("src/b.rs"));
        assert_eq!(file_key(&r, "../x.rs"), None);
        let elsewhere = if cfg!(windows) { "D:\\other\\a.rs" } else { "/other/a.rs" };
        assert_eq!(file_key(&r, elsewhere), None);
    }

    #[test]
    fn added_lines_the_agent_wrote_are_marked_and_human_edits_flip_back() {
        let r = root();
        let mut a = AgentLines::default();
        a.add_edit(&r, "Claude Code", &r.join("a.rs").to_string_lossy(), &hunk(&["fn main() {", "    run();", "}"]));
        let diff = vec![
            line(LineKind::Context, 1, "use x;"),
            line(LineKind::Added, 2, "fn main() {"),
            line(LineKind::Added, 3, "    run(); // tweaked by hand"),
            line(LineKind::Added, 4, "}"),
            line(LineKind::Added, 5, "fn other() {}"),
        ];
        let m = a.mark("a.rs", &diff);
        assert_eq!(m[0], None, "context is never the agent's");
        assert_eq!(m[1].as_deref(), Some("Claude Code"));
        assert_eq!(m[2], None, "edited by hand: human");
        // The closing brace sits next to human lines only: not claimed.
        assert_eq!(m[3], None);
        assert_eq!(m[4], None, "never written by an agent");
        assert_eq!(a.mark("other.rs", &diff), vec![None; 5]);
    }

    #[test]
    fn trivial_lines_follow_their_agent_neighbours() {
        let r = root();
        let mut a = AgentLines::default();
        a.add_edit(&r, "Codex", "lib.rs", &hunk(&["fn f() {", "", "    g();", "}"]));
        let diff = vec![line(LineKind::Added, 1, "fn f() {"), line(LineKind::Added, 2, ""), line(LineKind::Added, 3, "    g();"), line(LineKind::Added, 4, "}"), line(LineKind::Context, 5, "}")];
        let m = a.mark("lib.rs", &diff);
        assert!(m[..4].iter().all(|x| x.as_deref() == Some("Codex")), "{m:?}");
        assert_eq!(m[4], None);
        assert!(trivial("  });") && trivial("") && !trivial("x"));
    }

    #[test]
    fn chats_and_export() {
        let r = root();
        let entries = vec![
            ChatEntry { seq: 1, ts: 0, key: None, item: ChatItem::UserMessage { text: "go".into() } },
            ChatEntry { seq: 2, ts: 0, key: None, item: ChatItem::Diff { file: "a.txt".into(), hunks: hunk(&["hello world"]) } },
        ];
        let mut a = AgentLines::default();
        a.add_chat(&r, "Gemini", &entries);
        assert!(!a.is_empty());
        let json = export_json(Some("main"), &[("a.txt".into(), vec![line(LineKind::Added, 7, "hello world"), line(LineKind::Added, 8, "mine")])], &a);
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["base"], "main");
        assert_eq!(v["files"][0]["path"], "a.txt");
        assert_eq!(v["files"][0]["lines"], serde_json::json!([{ "line": 7, "agent": "Gemini" }]));
    }
}
