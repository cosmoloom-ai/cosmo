//! Agent session history: every conversation the agents keep on disk, not
//! only Cosmo's own runs ("Agent Session History").
//!
//! - Claude Code: `~/.claude/projects/<bucket>/<session>.jsonl` (records
//!   carry `cwd`, `gitBranch`, `sessionId`, `timestamp`; `ai-title` /
//!   `custom-title` name the chat); subagents in
//!   `<bucket>/<session>/subagents/agent-<id>.jsonl` with a `.meta.json`
//!   (`description`, `agentType`, `toolUseId`).
//! - Codex: `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl`
//!   (`session_meta`: `id`, `cwd`, `git.branch`; `turn_context`: `model`;
//!   `event_msg` `user_message` / `agent_message`).
//!
//! [`scan`] lists sessions (newest first) with what the panel shows and
//! searches (title, cwd, branch, model, first and last prompt). [`search`]
//! looks inside the conversations: user and agent turns only, never tool
//! output (session search). Summaries are cached by file size and
//! time, so a rescan reads only files that changed.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Which agent wrote a session.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryAgent {
    Claude,
    Codex,
}

impl HistoryAgent {
    pub fn kind(self) -> crate::providers::AgentKind {
        match self {
            HistoryAgent::Claude => crate::providers::AgentKind::CLAUDE_CODE,
            HistoryAgent::Codex => crate::providers::AgentKind::CODEX,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            HistoryAgent::Claude => "claude",
            HistoryAgent::Codex => "codex",
        }
    }

    pub fn parse(s: &str) -> Option<HistoryAgent> {
        match s.to_ascii_lowercase().as_str() {
            "claude" | "claude_code" | "claude-code" => Some(HistoryAgent::Claude),
            "codex" => Some(HistoryAgent::Codex),
            _ => None,
        }
    }
}

/// One conversation on disk.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionSummary {
    pub agent: Option<HistoryAgent>,
    /// The agent's own session id (what its resume flag takes).
    pub id: String,
    pub path: PathBuf,
    pub cwd: String,
    pub branch: Option<String>,
    pub model: Option<String>,
    /// The agent's own title for the chat, else the first prompt's line.
    pub title: String,
    pub first_prompt: String,
    pub last_prompt: String,
    /// Unix seconds.
    pub created: i64,
    pub updated: i64,
    /// Claude subagents run in this session.
    pub subagents: usize,
}

impl SessionSummary {
    /// Whether the session matches a filter: every word appears in its
    /// title, folder, branch, model or prompts (case-insensitive).
    pub fn matches(&self, query: &str) -> bool {
        let hay = format!(
            "{}\n{}\n{}\n{}\n{}\n{}\n{}",
            self.title,
            self.cwd,
            self.branch.as_deref().unwrap_or_default(),
            self.model.as_deref().unwrap_or_default(),
            self.first_prompt,
            self.last_prompt,
            self.id
        )
        .to_lowercase();
        query.to_lowercase().split_whitespace().all(|w| hay.contains(w))
    }

    /// Whether it ran in `folder` or below it.
    pub fn inside(&self, folder: &Path) -> bool {
        let norm = |s: &str| {
            let s = s.trim_start_matches(r"\\?\").replace('\\', "/").trim_end_matches('/').to_string();
            if cfg!(windows) { s.to_lowercase() } else { s }
        };
        let (cwd, root) = (norm(&self.cwd), norm(&folder.to_string_lossy()));
        !root.is_empty() && (cwd == root || cwd.starts_with(&format!("{root}/")))
    }

    /// The agent's command that resumes this conversation in a terminal.
    pub fn resume_command(&self) -> String {
        match self.agent {
            Some(HistoryAgent::Codex) => format!("codex resume {}", self.id),
            _ => format!("claude --resume {}", self.id),
        }
    }
}

/// Where the agents keep their sessions.
#[derive(Clone, Debug)]
pub struct Roots {
    pub claude_projects: PathBuf,
    pub codex_sessions: PathBuf,
}

impl Roots {
    pub fn user() -> Roots {
        Roots { claude_projects: super::claude::config_dir().join("projects"), codex_sessions: super::codex::sessions_dir() }
    }
}

/// `.jsonl` files under `root` (at most `depth` folders down; `subagents`
/// folders are skipped) modified at or after `since` (Unix seconds), with
/// their modification time. Every folder is entered: a folder's own time
/// moves only when an entry is added to it, not when a file in it grows
/// (a resumed session) or one deeper down is added (Codex's `YYYY/MM/DD`).
pub fn files_newer(root: &Path, since: i64, depth: usize) -> Vec<(PathBuf, i64)> {
    let mut out = Vec::new();
    walk(root, since, depth, &mut out);
    out
}

fn mtime(meta: &std::fs::Metadata) -> i64 {
    meta.modified().ok().and_then(|m| m.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn walk(dir: &Path, since: i64, depth: usize, out: &mut Vec<(PathBuf, i64)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(meta) = e.metadata() else { continue };
        let m = mtime(&meta);
        if meta.is_dir() {
            if depth > 0 && p.file_name().is_none_or(|n| n != "subagents") {
                walk(&p, since, depth - 1, out);
            }
        } else if p.extension().is_some_and(|x| x == "jsonl") && m >= since {
            out.push((p, m));
        }
    }
}

/// Up to `max` bytes from the start and from the end of a file (the whole
/// file when it is small), split into complete lines.
fn head_tail(path: &Path, max: u64) -> (Vec<String>, Vec<String>) {
    let Ok(mut f) = std::fs::File::open(path) else { return (vec![], vec![]) };
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let mut head = Vec::new();
    let _ = (&mut f).take(max).read_to_end(&mut head);
    let lines = |buf: &[u8], skip_first: bool| -> Vec<String> {
        let text = String::from_utf8_lossy(buf);
        let mut v: Vec<String> = text.lines().map(str::to_string).collect();
        if skip_first && !v.is_empty() {
            v.remove(0);
        }
        v
    };
    if len <= max {
        return (lines(&head, false), vec![]);
    }
    let mut tail = Vec::new();
    if f.seek(SeekFrom::Start(len - max)).is_ok() {
        let _ = f.take(max).read_to_end(&mut tail);
    }
    (lines(&head, false), lines(&tail, true))
}

/// One line of a prompt, for titles and rows.
pub fn one_line(text: &str, max: usize) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    super::clip(line, max)
}

fn claude_user_text(v: &Value) -> Option<String> {
    if v["type"] != "user" || v["isMeta"].as_bool() == Some(true) || v["isSidechain"].as_bool() == Some(true) {
        return None;
    }
    let c = &v["message"]["content"];
    let text = match c.as_str() {
        Some(s) => s.to_string(),
        None => c.as_array()?.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n"),
    };
    let t = text.trim();
    if t.is_empty() || t.starts_with('<') || t.starts_with("Caveat:") || t.starts_with("[Request interrupted") {
        return None;
    }
    Some(t.to_string())
}

fn claude_agent_text(v: &Value) -> Option<String> {
    if v["type"] != "assistant" || v["isSidechain"].as_bool() == Some(true) {
        return None;
    }
    let text = v["message"]["content"].as_array()?.iter().filter(|b| b["type"] == "text").filter_map(|b| b["text"].as_str()).collect::<Vec<_>>().join("\n");
    let t = text.trim();
    (!t.is_empty()).then(|| t.to_string())
}

fn codex_user_text(v: &Value) -> Option<String> {
    let p = &v["payload"];
    if v["type"] != "event_msg" || p["type"] != "user_message" {
        return None;
    }
    let t = p["message"].as_str()?.trim();
    let ctx = t.starts_with("<environment_context>") || t.starts_with("<user_instructions>") || t.starts_with("# AGENTS.md");
    (!t.is_empty() && !ctx).then(|| t.to_string())
}

fn codex_agent_text(v: &Value) -> Option<String> {
    let p = &v["payload"];
    if v["type"] != "event_msg" || p["type"] != "agent_message" {
        return None;
    }
    p["message"].as_str().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string)
}

fn time_of(v: &Value) -> Option<i64> {
    super::limits::record_time(v)
}

/// A Claude transcript's summary (`None`: no conversation in it).
pub fn summarize_claude(path: &Path) -> Option<SessionSummary> {
    let meta = std::fs::metadata(path).ok()?;
    let (head, tail) = head_tail(path, 256 * 1024);
    let mut s = SessionSummary { agent: Some(HistoryAgent::Claude), path: path.to_path_buf(), updated: mtime(&meta), ..Default::default() };
    s.id = path.file_stem()?.to_string_lossy().to_string();
    let (mut ai_title, mut custom_title) = (None, None);
    for line in head.iter().chain(tail.iter()) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        match v["type"].as_str() {
            Some("ai-title") => ai_title = v["aiTitle"].as_str().map(str::to_string),
            Some("custom-title") => custom_title = v["customTitle"].as_str().or(v["title"].as_str()).map(str::to_string),
            Some("summary") if ai_title.is_none() => ai_title = v["summary"].as_str().map(str::to_string),
            _ => {}
        }
        if s.cwd.is_empty()
            && let Some(c) = v["cwd"].as_str()
        {
            s.cwd = c.to_string();
        }
        if let Some(b) = v["gitBranch"].as_str().filter(|b| !b.is_empty()) {
            s.branch = Some(b.to_string());
        }
        if let Some(m) = v["message"]["model"].as_str().filter(|m| !m.starts_with('<')) {
            s.model = Some(m.to_string());
        }
        if s.created == 0
            && let Some(t) = time_of(&v)
        {
            s.created = t;
        }
        if let Some(t) = claude_user_text(&v) {
            if s.first_prompt.is_empty() {
                s.first_prompt = super::clip(&t, 2000);
            }
            s.last_prompt = super::clip(&t, 2000);
        }
    }
    if s.first_prompt.is_empty() && ai_title.is_none() && custom_title.is_none() {
        return None;
    }
    s.title = custom_title.or(ai_title).map(|t| one_line(&t, 120)).unwrap_or_else(|| one_line(&s.first_prompt, 120));
    if s.created == 0 {
        s.created = s.updated;
    }
    s.subagents = subagents(path).len();
    Some(s)
}

/// A Codex rollout's summary.
pub fn summarize_codex(path: &Path) -> Option<SessionSummary> {
    let meta = std::fs::metadata(path).ok()?;
    let (head, tail) = head_tail(path, 256 * 1024);
    let mut s = SessionSummary { agent: Some(HistoryAgent::Codex), path: path.to_path_buf(), updated: mtime(&meta), ..Default::default() };
    for line in head.iter().chain(tail.iter()) {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let p = &v["payload"];
        match (v["type"].as_str(), p["type"].as_str()) {
            (Some("session_meta"), _) => {
                s.id = p["id"].as_str().unwrap_or_default().to_string();
                s.cwd = p["cwd"].as_str().unwrap_or_default().to_string();
                s.branch = p["git"]["branch"].as_str().map(str::to_string);
                s.created = p["timestamp"].as_str().and_then(|t| t.parse::<jiff::Timestamp>().ok()).map(|t| t.as_second()).or_else(|| time_of(&v)).unwrap_or(0);
            }
            (Some("turn_context"), _) => {
                if let Some(m) = p["model"].as_str() {
                    s.model = Some(m.to_string());
                }
            }
            _ => {
                if let Some(t) = codex_user_text(&v) {
                    if s.first_prompt.is_empty() {
                        s.first_prompt = super::clip(&t, 2000);
                    }
                    s.last_prompt = super::clip(&t, 2000);
                }
            }
        }
    }
    if s.id.is_empty() || s.first_prompt.is_empty() {
        return None;
    }
    s.title = one_line(&s.first_prompt, 120);
    if s.created == 0 {
        s.created = s.updated;
    }
    Some(s)
}

type Cache = HashMap<PathBuf, ((u64, i64), Option<SessionSummary>)>;
static CACHE: Mutex<Option<Cache>> = Mutex::new(None);

fn cached(path: &Path, modified: i64, read: fn(&Path) -> Option<SessionSummary>) -> Option<SessionSummary> {
    let len = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let key = (len, modified);
    if let Ok(c) = CACHE.lock()
        && let Some((k, s)) = c.as_ref().and_then(|c| c.get(path))
        && *k == key
    {
        return s.clone();
    }
    let s = read(path);
    if let Ok(mut c) = CACHE.lock() {
        c.get_or_insert_with(HashMap::new).insert(path.to_path_buf(), (key, s.clone()));
    }
    s
}

/// Sessions of every agent, newest first: at most `limit`, written in the
/// last `days` days (file I/O: off the UI thread).
pub fn scan(roots: &Roots, days: i64, limit: usize) -> Vec<SessionSummary> {
    let since = crate::model::now() - days * 86_400;
    let mut files: Vec<(PathBuf, i64, HistoryAgent)> = Vec::new();
    files.extend(files_newer(&roots.claude_projects, since, 1).into_iter().map(|(p, m)| (p, m, HistoryAgent::Claude)));
    files.extend(
        files_newer(&roots.codex_sessions, since, 3)
            .into_iter()
            .filter(|(p, _)| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("rollout-")))
            .map(|(p, m)| (p, m, HistoryAgent::Codex)),
    );
    files.sort_by_key(|(_, m, _)| std::cmp::Reverse(*m));
    let mut out = Vec::new();
    for (p, m, agent) in files {
        if out.len() >= limit {
            break;
        }
        let read = match agent {
            HistoryAgent::Claude => summarize_claude,
            HistoryAgent::Codex => summarize_codex,
        };
        if let Some(s) = cached(&p, m, read) {
            out.push(s);
        }
    }
    out
}

/// One turn of a conversation: the user's prompt or the agent's reply.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Turn {
    pub user: bool,
    pub text: String,
}

/// The user and agent turns of a session file (no tool output).
pub fn turns(path: &Path, agent: HistoryAgent) -> Vec<Turn> {
    let Ok(text) = std::fs::read_to_string(path) else { return vec![] };
    let mut out: Vec<Turn> = Vec::new();
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        let (user, agent_text) = match agent {
            HistoryAgent::Claude => (claude_user_text(&v), claude_agent_text(&v)),
            HistoryAgent::Codex => (codex_user_text(&v), codex_agent_text(&v)),
        };
        if let Some(t) = user {
            out.push(Turn { user: true, text: t });
        } else if let Some(t) = agent_text {
            // Claude splits one reply into a record per block.
            match out.last_mut() {
                Some(last) if !last.user && agent == HistoryAgent::Claude => {
                    last.text.push_str("\n\n");
                    last.text.push_str(&t);
                }
                _ => out.push(Turn { user: false, text: t }),
            }
        }
    }
    out
}

/// Turns of a subagent transcript (its records are all `isSidechain`).
pub fn subagent_turns(path: &Path) -> Vec<Turn> {
    let Ok(text) = std::fs::read_to_string(path) else { return vec![] };
    let mut out = Vec::new();
    for line in text.lines() {
        let Ok(mut v) = serde_json::from_str::<Value>(line) else { continue };
        v["isSidechain"] = Value::Bool(false);
        if let Some(t) = claude_user_text(&v) {
            out.push(Turn { user: true, text: t });
        } else if let Some(t) = claude_agent_text(&v) {
            out.push(Turn { user: false, text: t });
        }
    }
    out
}

/// A Claude subagent of a session.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Subagent {
    pub id: String,
    pub path: PathBuf,
    pub description: String,
    pub agent_type: String,
    /// The `Task` / `Agent` tool call that started it.
    pub tool_use: String,
    pub model: Option<String>,
}

/// The subagents of the Claude session whose transcript is `transcript`.
pub fn subagents(transcript: &Path) -> Vec<Subagent> {
    let Some(stem) = transcript.file_stem() else { return vec![] };
    let dir = transcript.with_file_name(stem).join("subagents");
    let Ok(rd) = std::fs::read_dir(&dir) else { return vec![] };
    let mut out = Vec::new();
    for e in rd.flatten() {
        let p = e.path();
        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
        let Some(id) = name.strip_prefix("agent-").and_then(|n| n.strip_suffix(".jsonl")) else { continue };
        let meta: Value = std::fs::read_to_string(dir.join(format!("agent-{id}.meta.json"))).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        out.push(Subagent {
            id: id.to_string(),
            path: p.clone(),
            description: meta["description"].as_str().unwrap_or_default().to_string(),
            agent_type: meta["agentType"].as_str().unwrap_or_default().to_string(),
            tool_use: meta["toolUseId"].as_str().unwrap_or_default().to_string(),
            model: meta["model"].as_str().map(str::to_string),
        });
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

/// What [`search`] looks for.
#[derive(Clone, Debug, Default)]
pub struct SearchOptions {
    pub agent: Option<HistoryAgent>,
    /// Unix seconds: only sessions written since then.
    pub since: Option<i64>,
    /// Only sessions that ran in this folder (or below).
    pub folder: Option<PathBuf>,
    /// Most hits returned (0: 50).
    pub limit: usize,
}

/// A conversation that contains the query.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchHit {
    pub session: SessionSummary,
    /// The turn's text around the first match, on one line.
    pub snippet: String,
    pub user: bool,
    /// How many turns match.
    pub count: usize,
}

/// `text` around the first match of `needle` (lowercase), on one line.
pub fn snippet(text: &str, needle: &str, width: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = flat.to_lowercase();
    let Some(at) = lower.find(needle) else { return super::clip(&flat, width) };
    // Byte offsets of `lower` and `flat` agree for ASCII; fall back to the start otherwise.
    let at = if lower.len() == flat.len() { at } else { 0 };
    let mut start = at.saturating_sub(width / 3);
    while !flat.is_char_boundary(start) {
        start -= 1;
    }
    let rest = &flat[start..];
    let body = super::clip(rest, width);
    if start > 0 { format!("…{body}") } else { body }
}

/// Full-text search over the user and agent turns of every session (newest
/// first). Every word of `query` must appear in one turn.
pub fn search(roots: &Roots, query: &str, opts: &SearchOptions) -> Vec<SearchHit> {
    let words: Vec<String> = query.to_lowercase().split_whitespace().map(str::to_string).collect();
    if words.is_empty() {
        return vec![];
    }
    let limit = if opts.limit == 0 { 50 } else { opts.limit };
    let days = opts.since.map(|s| ((crate::model::now() - s) / 86_400 + 1).max(1)).unwrap_or(3650);
    let mut out = Vec::new();
    for s in scan(roots, days, 5000) {
        if out.len() >= limit {
            break;
        }
        let Some(agent) = s.agent else { continue };
        if opts.agent.is_some_and(|a| a != agent) || opts.since.is_some_and(|t| s.updated < t) || opts.folder.as_ref().is_some_and(|f| !s.inside(f)) {
            continue;
        }
        // Cheap test on the raw file first: every word must be in it somewhere.
        let Ok(raw) = std::fs::read_to_string(&s.path) else { continue };
        let lower = raw.to_lowercase();
        if !words.iter().all(|w| lower.contains(w.as_str())) {
            continue;
        }
        drop((raw, lower));
        let mut first: Option<(String, bool)> = None;
        let mut count = 0;
        for t in turns(&s.path, agent) {
            let l = t.text.to_lowercase();
            if words.iter().all(|w| l.contains(w.as_str())) {
                count += 1;
                if first.is_none() {
                    first = Some((snippet(&t.text, &words[0], 160), t.user));
                }
            }
        }
        if let Some((snippet, user)) = first {
            out.push(SearchHit { session: s, snippet, user, count });
        }
    }
    out
}

/// A bounded handoff prompt for another agent, built from a conversation
/// ("Hand off to agent"): where it ran, the first request, and the
/// latest turns, newest last, cut to `max` characters in all.
pub fn handoff_prompt(cwd: &str, branch: Option<&str>, turns: &[Turn], max: usize) -> String {
    let mut head = String::from("You are taking over a coding session from another agent. Continue the work from where it stopped.\n\n");
    head.push_str(&format!("Folder: {cwd}\n"));
    if let Some(b) = branch {
        head.push_str(&format!("Branch: {b}\n"));
    }
    if let Some(first) = turns.iter().find(|t| t.user) {
        head.push_str(&format!("\nOriginal request:\n{}\n", super::clip(first.text.trim(), max / 4)));
    }
    head.push_str("\nRecent conversation (oldest first):\n");
    let budget = max.saturating_sub(head.len() + 200);
    let mut picked: Vec<String> = Vec::new();
    let mut used = 0;
    for t in turns.iter().rev() {
        let who = if t.user { "User" } else { "Agent" };
        let body = super::clip(t.text.trim(), 1500);
        let entry = format!("\n[{who}]\n{body}\n");
        if used + entry.len() > budget {
            break;
        }
        used += entry.len();
        picked.push(entry);
    }
    picked.reverse();
    let mut out = head;
    for p in picked {
        out.push_str(&p);
    }
    out.push_str("\nCheck the current state of the files before you change anything, then carry on with what is left.");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-history-{name}-{}", super::super::new_uuid()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn roots(base: &Path) -> Roots {
        Roots { claude_projects: base.join("claude"), codex_sessions: base.join("codex") }
    }

    /// Folders keep the time an entry was last added to them: a resumed
    /// session's file grows in an old folder, and a year's folder is older
    /// than its newest day's. Both are found.
    #[cfg(unix)]
    #[test]
    fn files_in_folders_of_any_age_are_found() {
        let base = temp("old-folders");
        let day = base.join("codex/2026/12/18");
        std::fs::create_dir_all(&day).unwrap();
        std::fs::write(day.join("rollout-a.jsonl"), "{}\n").unwrap();
        let project = base.join("claude/old-project");
        std::fs::create_dir_all(&project).unwrap();
        std::fs::write(project.join("resumed.jsonl"), "{}\n").unwrap();
        let month_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(30 * 86_400);
        for dir in ["codex", "codex/2026", "codex/2026/12", "claude", "claude/old-project"] {
            std::fs::File::open(base.join(dir)).unwrap().set_modified(month_ago).unwrap();
        }
        let since = crate::model::now() - 60;
        let names = |v: Vec<(PathBuf, i64)>| v.into_iter().map(|(p, _)| p.file_name().unwrap().to_string_lossy().into_owned()).collect::<Vec<_>>();
        assert_eq!(names(files_newer(&base.join("codex"), since, 3)), ["rollout-a.jsonl"]);
        assert_eq!(names(files_newer(&base.join("claude"), since, 1)), ["resumed.jsonl"]);
        std::fs::remove_dir_all(base).unwrap();
    }

    fn seed(base: &Path) {
        let bucket = base.join("claude").join("C--w-app");
        std::fs::create_dir_all(bucket.join("s1").join("subagents")).unwrap();
        let claude = [
            r#"{"type":"user","cwd":"C:\\w\\app","gitBranch":"main","sessionId":"s1","timestamp":"2026-12-01T10:00:00Z","message":{"role":"user","content":"Fix the login bug in auth.rs"}}"#,
            r#"{"type":"assistant","timestamp":"2026-12-01T10:00:05Z","message":{"model":"claude-opus-4-5","content":[{"type":"text","text":"The token expiry check was inverted."}]}}"#,
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t","content":"secret tool output zebra"}]}}"#,
            r#"{"type":"user","timestamp":"2026-12-01T10:01:00Z","message":{"content":[{"type":"text","text":"Now add a test"}]}}"#,
            r#"{"type":"ai-title","aiTitle":"Login bug fix","sessionId":"s1"}"#,
        ];
        std::fs::write(bucket.join("s1.jsonl"), claude.join("\n")).unwrap();
        std::fs::write(bucket.join("s1").join("subagents").join("agent-a1.jsonl"), r#"{"type":"user","isSidechain":true,"message":{"content":"List files"}}"#).unwrap();
        std::fs::write(bucket.join("s1").join("subagents").join("agent-a1.meta.json"), r#"{"agentType":"Explore","description":"Find files","toolUseId":"toolu_1"}"#).unwrap();
        let day = base.join("codex").join("2026").join("12").join("02");
        std::fs::create_dir_all(&day).unwrap();
        let codex = [
            r#"{"type":"session_meta","payload":{"id":"c-1","cwd":"/w/other","timestamp":"2026-12-02T09:00:00Z","git":{"branch":"dev"}}}"#,
            r#"{"type":"turn_context","payload":{"model":"gpt-5.5"}}"#,
            r#"{"type":"event_msg","payload":{"type":"user_message","message":"<environment_context>x</environment_context>"}}"#,
            r#"{"type":"event_msg","payload":{"type":"user_message","message":"Speed up the build"}}"#,
            r#"{"type":"event_msg","payload":{"type":"agent_message","message":"Enabled incremental compilation."}}"#,
        ];
        std::fs::write(day.join("rollout-2026-12-02T09-00-00-c-1.jsonl"), codex.join("\n")).unwrap();
    }

    #[test]
    fn sessions_of_every_agent_are_listed() {
        let base = temp("scan");
        seed(&base);
        let all = scan(&roots(&base), 3650, 100);
        assert_eq!(all.len(), 2, "{all:?}");
        let claude = all.iter().find(|s| s.agent == Some(HistoryAgent::Claude)).unwrap();
        assert_eq!(claude.title, "Login bug fix", "the agent's own title wins");
        assert_eq!(claude.first_prompt, "Fix the login bug in auth.rs");
        assert_eq!(claude.last_prompt, "Now add a test");
        assert_eq!(claude.branch.as_deref(), Some("main"));
        assert_eq!(claude.model.as_deref(), Some("claude-opus-4-5"));
        assert_eq!(claude.subagents, 1);
        assert_eq!(claude.resume_command(), "claude --resume s1");
        assert!(claude.inside(Path::new(r"C:\w")) && !claude.inside(Path::new(r"C:\w\ap")));
        let codex = all.iter().find(|s| s.agent == Some(HistoryAgent::Codex)).unwrap();
        assert_eq!((codex.id.as_str(), codex.title.as_str()), ("c-1", "Speed up the build"));
        assert_eq!(codex.resume_command(), "codex resume c-1");
        assert!(codex.matches("build gpt-5.5") && !codex.matches("login"));
        let subs = subagents(&claude.path);
        assert_eq!((subs[0].description.as_str(), subs[0].tool_use.as_str()), ("Find files", "toolu_1"));
        assert_eq!(subagent_turns(&subs[0].path)[0].text, "List files");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn search_finds_turns_not_tool_output() {
        let base = temp("search");
        seed(&base);
        let r = roots(&base);
        let hits = search(&r, "expiry inverted", &SearchOptions::default());
        assert_eq!(hits.len(), 1);
        assert!(!hits[0].user && hits[0].snippet.contains("expiry"));
        assert!(search(&r, "zebra", &SearchOptions::default()).is_empty(), "tool output is not searched");
        let only_codex = SearchOptions { agent: Some(HistoryAgent::Codex), ..Default::default() };
        assert!(search(&r, "login", &only_codex).is_empty());
        assert_eq!(search(&r, "incremental", &only_codex).len(), 1);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn handoff_prompt_is_bounded_and_keeps_the_latest_turns() {
        let mut turns = vec![Turn { user: true, text: "Build the parser".into() }];
        for i in 0..200 {
            turns.push(Turn { user: i % 2 == 1, text: format!("turn {i} {}", "x".repeat(300)) });
        }
        let p = handoff_prompt("/w", Some("main"), &turns, 6000);
        assert!(p.len() <= 6500, "{}", p.len());
        assert!(p.contains("Build the parser") && p.contains("turn 199") && !p.contains("turn 10 "));
        assert!(p.contains("Branch: main"));
    }
}
