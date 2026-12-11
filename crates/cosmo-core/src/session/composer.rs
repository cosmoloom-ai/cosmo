//! The chat composer's pickers:
//!
//! - `@` opens a list of the workspace's files and folders; picking one
//!   inserts its path for the agent.
//! - `/` at the start of the draft or after whitespace opens one grouped
//!   list of the agent's slash commands and discovered skills; picking
//!   inserts the token that agent expects: `/skill` for Claude, `$skill` for
//!   Codex. Claude's custom commands (`.claude/commands/**/*.md`, nested
//!   folders as `dir:name`) and Codex's prompts (`~/.codex/prompts/*.md` as
//!   `/prompts:name`) are listed with their descriptions and argument hints.

use crate::providers::AgentKind;
use std::path::{Path, PathBuf};

/// A `@` or `/` token being typed: where it starts (byte offset of the
/// trigger) and what follows the trigger up to the cursor.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Token {
    pub start: usize,
    pub query: String,
}

/// The token for `trigger` the cursor (byte offset) is in, if any: the
/// trigger opens the draft or follows whitespace, and no whitespace comes
/// between it and the cursor.
pub fn token_at(text: &str, cursor: usize, trigger: char) -> Option<Token> {
    let cursor = cursor.min(text.len());
    if !text.is_char_boundary(cursor) {
        return None;
    }
    let before = &text[..cursor];
    let start = before.rfind(|c: char| c.is_whitespace()).map(|i| i + before[i..].chars().next().map_or(1, char::len_utf8)).unwrap_or(0);
    let word = &before[start..];
    let query = word.strip_prefix(trigger)?;
    Some(Token { start, query: query.to_string() })
}

/// Put `insert` in place of the token (the trigger up to the cursor) and a
/// space after it. Returns the new text and the cursor after the space.
pub fn replace_token(text: &str, token: &Token, cursor: usize, insert: &str) -> (String, usize) {
    let cursor = cursor.clamp(token.start, text.len());
    let mut out = String::with_capacity(text.len() + insert.len() + 1);
    out.push_str(&text[..token.start]);
    out.push_str(insert);
    let rest = &text[cursor..];
    if !rest.starts_with(' ') {
        out.push(' ');
    }
    let at = out.len() + usize::from(rest.starts_with(' '));
    out.push_str(rest);
    (out, at)
}

/// Files and the folders they are in (`dir/`), for `@` mentions.
pub fn mention_entries(files: &[String]) -> Vec<(String, bool)> {
    let mut dirs = std::collections::BTreeSet::new();
    for f in files {
        let mut p = f.as_str();
        while let Some((parent, _)) = p.rsplit_once('/') {
            if !dirs.insert(parent.to_string()) {
                break;
            }
            p = parent;
        }
    }
    let mut out: Vec<(String, bool)> = dirs.into_iter().map(|d| (format!("{d}/"), true)).collect();
    out.extend(files.iter().map(|f| (f.clone(), false)));
    out
}

/// How well `path` matches `query` (lowercase), higher first; `None` = no
/// match. File-name starts beat file-name hits beat path hits beat letters
/// in order; shorter paths win ties.
fn score(path: &str, query: &str) -> Option<i64> {
    let lower = path.to_lowercase();
    let name = lower.trim_end_matches('/').rsplit('/').next().unwrap_or(&lower);
    let base = if query.is_empty() {
        0
    } else if name.starts_with(query) {
        4000
    } else if name.contains(query) {
        3000
    } else if lower.contains(query) {
        2000
    } else {
        let mut it = lower.chars();
        if !query.chars().all(|q| it.any(|c| c == q)) {
            return None;
        }
        1000
    };
    Some(base - path.len().min(999) as i64)
}

/// The best `limit` entries for `query`.
pub fn rank_mentions(query: &str, entries: &[(String, bool)], limit: usize) -> Vec<(String, bool)> {
    let q = query.to_lowercase();
    let mut scored: Vec<(i64, &(String, bool))> = entries.iter().filter_map(|e| score(&e.0, &q).map(|s| (s, e))).collect();
    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.0.cmp(&b.1.0)));
    scored.into_iter().take(limit).map(|(_, e)| e.clone()).collect()
}

/// What a slash-picker row is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SlashKind {
    Command,
    Skill,
}

/// One row of the `/` picker.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SlashItem {
    /// As shown and filtered (`review`, `frontend:lint`, `prompts:fix`).
    pub name: String,
    pub description: String,
    /// The argument hint (`[file]`), when the command has one.
    pub hint: String,
    pub kind: SlashKind,
    /// What picking it inserts (`/review`, `$pdf`).
    pub insert: String,
}

/// Built-in commands of an agent's own terminal UI.
fn built_ins(agent: AgentKind) -> &'static [(&'static str, &'static str)] {
    match agent {
        AgentKind::CLAUDE_CODE => &[
            ("clear", "Start a new conversation"),
            ("compact", "Summarize the conversation to free context"),
            ("context", "Show what fills the context window"),
            ("cost", "Show what this session used"),
            ("init", "Write a CLAUDE.md for this project"),
            ("memory", "Edit Claude's memory files"),
            ("model", "Switch the model"),
            ("mcp", "Manage MCP servers"),
            ("agents", "Manage subagents"),
            ("review", "Review a pull request"),
            ("permissions", "View or change tool permissions"),
            ("status", "Show version, model and account"),
            ("help", "Show Claude Code's help"),
        ],
        AgentKind::CODEX => &[
            ("model", "Choose the model and reasoning effort"),
            ("approvals", "Choose what Codex may do without asking"),
            ("review", "Review the current changes"),
            ("new", "Start a new conversation"),
            ("init", "Write an AGENTS.md for this project"),
            ("compact", "Summarize the conversation to free context"),
            ("diff", "Show the git diff"),
            ("mention", "Mention a file"),
            ("status", "Show the session's configuration and token use"),
            ("mcp", "List the MCP tools"),
        ],
        _ => &[],
    }
}

/// Commands of the chat itself: name, description, argument hint.
const CHAT_COMMANDS: &[(&str, &str, &str)] = &[
    ("fork", "Fork from the latest response into a new chat", ""),
    ("btw", "Ask a side question in a fork; this chat keeps running", "<question>"),
    ("side", "Ask a side question in a fork; this chat keeps running", "<question>"),
    ("exit", "End this session (the agent stops)", ""),
];

/// `description:` and `argument-hint:` from a Markdown file's front matter;
/// without them, the first text line describes it.
fn front_matter(text: &str) -> (String, String) {
    let (mut desc, mut hint) = (String::new(), String::new());
    let mut body = text;
    if let Some(rest) = text.strip_prefix("---")
        && let Some(end) = rest.find("\n---")
    {
        for line in rest[..end].lines() {
            if let Some((k, v)) = line.split_once(':') {
                let v = v.trim().trim_matches('"').to_string();
                match k.trim() {
                    "description" => desc = v,
                    "argument-hint" => hint = v,
                    _ => {}
                }
            }
        }
        body = &rest[end + 4..];
    }
    if desc.is_empty() {
        desc = body.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default().trim_start_matches('#').trim().to_string();
    }
    (super::clip(&desc, 140), hint)
}

/// Markdown commands under `dir`; nested folders name them `dir:name`.
fn md_commands(dir: &Path, prefix: &str, out: &mut Vec<SlashItem>, depth: usize) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    let mut entries: Vec<PathBuf> = rd.flatten().map(|e| e.path()).collect();
    entries.sort();
    for p in entries {
        let name = p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        if p.is_dir() {
            if depth > 0 {
                md_commands(&p, &format!("{prefix}{name}:"), out, depth - 1);
            }
        } else if p.extension().is_some_and(|x| x == "md") {
            let (description, hint) = front_matter(&std::fs::read_to_string(&p).unwrap_or_default());
            let name = format!("{prefix}{name}");
            if !out.iter().any(|i| i.name == name) {
                out.push(SlashItem { insert: format!("/{name}"), name, description, hint, kind: SlashKind::Command });
            }
        }
    }
}

/// Skills (`<dir>/<name>/SKILL.md`) as picker rows.
fn skill_rows(dirs: &[PathBuf], sigil: char, out: &mut Vec<SlashItem>) {
    for d in dirs {
        for s in crate::skills::read_dir_skills(d.clone(), crate::skills::SkillSource::Workspace) {
            if out.iter().any(|i| i.kind == SlashKind::Skill && i.name == s.name) {
                continue;
            }
            out.push(SlashItem { insert: format!("{sigil}{}", s.name), name: s.name, description: super::clip(&s.description, 140), hint: String::new(), kind: SlashKind::Skill });
        }
    }
}

/// Where agents keep commands and skills: the home folder and the session's folder.
#[derive(Clone, Debug)]
pub struct Places {
    pub home: PathBuf,
    pub cwd: PathBuf,
    /// Claude's config folder (`CLAUDE_CONFIG_DIR`, else `~/.claude`).
    pub claude: PathBuf,
    /// `CODEX_HOME`, else `~/.codex`.
    pub codex: PathBuf,
}

impl Places {
    pub fn user(cwd: &Path) -> Places {
        let home = dirs::home_dir().unwrap_or_default();
        let codex = std::env::var_os("CODEX_HOME").filter(|v| !v.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".codex"));
        Places { claude: super::claude::config_dir(), codex, cwd: cwd.to_path_buf(), home }
    }
}

/// Everything the `/` picker lists for `agent` (file I/O: off the UI thread
/// for large folders): the agent's commands, then its skills.
pub fn slash_items(agent: AgentKind, places: &Places) -> Vec<SlashItem> {
    let mut out: Vec<SlashItem> = Vec::new();
    match agent {
        AgentKind::CLAUDE_CODE => {
            md_commands(&places.cwd.join(".claude").join("commands"), "", &mut out, 3);
            md_commands(&places.claude.join("commands"), "", &mut out, 3);
        }
        AgentKind::CODEX => md_commands(&places.codex.join("prompts"), "prompts:", &mut out, 0),
        _ => {}
    }
    for (name, desc) in built_ins(agent) {
        if !out.iter().any(|i| i.name == *name) {
            out.push(SlashItem { name: name.to_string(), description: desc.to_string(), hint: String::new(), kind: SlashKind::Command, insert: format!("/{name}") });
        }
    }
    // The chat's own commands (`/fork`, `/btw`, `/side`), handled by
    // Cosmo; they take the place of an agent command of the same name.
    for (name, desc, hint) in CHAT_COMMANDS {
        out.retain(|i| i.name != *name);
        let insert = if hint.is_empty() { format!("/{name}") } else { format!("/{name} ") };
        out.push(SlashItem { name: name.to_string(), description: desc.to_string(), hint: hint.to_string(), kind: SlashKind::Command, insert });
    }
    match agent {
        AgentKind::CLAUDE_CODE => skill_rows(&[places.cwd.join(".claude").join("skills"), places.claude.join("skills")], '/', &mut out),
        AgentKind::CODEX => skill_rows(&[places.cwd.join(".agents").join("skills"), places.codex.join("skills"), places.home.join(".agents").join("skills")], '$', &mut out),
        _ => {}
    }
    out
}

/// The rows matching what follows `/`: names that start with it first,
/// then names and descriptions that contain it; commands before skills.
pub fn filter_slash(items: &[SlashItem], query: &str, limit: usize) -> Vec<SlashItem> {
    let q = query.to_lowercase();
    let mut scored: Vec<(u8, &SlashItem)> = items
        .iter()
        .filter_map(|i| {
            let name = i.name.to_lowercase();
            let s = if name.starts_with(&q) {
                0
            } else if name.contains(&q) {
                1
            } else if i.description.to_lowercase().contains(&q) {
                2
            } else {
                return None;
            };
            Some((s, i))
        })
        .collect();
    scored.sort_by_key(|(s, i)| (i.kind == SlashKind::Skill, *s));
    scored.into_iter().take(limit).map(|(_, i)| i.clone()).collect()
}

/// A short quote of a message for a reply (reply strip): its first
/// lines, each with `> `.
pub fn reply_quote(text: &str, max: usize) -> String {
    let clipped = super::clip(text.trim(), max);
    clipped.lines().take(6).map(|l| format!("> {l}")).collect::<Vec<_>>().join("\n")
}

/// A selection quoted into the composer ("Add to chat"): the text as a
/// Markdown quote, a blank line, and room for the user's words.
pub fn selection_quote(text: &str) -> String {
    let body: Vec<String> = text.trim().lines().map(|l| format!("> {l}")).collect();
    format!("{}\n\n", body.join("\n"))
}

/// The number key's choice for a question card: `1` picks the first option.
pub fn numbered_choice(key: &str, options: usize) -> Option<usize> {
    let n: usize = key.parse().ok()?;
    (1..=options.min(9)).contains(&n).then(|| n - 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_open_at_the_start_or_after_space() {
        assert_eq!(token_at("fix @src/ma", 11, '@'), Some(Token { start: 4, query: "src/ma".into() }));
        assert_eq!(token_at("/rev", 4, '/'), Some(Token { start: 0, query: "rev".into() }));
        assert_eq!(token_at("a/b", 3, '/'), None, "not inside a word");
        assert_eq!(token_at("@src done", 9, '@'), None, "a space ended it");
        let t = token_at("see @ma now", 7, '@').unwrap();
        let (text, at) = replace_token("see @ma now", &t, 7, "@src/main.rs");
        assert_eq!(text, "see @src/main.rs now");
        assert_eq!(&text[at..], "now");
        let t = token_at("/re", 3, '/').unwrap();
        assert_eq!(replace_token("/re", &t, 3, "/review"), ("/review ".to_string(), 8));
    }

    #[test]
    fn mentions_rank_file_names_first() {
        let files: Vec<String> = ["src/main.rs", "src/app/mainframe.rs", "docs/domain.md", "README.md"].iter().map(|s| s.to_string()).collect();
        let entries = mention_entries(&files);
        assert!(entries.contains(&("src/app/".into(), true)) && entries.contains(&("src/".into(), true)));
        let got = rank_mentions("main", &entries, 3);
        assert_eq!(got[0].0, "src/main.rs");
        assert_eq!(got[1].0, "src/app/mainframe.rs");
        assert_eq!(rank_mentions("app", &entries, 1)[0], ("src/app/".to_string(), true));
        assert!(rank_mentions("zzz", &entries, 5).is_empty());
    }

    #[test]
    fn slash_lists_commands_and_skills_per_agent() {
        let base = std::env::temp_dir().join(format!("cosmo-slash-{}", super::super::new_uuid()));
        let cwd = base.join("proj");
        std::fs::create_dir_all(cwd.join(".claude").join("commands").join("frontend")).unwrap();
        std::fs::write(cwd.join(".claude").join("commands").join("ship.md"), "---\ndescription: Ship it\nargument-hint: [branch]\n---\nDo it").unwrap();
        std::fs::write(cwd.join(".claude").join("commands").join("frontend").join("lint.md"), "# Lint the UI\n").unwrap();
        std::fs::create_dir_all(base.join("claude").join("skills").join("pdf")).unwrap();
        std::fs::write(base.join("claude").join("skills").join("pdf").join("SKILL.md"), "---\nname: pdf\ndescription: Read PDFs\n---\n").unwrap();
        std::fs::create_dir_all(base.join("codex").join("skills").join("pdf")).unwrap();
        std::fs::write(base.join("codex").join("skills").join("pdf").join("SKILL.md"), "---\nname: pdf\ndescription: Read PDFs\n---\n").unwrap();
        let places = Places { home: base.join("home"), cwd: cwd.clone(), claude: base.join("claude"), codex: base.join("codex") };
        let claude = slash_items(AgentKind::CLAUDE_CODE, &places);
        let ship = claude.iter().find(|i| i.name == "ship").unwrap();
        assert_eq!((ship.description.as_str(), ship.hint.as_str()), ("Ship it", "[branch]"));
        assert!(claude.iter().any(|i| i.name == "frontend:lint" && i.description == "Lint the UI"));
        assert!(claude.iter().any(|i| i.kind == SlashKind::Skill && i.insert == "/pdf"));
        let codex = slash_items(AgentKind::CODEX, &places);
        assert!(codex.iter().any(|i| i.kind == SlashKind::Skill && i.insert == "$pdf"), "Codex skills use $");
        for items in [&claude, &codex] {
            assert!(items.iter().any(|i| i.name == "fork" && i.insert == "/fork"));
            assert!(items.iter().any(|i| i.name == "btw" && i.insert == "/btw "), "the chat's side question");
            assert!(items.iter().any(|i| i.name == "exit" && i.insert == "/exit"), "ending the session");
        }
        let f = filter_slash(&claude, "re", 20);
        assert_eq!(f[0].name, "review", "a name start first");
        assert!(f.iter().all(|i| i.kind == SlashKind::Command || f.iter().rposition(|j| j.kind == SlashKind::Command).is_none_or(|c| c < f.iter().position(|j| j == i).unwrap())));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn quotes_and_number_keys() {
        assert_eq!(reply_quote("line one\nline two", 200), "> line one\n> line two");
        assert_eq!(selection_quote("a\nb"), "> a\n> b\n\n");
        assert_eq!(numbered_choice("2", 3), Some(1));
        assert_eq!(numbered_choice("4", 3), None);
        assert_eq!(numbered_choice("0", 3), None);
    }
}
