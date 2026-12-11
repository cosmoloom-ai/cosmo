//! Fork from a response, side chats and Rewind to here.
//!
//! - **Claude** forks the conversation itself: the transcript is copied
//!   up to a message into a new session (the Agent SDK's `forkSession`
//!   with `upToMessageId`), then
//!   resumes that session. Cosmo does the same with the CLI: the records on
//!   the chain that ends at the chosen message are written to
//!   `<new session>.jsonl` beside the original, with the new session id and
//!   fresh record ids ([`copy_claude_through`]), and the fork starts with
//!   `claude --resume <new session>`. Rewind cuts the same way at the
//!   parent of the chosen prompt (skipping a local command's caveat row).
//! - **Other agents** cannot fork a response from the terminal: the
//!   conversation is carried into the new chat. Cosmo writes the
//!   conversation through that response to a file ([`carry_text`]) and the
//!   fork's first message points the agent at it. Rewind needs the agent's
//!   own support (Codex rewinds through its app-server's
//!   `thread/rollback`, which its terminal UI does not offer), so it is
//!   Claude-only here.

use super::history::Turn;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

/// The Claude record a chat entry came from: its key is `c:<uuid>:<i>:<part>`.
pub fn record_uuid(key: &str) -> Option<&str> {
    let rest = key.strip_prefix("c:")?;
    let (uuid, _) = rest.split_once(':')?;
    (!uuid.is_empty()).then_some(uuid)
}

const CAVEAT: &str = "<local-command-caveat>";

fn is_caveat(v: &Value) -> bool {
    v["isMeta"].as_bool() == Some(true) && v["message"]["content"].as_str().is_some_and(|c| c.starts_with(CAVEAT))
}

fn records(path: &Path) -> anyhow::Result<Vec<(String, Value)>> {
    let text = std::fs::read_to_string(path)?;
    Ok(text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok().map(|v| (l.to_string(), v))).collect())
}

/// Where Rewind cuts for prompt `prompt_uuid`: the record before it
/// (`Some(None)` for the first prompt of the conversation), skipping a
/// local command's caveat row so the next prompt is not read as that
/// command. `None` when the prompt is not in the transcript.
pub fn claude_prompt_parent(path: &Path, prompt_uuid: &str) -> Option<Option<String>> {
    let mut caveat_parent: HashMap<String, Option<String>> = HashMap::new();
    for (_, v) in records(path).ok()? {
        if v["type"] != "user" {
            continue;
        }
        let Some(uuid) = v["uuid"].as_str() else { continue };
        let parent = v["parentUuid"].as_str().filter(|p| !p.is_empty()).map(str::to_string);
        if uuid == prompt_uuid {
            return Some(match parent.as_ref().and_then(|p| caveat_parent.get(p)) {
                Some(before) => before.clone(),
                None => parent,
            });
        }
        if is_caveat(&v) {
            caveat_parent.insert(uuid.to_string(), parent);
        }
    }
    None
}

/// Copy the conversation of the Claude transcript `src` through record
/// `through` into a new session `new_session` beside it: the records on
/// the chain ending at `through` (its `parentUuid` links), in file order,
/// with `sessionId` set to the new session and record ids renewed (links
/// kept). Returns the new transcript's path and the record ids it renamed
/// (old → new), for [`rekey`].
pub fn copy_claude_through(src: &Path, through: &str, new_session: &str) -> anyhow::Result<(PathBuf, HashMap<String, String>)> {
    let recs = records(src)?;
    let mut parent_of: HashMap<&str, Option<&str>> = HashMap::new();
    for (_, v) in &recs {
        if let Some(u) = v["uuid"].as_str() {
            parent_of.insert(u, v["parentUuid"].as_str().filter(|p| !p.is_empty()));
        }
    }
    if !parent_of.contains_key(through) {
        anyhow::bail!("message {through} is not in the conversation");
    }
    let mut chain: HashSet<&str> = HashSet::new();
    let mut at = Some(through);
    while let Some(u) = at {
        if !chain.insert(u) {
            break;
        }
        at = parent_of.get(u).copied().flatten();
    }
    let renamed: HashMap<&str, String> = chain.iter().map(|u| (*u, super::new_uuid())).collect();
    let mut out = String::new();
    for (_, v) in &recs {
        let Some(u) = v["uuid"].as_str() else { continue };
        if !chain.contains(u) || v["isSidechain"].as_bool() == Some(true) {
            continue;
        }
        let mut v = v.clone();
        if let Some(obj) = v.as_object_mut() {
            obj.insert("sessionId".into(), Value::String(new_session.to_string()));
            for (k, val) in obj.iter_mut() {
                let lower = k.to_ascii_lowercase();
                if lower.ends_with("uuid")
                    && let Some(s) = val.as_str()
                    && let Some(n) = renamed.get(s)
                {
                    *val = Value::String(n.clone());
                }
            }
            // A link to a record that is not copied is a root now.
            if obj.get("parentUuid").and_then(Value::as_str).is_some_and(|p| !renamed.values().any(|n| n == p)) {
                obj.insert("parentUuid".into(), Value::Null);
            }
        }
        out.push_str(&serde_json::to_string(&v)?);
        out.push('\n');
    }
    let dest = src.with_file_name(format!("{new_session}.jsonl"));
    crate::store::write_atomic(&dest, out.as_bytes())?;
    Ok((dest, renamed.into_iter().map(|(k, v)| (k.to_string(), v)).collect()))
}

/// A chat entry's source key after its record was renamed by
/// [`copy_claude_through`] (`None`: the record was not copied).
pub fn rekey(key: &str, renamed: &HashMap<String, String>) -> Option<String> {
    let old = record_uuid(key)?;
    let new = renamed.get(old)?;
    Some(format!("c:{new}{}", &key[2 + old.len()..]))
}

/// The conversation a fork of another agent carries: what the user and the
/// agent said, oldest first, newest kept when it is long.
pub fn carry_text(title: &str, turns: &[Turn], max: usize) -> String {
    let mut head = format!("Earlier conversation of \"{title}\", which this chat continues (oldest first).\n");
    let budget = max.saturating_sub(head.len());
    let mut picked: Vec<String> = Vec::new();
    let mut used = 0;
    for t in turns.iter().rev() {
        let entry = format!("\n[{}]\n{}\n", if t.user { "User" } else { "Agent" }, super::clip(t.text.trim(), 4000));
        if used + entry.len() > budget {
            break;
        }
        used += entry.len();
        picked.push(entry);
    }
    picked.reverse();
    for p in picked {
        head.push_str(&p);
    }
    head
}

/// The first message of a carried fork: where the earlier conversation is,
/// then what the user wrote.
pub fn carried_message(file: &Path, text: &str) -> String {
    format!("This chat continues an earlier conversation; read it first: {}\n\n{}", file.display(), text.trim())
}

/// The chat's own commands typed in the composer: `/fork`, `/btw
/// <question>`, `/side <question>` and `/exit` (`/quit`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ForkCommand {
    /// Fork from the latest response.
    Fork,
    /// Ask a side question in a fork beside the chat.
    Side(String),
    /// End the session: the agent stops, whichever agent it is (each has
    /// its own way to quit, or none).
    Exit,
}

pub fn parse_command(text: &str) -> Option<ForkCommand> {
    let t = text.trim();
    let (word, rest) = t.split_once(char::is_whitespace).unwrap_or((t, ""));
    match word {
        "/fork" if rest.trim().is_empty() => Some(ForkCommand::Fork),
        "/btw" | "/side" if !rest.trim().is_empty() => Some(ForkCommand::Side(rest.trim().to_string())),
        "/exit" | "/quit" if rest.trim().is_empty() => Some(ForkCommand::Exit),
        _ => None,
    }
}

/// Whether the draft is a side question (the composer's Side chat pill).
pub fn is_side_draft(text: &str) -> bool {
    let t = text.trim_start();
    ["/btw ", "/side "].iter().any(|p| t.starts_with(p))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cosmo-fork-{name}-{}", super::super::new_uuid()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    const LINES: &[&str] = &[
        r#"{"type":"user","uuid":"u1","parentUuid":null,"sessionId":"s0","message":{"role":"user","content":"first"}}"#,
        r#"{"type":"assistant","uuid":"a1","parentUuid":"u1","sessionId":"s0","message":{"content":[{"type":"text","text":"one"}]}}"#,
        r#"{"type":"user","uuid":"m1","parentUuid":"a1","isMeta":true,"sessionId":"s0","message":{"content":"<local-command-caveat>Caveat</local-command-caveat>"}}"#,
        r#"{"type":"user","uuid":"u2","parentUuid":"m1","sessionId":"s0","message":{"role":"user","content":"second"}}"#,
        r#"{"type":"assistant","uuid":"x1","parentUuid":"u2","isSidechain":true,"sessionId":"s0","message":{"content":[{"type":"text","text":"sub"}]}}"#,
        r#"{"type":"assistant","uuid":"a2","parentUuid":"u2","sessionId":"s0","sourceToolAssistantUUID":"a1","message":{"content":[{"type":"text","text":"two"}]}}"#,
        r#"{"type":"summary","summary":"x","leafUuid":"a2"}"#,
    ];

    fn transcript() -> (PathBuf, PathBuf) {
        let d = temp("t");
        let p = d.join("s0.jsonl");
        std::fs::write(&p, LINES.join("\n") + "\n").unwrap();
        (d, p)
    }

    #[test]
    fn keys_name_records() {
        assert_eq!(record_uuid("c:abc-1:0:t"), Some("abc-1"));
        assert_eq!(record_uuid("tool:t1"), None);
        assert_eq!(record_uuid("c::0:t"), None);
    }

    #[test]
    fn rewind_cuts_before_the_prompt() {
        let (d, p) = transcript();
        assert_eq!(claude_prompt_parent(&p, "u1"), Some(None), "the first prompt: nothing before it");
        assert_eq!(claude_prompt_parent(&p, "u2"), Some(Some("a1".into())), "a caveat row is skipped");
        assert_eq!(claude_prompt_parent(&p, "zz"), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn copies_the_chain_with_new_ids() {
        let (d, p) = transcript();
        let (dest, renamed) = copy_claude_through(&p, "a1", "s1").unwrap();
        assert_eq!(dest, d.join("s1.jsonl"));
        assert_eq!(renamed.len(), 2);
        let key = rekey("c:a1:0:t", &renamed).unwrap();
        assert_eq!(key, format!("c:{}:0:t", renamed["a1"]));
        assert_eq!(rekey("c:a2:0:t", &renamed), None);
        let out: Vec<Value> = std::fs::read_to_string(&dest).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(out.len(), 2, "only u1 and a1");
        assert!(out.iter().all(|v| v["sessionId"] == "s1"));
        assert_eq!(out[0]["message"]["content"], "first");
        assert!(out[0]["parentUuid"].is_null());
        assert_ne!(out[0]["uuid"], "u1", "record ids are renewed");
        assert_eq!(out[1]["parentUuid"], out[0]["uuid"], "links follow the new ids");
        // Through the end: the side chain and the summary stay out, links inside are renamed.
        let (all, _) = copy_claude_through(&p, "a2", "s2").unwrap();
        let out: Vec<Value> = std::fs::read_to_string(&all).unwrap().lines().map(|l| serde_json::from_str(l).unwrap()).collect();
        assert_eq!(out.len(), 5);
        assert!(out.iter().all(|v| v["isSidechain"] != true && v["type"] != "summary"));
        assert_eq!(out[4]["sourceToolAssistantUUID"], out[1]["uuid"]);
        assert!(copy_claude_through(&p, "nope", "s3").is_err());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn commands_and_carry() {
        assert_eq!(parse_command("/fork"), Some(ForkCommand::Fork));
        assert_eq!(parse_command(" /exit "), Some(ForkCommand::Exit));
        assert_eq!(parse_command("/quit"), Some(ForkCommand::Exit));
        assert_eq!(parse_command("/exit now"), None, "only the bare command");
        assert_eq!(parse_command("/btw what is x?"), Some(ForkCommand::Side("what is x?".into())));
        assert_eq!(parse_command("/side  why"), Some(ForkCommand::Side("why".into())));
        assert_eq!(parse_command("/btw"), None);
        assert_eq!(parse_command("/forkx"), None);
        assert!(is_side_draft("/btw hi"));
        assert!(!is_side_draft("/btwx"));
        let turns = vec![Turn { user: true, text: "fix the bug".into() }, Turn { user: false, text: "fixed".into() }];
        let carry = carry_text("Bug", &turns, 10_000);
        assert!(carry.contains("[User]\nfix the bug") && carry.contains("[Agent]\nfixed"));
        let short = carry_text("Bug", &turns, 95);
        assert!(!short.contains("fix the bug") && short.contains("fixed"), "the newest turns are kept");
        assert!(carried_message(Path::new("c.md"), " go ").ends_with("c.md\n\ngo"));
    }
}
